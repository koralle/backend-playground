import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from '../src/app.tsx'

type CacheResponse = { hit: boolean; latencyMs: number; key: string; ttl: number; value: unknown }

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T
}

const KEY = 'vitest-cache'

beforeAll(async () => {
  const response = await app.request('/api/cache/keys')
  if (response.status !== 200) throw new Error('Redis に接続できません。先に `docker compose up -d` を実行してください。')
  await app.request('/api/cache/invalidate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: KEY }),
  })
})

afterAll(async () => {
  await app.request('/api/cache/invalidate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: KEY }),
  })
})

describe('module 5: cache', () => {
  it('takes ~500ms on a miss and is fast on a hit', async () => {
    const miss = await json<CacheResponse>(await app.request(`/api/cache/slow?key=${KEY}&ttl=30`))
    expect(miss.hit).toBe(false)
    expect(miss.latencyMs).toBeGreaterThanOrEqual(450)
    expect(miss.ttl).toBeGreaterThan(0)

    const hit = await json<CacheResponse>(await app.request(`/api/cache/slow?key=${KEY}&ttl=30`))
    expect(hit.hit).toBe(true)
    expect(hit.latencyMs).toBeLessThan(200)
    expect(hit.value).toEqual(miss.value)
  })

  it('is a miss again after invalidation', async () => {
    const invalidated = await app.request('/api/cache/invalidate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: KEY }),
    })
    expect(((await invalidated.json()) as { deleted: number }).deleted).toBe(1)

    const miss = await json<CacheResponse>(await app.request(`/api/cache/slow?key=${KEY}&ttl=30`))
    expect(miss.hit).toBe(false)
  })

  it('lists cache keys with their TTL', async () => {
    const listed = await json<{ keys: { key: string; ttl: number }[] }>(await app.request('/api/cache/keys'))
    const entry = listed.keys.find((candidate) => candidate.key === `cache:${KEY}`)
    expect(entry).toBeDefined()
    expect(entry!.ttl).toBeGreaterThan(0)
  })
})
