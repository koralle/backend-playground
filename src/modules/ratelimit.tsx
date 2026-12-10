import { Hono, type Context } from 'hono'
import { Layout, Concept, Try, Field, ErrorNote } from '../views/layout.tsx'
import { redis } from '../services.ts'
import { log } from '../logger.ts'

export const meta = {
  id: 'ratelimit',
  no: 7,
  title: 'レート制限',
  summary: '固定ウィンドウとトークンバケットを切り替え、連打したときの 429 と Retry-After を観察する',
}

export const routes = new Hono()

const FIXED_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
return { count, ttl }
`

const TOKEN_SCRIPT = `
local capacity = tonumber(ARGV[1])
local refillPerSec = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local data = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(data[1]) or capacity
local ts = tonumber(data[2]) or now
tokens = math.min(capacity, tokens + (now - ts) / 1000 * refillPerSec)
local allowed = 0
if tokens >= 1 then
  allowed = 1
  tokens = tokens - 1
end
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'ts', tostring(now))
redis.call('PEXPIRE', KEYS[1], math.ceil(capacity / refillPerSec * 1000) + 1000)
return { allowed, math.floor(tokens) }
`

function key(value: string | undefined): string {
  return (value ?? 'demo').replace(/[^a-zA-Z0-9_-]/g, '') || 'demo'
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(Math.max(parsed, min), max)
}

function rateHeaders(c: Context, limit: number, remaining: number, resetSeconds: number, allowed: boolean) {
  c.header('RateLimit-Limit', String(limit))
  c.header('RateLimit-Remaining', String(Math.max(0, remaining)))
  c.header('RateLimit-Reset', String(Math.max(0, Math.ceil(resetSeconds))))
  if (!allowed) c.header('Retry-After', String(Math.max(1, Math.ceil(resetSeconds))))
}

// 固定ウィンドウ: ウィンドウごとにカウンタを 1 本持つ。境界をまたぐとカウントがリセットされる。
routes.get('/api/rate/fixed', async (c) => {
  const name = key(c.req.query('key'))
  const limit = clamp(Number(c.req.query('limit') ?? 5), 1, 100, 5)
  const windowSec = clamp(Number(c.req.query('window') ?? 10), 1, 300, 10)
  const now = Date.now()
  const windowMs = windowSec * 1000
  const windowIndex = Math.floor(now / windowMs)
  const cacheKey = `rl:fixed:${name}:${windowIndex}`
  const [count, ttl] = (await redis.eval(FIXED_SCRIPT, 1, cacheKey, windowMs)) as [number, number]
  const allowed = count <= limit
  const resetSeconds = ttl / 1000

  rateHeaders(c, limit, limit - count, resetSeconds, allowed)
  log(allowed ? 'info' : 'warn', 'rate limit fixed', { key: cacheKey, count, limit, allowed })

  return c.json(
    {
      mode: 'fixed-window',
      allowed,
      key: cacheKey,
      count,
      limit,
      windowSeconds: windowSec,
      remaining: Math.max(0, limit - count),
      resetSeconds: Math.round(resetSeconds * 10) / 10,
      windowStart: new Date(windowIndex * windowMs).toISOString(),
    },
    allowed ? 200 : 429,
  )
})

// トークンバケット: 時間とともに補充されるトークンを 1 個ずつ消費する。burst に強く、境界の偏りがない。
routes.get('/api/rate/token', async (c) => {
  const name = key(c.req.query('key'))
  const capacity = clamp(Number(c.req.query('capacity') ?? 5), 1, 100, 5)
  const refill = clamp(Number(c.req.query('refill') ?? 1), 0.1, 100, 1)
  const cacheKey = `rl:token:${name}`
  const [allowedRaw, tokensLeft] = (await redis.eval(TOKEN_SCRIPT, 1, cacheKey, capacity, refill, Date.now())) as [number, number]
  const allowed = allowedRaw === 1
  const waitSeconds = allowed ? 0 : (1 - tokensLeft) / refill

  rateHeaders(c, capacity, tokensLeft, allowed ? 0 : waitSeconds, allowed)
  log(allowed ? 'info' : 'warn', 'rate limit token', { key: cacheKey, tokensLeft, capacity, allowed })

  return c.json(
    {
      mode: 'token-bucket',
      allowed,
      key: cacheKey,
      tokensLeft,
      capacity,
      refillPerSecond: refill,
      retryAfterSeconds: Math.ceil(waitSeconds * 10) / 10,
    },
    allowed ? 200 : 429,
  )
})

routes.post('/api/rate/reset', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { key?: string }
  const name = key(body.key)
  let deleted = 0
  let cursor = '0'
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', `rl:*:${name}*`, 'COUNT', 100)
    cursor = next
    if (keys.length) deleted += await redis.del(...keys)
  } while (cursor !== '0')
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
        レート制限は「一定時間に何回まで」を数える仕組みです。固定ウィンドウはシンプルですが、ウィンドウの境界で制限がリセットされるため
        境界をまたぐと最大 2 倍のリクエストが通ります。トークンバケットは「時間あたり N 個たまるトークン」を消費するので、境界の偏りがなく
        バーストを許しつつ平均を抑えます。429 を返すときは Retry-After で再試行までの時間を伝えます。
      </Concept>

      <div class="grid two">
        <section class="panel">
          <h2>操作</h2>
          <div class="controls">
            <Field label="キー（クライアント識別子）">
              <input id="rate-key" value="demo" />
            </Field>
            <Field label="固定ウィンドウ: 上限 / ウィンドウ秒">
              <span class="row">
                <input id="rate-limit" type="number" min="1" max="100" value="5" />
                <input id="rate-window" type="number" min="1" max="300" value="10" />
              </span>
            </Field>
            <Field label="トークンバケット: 容量 / 毎秒補充">
              <span class="row">
                <input id="rate-capacity" type="number" min="1" max="100" value="5" />
                <input id="rate-refill" type="number" min="0.1" max="100" step="0.1" value="1" />
              </span>
            </Field>
            <div class="row wrap">
              <button id="rate-fixed-burst" class="primary">
                固定ウィンドウで10回連打
              </button>
              <button id="rate-token-burst">トークンバケットで10回連打</button>
              <button id="rate-reset">カウンタをリセット</button>
            </div>
            <h3>タイムライン</h3>
            <div id="rate-timeline" class="timeline">
              <p class="muted">まだ実行していません。</p>
            </div>
            <h3>直近のレスポンス</h3>
            <pre id="rate-result" class="code">
              -
            </pre>
            <ErrorNote />
          </div>
        </section>

        <section class="panel">
          <h2>結果の見方</h2>
          <p class="muted">
            緑 = 200、赤 = 429。セルには連打の何回目かを表示しています。固定ウィンドウでは limit を超えた時点から 429 が続き、
            トークンバケットでも補充が追いつかなければ 429 になります。
          </p>
          <ul class="notes">
            <li>固定ウィンドウは INCR + PEXPIRE を Lua でまとめて実行</li>
            <li>トークンバケットは HMGET/HSET を Lua で原子的に更新</li>
            <li>429 のときは Retry-After ヘッダーも返す</li>
          </ul>
        </section>
      </div>

      <Try
        items={[
          '上限 5 / 10 秒で 10 回連打すると、何回目から 429 になる？ すぐにもう 10 回連打すると？',
          '同じ条件でトークンバケット（容量5 / 毎秒1）だと 429 の出方はどう違う？ 1秒あけて再実行すると？',
        ]}
      />
    </Layout>
  )
}
