import { Hono } from 'hono'
import { Queue, Worker, type Job } from 'bullmq'
import { Layout, Concept, Try, Field, ErrorNote } from '../views/layout.tsx'
import { config } from '../config.ts'
import { log } from '../logger.ts'

export const meta = {
  id: 'queue',
  no: 6,
  title: '非同期処理とキュー',
  summary: 'BullMQ に重い処理を積み、waiting / active / completed / failed の遷移とリトライを観察する',
}

export const routes = new Hono()

const QUEUE_NAME = 'playground-jobs'

// BullMQ は自前で ioredis 接続を作る。ここでは接続情報だけ渡す。
function connection() {
  let url: URL
  try {
    url = new URL(config.redisUrl)
  } catch {
    throw new Error(`REDIS_URL を解釈できません: ${config.redisUrl}`)
  }
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    maxRetriesPerRequest: null as null,
  }
}

let queue: Queue | undefined
let worker: Worker | undefined

function getQueue(): Queue {
  if (!queue) {
    queue = new Queue(QUEUE_NAME, { connection: connection() })
    queue.on('error', (error: Error) => log('error', 'queue error', { error: error.message }))
  }
  return queue
}

function ensureWorker(): Worker {
  if (!worker) {
    worker = new Worker(
      QUEUE_NAME,
      async (job: Job) => {
        const { durationMs = 1000, failFirstN = 0 } = job.data as { durationMs?: number; failFirstN?: number }
        await new Promise((resolve) => setTimeout(resolve, Math.min(Number(durationMs) || 0, 5000)))
        // attemptsMade は「これまでに失敗した回数」。failFirstN 回までは故意に失敗させる。
        if (job.attemptsMade < failFirstN) {
          throw new Error(`intentional failure (attempt ${job.attemptsMade + 1})`)
        }
        return { processedAt: new Date().toISOString(), attemptsMade: job.attemptsMade }
      },
      { connection: connection(), concurrency: 1 },
    )
    worker.on('error', (error: Error) => log('error', 'queue worker error', { error: error.message }))
    worker.on('completed', (job) => log('info', 'job completed', { jobId: job.id }))
    worker.on('failed', (job, error) => log('warn', 'job failed', { jobId: job?.id, error: error.message }))
  }
  return worker
}

routes.post('/api/queue/jobs', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    durationMs?: number
    failFirstN?: number
    attempts?: number
  }
  const durationMs = Math.min(Math.max(Number(body.durationMs ?? 1200) || 0, 0), 5000)
  const failFirstN = Math.min(Math.max(Number(body.failFirstN ?? 0) || 0, 0), 5)
  const attempts = Math.min(Math.max(Number(body.attempts ?? failFirstN + 1) || 1, 1), 6)

  ensureWorker()
  const job = await getQueue().add(
    'heavy-task',
    { durationMs, failFirstN },
    { attempts, backoff: { type: 'fixed', delay: 1000 }, removeOnComplete: 50, removeOnFail: 50 },
  )

  return c.json({
    jobId: job.id,
    data: { durationMs, failFirstN },
    attempts,
    note: `1回あたり ${durationMs}ms、${failFirstN} 回失敗させてから成功する設定`,
  })
})

type JobView = {
  id: string | undefined
  name: string
  state: string
  data: unknown
  attemptsMade: number
  failedReason?: string
  returnvalue?: unknown
  timestamp: number | undefined
  processedOn: number | undefined
  finishedOn: number | undefined
}

function view(job: Job, state: string): JobView {
  return {
    id: job.id,
    name: job.name,
    state,
    data: job.data,
    attemptsMade: job.attemptsMade,
    failedReason: job.failedReason,
    returnvalue: job.returnvalue,
    timestamp: job.timestamp,
    processedOn: job.processedOn,
    finishedOn: job.finishedOn,
  }
}

routes.get('/api/queue/jobs', async (c) => {
  const q = getQueue()
  const [waiting, active, delayed, completed, failed] = await Promise.all([
    q.getWaiting(0, 20),
    q.getActive(0, 20),
    q.getDelayed(0, 20),
    q.getCompleted(0, 20),
    q.getFailed(0, 20),
  ])

  const jobs = [
    ...waiting.map((job) => view(job, 'waiting')),
    ...active.map((job) => view(job, 'active')),
    ...delayed.map((job) => view(job, 'delayed (retry)')),
    ...completed.map((job) => view(job, 'completed')),
    ...failed.map((job) => view(job, 'failed')),
  ].sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))

  return c.json({ jobs: jobs.slice(0, 30), workerRunning: Boolean(worker) })
})

routes.post('/api/queue/reset', async (c) => {
  await worker?.close()
  worker = undefined
  await getQueue().obliterate({ force: true })
  return c.json({ ok: true })
})

export async function closeQueue(): Promise<void> {
  await worker?.close()
  worker = undefined
  await queue?.close()
  queue = undefined
}

export function Page() {
  return (
    <Layout title={meta.title} moduleId={meta.id}>
      <div class="page-head">
        <span class="badge">Module {meta.no}</span>
        <h1>{meta.title}</h1>
      </div>
      <Concept>
        リクエストの中で重い処理をすると、利用者はその間ずっと待たされます。そこで処理をキュー（Redis）に積み、ワーカーが別のプロセス／
        スレッドで取り出して実行します。ジョブは waiting → active → completed（または failed）と状態を変え、失敗時は設定した回数だけ
        リトライされます。ここではページが 1 秒ごとにジョブ一覧を取り直し、その遷移を観察します。
      </Concept>

      <div class="grid two">
        <section class="panel">
          <h2>ジョブを積む</h2>
          <div class="controls">
            <Field label="処理時間（ms）">
              <input id="queue-duration" type="number" min="0" max="5000" value="1200" />
            </Field>
            <Field label="最初に何回失敗させるか">
              <input id="queue-fail" type="number" min="0" max="5" value="0" />
            </Field>
            <Field label="最大試行回数">
              <input id="queue-attempts" type="number" min="1" max="6" value="1" />
            </Field>
            <div class="row wrap">
              <button id="queue-add" class="primary">
                ジョブを追加
              </button>
              <button id="queue-add-retry">2回失敗してから成功するジョブ</button>
              <button id="queue-reset">キューをリセット</button>
            </div>
            <p id="queue-note" class="muted">
              ジョブ一覧は自動更新されます。
            </p>
            <ErrorNote />
          </div>
        </section>

        <section class="panel">
          <h2>ジョブ一覧（1秒ごとに更新）</h2>
          <div id="queue-jobs" class="jobs">
            <p class="muted">まだジョブがありません。</p>
          </div>
        </section>
      </div>

      <Try
        items={[
          '「2回失敗してから成功するジョブ」を積むと、attemptsMade がどう増え、最後に completed になる？',
          '処理時間を 3000ms にして、active のまましばらく待つと一覧はどう変わる？ ワーカーを止めたら？',
        ]}
      />
    </Layout>
  )
}
