// Lo corre `task mutation` desde `harness mutation run`: levanta una sola base migrada, MinIO y Mailpit, corre Stryker
// sobre las líneas pedidas y destruye todo al terminar, también si se interrumpe.
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import process from 'node:process';

const { HARNESS_MUTATE, HARNESS_MUTATION_REPORT } = process.env;
if (!HARNESS_MUTATE || !HARNESS_MUTATION_REPORT) {
  process.stderr.write('Corre `harness mutation run --change <id>`: define qué líneas medir y dónde va el reporte.\n');
  process.exit(2);
}
const ctr = process.env.CTR || 'docker';
const compose = ['compose', '-p', `mutation-${process.pid}`, '-f', 'compose.mutation.yaml'];

let stopped = false;
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { stopped = true; });

/** Corre un comando; con `capture` devuelve su salida. Rechaza si falla. */
function sh(cmd, args, { capture = false, env = process.env } = {}) {
  return new Promise((ok, ko) => {
    const p = spawn(cmd, args, { env, stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'] });
    let out = '';
    p.stdout?.on('data', (d) => { out += d; });
    p.on('error', ko);
    p.on('close', (code) => (code === 0 && !stopped ? ok(out.trim()) : ko(Object.assign(new Error(stopped ? 'interrumpido' : `${cmd} ${args[0]} terminó con código ${code}`), { code }))));
  });
}
const port = (service, inner) => sh(ctr, [...compose, 'port', service, String(inner)], { capture: true });

let status = 0;
try {
  await sh(ctr, [...compose, 'up', '-d', '--wait', 'db', 'minio', 'mailpit']);
  await sh(ctr, [...compose, 'run', '--rm', '-T', 'migrate']);
  const [db, minio, smtp, api] = await Promise.all([port('db', 5432), port('minio', 9000), port('mailpit', 1025), port('mailpit', 8025)]);
  await sh('pnpm', ['exec', 'stryker', 'run', '--mutate', HARNESS_MUTATE], {
    env: {
      ...process.env,
      SHARED_PG_ADMIN_URL: `postgresql://app:mutation-only@${db}/postgres`,
      SHARED_PG_TEMPLATE: 'plantilla',
      SHARED_MINIO_ENDPOINT: `http://${minio}`,
      SHARED_MAILPIT_SMTP: smtp,
      SHARED_MAILPIT_API: `http://${api}`,
    },
  });
} catch (e) {
  process.stderr.write(`mutation: ${e.message}\n`);
  status = e.code || 1;
} finally {
  // En su propio grupo de procesos: un segundo Ctrl-C no la corta a medias.
  await new Promise((ok) => {
    const p = spawn(ctr, [...compose, '--profile', 'migrate', 'down', '-v', '--remove-orphans'], { detached: true, stdio: 'inherit' });
    p.on('error', ok); p.on('close', ok);
  });
  // Stryker no borra su copia del repo si se interrumpe.
  rmSync('.stryker-tmp', { recursive: true, force: true });
}
process.exit(stopped ? 130 : status);
