import { Hono } from 'hono'
import { Layout, Concept, Panel, Try, Field, ErrorNote } from '../views/layout.tsx'
import { config } from '../config.ts'

export const meta = {
  id: 'http',
  no: 1,
  title: 'HTTPの中身',
  summary: 'リクエスト/レスポンスの生の形、キャッシュヘッダー、CORS のプリフライトを観察する',
}

export const routes = new Hono()

// 受け取ったリクエストをそのまま返す。画面はここから「サーバーが見た生のHTTP」を描く。
routes.all('/api/http/echo', async (c) => {
  const body = await c.req.text()
  const headers = Object.fromEntries(c.req.raw.headers.entries())
  const path = c.req.path
  const queryStart = c.req.url.indexOf('?')
  const search = queryStart === -1 ? '' : c.req.url.slice(queryStart)
  const requestLine = `${c.req.method} ${path}${search} HTTP/1.1`
  const rawRequest = [requestLine, ...Object.entries(headers).map(([key, value]) => `${key}: ${value}`), '', body]
    .join('\n')
    .trimEnd()

  return c.json({
    rawRequest,
    request: { method: c.req.method, path, query: Object.fromEntries(new URLSearchParams(search)), headers, body },
    note: 'HTTP/1.1 の行は Node.js アダプタ越しのため再構成したもの。ヘッダーとボディは実際に届いた値。',
  })
})

const ETAG = '"v1"'

// If-None-Match が一致したら 304 を返す。ETag と再検証の流れを観察するためのエンドポイント。
routes.get('/api/http/cacheable', (c) => {
  c.header('cache-control', 'public, max-age=60')
  c.header('etag', ETAG)
  c.header('x-playground', 'cacheable')
  if (c.req.header('if-none-match') === ETAG) {
    return c.body(null, 304)
  }
  return c.json({ value: 'this payload is cacheable', generatedAt: new Date().toISOString() })
})

function corsHeaders(origin: string | undefined): Record<string, string> {
  if (!origin || !config.corsAllowedOrigins.includes(origin)) return {}
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type, x-demo',
    'access-control-max-age': '60',
    vary: 'Origin',
  }
}

// ブラウザの代わりにプリフライトを送って、許可/拒否を画面で確かめるためのエンドポイント。
routes.options('/api/http/cors', (c) => {
  for (const [key, value] of Object.entries(corsHeaders(c.req.header('origin')))) c.header(key, value)
  return c.body(null, 204)
})

routes.get('/api/http/cors', (c) => {
  const origin = c.req.header('origin')
  for (const [key, value] of Object.entries(corsHeaders(origin))) c.header(key, value)
  return c.json({ ok: true, receivedOrigin: origin ?? null })
})

export function Page() {
  return (
    <Layout title={meta.title} moduleId={meta.id}>
      <div class="page-head">
        <span class="badge">Module {meta.no}</span>
        <h1>{meta.title}</h1>
      </div>
      <Concept>
        HTTP は「1行のリクエストライン + ヘッダー + 空行 + ボディ」という単純なテキストの決まりごとで出来ています。同じ形をしているからこそ、
        キャッシュヘッダーや CORS のような「ヘッダーだけの追加ルール」で振る舞いを変えられます。ここでは任意のメソッド・ヘッダー・ボディを送り、
        サーバーが受け取った生の形と、ブラウザが受け取ったレスポンスを並べて観察します。
      </Concept>

      <div class="grid two">
        <section class="panel">
          <h2>リクエストを組み立てる</h2>
          <div class="controls">
            <Field label="メソッド">
              <select id="http-method">
                <option>GET</option>
                <option>POST</option>
                <option>PUT</option>
                <option>PATCH</option>
                <option>DELETE</option>
                <option>HEAD</option>
              </select>
            </Field>
            <Field label="送信先">
              <select id="http-target">
                <option value="/api/http/echo">/api/http/echo</option>
                <option value="/api/http/cacheable">/api/http/cacheable (ETag)</option>
                <option value="/api/http/cors">/api/http/cors (CORS)</option>
              </select>
            </Field>
            <Field label="ヘッダー (1行に Name: Value)">
              <textarea id="http-headers" rows={5}>
                {'content-type: application/json\nx-demo: hello'}
              </textarea>
            </Field>
            <Field label="ボディ">
              <textarea id="http-body" rows={4}>{'{"message":"hello from browser"}'}</textarea>
            </Field>
            <div class="row">
              <button id="http-send" class="primary">
                送信
              </button>
              <button id="http-cache-demo">ETag で再検証 (304)</button>
              <button id="http-cors-preflight">プリフライトを送る</button>
            </div>
            <Field label="CORS の Origin">
              <select id="http-origin">
                <option value="http://localhost:3010">http://localhost:3010 (許可)</option>
                <option value="http://localhost:5173">http://localhost:5173 (許可)</option>
                <option value="http://evil.example">http://evil.example (拒否)</option>
              </select>
            </Field>
          </div>
        </section>

        <section class="panel fill">
          <h2>生のリクエスト / レスポンス</h2>
          <div class="split">
            <div>
              <h3>リクエスト（サーバーが見たもの）</h3>
              <pre id="http-raw-request" class="code">
                -
              </pre>
            </div>
            <div>
              <h3>レスポンス（ブラウザが見たもの）</h3>
              <pre id="http-raw-response" class="code">
                -
              </pre>
            </div>
          </div>
          <ErrorNote />
        </section>
      </div>

      <div class="grid two">
        <Panel id="http-cache-result" title="キャッシュの観察">
          <p class="muted">「ETag で再検証」を押すと、1回目は 200、2回目は If-None-Match 付きで 304 になります。</p>
        </Panel>
        <Panel id="http-cors-result" title="CORS の観察">
          <p class="muted">Access-Control-Allow-Origin が返るかどうかで、ブラウザがレスポンスを読めるかが決まります。</p>
        </Panel>
      </div>

      <Try
        items={[
          '同じ GET に x-demo ヘッダーを足す/消すと、サーバーが見たヘッダーはどう変わる？',
          'If-None-Match をわざと違う値にして送ると、304 と 200 のどちらになる？ CORS の Origin を evil.example にすると、レスポンスに何が足りなくなる？',
        ]}
      />
    </Layout>
  )
}
