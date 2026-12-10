import { beforeAll, describe, expect, it } from 'vitest'
import { app } from '../src/app.tsx'
import { closeQueue } from '../src/modules/queue.tsx'

type JobView = { id?: string; state: string; attemptsMade: number; failedReason?: string }

async function listJobs(): Promise<JobView[]> {
  const response = await app.request('/api/queue/jobs')
  return ((await response.json()) as { jobs: JobView[] }).jobs
}

async function waitForJob(jobId: string, state: string, timeoutMs = 15000): Promise<JobView> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const job = (await listJobs()).find((candidate) => candidate.id === jobId)
    if (job?.state === state) return job
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error(`job ${jobId} did not reach ${state} within ${timeoutMs}ms`)
}

beforeAll(async () => {
  const response = await app.request('/api/queue/jobs')
  if (response.status !== 200) throw new Error('Redis に接続できません。先に `docker compose up -d` を実行してください。')
})

describe('module 6: queue', () => {
  it('processes a job and reports it as completed', async () => {
    await app.request('/api/queue/reset', { method: 'POST' })
    const created = await app.request('/api/queue/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ durationMs: 200, failFirstN: 0, attempts: 1 }),
    })
    expect(created.status).toBe(200)
    const { jobId } = (await created.json()) as { jobId: string }

    const job = await waitForJob(jobId, 'completed')
    expect(job.attemptsMade).toBe(1)
  })

  it('retries a failing job until it succeeds', async () => {
    const created = await app.request('/api/queue/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ durationMs: 50, failFirstN: 2, attempts: 3 }),
    })
    const { jobId } = (await created.json()) as { jobId: string }

    const job = await waitForJob(jobId, 'completed')
    expect(job.attemptsMade).toBe(3)
  })

  it('marks a job as failed when attempts are exhausted', async () => {
    const created = await app.request('/api/queue/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ durationMs: 50, failFirstN: 5, attempts: 1 }),
    })
    const { jobId } = (await created.json()) as { jobId: string }

    const job = await waitForJob(jobId, 'failed')
    expect(job.failedReason).toContain('intentional failure')
  })

  it('clears all jobs', async () => {
    const response = await app.request('/api/queue/reset', { method: 'POST' })
    expect(response.status).toBe(200)
    expect(await listJobs()).toHaveLength(0)
    await closeQueue()
  })
})
