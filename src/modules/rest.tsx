import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { randomUUID } from 'node:crypto'
import { Layout, Concept, Panel, Try, Field, ErrorNote } from '../views/layout.tsx'

export const meta = {
  id: 'rest',
  no: 2,
  title: 'REST APIとOpenAPI',
  summary: 'TODO API を OpenAPI 定義付きで用意し、400 / 404 / 409 の使い分けを観察する',
}

type Todo = { id: string; title: string; done: boolean; createdAt: string }

const todos = new Map<string, Todo>()

function seed() {
  todos.clear()
  for (const title of ['牛乳を買う', 'Hono の記事を読む', 'Playground を作る']) {
    const todo: Todo = { id: randomUUID(), title, done: false, createdAt: new Date().toISOString() }
    todos.set(todo.id, todo)
  }
}
seed()

const TodoSchema = z.object({
  id: z.string(),
  title: z.string(),
  done: z.boolean(),
  createdAt: z.string(),
})

const TodoInputSchema = z.object({
  title: z.string().min(1).max(100),
  done: z.boolean().optional(),
})

const TodoPatchSchema = z.object({
  title: z.string().min(1).max(100).optional(),
  done: z.boolean().optional(),
})

const ErrorSchema = z.object({ error: z.string(), message: z.string().optional() })

const api = new OpenAPIHono({
  // バリデーション失敗は 400 で返す。どの項目が悪いかを issues で見せる。
  defaultHook: (result, c) => {
    if (!result.success) {
      return c.json({ error: 'VALIDATION_ERROR', issues: result.error.issues }, 400)
    }
  },
})

const listRoute = createRoute({
  method: 'get',
  path: '/api/rest/todos',
  tags: ['todos'],
  responses: {
    200: {
      description: 'TODO の一覧',
      content: { 'application/json': { schema: z.object({ items: z.array(TodoSchema) }) } },
    },
  },
})

api.openapi(listRoute, (c) => {
  return c.json({ items: [...todos.values()] })
})

const getRoute = createRoute({
  method: 'get',
  path: '/api/rest/todos/{id}',
  tags: ['todos'],
  request: { params: z.object({ id: z.string() }) },
  responses: {
    200: { description: '1件の TODO', content: { 'application/json': { schema: TodoSchema } } },
    404: { description: '存在しない ID', content: { 'application/json': { schema: ErrorSchema } } },
  },
})

api.openapi(getRoute, (c) => {
  const todo = todos.get(c.req.valid('param').id)
  if (!todo) return c.json({ error: 'NOT_FOUND', message: 'todo not found' }, 404)
  return c.json(todo, 200)
})

const createRouteDef = createRoute({
  method: 'post',
  path: '/api/rest/todos',
  tags: ['todos'],
  request: {
    body: { content: { 'application/json': { schema: TodoInputSchema } }, required: true },
  },
  responses: {
    201: { description: '作成された TODO', content: { 'application/json': { schema: TodoSchema } } },
    400: { description: 'バリデーションエラー', content: { 'application/json': { schema: ErrorSchema } } },
    409: { description: '同じタイトルが既にある', content: { 'application/json': { schema: ErrorSchema } } },
  },
})

api.openapi(createRouteDef, (c) => {
  const { title, done } = c.req.valid('json')
  if ([...todos.values()].some((todo) => todo.title === title)) {
    return c.json({ error: 'CONFLICT', message: 'same title already exists' }, 409)
  }
  const todo: Todo = { id: randomUUID(), title, done: done ?? false, createdAt: new Date().toISOString() }
  todos.set(todo.id, todo)
  return c.json(todo, 201)
})

const patchRoute = createRoute({
  method: 'patch',
  path: '/api/rest/todos/{id}',
  tags: ['todos'],
  request: {
    params: z.object({ id: z.string() }),
    body: { content: { 'application/json': { schema: TodoPatchSchema } }, required: true },
  },
  responses: {
    200: { description: '更新後の TODO', content: { 'application/json': { schema: TodoSchema } } },
    404: { description: '存在しない ID', content: { 'application/json': { schema: ErrorSchema } } },
  },
})

