// 各モジュールの画面操作。フレームワークを使わず、ページごとに必要な部分だけ動かす。
const $ = (selector, root = document) => root.querySelector(selector)
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)]

const state = {
  http: { etag: null },
  auth: { accessToken: null, refreshToken: null, expiresIn: 0 },
  cache: [],
}

function show(element, value) {
  if (!element) return
  element.textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

function showError(message) {
  const element = $('#error')
  if (!element) return
  element.hidden = !message
  element.textContent = message ?? ''
}

function json(body) {
  return { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}

async function api(path, options = {}) {
  const started = performance.now()
  const response = await fetch(path, options)
  const text = await response.text()
  const type = response.headers.get('content-type') ?? ''
  let body = text
  if (type.includes('json') && text) {
    try {
      body = JSON.parse(text)
    } catch {
      body = text
    }
  }
  return {
    status: response.status,
    ok: response.ok,
    headers: [...response.headers.entries()],
    body,
    text,
    ms: Math.round((performance.now() - started) * 10) / 10,
  }
}

function asRawResponse(result) {
  const statusLine = `HTTP/1.1 ${result.status}`
  const headers = result.headers.map(([name, value]) => `${name}: ${value}`).join('\n')
  return `${statusLine}\n${headers}\n\n${result.text}`
}

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function decodeJwtPayload(token) {
  try {
    const part = token.split('.')[1] ?? ''
    return JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')))
  } catch {
    return null
  }
}

function run(handler) {
  return async (event) => {
    event?.preventDefault?.()
    showError('')
    try {
      await handler(event)
    } catch (error) {
      showError(error instanceof Error ? error.message : String(error))
      console.error(error)
    }
  }
}

// --- Module 1: HTTP ---------------------------------------------------------

function parseHeaderLines(text) {
  const headers = {}
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const index = trimmed.indexOf(':')
    if (index === -1) continue
    headers[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim()
  }
  return headers
}

function initHttp() {
  $('#http-send')?.addEventListener(
    'click',
    run(async () => {
      const method = $('#http-method').value
      const target = $('#http-target').value
      const headers = parseHeaderLines($('#http-headers').value)
      const body = $('#http-body').value
      const result = await api(target, {
        method,
        headers,
        ...(method === 'GET' || method === 'HEAD' ? {} : { body }),
      })
      const rawRequest =
        target === '/api/http/echo' && result.body?.rawRequest
          ? result.body.rawRequest
          : `${method} ${target} HTTP/1.1\n${Object.entries(headers)
              .map(([key, value]) => `${key}: ${value}`)
              .join('\n')}\n\n${body}`
      show($('#http-raw-request'), rawRequest)
      show($('#http-raw-response'), asRawResponse(result))
    }),
  )

  $('#http-cache-demo')?.addEventListener(
    'click',
    run(async () => {
      const first = await api('/api/http/cacheable')
      const etag = first.headers.find(([name]) => name === 'etag')?.[1] ?? ''
      const second = await api('/api/http/cacheable', { headers: { 'if-none-match': etag } })
      show($('#http-raw-request'), `GET /api/http/cacheable HTTP/1.1\nif-none-match: ${etag}`)
      show($('#http-raw-response'), asRawResponse(second))
      show($('#http-cache-result'), {
        '1回目': { status: first.status, etag, body: first.body },
        '2回目 (If-None-Match)': { status: second.status, headers: second.headers, body: second.text || '(ボディなし)' },
        point: first.status === 200 && second.status === 304 ? 'ETag が一致したので、サーバーは本文を返さず 304 にした' : '想定外の組み合わせ',
      })
    }),
  )

  $('#http-cors-preflight')?.addEventListener(
    'click',
    run(async () => {
      const origin = $('#http-origin').value
      const preflight = await api('/api/http/cors', {
        method: 'OPTIONS',
        headers: { origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'content-type' },
      })
      const actual = await api('/api/http/cors', { headers: { origin } })
      const allow = preflight.headers.find(([name]) => name === 'access-control-allow-origin')?.[1] ?? null
      const allowActual = actual.headers.find(([name]) => name === 'access-control-allow-origin')?.[1] ?? null
      show($('#http-cors-result'), {
        origin,
        preflight: { status: preflight.status, headers: preflight.headers },
        actual: { status: actual.status, headers: actual.headers },
        allowed: Boolean(allow && allowActual),
        point: allow ? `Access-Control-Allow-Origin: ${allow} なので、この Origin は読める` : 'Access-Control-Allow-Origin が無いので、ブラウザはレスポンスを読めない',
      })
    }),
  )
}

// --- Module 2: REST --------------------------------------------------------

function initRest() {
  const render = (result) => {
    show($('#rest-response'), {
      status: result.status,
      headers: Object.fromEntries(result.headers),
      body: result.body,
    })
  }

  $('#rest-list')?.addEventListener(
    'click',
    run(async () => render(await api('/api/rest/todos'))),
  )

  $('#rest-create')?.addEventListener(
    'click',
    run(async () => {
      const title = $('#rest-title').value
      render(await api('/api/rest/todos', { method: 'POST', ...json({ title }) }))
    }),
  )

  $('#rest-duplicate')?.addEventListener(
    'click',
    run(async () => {
      // 既存タイトルと衝突しないよう、この確認用に一意なタイトルを使う
      const title = `${$('#rest-title').value}-${Date.now()}`
      $('#rest-title').value = title
      // 2回送って、2回目が 409 になることを見せる
      const first = await api('/api/rest/todos', { method: 'POST', ...json({ title }) })
      const second = await api('/api/rest/todos', { method: 'POST', ...json({ title }) })
      show($('#rest-response'), {
        '1回目': { status: first.status, body: first.body },
        '2回目': { status: second.status, body: second.body },
      })
    }),
  )

  $('#rest-invalid')?.addEventListener(
    'click',
    run(async () => render(await api('/api/rest/todos', { method: 'POST', ...json({ title: '' }) }))),
  )

  $('#rest-missing')?.addEventListener(
    'click',
    run(async () => render(await api('/api/rest/todos/does-not-exist'))),
  )

  $('#rest-reset')?.addEventListener(
    'click',
    run(async () => {
      render(await api('/api/rest/reset', { method: 'POST' }))
    }),
  )
}

// --- Module 3: DB ----------------------------------------------------------

function initDb() {
  const refreshStatus = async () => {
    const result = await api('/api/db/status')
    show(
      $('#db-index-state'),
      `items: ${result.body.items} 行 / category インデックス: ${result.body.indexEnabled ? '有り' : '無し'}`,
    )
  }

  const renderExplain = (data) => {
    const container = $('#db-explain-result')
    if (container.querySelector('.muted')) container.replaceChildren()
    const block = element('div', 'explain-block')
    const heading = element(
      'h3',
      undefined,
      `インデックス ${data.indexEnabled ? '有り' : '無し'} / Execution Time ${data.executionMs} ms / 取得 ${data.rows.length} 行`,
    )
    const pre = element('pre', 'code', data.plan)
    block.append(heading, pre)
    container.appendChild(block)
  }

  $('#db-explain-off')?.addEventListener(
    'click',
    run(async () => {
      const category = $('#db-category').value
      renderExplain((await api('/api/db/explain', { method: 'POST', ...json({ withIndex: false, category }) })).body)
      await refreshStatus()
    }),
  )

  $('#db-explain-on')?.addEventListener(
    'click',
    run(async () => {
      const category = $('#db-category').value
      renderExplain((await api('/api/db/explain', { method: 'POST', ...json({ withIndex: true, category }) })).body)
      await refreshStatus()
    }),
  )

  const renderNPlusOne = (data) => {
    show(
      $('#db-nplusone-summary'),
      `${data.mode}: SQL ${data.statementCount} 本 / ${data.totalMs} ms — ${data.note ?? ''}`,
    )
    show(
      $('#db-nplusone-sql'),
      data.statements
        .map((statement, index) => `${index + 1}. ${statement.sql.replace(/\s+/g, ' ')}  params=${JSON.stringify(statement.params)}`)
        .join('\n'),
    )
  }

  $('#db-nplusone-run')?.addEventListener(
    'click',
    run(async () => renderNPlusOne((await api('/api/db/n-plus-one?mode=n+1&limit=20')).body)),
  )
  $('#db-join-run')?.addEventListener(
    'click',
    run(async () => renderNPlusOne((await api('/api/db/n-plus-one?mode=join&limit=20')).body)),
  )

  const logSession = (name, message) => {
    const element = $(`#db-log-${name.toLowerCase()}`)
    if (!element) return
    const line = `${new Date().toLocaleTimeString()} ${message}`
    element.textContent = element.textContent.trim() === '-' ? line : `${element.textContent}\n${line}`
  }
  const clearLogs = () => {
    for (const name of ['a', 'b']) show($(`#db-log-${name}`), '-')
  }

  const begin = async (name, level) => {
    const result = await api(`/api/db/sessions/${name}/begin`, { method: 'POST', ...json({ level }) })
    if (!result.ok) throw new Error(`BEGIN ${name} 失敗: ${JSON.stringify(result.body)}`)
    logSession(name, `BEGIN (${level})`)
  }

  const action = async (name, nameOfAction) => {
    const result = await api(`/api/db/sessions/${name}/action`, { method: 'POST', ...json({ action: nameOfAction }) })
    const body = result.body
    if (!result.ok) {
      logSession(name, `${nameOfAction}: エラー ${JSON.stringify(body)}`)
      return body
    }
    const summary = body.rows ? JSON.stringify(body.rows) : body.command
    logSession(name, `${nameOfAction}: ${summary}`)
    return body
  }

  const preset = async (level, dirty) => {
    showError('')
    await api('/api/db/reset', { method: 'POST' })
    clearLogs()
    if (dirty) {
      await begin('A', 'READ UNCOMMITTED')
      await begin('B', 'READ COMMITTED')
      logSession('A', '※ Postgres は READ UNCOMMITTED を READ COMMITTED として扱う')
      await action('B', 'update')
      logSession('B', '↑ まだ COMMIT していない')
      await action('A', 'balance')
      await action('B', 'rollback')
      logSession('A', '↑ B の未コミット変更は見えていない（ダーティリードなし）')
      return
    }
    await begin('A', level)
    await begin('B', level)
    await action('A', 'count')
    await action('B', 'insert')
    await action('B', 'commit')
    await action('A', 'count')
    logSession('A', '↑ 1回目と2回目を比べる')
  }

  $('#db-begin-a')?.addEventListener('click', run(async () => begin('A', $('#db-level-a').value)))
  $('#db-begin-b')?.addEventListener('click', run(async () => begin('B', $('#db-level-b').value)))
  $('#db-commit-a')?.addEventListener('click', run(async () => action('A', 'commit')))
  $('#db-commit-b')?.addEventListener('click', run(async () => action('B', 'commit')))
  $('#db-rollback-a')?.addEventListener('click', run(async () => action('A', 'rollback')))
  $('#db-rollback-b')?.addEventListener('click', run(async () => action('B', 'rollback')))

  for (const button of $$('[data-db-action]')) {
    button.addEventListener('click', run(async () => action(button.dataset.dbAction, button.dataset.action)))
  }

  $('#db-iso-rc')?.addEventListener('click', run(async () => preset('READ COMMITTED', false)))
  $('#db-iso-rr')?.addEventListener('click', run(async () => preset('REPEATABLE READ', false)))
  $('#db-iso-dirty')?.addEventListener('click', run(async () => preset('READ UNCOMMITTED', true)))
  $('#db-iso-reset')?.addEventListener(
    'click',
    run(async () => {
      await api('/api/db/reset', { method: 'POST' })
      clearLogs()
      await refreshStatus()
    }),
  )

  void refreshStatus().catch((error) => showError(error.message))
}

// --- Module 4: Auth --------------------------------------------------------

function initAuth() {
  const sessionResult = $('#auth-session-result')
  const jwtResult = $('#auth-jwt-result')

  const sessionLogin = async (username) => {
    const result = await api('/api/auth/session/login', { method: 'POST', ...json({ username, password: 'password' }) })
    show($('#auth-cookie'), result.body.setCookie ?? result.body)
    show(sessionResult, result.body)
    await sessionRedis()
  }

  for (const button of $$('[data-auth-session-login]')) {
    button.addEventListener('click', run(async () => sessionLogin(button.dataset.authSessionLogin)))
  }

  $('#auth-session-me')?.addEventListener(
    'click',
    run(async () => {
      const result = await api('/api/auth/session/me')
      show(sessionResult, result.body)
    }),
  )

  $('#auth-session-admin')?.addEventListener(
    'click',
    run(async () => {
      const result = await api('/api/auth/session/admin')
      show(sessionResult, { status: result.status, body: result.body })
    }),
  )

  $('#auth-session-logout')?.addEventListener(
    'click',
    run(async () => {
      const result = await api('/api/auth/session/logout', { method: 'POST' })
      show($('#auth-cookie'), result.headers.find(([name]) => name.toLowerCase() === 'set-cookie')?.[1] ?? '(Set-Cookie なし)')
      show(sessionResult, result.body)
      await sessionRedis()
    }),
  )

  const sessionRedis = async () => {
    const result = await api('/api/auth/redis')
    show($('#auth-session-redis'), { sessions: result.body.sessions })
    show($('#auth-jwt-redis'), { refreshTokens: result.body.refreshTokens })
  }

  $('#auth-session-refresh')?.addEventListener('click', run(sessionRedis))

  const jwtLogin = async (username) => {
    const result = await api('/api/auth/jwt/login', { method: 'POST', ...json({ username, password: 'password' }) })
    if (result.ok) {
      state.auth.accessToken = result.body.accessToken
      state.auth.refreshToken = result.body.refreshToken
      state.auth.expiresIn = result.body.expiresIn
      show($('#auth-jwt-header'), result.body.authHeader)
      show($('#auth-jwt-decoded'), result.body.decoded)
    }
    show(jwtResult, result.body)
    await sessionRedis()
  }

  for (const button of $$('[data-auth-jwt-login]')) {
    button.addEventListener('click', run(async () => jwtLogin(button.dataset.authJwtLogin)))
  }

  const callWithToken = async (path) => {
    if (!state.auth.accessToken) throw new Error('先に JWT でログインしてください')
    const header = `Bearer ${state.auth.accessToken}`
    show($('#auth-jwt-header'), header)
    show($('#auth-jwt-decoded'), decodeJwtPayload(state.auth.accessToken))
    const result = await api(path, { headers: { authorization: header } })
    show(jwtResult, { status: result.status, body: result.body })
  }

  $('#auth-jwt-me')?.addEventListener('click', run(async () => callWithToken('/api/auth/jwt/me')))
  $('#auth-jwt-admin')?.addEventListener('click', run(async () => callWithToken('/api/auth/jwt/admin')))

  $('#auth-jwt-refresh')?.addEventListener(
    'click',
    run(async () => {
      if (!state.auth.refreshToken) throw new Error('先に JWT でログインしてください')
      const result = await api('/api/auth/jwt/refresh', { method: 'POST', ...json({ refreshToken: state.auth.refreshToken }) })
      if (result.ok) {
        state.auth.accessToken = result.body.accessToken
        state.auth.refreshToken = result.body.refreshToken
        state.auth.expiresIn = result.body.expiresIn
        show($('#auth-jwt-header'), result.body.authHeader)
        show($('#auth-jwt-decoded'), result.body.decoded)
      }
      show(jwtResult, result.body)
      await sessionRedis()
    }),
  )

  $('#auth-jwt-wait')?.addEventListener(
    'click',
    run(async (event) => {
      if (!state.auth.accessToken) throw new Error('先に JWT でログインしてください')
      const waitMs = (state.auth.expiresIn + 1) * 1000
      const button = event.currentTarget
      const original = button.textContent
      button.disabled = true
      button.textContent = `待機中… 約 ${Math.ceil(waitMs / 1000)} 秒`
      await new Promise((resolve) => setTimeout(resolve, waitMs))
      button.disabled = false
      button.textContent = original
      await callWithToken('/api/auth/jwt/me')
    }),
  )

  $('#auth-jwt-redis')?.addEventListener('click', run(sessionRedis))
}

// --- Module 5: Cache -------------------------------------------------------

function initCache() {
  const renderChart = () => {
    const container = $('#cache-chart')
    if (!container) return
    container.replaceChildren()
    if (!state.cache.length) {
      container.appendChild(element('p', 'muted', 'まだ実行していません。'))
      return
    }
    const max = Math.max(...state.cache.map((entry) => entry.latencyMs), 1)
    state.cache.forEach((entry, index) => {
      const bar = element('div', `bar ${entry.hit ? 'hit' : 'miss'}`)
      bar.title = `${entry.latencyMs} ms`
      const barFill = element('span')
      barFill.style.height = `${Math.max(6, Math.round((entry.latencyMs / max) * 90))}px`
      bar.append(barFill, element('small', undefined, String(index + 1)))
      container.appendChild(bar)
    })
  }

  const call = async () => {
    const key = $('#cache-key').value
    const ttl = $('#cache-ttl').value
    const result = await api(`/api/cache/slow?key=${encodeURIComponent(key)}&ttl=${encodeURIComponent(ttl)}`)
    if (!result.ok) throw new Error(JSON.stringify(result.body))
    state.cache.push({ latencyMs: result.body.latencyMs, hit: result.body.hit })
    if (state.cache.length > 20) state.cache.shift()
    renderChart()
    show($('#cache-result'), result.body)
  }

  $('#cache-call')?.addEventListener('click', run(call))
  $('#cache-call-5')?.addEventListener(
    'click',
    run(async () => {
      const key = $('#cache-key').value
      const ttl = $('#cache-ttl').value
      for (let index = 0; index < 5; index += 1) {
        const result = await api(`/api/cache/slow?key=${encodeURIComponent(key)}&ttl=${encodeURIComponent(ttl)}`)
        state.cache.push({ latencyMs: result.body.latencyMs, hit: result.body.hit })
        show($('#cache-result'), result.body)
      }
      if (state.cache.length > 20) state.cache = state.cache.slice(-20)
      renderChart()
    }),
  )

  $('#cache-invalidate')?.addEventListener(
    'click',
    run(async () => {
      const key = $('#cache-key').value
      const result = await api('/api/cache/invalidate', { method: 'POST', ...json({ key }) })
      show($('#cache-result'), result.body)
      await inspect()
    }),
  )

  const inspect = async () => {
    const result = await api('/api/cache/keys')
    show($('#cache-redis'), result.body)
  }

  $('#cache-inspect')?.addEventListener('click', run(inspect))
  renderChart()
}

// --- Module 6: Queue -------------------------------------------------------

function initQueue() {
  const add = async (payload) => {
    const result = await api('/api/queue/jobs', { method: 'POST', ...json(payload) })
    show($('#queue-note'), result.body)
    await refresh()
  }

  $('#queue-add')?.addEventListener(
    'click',
    run(async () =>
      add({
        durationMs: Number($('#queue-duration').value),
        failFirstN: Number($('#queue-fail').value),
        attempts: Number($('#queue-attempts').value),
      }),
    ),
  )

  $('#queue-add-retry')?.addEventListener(
    'click',
    run(async () => {
      $('#queue-duration').value = '800'
      $('#queue-fail').value = '2'
      $('#queue-attempts').value = '3'
      await add({ durationMs: 800, failFirstN: 2, attempts: 3 })
    }),
  )

  const refresh = async () => {
    const result = await api('/api/queue/jobs')
    const container = $('#queue-jobs')
    if (!container) return
    container.replaceChildren()
    if (!result.body.jobs.length) {
      container.appendChild(element('p', 'muted', 'まだジョブがありません。'))
      return
    }
    for (const job of result.body.jobs) {
      const card = element('div', `job ${job.state.split(' ')[0]}`)
      const row = element('div', 'job-row')
      row.append(
        element('span', 'job-state', job.state),
        element('code', undefined, job.id ?? '-'),
        element('span', 'muted', `試行回数: ${job.attemptsMade}`),
      )
      card.append(row, element('div', 'muted', `data: ${JSON.stringify(job.data)}`))
      if (job.failedReason && job.state === 'failed') card.append(element('div', 'job-failed', job.failedReason))
      if (job.returnvalue) card.append(element('div', 'muted', `result: ${JSON.stringify(job.returnvalue)}`))
      container.appendChild(card)
    }
  }

  $('#queue-reset')?.addEventListener(
    'click',
    run(async () => {
      show($('#queue-note'), (await api('/api/queue/reset', { method: 'POST' })).body)
      await refresh()
    }),
  )

  void refresh().catch((error) => showError(error.message))
  setInterval(() => {
    if (!document.hidden) void refresh().catch(() => undefined)
  }, 1000)
}

// --- Module 7: Rate limit --------------------------------------------------

function initRateLimit() {
  const timeline = $('#rate-timeline')
  const reset = () => {
    if (timeline) timeline.replaceChildren()
  }

  const burst = async (mode) => {
    const key = $('#rate-key').value
    const count = 10
    reset()
    let last = null
    for (let index = 0; index < count; index += 1) {
      const params =
        mode === 'fixed'
          ? `limit=${$('#rate-limit').value}&window=${$('#rate-window').value}`
          : `capacity=${$('#rate-capacity').value}&refill=${$('#rate-refill').value}`
      const result = await api(`/api/rate/${mode === 'fixed' ? 'fixed' : 'token'}?key=${encodeURIComponent(key)}&${params}`)
      last = result
      const cell = element('div', `tick ${result.status === 429 ? 'blocked' : 'allowed'}`)
      cell.title = JSON.stringify(result.body)
      cell.append(element('strong', undefined, String(index + 1)), element('small', undefined, String(result.status)))
      timeline.appendChild(cell)
    }
    show($('#rate-result'), { status: last.status, headers: Object.fromEntries(last.headers), body: last.body })
  }

  $('#rate-fixed-burst')?.addEventListener('click', run(async () => burst('fixed')))
  $('#rate-token-burst')?.addEventListener('click', run(async () => burst('token')))
  $('#rate-reset')?.addEventListener(
    'click',
    run(async () => {
      const result = await api('/api/rate/reset', { method: 'POST', ...json({ key: $('#rate-key').value }) })
      show($('#rate-result'), result.body)
      reset()
    }),
  )
}

// --- Module 8: Observability ----------------------------------------------

function initObservability() {
  const refreshLogs = async () => {
    const result = await api('/api/obs/logs?limit=50')
    const lines = result.body.logs.map((entry) => JSON.stringify(entry)).join('\n')
    show($('#obs-logs'), lines || '(ログなし)')
  }

  $('#obs-run')?.addEventListener(
    'click',
    run(async () => {
      const key = $('#obs-key').value
      const result = await api(`/api/obs/workflow?key=${encodeURIComponent(key)}`)
      show($('#obs-result'), result.body)
      if (result.body.traceId) {
        const link = $('#obs-jaeger')
        link.href = result.body.jaegerUrl
        link.textContent = `Jaeger で trace ${result.body.traceId.slice(0, 8)}… を開く`
      }
      await refreshLogs()
    }),
  )

  $('#obs-logs-refresh')?.addEventListener('click', run(refreshLogs))
  void refreshLogs().catch(() => undefined)
}

// --- dispatch --------------------------------------------------------------

const moduleId = document.body.dataset.module
const initializers = {
  http: initHttp,
  rest: initRest,
  db: initDb,
  auth: initAuth,
  cache: initCache,
  queue: initQueue,
  ratelimit: initRateLimit,
  observability: initObservability,
}

initializers[moduleId]?.()
