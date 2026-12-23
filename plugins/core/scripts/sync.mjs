// harness sync: lleva a todos los repos del proyecto los archivos del harness que se copian desde plantillas
// (merge-bot.yml, intent-approval.yml, infra-*.yml) y el pin del CLI (`ref: vX.Y.Z` del checkout de claude-harness en cualquier
// workflow). Una ronda, un PR por repo; antes se hacía a mano con sed, repo por repo.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { git } from '../lib/git.mjs';
import { addWorktree } from '../lib/worktree.mjs';
import { loadProfile } from '../lib/engagement.mjs';
import { resolveProject } from '../lib/project.mjs';
import { parseCli, UsageError, writeJson } from './_util.mjs';
import { render } from './scaffold.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const PLUGIN = join(here, '..');
const HELP = `Uso: harness sync [<repo>...] [--version X.Y.Z] [--base develop] [--check | --apply] [--owner <org>] [--skip-tag-check] [--json]

Alinea los repos con la versión del harness: re-renderiza merge-bot.yml, intent-approval.yml, infra-apply.yml e
infra-plan.yml desde las plantillas
(si el repo ya los tiene) y sube el pin \`ref: vX.Y.Z\` del checkout de claude-harness en el resto de workflows.
Compara contra origin/<base>, no contra tu árbol de trabajo.

  <repo>...          directorios de los repos; sin ellos, los del proyecto activo (HARNESS_PROFILE)
  --version          versión a fijar (por defecto la de este plugin)
  --base             rama base de los repos (por defecto develop)
  (sin modo)         muestra qué cambiaría
  --check            igual, y sale con 1 si algún repo está desalineado (para CI)
  --apply            por repo: worktree temporal, rama chore/harness-<versión>, commit, push y PR hacia <base>.
                     Exige que el tag v<versión> exista en <owner>/claude-harness (si no, aborta: los PRs quedarían en rojo)
  --owner            organización del tag; por defecto la del remoto origin de cada repo
  --skip-tag-check   no comprobar el tag (solo pruebas)
`;

const MANAGED = [
  { path: '.github/workflows/merge-bot.yml', tpl: 'common/.github/workflows/merge-bot.yml' },
  { path: '.github/workflows/intent-approval.yml', tpl: 'docs/.github/workflows/intent-approval.yml' },
  { path: '.github/workflows/infra-apply.yml', tpl: 'tofu/.github/workflows/infra-apply.yml' },
  { path: '.github/workflows/infra-plan.yml', tpl: 'tofu/.github/workflows/infra-plan.yml' },
];
const PIN_RE = /(repository:[^\n]*claude-harness\s*\n\s*ref:\s*)v\d+\.\d+\.\d+/g;

