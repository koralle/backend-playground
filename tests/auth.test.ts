import { describe, expect, it } from 'vitest'
import { sign } from 'hono/jwt'
import { app } from '../src/app.tsx'
import { config } from '../src/config.ts'

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T
}

function sessionCookie(response: Response): string {
  const header = response.headers.get('set-cookie') ?? ''
  const match = /bp_session=([^;]+)/.exec(header)
  if (!match) throw new Error(`Set-Cookie にセッションがありません: ${header}`)
  return `bp_session=${match[1]}`
}

describe('module 4: auth', () => {
  it('logs in with a session cookie, authorizes by role, and logs out', async () => {
    const login = await post('/api/auth/session/login', { username: 'alice', password: 'password' })
    expect(login.status).toBe(200)
    const cookie = sessionCookie(login)

    const me = await app.request('/api/auth/session/me', { headers: { cookie } })
    expect(me.status).toBe(200)
    expect((await json<{ user: { username: string } }>(me)).user.username).toBe('alice')

    const denied = await app.request('/api/auth/session/admin', { headers: { cookie } })
    expect(denied.status).toBe(403)

    const logout = await post('/api/auth/session/logout', {}, { cookie })
    expect(logout.status).toBe(200)
    const after = await app.request('/api/auth/session/me', { headers: { cookie } })
    expect(after.status).toBe(401)
  })

  it('grants the admin-only resource to admin', async () => {
    const login = await post('/api/auth/session/login', { username: 'admin', password: 'password' })
    const cookie = sessionCookie(login)
    const response = await app.request('/api/auth/session/admin', { headers: { cookie } })
    expect(response.status).toBe(200)
  })

  it('distinguishes 401 (bad token) from 403 (wrong role) with JWT', async () => {
    const login = await post('/api/auth/jwt/login', { username: 'alice', password: 'password' })
    expect(login.status).toBe(200)
    const { accessToken } = await json<{ accessToken: string }>(login)

    const me = await app.request('/api/auth/jwt/me', { headers: { authorization: `Bearer ${accessToken}` } })
    expect(me.status).toBe(200)

    const forbidden = await app.request('/api/auth/jwt/admin', { headers: { authorization: `Bearer ${accessToken}` } })
    expect(forbidden.status).toBe(403)

    const noToken = await app.request('/api/auth/jwt/me')
    expect(noToken.status).toBe(401)
  })

  it('rejects an expired access token with 401', async () => {
    const expired = await sign(
      { sub: 'u1', username: 'alice', role: 'user', exp: Math.floor(Date.now() / 1000) - 10 },
      config.jwtSecret,
      'HS256',
    )
    const response = await app.request('/api/auth/jwt/me', { headers: { authorization: `Bearer ${expired}` } })
    expect(response.status).toBe(401)
    expect((await json<{ error: string }>(response)).error).toBe('TOKEN_EXPIRED')
  })

  it('rotates refresh tokens', async () => {
    const login = await post('/api/auth/jwt/login', { username: 'admin', password: 'password' })
    const { refreshToken } = await json<{ refreshToken: string }>(login)

    const refreshed = await post('/api/auth/jwt/refresh', { refreshToken })
    expect(refreshed.status).toBe(200)
    const rotated = await json<{ accessToken: string; refreshToken: string }>(refreshed)
    expect(rotated.refreshToken).not.toBe(refreshToken)

    const reuse = await post('/api/auth/jwt/refresh', { refreshToken })
    expect(reuse.status).toBe(401)

    const admin = await app.request('/api/auth/jwt/admin', { headers: { authorization: `Bearer ${rotated.accessToken}` } })
    expect(admin.status).toBe(200)
  })
})