api.openapi(patchRoute, (c) => {
  const todo = todos.get(c.req.valid('param').id)
  if (!todo) return c.json({ error: 'NOT_FOUND', message: 'todo not found' }, 404)
  const patch = c.req.valid('json')
  const updated = { ...todo, ...patch }
  todos.set(updated.id, updated)
  return c.json(updated, 200)
})

const deleteRoute = createRoute({
  method: 'delete',
  path: '/api/rest/todos/{id}',
  tags: ['todos'],
  request: { params: z.object({ id: z.string() }) },
  responses: {
    204: { description: '削除した' },
    404: { description: '存在しない ID', content: { 'application/json': { schema: ErrorSchema } } },
  },
})

api.openapi(deleteRoute, (c) => {
  if (!todos.delete(c.req.valid('param').id)) {
    return c.json({ error: 'NOT_FOUND', message: 'todo not found' }, 404)
  }
  return c.body(null, 204)
})

// 画面の「リセット」用。OpenAPI のドキュメントには出さない。
api.post('/api/rest/reset', (c) => {
  seed()
  return c.json({ ok: true })
})

api.doc('/api/rest/openapi.json', {
  openapi: '3.1.0',
  info: { title: 'Backend Playground TODO API', version: '0.1.0' },
})

export const routes = api

// Swagger UI は CDN ではなく node_modules の swagger-ui-dist から読む（ローカル専用）。
const swaggerHtml = `<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8" />
  <title>Swagger UI | Backend Playground</title>
  <link rel="stylesheet" href="/swagger-ui/swagger-ui.css" />
  <style>body { margin: 0 }</style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="/swagger-ui/swagger-ui-bundle.js"></script>
  <script>
    window.ui = SwaggerUIBundle({ url: '/api/rest/openapi.json', dom_id: '#swagger-ui', deepLinking: true })
  </script>
</body>
</html>`

routes.get('/m/rest/swagger', (c) => c.html(swaggerHtml))

export function Page() {
  return (
    <Layout title={meta.title} moduleId={meta.id}>
      <div class="page-head">
        <span class="badge">Module {meta.no}</span>
        <h1>{meta.title}</h1>
      </div>
      <Concept>
        REST は「URL でモノを指し、HTTP メソッドで操作し、ステータスコードで結果を伝える」設計です。OpenAPI はその約束を機械可読な
        スキーマにしたもので、Swagger UI から実際に叩けます。ここでは TODO API を使い、入力ミスは 400、存在しない ID は 404、
        重複は 409、という具合に「失敗の種類」をステータスコードで区別する様子を観察します。
      </Concept>

      <div class="grid two">
        <section class="panel">
          <h2>リクエストを送る</h2>
          <div class="controls">
            <Field label="タイトル">
              <input id="rest-title" value="新しいTODO" />
            </Field>
            <div class="row wrap">
              <button id="rest-list">一覧 (200)</button>
              <button id="rest-create" class="primary">
                作成 (201)
              </button>
              <button id="rest-duplicate">同じタイトルで再作成 (409)</button>
              <button id="rest-invalid">空タイトルで作成 (400)</button>
              <button id="rest-missing">存在しない ID (404)</button>
              <button id="rest-reset">リセット</button>
            </div>
            <pre id="rest-response" class="code">
              -
            </pre>
            <ErrorNote />
          </div>
        </section>

        <Panel id="rest-doc" title="OpenAPI ドキュメント">
          <p class="muted">
            <a href="/api/rest/openapi.json" target="_blank">
              /api/rest/openapi.json
            </a>{' '}
            を Swagger UI が読んでいます。下の UI からも実行できます。
          </p>
          <iframe class="swagger-frame" src="/m/rest/swagger" title="Swagger UI" />
        </Panel>
      </div>

      <Try
        items={[
          '同じタイトルを2回 POST すると、なぜ 400 ではなく 409 なのか？ Swagger UI のレスポンス定義と照らし合わせてみよう。',
          'title を 101 文字にすると、400 の issues には何が入る？',
        ]}
      />
    </Layout>
  )
}