export const pluginVersion = () => JSON.parse(readFileSync(join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8')).version;
const show = (ref, path, cwd) => git(['show', `${ref}:${path}`], { cwd, allowFail: true });

/** Cambios necesarios en un repo (contra `ref`): [{ path, before, after }]. */
export function plan({ cwd, ref, version }) {
  const files = (git(['ls-tree', '-r', '--name-only', ref, '.github/workflows'], { cwd, allowFail: true }) ?? '').split('\n').filter((f) => /\.ya?ml$/.test(f));
  const changes = [];
  for (const path of files) {
    const before = show(ref, path, cwd);
    if (before === null) continue;
    const m = MANAGED.find((x) => x.path === path);
    const after = m ? render(readFileSync(join(PLUGIN, 'templates', m.tpl), 'utf8'), { HARNESS_VERSION: version }) : before.replace(PIN_RE, `$1v${version}`);
    if (after !== before) changes.push({ path, before, after });
  }
  return changes;
}

/** owner/nombre a partir del remoto origin (https o ssh de github.com). */
export function originSlug(cwd) {
  // La URL resuelta (con insteadOf) y, si no es de GitHub (mirror local), la declarada en la configuración.
  for (const args of [['remote', 'get-url', 'origin'], ['config', '--get', 'remote.origin.url']]) {
    const url = (git(args, { cwd, allowFail: true }) ?? '').trim();
    const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?$/.exec(url);
    if (m) return { owner: m[1], name: m[2] };
  }
  return null;
}

const gh = (ctx, args, opts = {}) => spawnSync(ctx.env.HARNESS_GH_BIN || 'gh', args, { encoding: 'utf8', cwd: opts.cwd });

export async function run(argv, ctx) {
  try {
    const o = parseCli(argv, {
      version: { type: 'string' }, base: { type: 'string' }, check: { type: 'boolean' }, apply: { type: 'boolean' },
      owner: { type: 'string' }, 'skip-tag-check': { type: 'boolean' }, json: { type: 'boolean' },
    }, { allowPositionals: true });
    if (o.help) { ctx.stdout.write(HELP); return 0; }
    if (o.check && o.apply) throw new UsageError('--check y --apply son excluyentes.');
    const version = o.version ?? pluginVersion();
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new UsageError(`Versión inválida: ${version}`);
    const base = o.base ?? 'develop';

    let dirs = (o._ ?? []).map((d) => resolve(ctx.cwd, d));
    if (!dirs.length) {
      const profile = loadProfile(ctx.env);
      if (profile.active && !profile.error) dirs = resolveProject(profile).repos.map((r) => r.path).filter(Boolean);
    }
    if (!dirs.length) throw new UsageError('Indica los directorios de los repos o activa un perfil con project.repos (HARNESS_PROFILE).');

    const results = [];
    for (const dir of dirs) {
      const name = basename(dir);
      if (!existsSync(join(dir, '.git'))) { results.push({ repo: name, dir, status: 'error', detail: 'no es un repo git' }); continue; }
      git(['fetch', '-q', 'origin', base], { cwd: dir, allowFail: true });
      const ref = `origin/${base}`;
      if (git(['rev-parse', '--verify', '--quiet', ref], { cwd: dir, allowFail: true }) === null) { results.push({ repo: name, dir, status: 'error', detail: `no existe ${ref}` }); continue; }
      const changes = plan({ cwd: dir, ref, version });
      results.push({ repo: name, dir, status: changes.length ? 'drift' : 'ok', files: changes.map((c) => c.path), changes });
    }

    if (o.apply) {
      const drift = results.filter((r) => r.status === 'drift');
      for (const r of drift) {
        const slug = originSlug(r.dir);
        const owner = o.owner ?? slug?.owner;
        if (!o['skip-tag-check']) {
          if (!owner) { r.status = 'error'; r.detail = 'no pude deducir el owner para comprobar el tag; usa --owner'; continue; }
          const t = gh(ctx, ['api', `repos/${owner}/claude-harness/git/ref/tags/v${version}`]);
          if (t.status !== 0) { r.status = 'error'; r.detail = `el tag v${version} no existe en ${owner}/claude-harness: publícalo y reintenta (los PRs quedarían en rojo)`; continue; }
        }
        const branch = `chore/harness-${version}`;
        let wt;
        try {
          wt = addWorktree(r.dir, { base: `origin/${base}`, branch });
          r.warnings = wt.warnings;
          for (const c of r.changes) { mkdirSync(dirname(join(wt.dir, c.path)), { recursive: true }); writeFileSync(join(wt.dir, c.path), c.after); git(['add', c.path], { cwd: wt.dir }); }
          git(['commit', '-q', '-m', `chore(ci): fija el CLI del harness a v${version}`], { cwd: wt.dir });
          git(['push', '-q', '-u', 'origin', branch], { cwd: wt.dir });
          const pr = gh(ctx, ['pr', 'create', ...(slug ? ['-R', `${slug.owner}/${slug.name}`] : []), '-B', base, '-H', branch, '-t', `chore(ci): fija el CLI del harness a v${version}`,
            '-b', `Alinea los workflows del harness con la versión v${version} (\`harness sync\`):\n${r.files.map((f) => `- \`${f}\``).join('\n')}`], { cwd: wt.dir });
          if (pr.status !== 0) throw new Error(`gh pr create falló: ${(pr.stderr || pr.stdout).trim()}`);
          r.status = 'pr'; r.pr = pr.stdout.trim().split('\n').pop();
        } catch (e) {
          r.status = 'error'; r.detail = String(e.stderr || e.message).trim().split('\n')[0];
        } finally {
          if (wt) { const rm = wt.remove(); if (rm.kept) r.kept = rm.dir; }
        }
      }
    }

    const out = results.map(({ changes, ...rest }) => rest);
    if (o.json) writeJson(ctx.stdout, { version, base, repos: out });
    else {
      ctx.stdout.write(`harness sync → v${version} (base ${base})\n`);
      for (const r of out) {
        const mark = { ok: '✔', drift: '≠', pr: '→', error: '✘' }[r.status];
        ctx.stdout.write(`${mark} ${r.repo}: ${r.status === 'ok' ? 'al día' : r.status === 'drift' ? `desalineado (${r.files.join(', ')})` : r.status === 'pr' ? `PR ${r.pr}` : r.detail}\n`);
        for (const w of r.warnings ?? []) ctx.stdout.write(`    ⚠ ${w}\n`);
        if (r.kept) ctx.stdout.write(`    ⚠ el worktree ${r.kept} se conservó (tiene cambios sin commitear)\n`);
      }
    }
    if (results.some((r) => r.status === 'error')) return 1;
    return o.check && results.some((r) => r.status === 'drift') ? 1 : 0;
  } catch (e) {
    ctx.stderr.write(`harness sync: ${e.message}\n`);
    return e instanceof UsageError ? 2 : 1;
  }
}
