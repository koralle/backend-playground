import { describe, expect, it } from 'vitest'
import { app } from '../src/app.tsx'

describe('module 1: HTTP', () => {
  it('echoes the method, headers and body it received', async () => {
    const response = await app.request('/api/http/echo?x=1', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-demo': 'hello' },
      body: '{"message":"hi"}',
    })
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      request: { method: string; headers: Record<string, string>; body: string; query: Record<string, string> }
      rawRequest: string
    }
    expect(body.request.method).toBe('POST')
    expect(body.request.headers['x-demo']).toBe('hello')
    expect(body.request.body).toBe('{"message":"hi"}')
    expect(body.request.query.x).toBe('1')
    expect(body.rawRequest).toContain('POST /api/http/echo?x=1 HTTP/1.1')
    expect(body.rawRequest).toContain('x-demo: hello')
  })

  it('returns 304 when If-None-Match matches the ETag', async () => {
    const first = await app.request('/api/http/cacheable')
    expect(first.status).toBe(200)
    const etag = first.headers.get('etag')
    expect(etag).toBe('"v1"')
    expect(first.headers.get('cache-control')).toContain('max-age=60')

    const second = await app.request('/api/http/cacheable', { headers: { 'if-none-match': etag! } })
    expect(second.status).toBe(304)
    expect(await second.text()).toBe('')
  })

  it('allows the configured Origin and rejects others on preflight', async () => {
    const allowed = await app.request('/api/http/cors', {
      method: 'OPTIONS',
      headers: { origin: 'http://localhost:3010', 'access-control-request-method': 'GET' },
    })
    expect(allowed.status).toBe(204)
    expect(allowed.headers.get('access-control-allow-origin')).toBe('http://localhost:3010')

    const rejected = await app.request('/api/http/cors', {
      method: 'OPTIONS',
      headers: { origin: 'http://evil.example', 'access-control-request-method': 'GET' },
    })
    expect(rejected.status).toBe(204)
    expect(rejected.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('renders the module page', async () => {
    const response = await app.request('/m/http')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    expect(await response.text()).toContain('HTTPの中身')
  })
})
