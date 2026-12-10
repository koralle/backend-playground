import { describe, expect, it } from 'vitest'
import { app } from '../src/app.tsx'

const modules = ['http', 'rest', 'db', 'auth', 'cache', 'queue', 'ratelimit', 'observability']

describe('pages', () => {
  it('renders the index with all modules', async () => {
    const response = await app.request('/')
    expect(response.status).toBe(200)
    const html = await response.text()
    for (const id of modules) expect(html).toContain(`/m/${id}`)
  })

  for (const id of modules) {
    it(`renders /m/${id}`, async () => {
      const response = await app.request(`/m/${id}`)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toContain('text/html')
      const html = await response.text()
      expect(html).toContain('<title>')
      expect(html).toContain('/app.js')
      expect(html).toContain('試してみよう')
    })
  }

  it('serves a local Swagger UI page', async () => {
    const page = await app.request('/m/rest/swagger')
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('/swagger-ui/swagger-ui-bundle.js')

    const bundle = await app.request('/swagger-ui/swagger-ui-bundle.js')
    expect(bundle.status).toBe(200)
    expect(bundle.headers.get('content-type')).toContain('javascript')
  })

  it('returns JSON 404 for unknown API paths', async () => {
    const response = await app.request('/api/nope')
    expect(response.status).toBe(404)
    expect(((await response.json()) as { error: string }).error).toBe('NOT_FOUND')
  })
})
