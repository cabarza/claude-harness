// harness e2e: levanta la aplicación completa en Docker, corre Playwright y deja constancia para el merge bot.
// No corre en hooks ni en la CI. El ambiente sale del compose.e2e.yaml del repo del front (rol app).
import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { git, refExists } from '../lib/git.mjs';
import { codeHash, e2eEvidencePath, readE2eEvidence, EVIDENCE_DIR } from '../lib/evidence.mjs';
import { loadProfile } from '../lib/engagement.mjs';
import { resolveProject, reposByRole } from '../lib/project.mjs';
import { parseJUnit } from './spec-coverage.mjs';
import { repoInfo } from './merge-gate.mjs';
import { dirty } from './evidence.mjs';
import { parseCli, UsageError } from './_util.mjs';

const HELP = `Uso: harness e2e <run|report> --change <id> [opciones]

  run      levanta compose.e2e.yaml del front, corre Playwright y, si todo pasa, escribe
           ${EVIDENCE_DIR}e2e-<id>.json en cada repo que tiene la rama feature/<id> (commitéalo)
  report   tabla en Markdown con los resultados de la evidencia commiteada, para el cuerpo del PR

  --change <id>   change-id (el de la rama feature/<id>)
  --api <dir>     repo de la API (por defecto, el de rol api del perfil)
  --schema <dir>  repo de esquema (por defecto, el de rol schema)
  --app <dir>     repo del front (por defecto, el de rol app; si no, el directorio actual)
  --keep          no destruye el ambiente al terminar (para depurar)

Cada repo se prueba en la rama feature/<id> si existe (con el árbol limpio) y, si no, en develop.
Necesita Docker con Compose. No corre en la CI.
`;

const ROLES = [['api', 'E2E_API_DIR'], ['schema', 'E2E_SCHEMA_DIR'], ['app', 'E2E_APP_DIR']];

/** Worktrees del repo: [{path, branch}]; el primero es el checkout principal. */
const worktrees = (root) => git(['worktree', 'list', '--porcelain'], { cwd: root }).split('\n\n').filter(Boolean)
  .map((b) => ({ path: /^worktree (.+)$/m.exec(b)?.[1], branch: /^branch refs\/heads\/(.+)$/m.exec(b)?.[1] }));

const repoName = (dir, root) => repoInfo(dir).name ?? basename(worktrees(root)[0].path);

/** Qué commit de este repo se prueba y, si tiene rama padre, en qué checkout va la evidencia. */
function pick(dir, branch) {
  const root = git(['rev-parse', '--show-toplevel'], { cwd: dir }).trim();
  git(['fetch', '-q', 'origin'], { cwd: root, allowFail: true });
  const local = refExists(`refs/heads/${branch}`, root);
  const remote = refExists(`refs/remotes/origin/${branch}`, root);
  const develop = ['refs/remotes/origin/develop', 'refs/heads/develop'].find((r) => refExists(r, root));
  // Una rama padre ya integrada quedó atrás: lo vigente es develop, y ahí no va evidencia.
  const merged = (ref) => develop && git(['merge-base', '--is-ancestor', ref, develop], { cwd: root, allowFail: true }) !== null;
  const open = [local && `refs/heads/${branch}`, remote && `refs/remotes/origin/${branch}`].filter((r) => r && !merged(r));
  if (!open.length) {
    if (!develop) throw new Error(`${root}: no tiene ${branch} ni develop.`);
    return { root, ref: develop, parent: null };
  }
  const fix = `git -C ${root} switch ${branch}`;
  if (!local) throw new Error(`${root}: ${branch} solo está en origin. Ábrela con \`${fix}\`.`);
  if (remote && git(['rev-list', '--count', `${branch}..origin/${branch}`], { cwd: root }).trim() !== '0') {
    throw new Error(`${root}: la rama local ${branch} está atrasada respecto de origin: actualízala (git pull).`);
  }
  const checkout = worktrees(root).find((w) => w.branch === branch)?.path;
  if (!checkout) throw new Error(`${root}: ${branch} no está abierta en ningún worktree. Usa \`${fix}\`.`);
  const pending = dirty(checkout);
  if (pending.length) throw new Error(`${checkout}: hay cambios sin commitear: ${pending.slice(0, 8).join(', ')}.`);
  return { root, ref: `refs/heads/${branch}`, parent: checkout };
}

