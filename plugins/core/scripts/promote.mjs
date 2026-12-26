// harness promote: release del producto con una sola aprobación (release-promotion). Lo llaman los workflows del
// repo de infra (candidate, deploy) y cd-prod.yml de cada repo (verify).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { spawnSync } from 'node:child_process';
import { parseCli, UsageError } from './_util.mjs';
import { toEnvLock, parseLock, parseRelease, parseStagingLock, renderLock, COMMIT_RE, ENVS } from '../lib/promote/lock.mjs';
import { verify, parseApprovers } from '../lib/promote/verify.mjs';
import { buildCandidate, lastDeployProblem } from '../lib/promote/candidate.mjs';
import { deployAll, correctionLock, runTitle } from '../lib/promote/deploy.mjs';

const HELP = `Uso: harness promote <candidate|deploy|verify> [opciones]

Un release del producto: releases/<env>.lock del repo de infra, aprobado al mergear su PR hacia main.

  verify     en cada repo, antes de pedir credenciales: comprueba que el release esté vigente y que lo haya mergeado
             una persona de prod-approvers; escribe el lock para desplegar. Exit 0 aprobado, 1 rechazado
      --release-repo <owner/repo> --release <commit> --env <prod|staging> --repo <este repo> --approvers <archivo> --out <lock>

  candidate  en el repo de infra: arma el release con lo que está en staging (deploy/release.yaml lista los repos en
             orden). Exit 0 listo, 3 sin cambios, 1 con problemas
      --env <prod|staging> --out <lock> --body <archivo.md> [--force: continuar aunque el despliegue
        anterior fallara, si el lock coincide con lo que corre]
  deploy     en el repo de infra, al mergear: lanza cd-prod.yml de cada repo en orden y espera. Solo lo corre la CI.
             Exit 0 listo, 1 falló (escribe --correction con lo que quedó corriendo), 3 resultado incierto
      --env <prod|staging> --release <commit> --request <id> --previous <lock anterior> --correction <archivo>

GitHub se consulta con \`gh\`: GH_TOKEN lee código y PRs; en candidate y deploy, HARNESS_ACTIONS_TOKEN lee y lanza
workflows de los repos del release y GITHUB_TOKEN lee el repo de infra (GITHUB_REPOSITORY).
`;

