function num(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function list(value: string | undefined, fallback: string[]): string[] {
  return value ? value.split(',').map((item) => item.trim()).filter(Boolean) : fallback
}

export const config = {
  port: num(process.env.PORT, 3010),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://playground:playground@localhost:5432/playground',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  jwtSecret: process.env.JWT_SECRET ?? 'dummy-jwt-secret-for-local-playground',
  jwtAccessTtl: num(process.env.JWT_ACCESS_TTL_SECONDS, 20),
  jwtRefreshTtl: num(process.env.JWT_REFRESH_TTL_SECONDS, 3600),
  sessionTtl: num(process.env.SESSION_TTL_SECONDS, 1800),
  corsAllowedOrigins: list(process.env.CORS_ALLOWED_ORIGINS, [
    'http://localhost:3010',
    'http://localhost:5173',
  ]),
  jaegerUiUrl: process.env.JAEGER_UI_URL ?? 'http://localhost:16686',
  otlpEndpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? 'http://localhost:4318',
}
