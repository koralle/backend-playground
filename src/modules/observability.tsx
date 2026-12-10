import { Hono } from 'hono'
import { context, SpanKind, trace } from '@opentelemetry/api'
import { Layout, Concept, Try, Panel, ErrorNote } from '../views/layout.tsx'
import { config } from '../config.ts'
import { pool, redis, round } from '../services.ts'
import { tracer } from '../tracing.ts'
import { log, recentLogs } from '../logger.ts'

export const meta = {
  id: 'observability',
  no: 8,
  title: 'オブザーバビリティ',
  summary: '1リクエストの API → DB → Redis を OpenTelemetry でトレースし、Jaeger と構造化ログで見る',
}

export const routes = new Hono()

// Redis は ESM だと auto-instrumentation が効かないので、手動でクライアントスパンを作る。
async function redisSpan<T>(operation: string, key: string, fn: () => Promise<T>): Promise<T> {
  return tracer.startActiveSpan(
    `redis.${operation}`,
    {
      kind: SpanKind.CLIENT,
      attributes: { 'db.system.name': 'redis', 'db.operation.name': operation.toUpperCase(), 'db.redis.key': key },
    },
    async (span) => {
      try {
        return await fn()
      } finally {
        span.end()
      }
    },
  )
}

// API → Postgres → Redis の順に処理する。pg は auto-instrumentation、Redis は上の手動スパンで記録する。
routes.get('/api/obs/workflow', async (c) => {
  const key = (c.req.query('key') ?? 'demo').replace(/[^a-zA-Z0-9_-]/g, '') || 'demo'
  const started = performance.now()

  const result = await tracer.startActiveSpan('playground.workflow', async (span) => {
    span.setAttribute('playground.cache_key', key)
    try {
      const db = await pool.query('SELECT count(*)::int AS n FROM items WHERE category = $1', ['cat-0001'])

      const cacheKey = `obs:${key}`
      const before = await redisSpan('GET', cacheKey, () => redis.get(cacheKey))
      const value = before ?? new Date().toISOString()
      if (!before) await redisSpan('SET', cacheKey, () => redis.set(cacheKey, value, 'EX', 30))

      const dbMs = round(performance.now() - started)
      log('info', 'observability workflow', { key, dbRows: db.rows[0].n, cacheHit: before !== null, dbMs })

      return { dbRows: db.rows[0].n, cacheHit: before !== null, cacheKey, value }
    } finally {
      span.end()
    }
  })

  return c.json({
    ...result,
    totalMs: round(performance.now() - started),
    traceId: currentTraceId(),
    jaegerUrl: currentTraceId() ? `${config.jaegerUiUrl}/trace/${currentTraceId()}` : null,
    note: 'Jaeger UI が起動していれば、traceId のリンクで同じ処理のスパン木を見られます。',
  })
})

function currentTraceId(): string | null {
  const spanContext = trace.getSpan(context.active())?.spanContext()
  if (!spanContext || !spanContext.traceId || spanContext.traceId === '00000000000000000000000000000000') return null
  return spanContext.traceId
}

routes.get('/api/obs/logs', (c) => {
  return c.json({ logs: recentLogs(Number(c.req.query('limit') ?? 100)), jaegerUrl: config.jaegerUiUrl })
})

export function Page() {
  return (
    <Layout title={meta.title} moduleId={meta.id}>
      <div class="page-head">
        <span class="badge">Module {meta.no}</span>
        <h1>{meta.title}</h1>
      </div>
      <Concept>
        オブザーバビリティは「外から見て、中で何が起きたか分かる」状態のことです。OpenTelemetry のトレースは、1つのリクエストを
        スパンの木として記録し、サービスや DB・Redis をまたいでも traceId でつながります。構造化ログ（JSON）に trace_id を入れておけば、
        ログとトレースを相互に行き来できます。ここでは 1 リクエストを API → Postgres → Redis と流し、Jaeger へのリンクを出します。
      </Concept>

      <div class="grid two">
        <section class="panel">
          <h2>トレースを発生させる</h2>
          <div class="controls">
            <label class="field">
              <span>キャッシュキー</span>
              <input id="obs-key" value="demo" />
            </label>
            <div class="row wrap">
              <button id="obs-run" class="primary">
                ワークフローを実行
              </button>
              <button id="obs-logs-refresh">ログを更新</button>
            </div>
            <pre id="obs-result" class="code">
              -
            </pre>
            <ErrorNote />
          </div>
        </section>

        <Panel id="obs-links" title="Jaeger / ログ">
          <p class="muted">
            トレースは{' '}
            <a id="obs-jaeger" href={config.jaegerUiUrl} target="_blank" rel="noreferrer">
              Jaeger UI
            </a>{' '}
            に送られます（OTLP HTTP）。実行後に出る traceId のリンクを開くと、スパン木と DB / Redis の子スパンを確認できます。
          </p>
          <pre id="obs-logs" class="code log">
            -
          </pre>
        </Panel>
      </div>

      <Try
        items={[
          'ワークフローを実行して traceId を開き、HTTP → playground.workflow → postgres / redis の順につながっているか確認しよう。',
          '2回目以降は Redis のキャッシュヒットになる。ログの cacheHit と Jaeger のスパン時間はどう変わる？',
        ]}
      />
    </Layout>
  )
}
