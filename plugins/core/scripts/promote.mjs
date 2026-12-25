// harness promote: release del producto con una sola aprobación (release-promotion). Lo llaman los workflows del
// repo de infra (candidate, deploy) y cd-prod.yml de cada repo (verify).
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseCli, UsageError } from './_util.mjs';
import { toEnvLock } from '../lib/promote/lock.mjs';
import { verify, parseApprovers } from '../lib/promote/verify.mjs';

const HELP = `Uso: harness promote <verify> [opciones]

Un release del producto: releases/<env>.lock del repo de infra, aprobado al mergear su PR hacia main.

  verify     en cada repo, antes de pedir credenciales: comprueba que el release esté vigente y que lo haya mergeado
             una persona de prod-approvers; escribe el lock para desplegar. Exit 0 aprobado, 1 rechazado
      --release-repo <owner/repo> --release <commit> --env <prod|staging> --repo <este repo> --approvers <archivo> --out <lock>

GitHub se consulta con \`gh\` y GH_TOKEN.
`;

/** `gh api <path>` con JSON; lanza si GitHub falla. */
const ghApi = (ctx, env = ctx.env) => (path, args = []) => {
  const r = spawnSync(ctx.env.HARNESS_GH_BIN || 'gh', ['api', path, ...args], { encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`GitHub no respondió a ${path}: ${(r.stderr || r.error?.message || '').trim().split('\n')[0]}`);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
};

const need = (o, ...names) => { for (const n of names) if (!o[n]) throw new UsageError(`Falta --${n}.`); };
const str = { type: 'string' };

const COMMANDS = {
  async verify(argv, ctx) {
    const o = parseCli(argv, { 'release-repo': str, release: str, env: str, repo: str, approvers: str, out: str });
    need(o, 'release-repo', 'release', 'env', 'repo', 'approvers', 'out');
    const approvers = parseApprovers(readFileSync(resolve(ctx.cwd, o.approvers), 'utf8'));
    const r = verify({ api: ghApi(ctx), releaseRepo: o['release-repo'], release: o.release, env: o.env, repo: o.repo, approvers });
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
