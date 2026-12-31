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
import { readE2eRuns } from '../lib/metrics/e2e.mjs';
import { addEscape, ledgerDir, markBlocks, mergeLedger, readEscapes, readPhase, savePhase } from '../lib/metrics/ledger.mjs';
import { collectRepo } from '../lib/metrics/github.mjs';
import { baseline, buildReport, renderText } from '../lib/metrics/report.mjs';
import { originSlug } from './sync.mjs';
import { parseCli, UsageError, writeJson } from './_util.mjs';

const HELP = `Uso: harness metrics [<repo>...] [--change <KEY>-<n>] [--since AAAA-MM-DD] [--key <KEY>] [--sessions <dir>...] [--json]
     harness metrics escape add --kind secreto|pii|contrato|migracion|defecto --note <texto> [--change <KEY>-<n>]
     harness metrics phase start [<repo>...] --name <n> --since AAAA-MM-DD [--force]
     harness metrics blocks [<repo>...] [--all]
     harness metrics blocks mark <id>... --false|--ok

Por cambio: tokens, duración, tareas, espera por la persona, merges y PR verde; y el estado de las 8 métricas.

  <repo>...      directorios de los repos; sin ellos, los del perfil (project.repos)
  --key          clave del tracker (por defecto la del perfil)
  --sessions     otras raíces cuyas sesiones se leen, además de los repos y la raíz del perfil

  phase start    fija desde cuándo se mide la fase y guarda su línea base (medianas de lo cerrado antes)
  blocks         bloqueos de los hooks por revisar, con su detalle; --all incluye los anteriores a la fase
  blocks mark    veredicto de una persona: --false si no debió bloquear, --ok si estuvo bien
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

function listBlocks(ctx, blocks, details, phase) {
  const pending = blocks.filter((b) => !b.verdict && (!phase || (b.ts && Date.parse(b.ts) >= Date.parse(phase.since))));
  if (!pending.length) { ctx.stdout.write('Sin bloqueos por revisar.\n'); return 0; }
  for (const b of pending) {
    const d = details.get(b.id);
    const target = d?.target.replace(/\s+/g, ' ').slice(0, 300);
    ctx.stdout.write(`${b.id}  ${b.ts?.slice(0, 10) ?? 'sin fecha'}  ${b.tool ?? '?'}  ${b.rule}\n    ${d ? target || d.reason : 'detalle no disponible: la sesión ya no existe'}\n`);
  }
  ctx.stdout.write(`\n${pending.length} por revisar. Marca cada uno: harness metrics blocks mark <id>... --false (no debió bloquear) | --ok\n`);
  return 0;
}

function startPhase(ctx, ledger, o, closed, errors) {
  if (errors.length) {
    ctx.stderr.write(`harness metrics: no se inició la fase, la línea base quedaría incompleta:\n${errors.map((e) => `  - ${e}`).join('\n')}\n`);
    return 1;
  }
  const phase = { name: o.name.trim(), since: o.since, baseline: baseline(closed, o.since) };
  savePhase(ledger, phase, { force: o.force });
  const { tokens, greenMs, count } = phase.baseline;
  ctx.stdout.write(`Fase «${phase.name}» desde ${phase.since}. Línea base (${count} cambios cerrados antes; se necesitan 5): ${tokens === null ? 'sin datos de tokens' : `${Math.round(tokens)} tokens de salida por cambio`}, ${greenMs === null ? 'sin datos de PR verde' : `PR verde en ${Math.round(greenMs / 60000)} min`}.\n`);
  return 0;
}

export async function run(argv, ctx) {
  try {
    const o = parseCli(argv, {
      change: { type: 'string' }, since: { type: 'string' }, key: { type: 'string' }, sessions: { type: 'string', multiple: true },
      json: { type: 'boolean' }, kind: { type: 'string' }, note: { type: 'string' }, name: { type: 'string' },
      force: { type: 'boolean' }, all: { type: 'boolean' }, false: { type: 'boolean' }, ok: { type: 'boolean' },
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

    let command = null;
    let targets = o._;
    if (targets[0] === 'blocks') {
      if (targets[1] === 'mark') {
        const marked = targets.slice(2);
        if (!marked.length || Boolean(o.false) === Boolean(o.ok)) throw new UsageError('Uso: harness metrics blocks mark <id>... --false|--ok');
        markBlocks(ledger, marked, o.false ? 'falso' : 'correcto');
        ctx.stdout.write(`${marked.length} bloqueo(s) revisado(s).\n`);
        return 0;
      }
      command = 'blocks';
      targets = targets.slice(1);
    } else if (targets[0] === 'phase') {
      if (targets[1] !== 'start' || !o.name?.trim() || !o.since) throw new UsageError('Uso: harness metrics phase start --name <n> --since AAAA-MM-DD');
      if (Date.parse(o.since) > Date.now()) throw new UsageError('--since no puede ser una fecha futura.');
      const prev = readPhase(ledger);
      if (prev && !o.force) throw new UsageError(`Ya hay una fase iniciada (${prev.name}, desde ${prev.since}); usa --force para reemplazarla.`);
      command = 'phase';
      targets = targets.slice(2);
    }

    let repos = targets.map((d) => ({ dir: resolve(ctx.cwd, d) }));
    if (!repos.length) repos = (project?.repos ?? []).filter((r) => r.path).map((r) => ({ dir: r.path, role: r.role }));
    if (!repos.length) throw new UsageError('Indica los directorios de los repos o activa un perfil con project.repos (HARNESS_PROFILE).');
    for (const r of repos) {
      r.name = basename(r.dir);
      r.role ??= project?.repos.find((p) => p.path === r.dir)?.role ?? roleOf(r.dir);
    }

    const roots = [profile?.root, ...repos.map((r) => r.dir), ...(o.sessions ?? []).map((d) => resolve(ctx.cwd, expandHome(d)))].filter(Boolean);
    const sessions = readSessions(config, roots, key);
    const stored = mergeLedger(ledger, sessions);
    const phase = readPhase(ledger);
    if (command === 'blocks') return listBlocks(ctx, stored.blocks, sessions.blockDetails, o.all ? null : phase);

    const gh = (args, { binary = false } = {}) => spawnSync(ctx.env.HARNESS_GH_BIN || 'gh', args, { encoding: binary ? 'buffer' : 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const hasHub = repos.some((r) => r.role === 'specs');
    const collected = repos.map((r) => {
      const origin = existsSync(r.dir) ? originSlug(r.dir) : null;
      if (!origin) return { name: r.name, role: r.role, prs: [], ci: [], deploys: [], errors: ['no es un repo con origin en GitHub'] };
      return { name: r.name, role: r.role, ...collectRepo(gh, `${origin.owner}/${origin.name}`, { key, role: r.role, intent: !hasHub || r.role === 'specs' }) };
    });

    const report = buildReport({
      ...stored, escapes: readEscapes(ledger), repos: collected, change: o.change,
      ...(command === 'phase' ? {} : { since: o.since, phase, e2e: readE2eRuns(repos.map((r) => r.dir)) }),
      sessionStats: { bad: sessions.bad, lines: sessions.lines, noOrigin: sessions.noOrigin },
    });
    const { closed } = report;
    delete report.closed; // solo sirve para la línea base
    if (command === 'phase') return startPhase(ctx, ledger, o, closed, collected.flatMap((r) => r.errors.map((e) => `${r.name}: ${e}`)));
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
