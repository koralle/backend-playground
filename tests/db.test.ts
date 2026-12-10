import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from '../src/app.tsx'
import { pool } from '../src/services.ts'

async function post(path: string, body: unknown = {}) {
  return app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T
}

async function begin(name: string, level: string) {
  const response = await post(`/api/db/sessions/${name}/begin`, { level })
  expect(response.status).toBe(200)
}

async function action<T>(name: string, nameOfAction: string): Promise<T> {
  const response = await post(`/api/db/sessions/${name}/action`, { action: nameOfAction })
  expect(response.status).toBe(200)
  return json<T>(response)
}

type CountRow = { rows: { n: number }[] }
type BalanceRow = { rows: { id: number; balance: number }[] }

beforeAll(async () => {
  try {
    await pool.query('SELECT 1 FROM items LIMIT 1')
  } catch {
    throw new Error('Postgres に接続できません。先に `docker compose up -d` を実行してください。')
  }
})

afterAll(async () => {
  await post('/api/db/reset')
})

describe('module 3: database', () => {
  it('shows a different plan with and without the category index', async () => {
    const off = await json<{ plan: string; executionMs: number; rows: unknown[]; indexEnabled: boolean }>(
      await post('/api/db/explain', { withIndex: false, category: 'cat-0001' }),
    )
    expect(off.indexEnabled).toBe(false)
    expect(off.plan).toMatch(/Seq Scan/i)
    expect(off.rows).toHaveLength(10)
    expect(off.executionMs).toBeGreaterThan(0)

    const on = await json<{ plan: string; rows: unknown[]; indexEnabled: boolean }>(
      await post('/api/db/explain', { withIndex: true, category: 'cat-0001' }),
    )
    expect(on.indexEnabled).toBe(true)
    expect(on.plan).toMatch(/Index/i)
    expect(on.plan).not.toMatch(/Seq Scan/i)
    expect(on.rows).toHaveLength(10)

    // 後続の観察のためにインデックス無しに戻しておく
    await post('/api/db/explain', { withIndex: false, category: 'cat-0001' })
  })

  it('issues 1 + N statements for N+1 and 1 statement with JOIN', async () => {
    const nplus = await json<{ statementCount: number; totalMs: number }>(
      await app.request('/api/db/n-plus-one?mode=n+1&limit=20'),
    )
    expect(nplus.statementCount).toBe(21)

    const join = await json<{ statementCount: number; rows: unknown[] }>(await app.request('/api/db/n-plus-one?mode=join&limit=20'))
    expect(join.statementCount).toBe(1)
    expect(join.rows.length).toBeGreaterThan(0)
  })

  it('shows a non-repeatable read at READ COMMITTED but not at REPEATABLE READ', async () => {
    await post('/api/db/reset')
    await begin('A', 'READ COMMITTED')
    await begin('B', 'READ COMMITTED')
    const first = await action<CountRow>('A', 'count')
    await action('B', 'insert')
    await action('B', 'commit')
    const second = await action<CountRow>('A', 'count')
    expect(second.rows[0].n).toBe(first.rows[0].n + 1)
    await action('A', 'commit')

    await post('/api/db/reset')
    await begin('A', 'REPEATABLE READ')
    await begin('B', 'REPEATABLE READ')
    const rrFirst = await action<CountRow>('A', 'count')
    await action('B', 'insert')
    await action('B', 'commit')
    const rrSecond = await action<CountRow>('A', 'count')
    expect(rrSecond.rows[0].n).toBe(rrFirst.rows[0].n)
    await action('A', 'commit')
  })

  it('never exposes an uncommitted update (no dirty read)', async () => {
    await post('/api/db/reset')
    await begin('A', 'READ UNCOMMITTED')
    await begin('B', 'READ COMMITTED')
    await action('B', 'update')
    const read = await action<BalanceRow>('A', 'balance')
    expect(read.rows.find((row) => row.id === 1)?.balance).toBe(1000)
    await action('B', 'rollback')
    await action('A', 'commit')
  })
})
