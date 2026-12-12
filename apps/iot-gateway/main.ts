import { connect } from 'mqtt'
import pg from 'pg'
import { z } from 'zod'
import { runGateway, sessionOptions } from './gateway.ts'

const host = z
  .string()
  .max(253)
  .regex(/^[a-z0-9][a-z0-9.-]*$/i)
const text = z.string().min(1)
const port = z.coerce.number().int().min(1).max(65535)
const settings = z
  .object({
    NEXUS_MQTT_HOST: host,
    NEXUS_MQTT_PORT: port.default(8883),
    NEXUS_MQTT_USER: text,
    NEXUS_MQTT_PASSWORD: text,
    NEXUS_GATEWAY_DB_HOST: host,
    NEXUS_GATEWAY_DB_PORT: port.default(5432),
    NEXUS_GATEWAY_DB_NAME: text,
    NEXUS_GATEWAY_DB_USER: text,
    NEXUS_GATEWAY_DB_PASSWORD: text,
  })
  .safeParse(process.env)

if (!settings.success) {
  console.error('Gateway · заполните параметры MQTT и PostgreSQL отдельного процесса')
  process.exitCode = 1
} else {
  const env = settings.data
  const db = new pg.Pool({
    host: env.NEXUS_GATEWAY_DB_HOST,
    port: env.NEXUS_GATEWAY_DB_PORT,
    database: env.NEXUS_GATEWAY_DB_NAME,
    user: env.NEXUS_GATEWAY_DB_USER,
    password: env.NEXUS_GATEWAY_DB_PASSWORD,
    ssl: { rejectUnauthorized: true },
    max: 2,
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
    query_timeout: 8000,
  })
  db.on('error', () => console.warn('Gateway · потеряна связь с хранилищем'))
  const shutdown = new AbortController()
  process.once('SIGTERM', () => shutdown.abort())
  process.once('SIGINT', () => shutdown.abort())
  try {
    await runGateway(
      (sql, args) => db.query(sql, args),
      () =>
        connect({
          ...sessionOptions,
          protocol: 'mqtts',
          host: env.NEXUS_MQTT_HOST,
          port: env.NEXUS_MQTT_PORT,
          username: env.NEXUS_MQTT_USER,
          password: env.NEXUS_MQTT_PASSWORD,
          rejectUnauthorized: true,
          clientId: 'nexus-gateway-v1',
        }),
      shutdown.signal,
    )
  } finally {
    await db.end()
  }
}
