import { Pool, type QueryResultRow } from 'pg'
import { Redis } from 'ioredis'
import { config } from './config.ts'

export const pool = new Pool({ connectionString: config.databaseUrl, max: 10 })

export const redis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: 2,
  // 学習用: Redis が落ちているときに延々リトライせず、エラーを画面に出す
  enableOfflineQueue: false,
})

redis.on('error', (error: Error) => {
  console.error(JSON.stringify({ level: 'error', msg: 'redis error', error: error.message }))
})

export type SqlLog = { sql: string; ms: number }

export async function query<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params: unknown[] = [],
): Promise<{ rows: T[]; ms: number; sql: string }> {
  const started = performance.now()
  const result = await pool.query<T>(sql, params)
  return { rows: result.rows, ms: round(performance.now() - started), sql }
}

export function round(ms: number): number {
  return Math.round(ms * 100) / 100
}

export async function closeConnections(): Promise<void> {
  await Promise.allSettled([pool.end(), redis.quit()])
}
