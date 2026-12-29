/**
 * Servicios compartidos de una corrida de mutation testing (`task mutation`). Sin las variables SHARED_* devuelven null
 * y la prueba levanta los suyos con Testcontainers, como siempre:
 *
 *   const shared = await sharedDatabase();
 *   if (shared) return shared;            // base propia, creada desde la plantilla ya migrada
 *   const pg = await new PostgreSqlContainer(…).start();
 *
 * Muchas copias de la misma prueba corren a la vez: usa bases, buckets y correos únicos, nunca nombres fijos.
 */
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from 'pg';

export interface SharedDatabase {
  uri: string;
  stop: () => Promise<void>;
}

const ATTEMPTS = 20;

async function admin(url: string, sql: string): Promise<void> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/** Base nueva con el esquema real; se borra con `stop()`. */
export async function sharedDatabase(): Promise<SharedDatabase | null> {
  const url = process.env.SHARED_PG_ADMIN_URL;
  if (!url) return null;
  const template = process.env.SHARED_PG_TEMPLATE ?? 'plantilla';
  const name = `m${randomUUID().replaceAll('-', '')}`;
  for (let attempt = 1; ; attempt++) {
    try {
      await admin(url, `CREATE DATABASE ${name} TEMPLATE ${template}`);
      break;
    } catch (error) {
      // Postgres rechaza la copia si la plantilla está en uso en ese instante.
      if (attempt >= ATTEMPTS) throw error;
      await sleep(50 + Math.random() * 100);
    }
  }
  const uri = new URL(url);
  uri.pathname = `/${name}`;
  return { uri: uri.toString(), stop: () => admin(url, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`) };
}

/** MinIO compartido, con un nombre de bucket único que crea la prueba. */
export function sharedMinio(): { endpoint: string; accessKeyId: string; secretAccessKey: string; bucket: string } | null {
  const endpoint = process.env.SHARED_MINIO_ENDPOINT;
  if (!endpoint) return null;
  return { endpoint, accessKeyId: 'minio-test-user', secretAccessKey: 'minio-test-password', bucket: `test-${randomUUID()}` };
}

/** Mailpit compartido: la bandeja es común, así que busca por un destinatario único. */
export function sharedMailpit(): { smtpHost: string; smtpPort: number; api: string } | null {
  const smtp = process.env.SHARED_MAILPIT_SMTP;
  const api = process.env.SHARED_MAILPIT_API;
  if (!smtp || !api) return null;
  const [smtpHost = '', smtpPort] = smtp.split(':');
  return { smtpHost, smtpPort: Number(smtpPort), api };
}
