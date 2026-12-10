import { Hono } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { sign, verify } from 'hono/jwt'
import { JwtTokenExpired } from 'hono/utils/jwt/types'
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { Layout, Concept, Panel, Try, Field, ErrorNote } from '../views/layout.tsx'
import { config } from '../config.ts'
import { redis } from '../services.ts'
import { log } from '../logger.ts'

export const meta = {
  id: 'auth',
  no: 4,
  title: '認証・認可',
  summary: 'セッション + Cookie と JWT + リフレッシュトークンを並べ、Cookie・ヘッダー・Redis を観察する',
}

export const routes = new Hono()

const SESSION_COOKIE = 'bp_session'
const SESSION_PREFIX = 'sess:'
const REFRESH_PREFIX = 'jwt:refresh:'

type Role = 'user' | 'admin'
type User = { id: string; username: string; role: Role; salt: string; passwordHash: string }

// パスワードは固定の "password"。ローカル学習用のダミーユーザー。
const users: User[] = (['alice', 'admin'] as const).map((username, index) => {
  const salt = randomBytes(16).toString('hex')
  return {
    id: `u${index + 1}`,
    username,
    role: username === 'admin' ? 'admin' : 'user',
    salt,
    passwordHash: scryptSync('password', salt, 32).toString('hex'),
  }
})

function authenticate(username: string, password: string): User | null {
  const user = users.find((candidate) => candidate.username === username)
  if (!user) return null
  const actual = scryptSync(password, user.salt, 32)
  const expected = Buffer.from(user.passwordHash, 'hex')
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null
  return user
}

