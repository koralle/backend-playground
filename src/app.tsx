import { Hono } from 'hono'
import { context, propagation, ROOT_CONTEXT, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api'
import { serveStatic } from '@hono/node-server/serve-static'
import { Layout } from './views/layout.tsx'
import { log } from './logger.ts'
import { tracer } from './tracing.ts'
import * as http from './modules/http.tsx'
import * as rest from './modules/rest.tsx'
import * as db from './modules/db.tsx'
import * as auth from './modules/auth.tsx'
import * as cache from './modules/cache.tsx'
import * as queue from './modules/queue.tsx'
import * as ratelimit from './modules/ratelimit.tsx'
import * as observability from './modules/observability.tsx'

const modules = [http, rest, db, auth, cache, queue, ratelimit, observability]

export const app = new Hono()

// API の SERVER スパンとアクセスログ。trace_id が入るので Jaeger と突き合わせられる。
// ESM + tsx では node:http の auto-instrumentation が効かないため、ここで手動計装する。
app.use('/api/*', async (c, next) => {
  const started = performance.now()
  const parent = propagation.extract(ROOT_CONTEXT, c.req.header())
  return tracer.startActiveSpan(
    `${c.req.method} ${c.req.path}`,
    { kind: SpanKind.SERVER, attributes: { 'http.request.method': c.req.method, 'url.path': c.req.path } },
    parent,
    async (span) => {
      try {
        await next()
        span.setAttribute('http.response.status_code', c.res.status)
      } catch (error) {
        span.recordException(error as Error)
        span.setStatus({ code: SpanStatusCode.ERROR })
        throw error
      } finally {
        span.end()
        const spanContext = trace.getSpan(context.active())?.spanContext() ?? span.spanContext()
        log('info', 'request', {
          method: c.req.method,
          path: c.req.path,
          status: c.res.status,
          durationMs: Math.round((performance.now() - started) * 10) / 10,
          trace_id: spanContext.traceId,
        })
      }
    },
  )
})

app.use('/swagger-ui/*', serveStatic({ root: './node_modules/swagger-ui-dist', rewriteRequestPath: (path) => path.replace(/^\/swagger-ui/, '') }))
app.use('/app.js', serveStatic({ path: './public/app.js' }))
app.use('/style.css', serveStatic({ path: './public/style.css' }))

// OpenAPIHono は Hono のサブクラスだが、Hono 5 の Env 型がわずかに違うためここで寄せる。
for (const module of modules) app.route('/', module.routes as Hono)

app.get('/health', (c) => c.json({ ok: true }))

app.get('/', (c) => {
  return c.html(
    <Layout title="バックエンドを動かしながら学ぶ" moduleId="index">
      <div class="page-head">
        <h1>Backend Playground</h1>
      </div>
      <p class="concept">
        バックエンドの基礎概念を、ボタンを押して画面で観察する学習用 Playground です。各モジュールは独立したページで、
        「概念 → 操作 → 可視化 → 試してみよう」の順に進みます。Postgres / Redis / Jaeger は docker compose で起動します。
      </p>
      <div class="module-grid">
        {modules.map((module) => (
          <a class="module-card" href={`/m/${module.meta.id}`}>
            <span class="badge">Module {module.meta.no}</span>
            <strong>{module.meta.title}</strong>
            <span class="muted">{module.meta.summary}</span>
          </a>
        ))}
      </div>
      <section class="try">
        <h2>起動と前提</h2>
        <ul>
          <li>
            <code>docker compose up -d</code> で Postgres / Redis / Jaeger を起動
          </li>
          <li>
            <code>pnpm dev</code> でこのサーバーを起動（<code>http://localhost:3010</code>）
          </li>
          <li>
            Jaeger UI: <a href="http://localhost:16686">http://localhost:16686</a>
          </li>
        </ul>
      </section>
      <p class="muted">詳しい手順と、実装を見送った点はリポジトリの README を参照してください。</p>
    </Layout>,
  )
})

app.get('/m/:id', (c) => {
  const module = modules.find((candidate) => candidate.meta.id === c.req.param('id'))
  if (!module) return c.text('module not found', 404)
  const Page = module.Page
  return c.html(<Page />)
})

app.notFound((c) => {
  if (c.req.path.startsWith('/api/')) return c.json({ error: 'NOT_FOUND', path: c.req.path }, 404)
  return c.text('not found', 404)
})

app.onError((error, c) => {
  log('error', 'unhandled error', { error: error.message, path: c.req.path })
  return c.json({ error: 'INTERNAL_ERROR', message: error.message }, 500)
})
