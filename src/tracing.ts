import { trace, type Tracer } from '@opentelemetry/api'
import { config } from './config.ts'

export const tracer: Tracer = trace.getTracer('backend-playground')

let sdk: { shutdown: () => Promise<void> } | undefined

// app.ts より先に呼ぶこと。auto-instrumentation が http/pg/ioredis の require を包む。
export async function initTracing(): Promise<void> {
  if (process.env.OTEL_SDK_DISABLED === 'true') return

  const [{ NodeSDK }, { OTLPTraceExporter }, { resourceFromAttributes }, { ATTR_SERVICE_NAME }, { PgInstrumentation }] =
    await Promise.all([
      import('@opentelemetry/sdk-node'),
      import('@opentelemetry/exporter-trace-otlp-http'),
      import('@opentelemetry/resources'),
      import('@opentelemetry/semantic-conventions'),
      import('@opentelemetry/instrumentation-pg'),
    ])

  const nodeSdk = new NodeSDK({
    resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: 'backend-playground' }),
    traceExporter: new OTLPTraceExporter({ url: `${config.otlpEndpoint}/v1/traces` }),
    // ESM で動かすと node:http の auto-instrumentation はフックできないため、
    // HTTP の SERVER スパンは src/app.tsx で手動で作る。pg は CJS 経由で読み込まれるので自動計装が効く。
    instrumentations: [new PgInstrumentation()],
  })

  nodeSdk.start()
  sdk = nodeSdk
  console.log(JSON.stringify({ level: 'info', msg: 'tracing started', otlp: config.otlpEndpoint }))
}

export async function shutdownTracing(): Promise<void> {
  await sdk?.shutdown()
}
