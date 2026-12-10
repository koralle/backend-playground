import { describe, expect, it } from 'vitest'
import { app } from '../src/app.tsx'

type WorkflowResponse = { dbRows: number; cacheHit: boolean; traceId: string | null; totalMs: number }
type LogEntry = { ts: string; level: string; msg: string; trace_id?: string }

describe('module 8: observability', () => {
  it('runs a request through DB and Redis and returns its trace id', async () => {
    const key = `vitest-obs-${Date.now()}`
    const first = (await (await app.request(`/api/obs/workflow?key=${key}`)).json()) as WorkflowResponse
    expect(first.dbRows).toBeGreaterThan(0)
    expect(first.cacheHit).toBe(false)
    expect(first.totalMs).toBeGreaterThanOrEqual(0)

    const second = (await (await app.request(`/api/obs/workflow?key=${key}`)).json()) as WorkflowResponse
    expect(second.cacheHit).toBe(true)
    // テストでは OTel SDK を起動しないので traceId は null（実サーバーでは Jaeger の ID が入る）
    expect(second.traceId === null || /^[0-9a-f]{32}$/.test(second.traceId)).toBe(true)
  })

  it('exposes structured JSON logs with trace ids when tracing is active', async () => {
    const response = await app.request('/api/obs/logs?limit=50')
    expect(response.status).toBe(200)
    const { logs } = (await response.json()) as { logs: LogEntry[] }
    expect(logs.length).toBeGreaterThan(0)
    const entry = logs.find((candidate) => candidate.msg === 'observability workflow')
    expect(entry).toBeDefined()
    expect(entry!.ts).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(entry!.level).toBe('info')
  })
})
