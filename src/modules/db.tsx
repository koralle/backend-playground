import { Hono } from 'hono'
import { Client } from 'pg'
import { Layout, Concept, Panel, Try, Field, ErrorNote } from '../views/layout.tsx'
import { config } from '../config.ts'
import { pool, query, round } from '../services.ts'
import { log } from '../logger.ts'

export const meta = {
  id: 'db',
  no: 3,
  title: 'データベース',
  summary: 'インデックスと EXPLAIN ANALYZE、トランザクション分離レベル、N+1 を Postgres で観察する',
}

export const routes = new Hono()

let lock: Promise<unknown> = Promise.resolve()

// インデックスの作成/削除が同時に走らないように直列化する（学習用の割り切り）。
function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = lock.then(fn, fn)
  lock = run.catch(() => undefined)
  return run
}

async function indexEnabled(): Promise<boolean> {
  const result = await pool.query("SELECT 1 FROM pg_indexes WHERE tablename = 'items' AND indexname = 'items_category_idx'")
  return result.rowCount === 1
}

async function setIndex(enabled: boolean): Promise<void> {
  await pool.query(enabled ? 'CREATE INDEX IF NOT EXISTS items_category_idx ON items (category)' : 'DROP INDEX IF EXISTS items_category_idx')
}

routes.get('/api/db/status', async (c) => {
  const [enabled, count] = await Promise.all([indexEnabled(), pool.query('SELECT count(*)::int AS n FROM items')])
  return c.json({
    indexEnabled: enabled,
    items: count.rows[0].n,
    sessions: sessionSummary(),
  })
})

// 同じクエリを、インデックスあり/なしで EXPLAIN ANALYZE する。
routes.post('/api/db/explain', async (c) => {
  const body = await c.req.json<{ withIndex?: boolean; category?: string }>().catch(() => ({}) as { withIndex?: boolean; category?: string })
  const category = body.category?.trim() || 'cat-0001'
  const withIndex = body.withIndex === true

  const result = await withLock(async () => {
    await setIndex(withIndex)
    const explained = await pool.query(
      'EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) SELECT id, name, price FROM items WHERE category = $1 ORDER BY id LIMIT 20',
      [category],
    )
    const plan = explained.rows.map((row) => row['QUERY PLAN'] as string).join('\n')
    const started = performance.now()
    const rows = await pool.query('SELECT id, name, price FROM items WHERE category = $1 ORDER BY id LIMIT 20', [category])
    return {
      plan,
      executionMs: Number(/Execution Time: ([\d.]+) ms/.exec(plan)?.[1] ?? 0),
      totalMs: round(performance.now() - started),
      indexEnabled: await indexEnabled(),
      rows: rows.rows,
      category,
    }
  })

  log('info', 'db explain', { withIndex, category, plan: result.plan.split('\n')[0] })
  return c.json(result)
})

type SqlStatement = { sql: string; params: unknown[] }

// N+1 は「1回の一覧取得 + N回の関連取得」。JOIN 版は 1 回で済む。
routes.get('/api/db/n-plus-one', async (c) => {
  const mode = c.req.query('mode') === 'join' ? 'join' : 'n+1'
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 20) || 20, 1), 50)
  const statements: SqlStatement[] = []
  const started = performance.now()

  if (mode === 'n+1') {
    const authorsSql = 'SELECT id, name FROM authors ORDER BY id LIMIT $1'
    const authors = await query<{ id: number; name: string }>(authorsSql, [limit])
    statements.push({ sql: authorsSql, params: [limit] })

    for (const author of authors.rows) {
      const booksSql = 'SELECT id, title, year FROM books WHERE author_id = $1 ORDER BY id LIMIT 5'
      await query(booksSql, [author.id])
      statements.push({ sql: booksSql, params: [author.id] })
    }

    return c.json({
      mode,
      statementCount: statements.length,
      statements,
      totalMs: round(performance.now() - started),
      note: `著者 ${limit} 人を取るのに ${statements.length} 本の SQL を発行した`,
    })
  }

  const joinSql = `SELECT a.id AS author_id, a.name AS author_name, b.id AS book_id, b.title, b.year
    FROM (SELECT id, name FROM authors ORDER BY id LIMIT $1) a
    JOIN LATERAL (SELECT id, title, year FROM books WHERE author_id = a.id ORDER BY id LIMIT 5) b ON true
    ORDER BY a.id, b.id`
  const joined = await query(joinSql, [limit])
  statements.push({ sql: joinSql, params: [limit] })

  return c.json({
    mode,
    statementCount: statements.length,
    statements,
    totalMs: round(performance.now() - started),
    rows: joined.rows.slice(0, 30),
    note: `著者 ${limit} 人と本を 1 本の SQL で取得した`,
  })
})

type SessionState = {
  name: string
  client: Client
  level: string
  inTx: boolean
  last: unknown
}

