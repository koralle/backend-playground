import { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import { Layout, Concept, Try, Field, ErrorNote } from '../views/layout.tsx'
import { redis, round } from '../services.ts'
import { log } from '../logger.ts'

export const meta = {
  id: 'cache',
  no: 5,
  title: 'キャッシュ',
  summary: 'わざと遅い API に Redis キャッシュを挟み、ヒット/ミスとレイテンシ、TTL、無効化を観察する',
}

export const routes = new Hono()

const CACHE_PREFIX = 'cache:'
const SIMULATED_DELAY_MS = 500

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

type CachedValue = { computedAt: string; nonce: string; key: string }

function parseJson(value: string | null): CachedValue | null {
  if (!value) return null
  try {
    return JSON.parse(value) as CachedValue
  } catch {
    return null
  }
}

// 遅い処理（DB や外部APIの代わりに 500ms 待つ）に Redis キャッシュを被せる。
routes.get('/api/cache/slow', async (c) => {
  const key = (c.req.query('key') ?? 'demo').replace(/[^a-zA-Z0-9_-]/g, '') || 'demo'
  const ttl = Math.min(Math.max(Number(c.req.query('ttl') ?? 10) || 10, 1), 300)
  const cacheKey = `${CACHE_PREFIX}${key}`
  const started = performance.now()

  const cached = await redis.get(cacheKey)
  if (cached) {
    const latencyMs = round(performance.now() - started)
    log('info', 'cache hit', { key: cacheKey, latencyMs })
    return c.json({
      hit: true,
      key: cacheKey,
      value: parseJson(cached),
      ttl: await redis.ttl(cacheKey),
      latencyMs,
      note: 'Redis から返したので 500ms の処理は実行していない',
    })
  }

  await sleep(SIMULATED_DELAY_MS)
  const value = { computedAt: new Date().toISOString(), nonce: randomUUID().slice(0, 8), key }
  await redis.set(cacheKey, JSON.stringify(value), 'EX', ttl)
  const latencyMs = round(performance.now() - started)
  log('info', 'cache miss', { key: cacheKey, latencyMs })

  return c.json({
    hit: false,
    key: cacheKey,
    value,
    ttl,
    latencyMs,
    note: `${SIMULATED_DELAY_MS}ms の処理を実行して Redis に保存した`,
  })
})

routes.post('/api/cache/invalidate', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { key?: string }
  const key = (body.key ?? 'demo').replace(/[^a-zA-Z0-9_-]/g, '') || 'demo'
  const deleted = await redis.del(`${CACHE_PREFIX}${key}`)
  return c.json({ ok: true, key: `${CACHE_PREFIX}${key}`, deleted })
})

routes.get('/api/cache/keys', async (c) => {
  const keys: { key: string; ttl: number; value: unknown }[] = []
  let cursor = '0'
  do {
    const [next, found] = await redis.scan(cursor, 'MATCH', `${CACHE_PREFIX}*`, 'COUNT', 100)
    cursor = next
    for (const key of found) {
      keys.push({ key, ttl: await redis.ttl(key), value: parseJson(await redis.get(key)) })
    }
  } while (cursor !== '0')
  return c.json({ keys })
})

export function Page() {
  return (
    <Layout title={meta.title} moduleId={meta.id}>
      <div class="page-head">
        <span class="badge">Module {meta.no}</span>
        <h1>{meta.title}</h1>
      </div>
      <Concept>
        キャッシュは「遅い計算の結果を、速く取り出せる場所に、一定時間だけ置く」仕組みです。鍵（key）と有効期限（TTL）が設計の中心で、
        同じ鍵へのアクセスは Redis から返るため 500ms の処理が丸ごと省かれます。一方で元データが変わったのにキャッシュが残る
        「古い値」問題があるため、TTL と無効化の両方を観察します。
      </Concept>

      <div class="grid two">
        <section class="panel">
          <h2>操作</h2>
          <div class="controls">
            <Field label="キャッシュキー">
              <input id="cache-key" value="demo" />
            </Field>
            <Field label="TTL（秒）">
              <input id="cache-ttl" type="number" min="1" max="300" value="10" />
            </Field>
            <div class="row wrap">
              <button id="cache-call" class="primary">
                遅い API を呼ぶ
              </button>
              <button id="cache-call-5">5回連続で呼ぶ</button>
              <button id="cache-invalidate">キャッシュを消す</button>
              <button id="cache-inspect">Redis のキー一覧</button>
            </div>
            <h3>レイテンシの履歴（ミス=赤 / ヒット=緑）</h3>
            <div id="cache-chart" class="bars">
              <p class="muted">まだ実行していません。</p>
            </div>
            <h3>直近の結果</h3>
            <pre id="cache-result" class="code">
              -
            </pre>
            <ErrorNote />
          </div>
        </section>

        <section class="panel">
          <h2>Redis の中身</h2>
          <pre id="cache-redis" class="code">
            -
          </pre>
          <p class="muted">TTL は Redis の残り秒数。0 になるとキーが消え、次のアクセスはミスになります。</p>
        </section>
      </div>

      <Try
        items={[
          '同じキーで2回呼ぶと、1回目と2回目の latencyMs はどう変わる？ なぜ 500ms が消える？',
          'TTL を 2 秒にして、3 秒待ってから呼ぶと何が起きる？ キャッシュを消した直後は？',
        ]}
      />
    </Layout>
  )
}