function parseJson(value: string | null | undefined): unknown {
  if (!value) return null
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function publicUser(user: User) {
  return { id: user.id, username: user.username, role: user.role }
}

async function readBody<T extends Record<string, string>>(c: { req: { json: () => Promise<unknown> } }): Promise<Partial<T>> {
  return (await c.req.json().catch(() => ({}))) as Partial<T>
}

// --- セッション + Cookie 方式 -------------------------------------------------

routes.post('/api/auth/session/login', async (c) => {
  const body = await readBody<{ username: string; password: string }>(c)
  const user = authenticate(body.username ?? '', body.password ?? '')
  if (!user) return c.json({ error: 'INVALID_CREDENTIALS', message: 'username or password is wrong' }, 401)

  const sid = randomUUID()
  const value = { userId: user.id, username: user.username, role: user.role, createdAt: new Date().toISOString() }
  await redis.set(`${SESSION_PREFIX}${sid}`, JSON.stringify(value), 'EX', config.sessionTtl)
  setCookie(c, SESSION_COOKIE, sid, { httpOnly: true, sameSite: 'Lax', path: '/', maxAge: config.sessionTtl })

  // 学習用: ブラウザに渡した Set-Cookie と Redis の中身をそのまま画面へ返す。
  c.header('Set-Cookie', `${SESSION_COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${config.sessionTtl}`)
  log('info', 'session login', { username: user.username })
  return c.json({
    user: publicUser(user),
    setCookie: `${SESSION_COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${config.sessionTtl}`,
    sessionKey: `${SESSION_PREFIX}${sid}`,
    sessionValue: value,
    ttl: config.sessionTtl,
  })
})

async function sessionOf(c: Parameters<typeof getCookie>[0]) {
  const sid = getCookie(c, SESSION_COOKIE)
  if (!sid) return null
  const value = parseJson(await redis.get(`${SESSION_PREFIX}${sid}`)) as Record<string, unknown> | null
  if (!value) return null
  return { sid, value, ttl: await redis.ttl(`${SESSION_PREFIX}${sid}`) }
}

routes.get('/api/auth/session/me', async (c) => {
  const session = await sessionOf(c)
  if (!session) return c.json({ error: 'UNAUTHENTICATED', message: 'cookie がない、またはセッションが失効している' }, 401)
  return c.json({
    user: session.value,
    cookiePresent: true,
    sessionKey: `${SESSION_PREFIX}${session.sid}`,
    sessionValue: session.value,
    ttl: session.ttl,
  })
})

routes.get('/api/auth/session/admin', async (c) => {
  const session = await sessionOf(c)
  if (!session) return c.json({ error: 'UNAUTHENTICATED', message: 'cookie がない、またはセッションが失効している' }, 401)
  if (session.value.role !== 'admin') {
    return c.json({ error: 'FORBIDDEN', message: '認証はできているが admin ロールではない' }, 403)
  }
  return c.json({ ok: true, message: 'admin only resource', user: session.value })
})

routes.post('/api/auth/session/logout', async (c) => {
  const sid = getCookie(c, SESSION_COOKIE)
  if (sid) await redis.del(`${SESSION_PREFIX}${sid}`)
  deleteCookie(c, SESSION_COOKIE, { path: '/' })
  c.header('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`)
  return c.json({ ok: true, deletedKey: sid ? `${SESSION_PREFIX}${sid}` : null })
})

// --- JWT 方式 ----------------------------------------------------------------

function issueTokens(user: User) {
  const issuedAt = Math.floor(Date.now() / 1000)
  const expiresAt = issuedAt + config.jwtAccessTtl
  return sign(
    { sub: user.id, username: user.username, role: user.role, iat: issuedAt, exp: expiresAt },
    config.jwtSecret,
    'HS256',
  ).then((accessToken) => ({ accessToken, refreshToken: randomBytes(32).toString('base64url'), expiresAt }))
}

function decodePayload(token: string) {
  return parseJson(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) ?? {}
}

async function storeRefresh(refreshToken: string, user: User) {
  const value = { userId: user.id, username: user.username, role: user.role, createdAt: new Date().toISOString() }
  await redis.set(`${REFRESH_PREFIX}${refreshToken}`, JSON.stringify(value), 'EX', config.jwtRefreshTtl)
  return value
}

async function tokenResponse(user: User, refreshToken: string, expiresAt: number) {
  const accessToken = await sign(
    {
      sub: user.id,
      username: user.username,
      role: user.role,
      iat: Math.floor(Date.now() / 1000),
      exp: expiresAt,
    },
    config.jwtSecret,
    'HS256',
  )
  return {
    user: publicUser(user),
    accessToken,
    refreshToken,
    authHeader: `Bearer ${accessToken}`,
    decoded: decodePayload(accessToken),
    expiresIn: config.jwtAccessTtl,
    refreshKey: `${REFRESH_PREFIX}${refreshToken}`,
    refreshValue: await redis.get(`${REFRESH_PREFIX}${refreshToken}`),
  }
}

routes.post('/api/auth/jwt/login', async (c) => {
  const body = await readBody<{ username: string; password: string }>(c)
  const user = authenticate(body.username ?? '', body.password ?? '')
  if (!user) return c.json({ error: 'INVALID_CREDENTIALS', message: 'username or password is wrong' }, 401)

  const issued = await issueTokens(user)
  await storeRefresh(issued.refreshToken, user)
  log('info', 'jwt login', { username: user.username })
  return c.json(await tokenResponse(user, issued.refreshToken, issued.expiresAt))
})

function bearerToken(c: Parameters<typeof getCookie>[0]): string | null {
  const header = c.req.header('authorization')
  if (!header?.startsWith('Bearer ')) return null
  return header.slice('Bearer '.length)
}

async function verifyAccess(token: string) {
  const payload = await verify(token, config.jwtSecret, 'HS256')
  return payload
}

routes.get('/api/auth/jwt/me', async (c) => {
  const token = bearerToken(c)
  if (!token) return c.json({ error: 'UNAUTHENTICATED', message: 'Authorization: Bearer が無い' }, 401)
  try {
    const payload = await verifyAccess(token)
    const exp = Number(payload.exp ?? 0)
    return c.json({
      payload,
      authHeader: `Bearer ${token}`,
      expiresAt: new Date(exp * 1000).toISOString(),
      remainingSeconds: Math.max(0, exp - Math.floor(Date.now() / 1000)),
    })
  } catch (error) {
    const expired = error instanceof JwtTokenExpired
    return c.json(
      { error: expired ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN', message: error instanceof Error ? error.message : String(error) },
      401,
    )
  }
})

routes.get('/api/auth/jwt/admin', async (c) => {
  const token = bearerToken(c)
  if (!token) return c.json({ error: 'UNAUTHENTICATED', message: 'Authorization: Bearer が無い' }, 401)
  try {
    const payload = await verifyAccess(token)
    if (payload.role !== 'admin') {
      return c.json({ error: 'FORBIDDEN', message: '認証はできているが admin ロールではない' }, 403)
    }
    return c.json({ ok: true, message: 'admin only resource', payload })
  } catch (error) {
    return c.json({ error: error instanceof JwtTokenExpired ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN' }, 401)
  }
})

routes.post('/api/auth/jwt/refresh', async (c) => {
  const body = await readBody<{ refreshToken: string }>(c)
  const refreshToken = body.refreshToken ?? ''
  const raw = refreshToken ? await redis.get(`${REFRESH_PREFIX}${refreshToken}`) : null
  if (!raw) return c.json({ error: 'INVALID_REFRESH_TOKEN', message: 'refresh token が無い/失効している' }, 401)

  const stored = parseJson(raw) as { userId?: string } | null
  const user = users.find((candidate) => candidate.id === stored?.userId)
  if (!user) return c.json({ error: 'INVALID_REFRESH_TOKEN' }, 401)

  // ローテーション: 古い refresh token を消してから新しいものを発行する。
  await redis.del(`${REFRESH_PREFIX}${refreshToken}`)
  const issued = await issueTokens(user)
  await storeRefresh(issued.refreshToken, user)
  return c.json({ ...(await tokenResponse(user, issued.refreshToken, issued.expiresAt)), rotatedFrom: `${REFRESH_PREFIX}${refreshToken}` })
})

// --- 観察用 -------------------------------------------------------------------

routes.get('/api/auth/redis', async (c) => {
  const sessions: unknown[] = []
  const refreshTokens: unknown[] = []

  for (const pattern of [SESSION_PREFIX, REFRESH_PREFIX]) {
    let cursor = '0'
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', `${pattern}*`, 'COUNT', 100)
      cursor = next
      for (const key of keys) {
        const value = await redis.get(key)
        const ttl = await redis.ttl(key)
        const item = { key, value: parseJson(value), ttl }
        if (pattern === SESSION_PREFIX) sessions.push(item)
        else refreshTokens.push(item)
      }
    } while (cursor !== '0')
  }

  return c.json({ sessions, refreshTokens, note: '学習用に Redis の中身をそのまま返している（本番では絶対にしない）' })
})

routes.post('/api/auth/reset', async (c) => {
  let deleted = 0
  for (const pattern of [SESSION_PREFIX, REFRESH_PREFIX]) {
    let cursor = '0'
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', `${pattern}*`, 'COUNT', 100)
      cursor = next
      if (keys.length) deleted += await redis.del(...keys)
    } while (cursor !== '0')
  }
  return c.json({ ok: true, deleted })
})

export function Page() {
  return (
    <Layout title={meta.title} moduleId={meta.id}>
      <div class="page-head">
        <span class="badge">Module {meta.no}</span>
        <h1>{meta.title}</h1>
      </div>
      <Concept>
        認証は「あなたは誰か」、認可は「その操作をしてよいか」を決めます。セッション方式は状態をサーバー（ここでは Redis）に置き、
        ブラウザには推測できない ID を Cookie で渡します。JWT 方式はユーザー情報を署名付きトークンに入れ、サーバーに状態を持たせません。
        どちらも「資格情報が期限切れ」「ロールが足りない」で 401 と 403 を出し分けます。
      </Concept>

      <div class="grid two">
        <section class="panel">
          <h2>セッション + Cookie（Redis）</h2>
          <p class="muted">ダミーユーザー: alice / password（user）、admin / password（admin）</p>
          <div class="row wrap">
            <button data-auth-session-login="alice" class="primary">
              alice でログイン
            </button>
            <button data-auth-session-login="admin">admin でログイン</button>
            <button id="auth-session-me">保護API (/me)</button>
            <button id="auth-session-admin">admin only</button>
            <button id="auth-session-logout">ログアウト</button>
            <button id="auth-session-refresh">Redis を見る</button>
          </div>
          <h3>Set-Cookie / リクエスト Cookie</h3>
          <pre id="auth-cookie" class="code">
            -
          </pre>
          <h3>レスポンス</h3>
          <pre id="auth-session-result" class="code">
            -
          </pre>
          <h3>Redis</h3>
          <pre id="auth-session-redis" class="code">
            -
          </pre>
          <ErrorNote />
        </section>

        <section class="panel">
          <h2>JWT + リフレッシュトークン</h2>
          <p class="muted">アクセストークンの寿命は {config.jwtAccessTtl} 秒（.env で変更可）。</p>
          <div class="row wrap">
            <button data-auth-jwt-login="alice" class="primary">
              alice でログイン
            </button>
            <button data-auth-jwt-login="admin">admin でログイン</button>
            <button id="auth-jwt-me">保護API (/me)</button>
            <button id="auth-jwt-admin">admin only</button>
            <button id="auth-jwt-refresh">refresh で更新</button>
            <button id="auth-jwt-wait">期限切れを待って /me</button>
            <button id="auth-jwt-redis">Redis を見る</button>
          </div>
          <h3>Authorization ヘッダー</h3>
          <pre id="auth-jwt-header" class="code">
            -
          </pre>
          <h3>デコード結果</h3>
          <pre id="auth-jwt-decoded" class="code">
            -
          </pre>
          <h3>レスポンス</h3>
          <pre id="auth-jwt-result" class="code">
            -
          </pre>
          <h3>Redis（refresh token）</h3>
          <pre id="auth-jwt-redis" class="code">
            -
          </pre>
        </section>
      </div>

      <Try
        items={[
          'alice でログインして admin only を叩くと何が返る？ ログアウト前に Redis のセッションを消すと？ 401 と 403 の違いは？',
          'アクセストークンの exp が過ぎたあと /me を叩くと、refresh で更新したあとはどう変わる？ なぜ refresh token は JWT にしていない？',
        ]}
      />
    </Layout>
  )
}