/** Copia el árbol commiteado de `ref` a `dest` (sin node_modules ni archivos locales). */
function exportTree(root, ref, dest) {
  const tar = `${dest}.tar`;
  git(['archive', '--format=tar', '-o', tar, ref], { cwd: root });
  mkdirSync(dest);
  execFileSync('tar', ['-xf', tar, '-C', dest]);
  rmSync(tar);
}

function repoDirs(ctx, o) {
  const profile = loadProfile(ctx.env);
  const project = profile.active && !profile.error ? resolveProject(profile) : null;
  const fromProfile = (role) => (project ? reposByRole(project, role)[0]?.path : null);
  const dirs = {};
  for (const [role] of ROLES) {
    const dir = o[role] ? resolve(ctx.cwd, o[role]) : fromProfile(role) ?? (role === 'app' ? ctx.cwd : null);
    if (dir) {
      if (!existsSync(dir)) throw new Error(`No existe el directorio del repo ${role}: ${dir}`);
      dirs[role] = dir;
    }
  }
  return dirs;
}

const KEEP_DAYS = 7;

/** Las trazas de corridas fallidas quedan en la caché: se borran pasada una semana. */
function prune(cache) {
  const limit = Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000;
  for (const entry of readdirSync(cache)) {
    const dir = join(cache, entry);
    try { if (statSync(dir).mtimeMs < limit) rmSync(dir, { recursive: true, force: true }); } catch { /* lo intenta la próxima */ }
  }
}

/** Docker Compose con el proyecto de esta ejecución. */
function composer(ctx, args) {
  const bin = ctx.env.HARNESS_DOCKER_BIN || 'docker';
  return (rest, extra = []) => spawnSync(bin, ['compose', ...extra, ...args, ...rest], { env: ctx.env, stdio: 'inherit' });
}

function runE2e(ctx, o) {
  const fail = (msg) => { ctx.stderr.write(`harness e2e: ${msg}\n`); return 1; };
  const bin = ctx.env.HARNESS_DOCKER_BIN || 'docker';
  const probe = spawnSync(bin, ['compose', 'version'], { env: ctx.env, stdio: 'ignore' });
  if (probe.error || probe.status !== 0) return fail('no puedo usar Docker con Compose (`docker compose version` falló). ¿Está instalado Docker?');
  // `compose version` es solo del cliente: responde aunque el daemon esté caído.
  if (spawnSync(bin, ['info', '--format', '{{.ServerVersion}}'], { env: ctx.env, stdio: 'ignore' }).status !== 0) return fail('Docker no responde (`docker info` falló). ¿Está encendido?');

  const branch = `feature/${o.change}`;
  const picked = Object.entries(repoDirs(ctx, o)).map(([role, dir]) => ({ role, ...pick(dir, branch) }));
  if (!picked.some((p) => p.parent)) return fail(`ningún repo tiene la rama ${branch} con cambios sin integrar en develop: no hay dónde dejar la evidencia.`);

  // Bajo la caché del usuario y no en /tmp: Docker Desktop solo comparte con los contenedores carpetas como el home.
  const cache = join(ctx.env.XDG_CACHE_HOME || join(ctx.env.HOME || homedir(), '.cache'), 'harness', 'e2e');
  mkdirSync(cache, { recursive: true });
  prune(cache);
  const work = mkdtempSync(join(cache, `${o.change}-`));
  const reports = join(work, 'reports');
  mkdirSync(reports);
  let ok = false;
  try {
    const env = { ...ctx.env, E2E_REPORTS_DIR: reports, E2E_UID: String(process.getuid?.() ?? 1000), E2E_GID: String(process.getgid?.() ?? 1000) };
    const tested = {};
    for (const p of picked) {
      const dest = join(work, p.role);
      exportTree(p.root, p.ref, dest);
      tested[repoName(dest, p.root)] = codeHash(p.root, p.ref);
      env[ROLES.find(([r]) => r === p.role)[1]] = dest;
      ctx.stdout.write(`${p.role}: ${p.root} en ${p.ref.replace(/^refs\/(heads|remotes)\//, '')}\n`);
    }
    const file = env.E2E_APP_DIR && join(env.E2E_APP_DIR, 'compose.e2e.yaml');
    if (!file || !existsSync(file)) return fail('el repo del front no tiene compose.e2e.yaml en el commit que se prueba.');

    const project = `e2e-${o.change.toLowerCase()}-${process.pid}`;
    const compose = composer({ ...ctx, env }, ['-p', project, '-f', file]);
    // Ctrl-C: sin esto el proceso muere antes de destruir el ambiente.
    const ignore = () => {};
    process.on('SIGINT', ignore); process.on('SIGTERM', ignore);
    let status;
    const started = Date.now();
    try {
      status = compose(['build']).status;
      if (status === 0) status = compose(['run', '--rm', '-T', 'e2e']).status;
      const seconds = Math.round((Date.now() - started) / 1000);
      const junit = join(reports, 'junit.xml');
      const cases = existsSync(junit) ? parseJUnit(readFileSync(junit, 'utf8'), { time: true }) : [];
      const failed = cases.filter((c) => c.status === 'failed');
      const problem = failed.length ? `fallaron ${failed.length} caso(s): ${failed.slice(0, 5).map((c) => c.name).join('; ')}`
        : status !== 0 ? 'el ambiente o Playwright terminaron con error'
          : !cases.some((c) => c.status === 'passed') ? 'no pasó ningún caso (sin JUnit o sin tests)' : null;
      if (problem) {
        compose(['logs', '--no-color', '--tail', '100']);
        return fail(`${problem}. No se escribe evidencia; trazas en ${reports}`);
      }
      const evidence = `${JSON.stringify({ version: 1, at: new Date().toISOString(), seconds, repos: tested, cases: cases.map((c) => ({ name: c.name, status: c.status, seconds: c.seconds })) }, null, 1)}\n`;
      const written = picked.filter((p) => p.parent).map((p) => join(p.parent, e2eEvidencePath(o.change)));
      for (const path of written) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, evidence); }
      ok = true;
      ctx.stdout.write(`${cases.length} caso(s) en verde. Commitea la evidencia:\n${written.map((w) => `  ${w}`).join('\n')}\n`);
      return 0;
    } finally {
      if (o.keep) ctx.stdout.write(`Ambiente conservado: docker compose -p ${project} down -v\n`);
      else compose(['down', '-v', '--remove-orphans', '--rmi', 'local']);
      process.off('SIGINT', ignore); process.off('SIGTERM', ignore);
    }
  } finally {
    // Si falló, las trazas de Playwright quedan en local; el código exportado se borra siempre.
    for (const d of o.keep ? [] : ok ? [work] : ROLES.map(([r]) => join(work, r))) {
      try { rmSync(d, { recursive: true, force: true }); } catch { ctx.stderr.write(`harness e2e: no pude borrar ${d}\n`); }
    }
  }
}

