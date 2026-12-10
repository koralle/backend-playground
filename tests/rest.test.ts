import { describe, expect, it } from 'vitest'
import { app } from '../src/app.tsx'

const post = (body: unknown) =>
  app.request('/api/rest/todos', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

describe('module 2: REST + OpenAPI', () => {
  it('lists todos and serves the OpenAPI document', async () => {
    const list = await app.request('/api/rest/todos')
    expect(list.status).toBe(200)
    expect(((await list.json()) as { items: unknown[] }).items.length).toBeGreaterThan(0)

    const doc = await app.request('/api/rest/openapi.json')
    expect(doc.status).toBe(200)
    const schema = (await doc.json()) as { openapi: string; paths: Record<string, unknown> }
    expect(schema.openapi).toBe('3.1.0')
    expect(Object.keys(schema.paths)).toContain('/api/rest/todos')
  })

  it('creates a todo with 201 and rejects the same title with 409', async () => {
    const created = await post({ title: 'test-conflict-todo' })
    expect(created.status).toBe(201)
    expect(((await created.json()) as { title: string }).title).toBe('test-conflict-todo')

    const conflict = await post({ title: 'test-conflict-todo' })
    expect(conflict.status).toBe(409)
    expect(((await conflict.json()) as { error: string }).error).toBe('CONFLICT')
  })

  it('returns 400 with validation issues for an empty title', async () => {
    const response = await post({ title: '' })
    expect(response.status).toBe(400)
    const body = (await response.json()) as { error: string; issues: unknown[] }
    expect(body.error).toBe('VALIDATION_ERROR')
    expect(body.issues.length).toBeGreaterThan(0)
  })

  it('returns 404 for an unknown id', async () => {
    const response = await app.request('/api/rest/todos/does-not-exist')
    expect(response.status).toBe(404)
    expect(((await response.json()) as { error: string }).error).toBe('NOT_FOUND')
  })
})