const sessions = new Map<string, SessionState>()
const LEVELS = ['READ UNCOMMITTED', 'READ COMMITTED', 'REPEATABLE READ', 'SERIALIZABLE'] as const
// 分離レベルは識別子なのでプレースホルダにできない。allowlist した静的な SQL だけを実行する。
const BEGIN_SQL: Record<(typeof LEVELS)[number], string> = {
  'READ UNCOMMITTED': 'BEGIN TRANSACTION ISOLATION LEVEL READ UNCOMMITTED',
  'READ COMMITTED': 'BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED',
  'REPEATABLE READ': 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ',
  SERIALIZABLE: 'BEGIN TRANSACTION ISOLATION LEVEL SERIALIZABLE',
}

function sessionSummary() {
  return [...sessions.values()].map((session) => ({
    name: session.name,
    level: session.level,
    inTx: session.inTx,
    last: session.last,
  }))
}

async function closeSession(name: string) {
  const session = sessions.get(name)
  if (!session) return
  sessions.delete(name)
  try {
    if (session.inTx) await session.client.query('ROLLBACK')
  } catch {
    // 接続が既に切れている場合はそのまま閉じる
  }
  await session.client.end().catch(() => undefined)
}

// 分離レベルは「トランザクションごとに固定」なので、2本の接続を用意して交互に操作する。
routes.post('/api/db/sessions/:name/begin', async (c) => {
  const name = c.req.param('name')
  if (name !== 'A' && name !== 'B') return c.json({ error: 'BAD_SESSION', message: 'A or B only' }, 400)
  const body = await c.req.json<{ level?: string }>().catch(() => ({}) as { level?: string })
  const level = (LEVELS.includes(body.level as (typeof LEVELS)[number]) ? body.level! : 'READ COMMITTED') as (typeof LEVELS)[number]

  await closeSession(name)
  const client = new Client({ connectionString: config.databaseUrl })
  await client.connect()
  await client.query(BEGIN_SQL[level])
  sessions.set(name, { name, client, level, inTx: true, last: null })
  return c.json({ session: name, level, inTx: true, sessions: sessionSummary() })
})

const ACTIONS = {
  count: 'SELECT count(*)::int AS n FROM demo_events',
  recent: 'SELECT id, note FROM demo_events ORDER BY id DESC LIMIT 5',
  balance: 'SELECT id, balance FROM demo_accounts ORDER BY id',
  insert: 'INSERT INTO demo_events (note) VALUES ($1) RETURNING id, note',
  update: 'UPDATE demo_accounts SET balance = balance + 100 WHERE id = 1 RETURNING id, balance',
} as const

routes.post('/api/db/sessions/:name/action', async (c) => {
  const name = c.req.param('name')
  const session = sessions.get(name)
  if (!session) return c.json({ error: 'NO_SESSION', message: '先に BEGIN してください' }, 409)

  const body = await c.req.json<{ action?: string }>().catch(() => ({}) as { action?: string })
  const action = body.action ?? ''

  if (action === 'commit' || action === 'rollback') {
    await session.client.query(action.toUpperCase())
    session.inTx = false
    session.last = { action, command: action.toUpperCase() }
    return c.json({ session: name, action, command: action.toUpperCase(), inTx: false, sessions: sessionSummary() })
  }

  if (!(action in ACTIONS)) {
    return c.json({ error: 'BAD_ACTION', message: `action must be one of ${Object.keys(ACTIONS).join(', ')}` }, 400)
  }
  if (!session.inTx) return c.json({ error: 'NO_TRANSACTION', message: 'BEGIN からやり直してください' }, 409)

  const params = action === 'insert' ? [`event-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`] : []
  const started = performance.now()
  const result = await session.client.query(ACTIONS[action as keyof typeof ACTIONS], params)
  session.last = { action, rows: result.rows, command: result.command }

  return c.json({
    session: name,
    action,
    level: session.level,
    inTx: session.inTx,
    ms: round(performance.now() - started),
    rows: result.rows,
    command: result.command,
    sessions: sessionSummary(),
  })
})

export async function closeDbSessions(): Promise<void> {
  await Promise.all([closeSession('A'), closeSession('B')])
}

routes.post('/api/db/reset', async (c) => {
  await closeDbSessions()
  await pool.query('TRUNCATE demo_events RESTART IDENTITY')
  await pool.query('UPDATE demo_accounts SET balance = 1000')
  return c.json({ ok: true, sessions: sessionSummary() })
})

routes.get('/api/db/sessions', (c) => c.json({ sessions: sessionSummary() }))

