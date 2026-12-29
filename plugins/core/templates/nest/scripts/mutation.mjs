// Lo corre `task mutation` desde `harness mutation run`: levanta una sola base migrada, MinIO y Mailpit, corre Stryker
// sobre las líneas pedidas y destruye todo al terminar, también si se interrumpe.
import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import process from 'node:process';

const { HARNESS_MUTATE, HARNESS_MUTATION_REPORT } = process.env;
if (!HARNESS_MUTATE || !HARNESS_MUTATION_REPORT) {
  process.stderr.write('Corre `harness mutation run --change <id>`: define qué líneas medir y dónde va el reporte.\n');
  process.exit(2);
}
const ctr = process.env.CTR || 'docker';
const compose = ['compose', '-p', `mutation-${process.pid}`, '-f', 'compose.mutation.yaml'];

// Si se cierra la terminal, escribir falla: no puede impedir la limpieza.
for (const s of [process.stdout, process.stderr]) s.on('error', () => {});
let stopped = false;
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { stopped = true; });

/** Corre un comando y devuelve su salida; con `show`, además la muestra. Rechaza si falla. */
function sh(cmd, args, { show = true, env = process.env } = {}) {
  return new Promise((ok, ko) => {
    const p = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; if (show) process.stdout.write(d); });
    p.on('error', ko);
    p.on('close', (code) => (code === 0 && !stopped ? ok(out.trim()) : ko(Object.assign(new Error(stopped ? 'interrumpido' : `${cmd} ${args[0]} terminó con código ${code}`), { code }))));
  });
}
const port = (service, inner) => sh(ctr, [...compose, 'port', service, String(inner)], { show: false });

let status = 0;
try {
  await sh(ctr, [...compose, 'up', '-d', '--wait', 'db', 'minio', 'mailpit']);
  await sh(ctr, [...compose, 'run', '--rm', '-T', 'migrate']);
  const [db, minio, smtp, api] = await Promise.all([port('db', 5432), port('minio', 9000), port('mailpit', 1025), port('mailpit', 8025)]);
  const env = {
    ...process.env,
    SHARED_PG_ADMIN_URL: `postgresql://app:mutation-only@${db}/postgres`,
    SHARED_PG_TEMPLATE: 'plantilla',
    SHARED_MINIO_ENDPOINT: `http://${minio}`,
    SHARED_MAILPIT_SMTP: smtp,
    SHARED_MAILPIT_API: `http://${api}`,
  };
  const stryker = (extra = {}) => sh('pnpm', ['exec', 'stryker', 'run', '--mutate', HARNESS_MUTATE], { env: { ...env, ...extra } });
  let out = await stryker();
  // Sin pruebas relacionadas con lo cambiado, Stryker termina bien pero no escribe reporte (un archivo nuevo sin pruebas,
  // o solo tipos). Con todas las pruebas sí lo escribe, y lo que nadie prueba queda como no detectado.
  if (!existsSync(HARNESS_MUTATION_REPORT)) out = await stryker({ MUTATION_ALL_TESTS: '1' });
  if (!existsSync(HARNESS_MUTATION_REPORT)) throw new Error('Stryker no encontró ninguna prueba: no hay medición.');
  // Un archivo pedido que Stryker ignora solo deja este aviso; aprobaría el PR sin medirlo.
  if (out.includes('did not result in any files')) throw new Error('Stryker ignoró archivos pedidos: revisa ignorePatterns en stryker.config.mjs.');
  // Si un servicio cayó, las pruebas fallaron por eso y sus errores contarían como detectados.
  const alive = (await sh(ctr, [...compose, 'ps', '--status', 'running', '--services'], { show: false })).split(/\s+/);
  const dead = ['db', 'minio', 'mailpit'].filter((s) => !alive.includes(s));
  if (dead.length) throw new Error(`se cayó ${dead.join(', ')} durante la corrida: la medición no vale.`);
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
