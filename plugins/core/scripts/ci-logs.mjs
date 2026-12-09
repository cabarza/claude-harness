// harness ci-logs: trae solo el paso fallido de la última ejecución de CI y lo trunca (acuerdo §7, §22).
// MVP: GitHub Actions vía `gh`. Ahorra tokens: nunca vuelca el log completo.
import { execFileSync } from 'node:child_process';
import { currentBranch } from '../lib/git.mjs';
import { redact } from '../lib/audit.mjs';

const HELP = `Uso: harness ci-logs [--run <id>] [--branch <rama>] [--max-lines <n>] [--json]

Busca la última ejecución fallida de la rama (por defecto, la actual), descarga solo
los pasos fallidos (gh run view --log-failed) y devuelve las líneas de error con contexto
más la cola del log, truncado a --max-lines (por defecto 150).
`;

const ERROR_RE = /(error|fail(ed|ure)?|exception|assert|expected|received|✖|×|ERR!|panic|denied|timed? ?out|exit code [1-9])/i;

/** Selecciona líneas relevantes: cada error con 3 líneas de contexto + la cola, sin duplicar. */
export function summarize(log, maxLines = 150) {
  const lines = String(log ?? '').split('\n').map((l) => l.replace(/^[^\t]*\t[^\t]*\t\d{4}-\d\d-\d\dT[\d:.]+Z\s?/, ''));
  if (lines.length <= maxLines) return { lines, truncated: false, total: lines.length };
  const keep = new Set();
  lines.forEach((l, i) => { if (ERROR_RE.test(l)) for (let j = Math.max(0, i - 3); j <= Math.min(lines.length - 1, i + 3); j++) keep.add(j); });
  const tail = Math.floor(maxLines / 3);
  for (let i = lines.length - tail; i < lines.length; i++) keep.add(i);
  let idx = [...keep].sort((a, b) => a - b);
  if (idx.length > maxLines) idx = [...idx.slice(0, maxLines - tail), ...idx.slice(-tail)];
  const out = [];
  let prev = -1;
  for (const i of idx) { if (prev !== -1 && i !== prev + 1) out.push('…'); out.push(lines[i]); prev = i; }
  return { lines: out, truncated: true, total: lines.length };
}

const defaultGh = (args, cwd) => execFileSync('gh', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });

export async function run(argv, ctx) {
  if (argv.includes('--help') || argv.includes('-h')) { ctx.stdout.write(HELP); return 0; }
  const opt = (n) => { const i = argv.indexOf(n); return i !== -1 ? argv[i + 1] : undefined; };
  const gh = ctx.gh ?? defaultGh;
  const maxLines = Number(opt('--max-lines') ?? 150);
  let runId = opt('--run');
  let meta = null;
  try {
    if (!runId) {
      const branch = opt('--branch') ?? currentBranch(ctx.cwd);
      if (!branch) { ctx.stderr.write('No se pudo determinar la rama; usa --branch o --run.\n'); return 2; }
      const runs = JSON.parse(gh(['run', 'list', '--branch', branch, '--limit', '10', '--json', 'databaseId,status,conclusion,workflowName,headSha,url'], ctx.cwd));
      meta = runs.find((r) => r.conclusion === 'failure') ?? null;
      if (!meta) {
        const pending = runs.find((r) => r.status !== 'completed');
        ctx.stdout.write(pending ? `Sin fallos; hay una ejecución en curso (${pending.workflowName}).\n` : `Sin ejecuciones fallidas recientes en ${branch}.\n`);
        return 0;
      }
      runId = String(meta.databaseId);
    }
    const log = gh(['run', 'view', runId, '--log-failed'], ctx.cwd);
    const s = summarize(redact(log), maxLines);
    if (argv.includes('--json')) {
      ctx.stdout.write(`${JSON.stringify({ run: runId, workflow: meta?.workflowName ?? null, url: meta?.url ?? null, ...s }, null, 2)}\n`);
    } else {
      ctx.stdout.write(`Run ${runId}${meta ? ` (${meta.workflowName}) ${meta.url}` : ''}${s.truncated ? ` — ${s.lines.length}/${s.total} líneas` : ''}\n`);
      ctx.stdout.write(`${s.lines.join('\n')}\n`);
    }
    return 0;
  } catch (err) {
    ctx.stderr.write(`harness ci-logs: ${String(err.stderr || err.message).trim().split('\n')[0]}\n`);
    return 1;
  }
}
