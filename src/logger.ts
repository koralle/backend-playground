import { context, trace } from '@opentelemetry/api'

export type LogEntry = Record<string, unknown> & {
  ts: string
  level: 'info' | 'warn' | 'error'
  msg: string
}

const buffer: LogEntry[] = []
const MAX_ENTRIES = 200

// 構造化ログ。trace_id / span_id を混ぜることで Jaeger のトレースと突き合わせられる。
export function log(level: LogEntry['level'], msg: string, fields: Record<string, unknown> = {}): LogEntry {
  const span = trace.getSpan(context.active())
  const spanContext = span?.spanContext()
  const entry: LogEntry = {
    ts: new Date().toISOString(),
    level,
    msg,
    ...(spanContext ? { trace_id: spanContext.traceId, span_id: spanContext.spanId } : {}),
    ...fields,
  }
  buffer.push(entry)
  if (buffer.length > MAX_ENTRIES) buffer.shift()
  console.log(JSON.stringify(entry))
  return entry
}

export function recentLogs(limit = 100): LogEntry[] {
  return buffer.slice(-limit).reverse()
}