/** Ejecuta `gh`; lanza si falla. `token` reemplaza a GH_TOKEN. */
function gh(ctx, args, { token, input } = {}) {
  const env = { ...process.env, ...ctx.env, ...(token === undefined ? {} : { GH_TOKEN: token }) };
  const r = spawnSync(ctx.env.HARNESS_GH_BIN || 'gh', args, { encoding: 'utf8', env, input, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`GitHub no respondió a ${args[1]}: ${(r.stderr || r.error?.message || '').trim().split('\n')[0]}`);
  return r.stdout;
}
const ghApi = (ctx, token) => (path) => JSON.parse(gh(ctx, ['api', path], { token }));

/** Repo de infra donde corre el workflow: su nombre y los componentes del release. */
function coordinator(ctx) {
  const [owner, name] = (ctx.env.GITHUB_REPOSITORY ?? '').split('/');
  if (!owner || !name) throw new UsageError('Falta GITHUB_REPOSITORY: este subcomando corre en el repo de infra.');
  if (!ctx.env.HARNESS_ACTIONS_TOKEN) throw new UsageError('Falta HARNESS_ACTIONS_TOKEN.');
  return { owner, self: `${owner}/${name}`, components: parseRelease(readFileSync(join(ctx.cwd, 'deploy', 'release.yaml'), 'utf8')) };
}
const checkEnv = (env) => { if (!ENVS.includes(env)) throw new UsageError(`--env debe ser ${ENVS.join(' o ')}.`); };
const readLock = (path) => (existsSync(path) ? parseLock(readFileSync(path, 'utf8')) : null);

const need = (o, ...names) => { for (const n of names) if (!o[n]) throw new UsageError(`Falta --${n}.`); };
const str = { type: 'string' };
const LIMIT_MS = 50 * 60_000; // el token de la App dura una hora

const COMMANDS = {
  async candidate(argv, ctx) {
    const o = parseCli(argv, { env: str, out: str, body: str, force: { type: 'boolean' } });
    need(o, 'env', 'out', 'body');
    checkEnv(o.env);
    const { owner, self, components } = coordinator(ctx);
    const token = ctx.env.HARNESS_ACTIONS_TOKEN;
    const actions = ghApi(ctx, token); const own = ghApi(ctx, ctx.env.GITHUB_TOKEN); const read = ghApi(ctx, ctx.env.GH_TOKEN);
    const lockPath = join(ctx.cwd, 'releases', `${o.env}.lock`);
    const pending = lastDeployProblem({
      env: o.env,
      runs: own(`repos/${self}/actions/workflows/release-deploy.yml/runs?branch=main&per_page=30`).workflow_runs,
      force: o.force,
      correction: own(`repos/${self}/pulls?state=open&head=${owner}:release/correccion-${o.env}`)[0]?.number,
      files: (sha) => (own(`repos/${self}/commits/${sha}`).files ?? []).map((f) => f.filename),
    });
    const r = buildCandidate({
      env: o.env, components, previous: readLock(lockPath), forced: o.force, rehearsal: Number(ctx.env.GITHUB_RUN_ID) || undefined,
      runs: (c) => actions(`repos/${owner}/${c.repo}/actions/workflows/${c.staging}/runs?per_page=100`).workflow_runs,
      artifact: (c, run) => {
        const list = actions(`repos/${owner}/${c.repo}/actions/runs/${run.id}/artifacts?name=release-lock`).artifacts;
        if (!list.length) return null;
        if (list.every((a) => a.expired)) return { expired: true };
        const dir = mkdtempSync(join(tmpdir(), 'release-lock-'));
        try {
          gh(ctx, ['run', 'download', String(run.id), '-R', `${owner}/${c.repo}`, '-n', 'release-lock', '-D', dir], { token });
          return { lock: parseStagingLock(readFileSync(join(dir, 'release.lock'), 'utf8')) };
        } finally { rmSync(dir, { recursive: true, force: true }); }
      },
      commits: (c, from, to) => {
        const cmp = read(`repos/${owner}/${c.repo}/compare/${from}...${to}`);
        return { messages: cmp.commits.map((x) => x.commit.message), truncated: cmp.total_commits > cmp.commits.length };
      },
    });
    const problems = [...(pending ? [pending] : []), ...r.problems];
    if (problems.length) { ctx.stderr.write(`No se puede armar el release:\n${problems.map((p) => `- ${p}`).join('\n')}\n`); return 1; }
    if (!r.changed.length) { ctx.stdout.write(`Sin cambios respecto de releases/${o.env}.lock.\n`); return 3; }
    const out = resolve(ctx.cwd, o.out);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, renderLock(r.lock));
    writeFileSync(resolve(ctx.cwd, o.body), r.body);
    ctx.stdout.write(r.body);
    return 0;
  },
  async deploy(argv, ctx) {
    const o = parseCli(argv, { env: str, release: str, request: str, previous: str, correction: str });
    need(o, 'env', 'release', 'request', 'previous', 'correction');
    checkEnv(o.env);
    if (!COMMIT_RE.test(o.release)) throw new UsageError('--release debe ser un commit completo (40 hex).');
    if (!/^[0-9-]{1,40}$/.test(o.request)) throw new UsageError('--request solo admite dígitos y guiones.');
    const { owner, self, components } = coordinator(ctx);
    const token = ctx.env.HARNESS_ACTIONS_TOKEN;
    const lock = parseLock(readFileSync(join(ctx.cwd, 'releases', `${o.env}.lock`), 'utf8'));
    const previous = readLock(resolve(ctx.cwd, o.previous));
    const blob = (ref) => ghApi(ctx, ctx.env.GITHUB_TOKEN)(`repos/${self}/contents/releases/${o.env}.lock?ref=${ref}`).sha;
    const current = () => blob(o.release) === blob('main');
    if (!current()) throw new Error(`${o.release} no es el release vigente de ${o.env}: no se despliega ni se corrige nada.`);
    const workflow = (c) => `repos/${owner}/${c.repo}/actions/workflows/${c.prod}`;
    const prodRuns = (c) => ghApi(ctx, token)(`${workflow(c)}/runs?event=workflow_dispatch&branch=main&per_page=100`).workflow_runs;
    const r = await deployAll({
      components, lock, release: o.release, env: o.env, request: o.request, limitMs: LIMIT_MS, sleep: ctx.sleep ?? sleep, now: Date.now,
      log: (m) => ctx.stdout.write(`${m}\n`),
      dispatch: (c, inputs) => gh(ctx, ['api', `${workflow(c)}/dispatches`, '-X', 'POST', '--input', '-'], { token, input: JSON.stringify({ ref: 'main', inputs }) }),
      findRun: (c, title) => prodRuns(c).find((x) => x.display_title === title) ?? null,
    });
    if (r.status === 'ok') { ctx.stdout.write('Release desplegado.\n'); return 0; }
    if (r.status === 'uncertain') { ctx.stderr.write(`No se sabe cómo terminó ${r.failed}: se agotó el tiempo o su corrida se canceló, y el despliegue puede seguir en curso. Revísala y relanza este job.\n`); return 3; }
    if (!current()) throw new Error(`Falló ${r.failed}, pero ya hay otro release de ${o.env} en main: no se corrige el lock.`);
    // Un intento anterior de esta misma corrida pudo desplegar componentes a los que este no llegó.
    const attempts = runTitle(o.env, o.release, o.request.replace(/\d+$/, ''));
    const earlier = components.filter((c) => !r.done.includes(c.name) && lock.components[c.name]
      && prodRuns(c).some((x) => x.display_title.startsWith(attempts) && x.conclusion === 'success')).map((c) => c.name);
    writeFileSync(resolve(ctx.cwd, o.correction), renderLock(correctionLock(lock, previous, components, [...r.done, ...earlier])));
    ctx.stderr.write(`Falló ${r.failed}. Desplegado antes de la falla: ${r.done.join(', ') || 'nada'}.\n`);
    return 1;
  },
  async verify(argv, ctx) {
    const o = parseCli(argv, { 'release-repo': str, release: str, env: str, repo: str, approvers: str, out: str });
    need(o, 'release-repo', 'release', 'env', 'repo', 'approvers', 'out');
    const approvers = parseApprovers(readFileSync(resolve(ctx.cwd, o.approvers), 'utf8'));
    const r = verify({ api: ghApi(ctx, ctx.env.GH_TOKEN), releaseRepo: o['release-repo'], release: o.release, env: o.env, repo: o.repo, approvers });
    writeFileSync(resolve(ctx.cwd, o.out), toEnvLock(r.entry));
    ctx.stdout.write(`Release aprobado por ${r.by} en ${o['release-repo']}#${r.pr}: ${r.name} ${r.entry.version}.\n`);
    return 0;
  },
};

export async function run(argv, ctx) {
  const [name, ...rest] = argv;
  try {
    if (name === '--help' || name === '-h' || rest.includes('--help')) { ctx.stdout.write(HELP); return 0; }
    if (!Object.hasOwn(COMMANDS, name ?? '')) throw new UsageError(`Subcomando desconocido: ${name ?? '(ninguno)'}.`);
    return await COMMANDS[name](rest, ctx);
  } catch (e) {
    ctx.stderr.write(`harness promote: ${e.message}\n${e instanceof UsageError ? `\n${HELP}` : ''}`);
    return e instanceof UsageError ? 2 : 1;
  }
}
