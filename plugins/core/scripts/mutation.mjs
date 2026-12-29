// harness mutation: mide si las pruebas detectan errores en las líneas que cambió el PR y deja constancia para el merge bot.
// No corre en hooks ni en la CI. Las pruebas y la herramienta las pone el repo en `task mutation`.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { git, resolveBase } from '../lib/git.mjs';
import { codeHash, mutationEvidencePath, readMutationEvidence, EVIDENCE_DIR } from '../lib/evidence.mjs';
import { changedRanges, codeOutsideSrc, summarize, scoreOf, MAX_MINUTES, MIN_MUTANTS, MIN_SCORE } from '../lib/mutation.mjs';
import { dirty } from './evidence.mjs';
import { parseCli, UsageError } from './_util.mjs';

const HELP = `Uso: harness mutation <run|report> --change <id> [opciones]

  run      en la rama feature/<id>, corre \`task mutation\` sobre las líneas de lógica que cambiaron desde develop
           y escribe ${EVIDENCE_DIR}mutation-<id>.json (commitéalo). Se escribe aunque el puntaje sea bajo: decide el gate
  report   resumen en Markdown de la evidencia commiteada, para el cuerpo del PR

  --change <id>        change-id (el de la rama feature/<id>)
  --base <ref>         rama base (por defecto, origin/develop)
  --max-minutes <n>    corta una corrida colgada (por defecto, ${MAX_MINUTES}); nunca recorta la medición

\`task mutation\` recibe HARNESS_MUTATE (rangos ruta:desde-hasta separados por coma) y HARNESS_MUTATION_REPORT (dónde
escribir el reporte JSON estándar). Puntaje mínimo en tier medio y alto: ${MIN_SCORE} %; con menos de ${MIN_MUTANTS} mutantes solo se informa.
`;

/** Tiempo para que la tarea destruya su ambiente después de interrumpirla. */
const GRACE_MS = 30_000;
/** SIGHUP: cerrar la terminal. La tarea vive en otro grupo de procesos y seguiría sola. */
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

/** Corre `task mutation` en su propio grupo de procesos. Devuelve {status, stopped: null|'límite'|'interrumpido', error}. */
async function runTask(root, env, minutes) {
  const grace = Number(env.HARNESS_KILL_GRACE_MS) || GRACE_MS;
  const child = spawn('task', ['mutation'], { cwd: root, env, stdio: 'inherit', detached: true });
  const signal = (s) => { try { process.kill(-child.pid, s); return true; } catch { return false; } };
  // Si se cierra la terminal, escribir falla: no puede cortar la espera a que la tarea limpie.
  const ignore = () => {};
  for (const out of [process.stdout, process.stderr]) out.on('error', ignore);
  let stopped = null;
  let killer;
  const stop = (why) => {
    if (stopped || !child.pid) return;
    stopped = why;
    signal('SIGINT');
    killer = setTimeout(() => signal('SIGKILL'), grace);
  };
  const onSignal = () => stop('interrumpido');
  for (const s of SIGNALS) process.on(s, onSignal);
  const timer = setTimeout(() => stop('límite'), minutes * 60_000);
  try {
    const result = await new Promise((ok) => {
      child.on('error', (error) => ok({ error }));
      child.on('exit', (status) => ok({ status }));
    });
    // La tarea puede terminar antes que el proceso que está destruyendo el ambiente.
    for (const end = Date.now() + grace + 2000; stopped && signal(0) && Date.now() < end;) await sleep(100);
    return { ...result, stopped };
  } finally {
    clearTimeout(timer); clearTimeout(killer);
    for (const s of SIGNALS) process.off(s, onSignal);
    for (const out of [process.stdout, process.stderr]) out.off('error', ignore);
  }
}

