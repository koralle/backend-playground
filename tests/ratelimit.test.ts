import { beforeAll, describe, expect, it } from 'vitest'
import { app } from '../src/app.tsx'

async function reset() {
  return app.request('/api/rate/reset', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: 'vitest-rate' }),
  })
}

async function hit(mode: 'fixed' | 'token', params: string) {
  return app.request(`/api/rate/${mode}?key=vitest-rate&${params}`)
}

beforeAll(async () => {
  const response = await hit('fixed', 'limit=1&window=60')
  if (response.status >= 500) throw new Error('Redis に接続できません。先に `docker compose up -d` を実行してください。')
  await reset()
})

describe('module 7: rate limit', () => {
  it('blocks the 4th request in a fixed window of 3', async () => {
    await reset()
    const statuses: number[] = []
    for (let index = 0; index < 4; index += 1) {
      statuses.push((await hit('fixed', 'limit=3&window=60')).status)
    }
    expect(statuses).toEqual([200, 200, 200, 429])

    const blocked = await hit('fixed', 'limit=3&window=60')
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('retry-after')).toBeTruthy()
    expect(blocked.headers.get('ratelimit-remaining')).toBe('0')
  })

  it('drains a token bucket and refills it over time', async () => {
    await reset()
    const first = await hit('token', 'capacity=2&refill=0.2')
    const second = await hit('token', 'capacity=2&refill=0.2')
    const third = await hit('token', 'capacity=2&refill=0.2')
    expect([first.status, second.status, third.status]).toEqual([200, 200, 429])
    expect(third.headers.get('retry-after')).toBeTruthy()

    // 1秒待つと 0.2 トークンしか増えないので、まだ 429
    await new Promise((resolve) => setTimeout(resolve, 1100))
    const stillBlocked = await hit('token', 'capacity=2&refill=0.2')
    expect(stillBlocked.status).toBe(429)
  })

  it('resets the counters', async () => {
    await reset()
    const response = await hit('fixed', 'limit=1&window=60')
    expect(response.status).toBe(200)
    await reset()
    const afterReset = await hit('fixed', 'limit=1&window=60')
    expect(afterReset.status).toBe(200)
  })
})