const cell = (s) => String(s).replace(/\s+/g, ' ').replace(/\|/g, '\\|');
const RESULT = { passed: '✅ pasó', failed: '❌ falló', skipped: '⏭ omitido' };

function report(ctx, o) {
  const root = git(['rev-parse', '--show-toplevel'], { cwd: ctx.cwd }).trim();
  const e = readE2eEvidence(root, o.change);
  if (!e) { ctx.stderr.write(`harness e2e: no hay evidencia E2E commiteada para ${o.change}.\n`); return 1; }
  if (e.repos[repoName(root, root)] !== codeHash(root)) { ctx.stderr.write('harness e2e: el código cambió después del E2E; repite `harness e2e run`.\n'); return 1; }
  ctx.stdout.write([`E2E local del ${e.at}`, '', '| Escenario/caso | Resultado | Segundos |', '|---|---|---|',
    ...e.cases.map((c) => `| ${cell(c.name)} | ${RESULT[c.status] ?? cell(c.status)} | ${c.seconds} |`), ''].join('\n'));
  return 0;
}

export async function run(argv, ctx) {
  try {
    const o = parseCli(argv, { change: { type: 'string' }, api: { type: 'string' }, schema: { type: 'string' }, app: { type: 'string' }, keep: { type: 'boolean' } }, { allowPositionals: true });
    if (o.help) { ctx.stdout.write(HELP); return 0; }
    const [cmd, ...rest] = o._;
    if (!['run', 'report'].includes(cmd) || rest.length) throw new UsageError('Indica run o report.');
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(o.change ?? '')) throw new UsageError('Falta --change <id> (letras, dígitos y guiones).');
    return cmd === 'run' ? runE2e(ctx, o) : report(ctx, o);
  } catch (e) {
    ctx.stderr.write(`harness e2e: ${e.message}\n`);
    return e instanceof UsageError ? 2 : 1;
  }
}