async function measure(ctx, o, root) {
  const fail = (msg) => { ctx.stderr.write(`harness mutation: ${msg}\n`); return 1; };
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root }).trim();
  if (branch !== `feature/${o.change}`) return fail(`esta es la rama ${branch}; se mide en feature/${o.change}, con los hijos integrados.`);
  const pending = dirty(root);
  if (pending.length) return fail(`hay cambios sin commitear: ${pending.slice(0, 8).join(', ')}. La evidencia es del código commiteado.`);
  if (git(['fetch', '-q', 'origin'], { cwd: root, allowFail: true }) === null) ctx.stderr.write('harness mutation: aviso: no pude actualizar origin; uso la base local.\n');
  const base = resolveBase({ cwd: root, base: o.base ?? 'origin/develop', env: {} });
  if (o.base && base !== o.base) return fail(`no existe la base ${o.base}.`);
  if (base === 'HEAD') return fail('no encuentro la rama base (origin/develop): no se puede saber qué cambió el PR.');
  const hash = codeHash(root);
  const ranges = changedRanges({ cwd: root, base });
  const outside = codeOutsideSrc({ cwd: root, base });
  if (outside.length) ctx.stderr.write(`harness mutation: aviso: solo se mide JS/TS bajo src/; queda sin medir: ${outside.slice(0, 5).join(', ')}.\n`);
  if (!ranges.length) { ctx.stdout.write('El PR no cambia líneas de lógica: no necesita evidencia de mutation.\n'); return 0; }

  const work = mkdtempSync(join(ctx.env.TMPDIR || tmpdir(), 'harness-mutation-'));
  try {
    const file = join(work, 'mutation.json');
    const started = Date.now();
    const r = await runTask(root, { ...ctx.env, HARNESS_MUTATE: ranges.join(','), HARNESS_MUTATION_REPORT: file }, o.minutes);
    const seconds = Math.round((Date.now() - started) / 1000);
    if (r.error) return fail(`no pude ejecutar \`task mutation\`: ${r.error.message}`);
    if (r.stopped === 'límite') return fail(`se llegó al límite de ${o.minutes} minutos: no se escribe evidencia. Si la corrida avanzaba bien, repite con --max-minutes más alto.`);
    if (r.stopped) return fail('corrida interrumpida: no se escribe evidencia.');
    if (r.status !== 0) return fail('`task mutation` falló: no se escribe evidencia.');
    let report;
    try { report = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { return fail(`no pude leer el reporte de \`task mutation\`: ${e.message}`); }
    const summary = summarize(report, ranges);
    const left = dirty(root);
    if (left.length) return fail(`\`task mutation\` dejó archivos sin commitear: ${left.slice(0, 8).join(', ')}.`);
    if (codeHash(root) !== hash) return fail('el código cambió durante la corrida: repítela.');
    const path = mutationEvidencePath(o.change);
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), `${JSON.stringify({ version: 1, hash, ranges, at: new Date().toISOString(), seconds, ...summary }, null, 1)}\n`);
    ctx.stdout.write(`${headline(summary)}\nEvidencia escrita en ${path}. Commitéala y haz push.\n`);
    return 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function headline(e) {
  const score = scoreOf(e);
  if (score === null) return 'Sin mutantes en las líneas cambiadas: no hay puntaje.';
  const verdict = e.total < MIN_MUTANTS ? `solo informativo, con menos de ${MIN_MUTANTS} mutantes` : score >= MIN_SCORE ? `cumple el mínimo de ${MIN_SCORE} %` : `bajo el mínimo de ${MIN_SCORE} %`;
  return `Mutation: ${score} % (${e.detected} de ${e.total} errores detectados, ${e.timeout ?? 0} por tiempo agotado); ${verdict}.`;
}

const cell = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|');
const rows = (list) => list.map((m) => `| ${cell(m.file)}:${m.line} | ${cell(m.mutator)} | ${cell(m.reason)} |`);

function report(ctx, o, root) {
  const e = readMutationEvidence(root, o.change);
  if (!e) { ctx.stderr.write(`harness mutation: no hay evidencia de mutation commiteada para ${o.change}.\n`); return 1; }
  if (e.hash !== codeHash(root)) { ctx.stderr.write('harness mutation: el código cambió después de la medición; repite `harness mutation run`.\n'); return 1; }
  const out = [headline(e), '', `Medición local del ${e.at} (${e.seconds} s).`];
  if (e.undetected?.length) out.push('', '**Errores que ninguna prueba detectó**', '', '| Línea | Tipo | Nota |', '|---|---|---|', ...rows(e.undetected));
  if (e.excused?.length) out.push('', '**Excluidos con motivo**', '', '| Línea | Tipo | Motivo |', '|---|---|---|', ...rows(e.excused));
  if (e.withoutMutants?.length) out.push('', `Archivos sin mutantes: ${e.withoutMutants.map((f) => `\`${f}\``).join(', ')}.`);
  ctx.stdout.write(`${out.join('\n')}\n`);
  return 0;
}

export async function run(argv, ctx) {
  try {
    const o = parseCli(argv, { change: { type: 'string' }, base: { type: 'string' }, 'max-minutes': { type: 'string' } }, { allowPositionals: true });
    if (o.help) { ctx.stdout.write(HELP); return 0; }
    const [cmd, ...rest] = o._;
    if (!['run', 'report'].includes(cmd) || rest.length) throw new UsageError('Indica run o report.');
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(o.change ?? '')) throw new UsageError('Falta --change <id> (letras, dígitos y guiones).');
    o.minutes = Number(o['max-minutes'] ?? MAX_MINUTES);
    // setTimeout no acepta más de 2^31 ms: un límite mayor se cumpliría al instante.
    if (!(o.minutes > 0 && o.minutes <= 1440)) throw new UsageError('--max-minutes debe ser un número mayor que 0 y hasta 1440.');
    const root = git(['rev-parse', '--show-toplevel'], { cwd: ctx.cwd }).trim();
    return cmd === 'run' ? await measure(ctx, o, root) : report(ctx, o, root);
  } catch (e) {
    ctx.stderr.write(`harness mutation: ${e.message}\n`);
    return e instanceof UsageError ? 2 : 1;
  }
}
