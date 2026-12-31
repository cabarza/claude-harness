// harness flaky: repite una prueba en condiciones distintas para saber, con evidencia, si es inestable (acuerdo §19).
// Corre solo en local. El repo pone cómo se corre en `task test:repeat`; aquí se leen los JUnit.
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, setPriority, tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { git } from '../lib/git.mjs';
import { isTestFile } from '../lib/policy.mjs';
import { matchTests } from '../lib/quarantine.mjs';
import { runTask, SIGNALS } from '../lib/task-run.mjs';
import { parseJUnit } from './spec-coverage.mjs';
import { parseCli, toPosix, UsageError, walk } from './_util.mjs';

const TIMES = 20;
const RANDOM_TIMES = 5;
const MINUTES = 15;

const HELP = `Uso: harness flaky check --file <ruta> --name <texto> [--times ${TIMES}] [--max-minutes ${MINUTES}]

Repite la prueba en tres condiciones: sola (--times veces), sola con la máquina cargada (--times veces) y con las
demás en orden aleatorio (${RANDOM_TIMES} veces). No guarda nada en el repo: pon el resultado en el PR o en el ticket.

  --file <ruta>        archivo de la prueba
  --name <texto>       nombre de la prueba, o una parte
  --times <n>          repeticiones por condición (1 a 200)
  --max-minutes <n>    límite de toda la medición

Salida: 1 si es inestable o falla siempre; 0 si no se reprodujo (no prueba que sea estable: esta máquina no es la
de la CI); 2 si no se pudo medir.

El repo define \`task test:repeat\`, que recibe HARNESS_TEST_FILE y HARNESS_TEST_NAME (vacíos = todas),
HARNESS_TEST_RANDOM (1 = orden aleatorio) y HARNESS_TEST_REPORTS (carpeta donde dejar el JUnit).
`;

const ALONE = 'Sola';
const LOADED = 'Sola, con la máquina cargada';
const TOGETHER = 'Con las demás, en orden aleatorio';

/** Resultado de las corridas: [{condition, status: 'passed'|'failed'|'missing', error}]. */
export function judge(runs) {
  const count = (s) => runs.filter((r) => r.status === s).length;
  const [passed, failed, missing] = ['passed', 'failed', 'missing'].map(count);
  if (failed) return passed ? 'inestable' : 'falla-siempre';
  return passed && passed >= missing ? 'no-reproducida' : 'sin-medicion';
}

/** Ocupa todos los núcleos menos uno con prioridad baja. Cada proceso termina solo si muere el harness. */
function startLoad() {
  const code = 'const p = process.ppid; for (;;) { const end = Date.now() + 200; while (Date.now() < end); if (process.ppid !== p) process.exit(); }';
  const kids = Array.from({ length: Math.max(1, availableParallelism() - 1) }, () => spawn(process.execPath, ['-e', code, 'harness-carga'], { stdio: 'ignore' }));
  const gone = kids.map((k) => new Promise((ok) => { k.on('error', ok); k.on('exit', ok); }));
  for (const k of kids) {
    try { setPriority(k.pid, 19); } catch { /* sin prioridad baja también sirve */ }
  }
  return () => { kids.forEach((k) => k.kill('SIGKILL')); return Promise.all(gone); };
}

