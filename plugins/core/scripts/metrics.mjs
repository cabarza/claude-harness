// harness metrics: tokens, duraciones, esperas y estado de las métricas de fase (acuerdo §23).
// Solo lee: sesiones de Claude Code y GitHub. Escribe únicamente su registro, fuera de los repos.
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { expandHome, loadProfile } from '../lib/engagement.mjs';
import { KEY_RE, resolveProject } from '../lib/project.mjs';
import { parseYaml } from '../lib/yaml-lite.mjs';
import { projectSlug, readSessions } from '../lib/metrics/sessions.mjs';
import { addEscape, ledgerDir, mergeLedger, readEscapes } from '../lib/metrics/ledger.mjs';
import { collectRepo } from '../lib/metrics/github.mjs';
import { buildReport, renderText } from '../lib/metrics/report.mjs';
import { originSlug } from './sync.mjs';
import { parseCli, UsageError, writeJson } from './_util.mjs';

const HELP = `Uso: harness metrics [<repo>...] [--change <KEY>-<n>] [--since AAAA-MM-DD] [--key <KEY>] [--sessions <dir>...] [--json]
     harness metrics escape add --kind secreto|pii|contrato|migracion|defecto --note <texto> [--change <KEY>-<n>]

Por cambio: tokens, duración, tareas, espera por la persona, merges y PR verde; y el estado de las 8 métricas.

  <repo>...      directorios de los repos; sin ellos, los del perfil (project.repos)
  --key          clave del tracker (por defecto la del perfil)
  --sessions     otras raíces cuyas sesiones se leen, además de los repos y la raíz del perfil
`;

function roleOf(dir) {
  const file = join(dir, '.harness', 'client.yaml');
  if (!existsSync(file)) return 'other';
  try { return parseYaml(readFileSync(file, 'utf8'))?.repo?.role ?? 'other'; } catch { return 'other'; }
}

/** Sin perfil no se sabe cuál es la raíz: la carpeta que agrupa los repos puede tener otros clientes. */
function unreadParent(config, repos, roots) {
  const parents = new Set(repos.map((r) => dirname(r.dir)));
  if (repos.length < 2 || parents.size !== 1) return null;
  const [parent] = parents;
  return !roots.includes(parent) && existsSync(join(config, 'projects', projectSlug(parent))) ? parent : null;
}

export async function run(argv, ctx) {
  try {
    const o = parseCli(argv, {
      change: { type: 'string' }, since: { type: 'string' }, key: { type: 'string' }, sessions: { type: 'string', multiple: true },
      json: { type: 'boolean' }, kind: { type: 'string' }, note: { type: 'string' },
    }, { allowPositionals: true });
    if (o.help) { ctx.stdout.write(HELP); return 0; }

    const loaded = loadProfile(ctx.env);
    const profile = loaded.active && !loaded.error ? loaded : null;
    if (loaded.error) ctx.stderr.write(`harness metrics: ${loaded.error}\n`);
    const project = profile ? resolveProject(profile) : null;
    const key = o.key ?? project?.key;
    if (!key || !KEY_RE.test(key)) throw new UsageError('Falta la clave del proyecto: usa --key o un perfil con project.key.');
    const client = profile?.client ?? key.toLowerCase();
    const config = ctx.env.CLAUDE_CONFIG_DIR ? expandHome(ctx.env.CLAUDE_CONFIG_DIR) : join(homedir(), '.claude');
    const ledger = ledgerDir(ctx.env, client);

    if (o._[0] === 'escape') {
      if (o._[1] !== 'add') throw new UsageError('Uso: harness metrics escape add --kind <tipo> --note <texto>');
      const entry = addEscape(ledger, { kind: o.kind, note: o.note, change: o.change ?? null });
      ctx.stdout.write(`Escape registrado (${entry.kind}).\n`);
      return 0;
    }
    if (o.since && !(/^\d{4}-\d{2}-\d{2}$/.test(o.since) && !Number.isNaN(Date.parse(o.since)))) throw new UsageError('--since debe ser AAAA-MM-DD.');

    let repos = o._.map((d) => ({ dir: resolve(ctx.cwd, d) }));
    if (!repos.length) repos = (project?.repos ?? []).filter((r) => r.path).map((r) => ({ dir: r.path, role: r.role }));
    if (!repos.length) throw new UsageError('Indica los directorios de los repos o activa un perfil con project.repos (HARNESS_PROFILE).');
    for (const r of repos) {
      r.name = basename(r.dir);
      r.role ??= project?.repos.find((p) => p.path === r.dir)?.role ?? roleOf(r.dir);
    }

    const roots = [profile?.root, ...repos.map((r) => r.dir), ...(o.sessions ?? []).map((d) => resolve(ctx.cwd, expandHome(d)))].filter(Boolean);
    const sessions = readSessions(config, roots, key);
    const stored = mergeLedger(ledger, sessions);

    const gh = (args) => spawnSync(ctx.env.HARNESS_GH_BIN || 'gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const hasHub = repos.some((r) => r.role === 'specs');
    const collected = repos.map((r) => {
      const origin = existsSync(r.dir) ? originSlug(r.dir) : null;
      if (!origin) return { name: r.name, role: r.role, prs: [], ci: [], deploys: [], errors: ['no es un repo con origin en GitHub'] };
      return { name: r.name, role: r.role, ...collectRepo(gh, `${origin.owner}/${origin.name}`, { key, role: r.role, intent: !hasHub || r.role === 'specs' }) };
    });

    const report = buildReport({
      ...stored, escapes: readEscapes(ledger), repos: collected, since: o.since, change: o.change,
      sessionStats: { bad: sessions.bad, lines: sessions.lines, noOrigin: sessions.noOrigin },
    });
    const parent = profile ? null : unreadParent(config, repos, roots);
    if (parent) report.warnings.push(`Hay sesiones en ${parent} que no se leyeron; si es la raíz del proyecto, pásala con --sessions.`);
    if (!sessions.lines) report.warnings.push('No se leyó ninguna sesión: indica la raíz del proyecto con --sessions.');
    if (o.json) writeJson(ctx.stdout, report);
    else ctx.stdout.write(renderText(report));
    return 0;
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    ctx.stderr.write(`harness metrics: ${err.message}\n\n${HELP}`);
    return 2;
  }
}
