import './env.ts'
import { serve } from '@hono/node-server'
import { config } from './config.ts'
import { initTracing, shutdownTracing } from './tracing.ts'
import { log } from './logger.ts'

// auto-instrumentation より先に app.tsx を読み込まないよう、tracing を初期化してから動的 import する。
await initTracing()

const { app } = await import('./app.tsx')
const { closeQueue } = await import('./modules/queue.tsx')
const { closeDbSessions } = await import('./modules/db.tsx')
const { closeConnections } = await import('./services.ts')

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  log('info', 'server started', { url: `http://localhost:${info.port}` })
})

let stopping = false
async function shutdown(signal: string) {
  if (stopping) return
  stopping = true
  log('info', 'shutting down', { signal })
  server.close()
  await Promise.allSettled([closeQueue(), closeDbSessions(), closeConnections(), shutdownTracing()])
  process.exit(0)
}

process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