/** IDs de contenedores de cada motor disponible. */
function containers(env) {
  const list = (cmd, args) => { try { return execFileSync(cmd, args, { env, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean); } catch { return []; } };
  const format = ['ps', '-a', '--format', '{{.Names}}'];
  // Las pruebas pueden usar otro contexto de docker que la terminal.
  return new Set([...list('docker', ['context', 'ls', '-q']).flatMap((c) => list('docker', ['--context', c, ...format])), ...list('podman', format)]);
}

const PLACEHOLDER = /%[a-zA-Z#$%]|\$\{[^}]*\}|\$\w[\w.]*/;
/** Parte del nombre que no cambia entre los casos de un it.each. */
const fixedPart = (name) => name.split(PLACEHOLDER)[0].trim();
const pattern = (name) => name.split(new RegExp(PLACEHOLDER, 'g')).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\S]*?');

/** Reconoce los casos del JUnit de las pruebas pedidas: el nombre completo, solo o precedido por sus describe. */
function matcher(tests) {
  const alternatives = tests.map((t) => `(?:${t.path.map((p) => (p ? pattern(p) : '[\\s\\S]*?')).join(' ')}${t.path.length ? ' ' : ''})?${pattern(t.name)}`);
  const re = new RegExp(`^(?:${alternatives.join('|')})$`);
  // Vitest une los nombres con ` > ` y Playwright con ` › `.
  const plain = (s) => s.replace(/ [>›] /g, ' ').trim();
  const names = tests.map((t) => ({ ...t, name: plain(t.name), path: t.path.map(plain) }));
  const own = names.some((t, i) => t.name !== tests[i].name) ? matcher(names) : null;
  return (c) => [c.name, `${c.classname} ${c.name}`].some((s) => re.test(s.trim()) || re.test(plain(s))) || Boolean(own?.(c));
}

const firstLine = (error) => (error ?? '').split('\n')[0].replace(/\d+/g, '#').trim();
/** Otras pruebas que tienen que caer con el mismo error para culpar al ambiente. */
const ENVIRONMENT = 5;

/** ¿Falló el ambiente? Muchas pruebas caen con el mismo error, y no es una comprobación. */
function environmentError(mine, others) {
  const line = firstLine(mine);
  if (!line || /\bexpect\(|AssertionError/.test(line)) return false;
  return others.filter((c) => firstLine(c.error) === line).length >= ENVIRONMENT;
}

/** Estado de la prueba pedida en los JUnit de una corrida, y qué otras fallaron. */
function readRun(dir, isMine, code) {
  const cases = walk(dir).filter((f) => f.endsWith('.xml')).flatMap((f) => parseJUnit(readFileSync(f, 'utf8'), { detail: true }));
  const mine = cases.filter((c) => c.status !== 'skipped' && isMine(c));
  const bad = mine.find((c) => c.status === 'failed');
  const others = cases.filter((c) => c.status === 'failed' && !mine.includes(c));
  if (bad && environmentError(bad.error, others)) return { status: 'missing', environment: bad.error.split('\n')[0].trim(), others: [] };
  // La tarea falló y ningún caso lo explica (p. ej. un afterAll): no se puede dar por aprobada.
  if (mine.length && !bad && code !== 0 && !others.length) return { status: 'missing', others: [] };
  return { status: bad ? 'failed' : mine.length ? 'passed' : 'missing', error: bad?.error, others: others.map((c) => c.name) };
}

const tail = (file) => { try { return readFileSync(file, 'utf8').trim().split('\n').slice(-15).join('\n'); } catch { return ''; } };

async function measure(ctx, o, root) {
  const deadline = Date.now() + o.minutes * 60_000;
  const work = mkdtempSync(join(ctx.env.TMPDIR || tmpdir(), 'harness-flaky-'));
  const runs = [];
  const plan = [
    { condition: ALONE, times: o.times },
    { condition: LOADED, times: o.times, load: true },
    { condition: TOGETHER, times: Math.min(RANDOM_TIMES, o.times), all: true },
  ];
  let stopped = null;
  let log = '';
  // Entre una corrida y otra también hay que alcanzar a limpiar.
  const onSignal = () => { stopped ??= 'señal'; };
  for (const s of SIGNALS) process.on(s, onSignal);
  let stopLoad = () => {};
  try {
    for (const { condition, times, load, all } of plan) {
      if (load) stopLoad = startLoad();
      for (let i = 1; i <= times && !stopped; i++) {
        if (Date.now() >= deadline) { stopped = 'tiempo'; break; }
        const dir = join(work, `${runs.length}`);
        mkdirSync(dir);
        const file = join(work, `${runs.length}.log`);
        const fd = openSync(file, 'w');
        let r;
        try {
          r = await runTask('test:repeat', {
            root, deadline, stdio: ['ignore', fd, fd],
            env: { ...ctx.env, HARNESS_TEST_FILE: all ? '' : o.file, HARNESS_TEST_NAME: all ? '' : o.name, HARNESS_TEST_RANDOM: all ? '1' : '', HARNESS_TEST_REPORTS: dir },
          });
        } finally { closeSync(fd); }
        // Una corrida cortada no dice nada de la prueba.
        if (r.stopped) { stopped = r.stopped; break; }
        const result = r.error ? { status: 'missing', others: [] } : readRun(dir, o.isMine, r.code);
        runs.push({ condition, ...result });
        if (result.status === 'missing') log = r.error?.message ?? result.environment ?? tail(file);
        ctx.stderr.write(`${condition} ${i}/${times}: ${{ passed: 'pasa', failed: 'FALLA', missing: 'sin medir' }[result.status]}\n`);
        rmSync(dir, { recursive: true, force: true });
        if (runs.length === 2 && runs.every((x) => x.status === 'missing')) return { runs, stopped, log, plan };
      }
      await stopLoad();
      if (stopped || (condition === ALONE && judge(runs) === 'falla-siempre')) break;
    }
    return { runs, stopped, log, plan };
  } finally {
    await stopLoad();
    for (const s of SIGNALS) process.off(s, onSignal);
    rmSync(work, { recursive: true, force: true });
  }
}

const TITLES = {
  inestable: '**Inestable**: pasa y falla sobre el mismo código.',
  'falla-siempre': '**Falla siempre**: no es inestable; hay un error en el código o en la prueba.',
  'no-reproducida': '**No se reprodujo**. No prueba que sea estable: esta máquina no es la de la CI.',
};

function report(ctx, o, { runs, stopped, log, plan }) {
  const verdict = judge(runs);
  const measured = verdict !== 'sin-medicion';
  const cut = stopped === 'tiempo' ? `Se acabó el tiempo (${o.minutes} min): esto es lo que alcanzó a medir.` : stopped ? 'Medición interrumpida: esto es lo que alcanzó a medir.' : '';
  if (cut) ctx.stdout.write(`${cut}\n`);
  if (measured) ctx.stdout.write(`${TITLES[verdict]}\n\n`);
  for (const { condition } of plan) {
    const mine = runs.filter((r) => r.condition === condition);
    if (!mine.length) continue;
    const missing = mine.filter((r) => r.status === 'missing').length;
    ctx.stdout.write(`- ${condition}: falló ${mine.filter((r) => r.status === 'failed').length} de ${mine.length - missing}${missing ? ` (${missing} sin medir)` : ''}\n`);
  }
  const first = runs.find((r) => r.status === 'failed');
  if (first) ctx.stdout.write(`\nPrimer error (${first.condition.toLowerCase()}):\n${(first.error || 'sin detalle en el JUnit').split('\n').slice(0, 15).map((l) => `    ${l}`).join('\n')}\n`);
  const broken = runs.filter((r) => r.environment);
  if (broken.length) ctx.stdout.write(`\n${broken.length} corrida(s) no cuentan porque falló el ambiente (varias pruebas cayeron con el mismo error): ${broken[0].environment}\n`);
  // Con n corridas sin fallas, una prueba que falla menos de 3/n puede pasar inadvertida (95 % de confianza).
  const passes = plan.map(({ condition }) => runs.filter((r) => r.condition === condition && r.status === 'passed').length);
  if (verdict === 'no-reproducida') ctx.stdout.write(`\nSi falla en menos de 1 de cada ${Math.max(2, Math.round(Math.max(...passes) / 3))} corridas, esta medición puede no verlo: repite con --times más alto.\n`);
  const others = [...new Set(runs.flatMap((r) => r.others))];
  if (others.length) ctx.stdout.write(`\nTambién fallaron: ${others.slice(0, 5).join('; ')}${others.length > 5 ? ` y ${others.length - 5} más` : ''}.\n`);
  if (!measured && !stopped) ctx.stderr.write(`harness flaky: Sin medición: \`task test:repeat\` no dejó un JUnit con la prueba «${o.name}», o terminó con un error que el JUnit no explica.${log ? ` Últimas líneas:\n${log}` : ''}\n`);
  return first ? 1 : measured && !stopped ? 0 : 2;
}

export async function run(argv, ctx) {
  try {
    const o = parseCli(argv, { file: { type: 'string' }, name: { type: 'string' }, times: { type: 'string' }, 'max-minutes': { type: 'string' } }, { allowPositionals: true });
    if (o.help) { ctx.stdout.write(HELP); return 0; }
    if (o._.join() !== 'check') throw new UsageError('Indica check.');
    if (!o.file || !o.name?.trim()) throw new UsageError('Faltan --file y --name.');
    o.times = Number(o.times ?? TIMES);
    if (!Number.isInteger(o.times) || o.times < 1 || o.times > 200) throw new UsageError('--times debe ser un entero de 1 a 200.');
    o.minutes = Number(o['max-minutes'] ?? MINUTES);
    if (!(o.minutes > 0 && o.minutes <= 1440)) throw new UsageError('--max-minutes debe ser un número mayor que 0 y hasta 1440.');
    const root = (git(['rev-parse', '--show-toplevel'], { cwd: ctx.cwd, allowFail: true }) ?? '').trim();
    if (!root) throw new UsageError('no es un repositorio git.');
    const abs = resolve(ctx.cwd, o.file);
    o.file = toPosix(relative(root, abs));
    if (!existsSync(abs) || !isTestFile(o.file)) throw new UsageError(`no existe el archivo de pruebas ${o.file}.`);
    o.isMine = matcher([{ name: o.name, path: [] }]);
    if (/\.[cm]?[jt]sx?$/.test(o.file)) {
      const hits = matchTests(readFileSync(abs, 'utf8'), o.name);
      if (!hits.length) throw new UsageError(`${o.file} no tiene ninguna prueba con el nombre «${o.name}».`);
      o.isMine = matcher(hits);
      if (hits.length === 1) o.name = fixedPart(hits[0].name) || o.name;
    }
    let tasks = '';
    try { tasks = execFileSync('task', ['--list-all'], { cwd: root, env: ctx.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 }); } catch { /* se informa abajo */ }
    if (!/\btest:repeat\b/.test(tasks)) throw new UsageError('el repo no tiene la tarea `test:repeat` (o `task` no está instalado). Cómo agregarla: docs/GUIA.md del harness, §22.');
    const before = containers(ctx.env);
    const code = report(ctx, o, await measure(ctx, o, root));
    const left = [...containers(ctx.env)].filter((c) => !before.has(c));
    if (left.length) ctx.stderr.write(`harness flaky: aviso: hay ${left.length} contenedor(es) que antes no estaban: ${left.slice(0, 8).join(', ')}. Si son de estas pruebas, bórralos.\n`);
    return code;
  } catch (e) {
    ctx.stderr.write(`harness flaky: ${e.message}\n`);
    return 2; // 1 significa que la prueba falló
  }
}