export function Page() {
  return (
    <Layout title={meta.title} moduleId={meta.id}>
      <div class="page-head">
        <span class="badge">Module {meta.no}</span>
        <h1>{meta.title}</h1>
      </div>
      <Concept>
        Postgres は SQL をそのまま実行せず、まず実行計画（どの索引を使い、どの順で読むか）を立てます。インデックスはこの計画を変え、
        同じ SELECT でも読む行数と時間が大きく変わります。さらに MVCC により、トランザクションの分離レベルごとに「他の人の変更が
        いつ見えるか」が変わります。ここでは EXPLAIN ANALYZE、2セッションの交互操作、N+1 の SQL 本数を実際に測ります。
      </Concept>

      <div class="grid two">
        <section class="panel">
          <h2>インデックスと実行計画</h2>
          <div class="controls">
            <Field label="category（10,000種類・各10行）">
              <input id="db-category" value="cat-0001" />
            </Field>
            <div class="row wrap">
              <button id="db-explain-off" class="primary">
                インデックス無しで EXPLAIN ANALYZE
              </button>
              <button id="db-explain-on">インデックス有りで EXPLAIN ANALYZE</button>
            </div>
            <p id="db-index-state" class="muted">
              -
            </p>
            <div id="db-explain-result" class="result">
              <p class="muted">実行結果がここに並びます。</p>
            </div>
            <ErrorNote />
          </div>
        </section>

        <Panel id="db-nplusone" title="N+1 問題と JOIN">
          <div class="row wrap">
            <button id="db-nplusone-run" class="primary">
              N+1 で取得
            </button>
            <button id="db-join-run">JOIN で取得</button>
          </div>
          <p id="db-nplusone-summary" class="muted">
            発行された SQL の本数と時間を比較します。
          </p>
          <pre id="db-nplusone-sql" class="code">
            -
          </pre>
        </Panel>
      </div>

      <section class="panel">
        <h2>トランザクション分離レベル（2セッション）</h2>
        <div class="row wrap">
          <button id="db-iso-reset">セッションとデータをリセット</button>
          <button id="db-iso-rc" class="primary">
            非再現リードを RC で再現
          </button>
          <button id="db-iso-rr">同じ操作を RR で再現</button>
          <button id="db-iso-dirty">ダーティリードを試す</button>
        </div>
        <div class="grid two">
          <div class="session" id="db-session-a">
            <h3>セッション A</h3>
            <div class="row wrap">
              <Field label="分離レベル">
                <select id="db-level-a">
                  <option>READ UNCOMMITTED</option>
                  <option selected>READ COMMITTED</option>
                  <option>REPEATABLE READ</option>
                  <option>SERIALIZABLE</option>
                </select>
              </Field>
              <button id="db-begin-a">BEGIN</button>
              <button id="db-commit-a">COMMIT</button>
              <button id="db-rollback-a">ROLLBACK</button>
            </div>
            <div class="row wrap">
              <button data-db-action="A" data-action="count">
                イベント件数
              </button>
              <button data-db-action="A" data-action="recent">
                イベント一覧
              </button>
              <button data-db-action="A" data-action="balance">
                残高
              </button>
              <button data-db-action="A" data-action="insert">
                イベント追加
              </button>
              <button data-db-action="A" data-action="update">
                残高 +100
              </button>
            </div>
            <pre id="db-log-a" class="code log">
              -
            </pre>
          </div>
          <div class="session" id="db-session-b">
            <h3>セッション B</h3>
            <div class="row wrap">
              <Field label="分離レベル">
                <select id="db-level-b">
                  <option>READ UNCOMMITTED</option>
                  <option selected>READ COMMITTED</option>
                  <option>REPEATABLE READ</option>
                  <option>SERIALIZABLE</option>
                </select>
              </Field>
              <button id="db-begin-b">BEGIN</button>
              <button id="db-commit-b">COMMIT</button>
              <button id="db-rollback-b">ROLLBACK</button>
            </div>
            <div class="row wrap">
              <button data-db-action="B" data-action="count">
                イベント件数
              </button>
              <button data-db-action="B" data-action="recent">
                イベント一覧
              </button>
              <button data-db-action="B" data-action="balance">
                残高
              </button>
              <button data-db-action="B" data-action="insert">
                イベント追加
              </button>
              <button data-db-action="B" data-action="update">
                残高 +100
              </button>
            </div>
            <pre id="db-log-b" class="code log">
              -
            </pre>
          </div>
        </div>
        <p class="muted">
          Postgres は READ UNCOMMITTED を READ COMMITTED として扱うため、ダーティリードは起きません。RC では同じトランザクション内でも
          コミット済みの変更が見え、RR ではスナップショットが固定されます。
        </p>
      </section>

      <Try
        items={[
          'インデックス有り/無しで、実行計画の先頭が Seq Scan と Index Scan のどちらになる？ Execution Time の差は何倍？',
          '「非再現リードを RC で再現」と RR で、A の2回目の件数はどう違う？ ダーティリードが起きないのはなぜ？',
          'N+1 の SQL 本数は何本？ JOIN 版は何本？ 本数を減らすと必ず速くなる？',
        ]}
      />
    </Layout>
  )
}
