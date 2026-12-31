// Datos de GitHub para `harness metrics`. Solo lectura, vía `gh`. Lo que no se puede leer queda en `errors`.
import { parseJUnit } from '../../scripts/spec-coverage.mjs';
import { unzip } from '../unzip.mjs';

const LIMIT = 1000;
const DEPLOY_WORKFLOW = /deploy|^cd-|web|staging/i;

const OFF = /^aws: .*An error occurred \(InvalidInstanceId\) when calling the SendCommand operation|^An error occurred \(InvalidInstanceId\) when calling the SendCommand operation/;

/** ¿Lo primero que hizo el despliegue fue chocar con el servidor apagado? Si antes corrió o falló algo, no se descarta. */
function serverOff(log) {
  const lines = String(log).split('\n').map((l) => l.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '').trim());
  const at = lines.findIndex((l) => OFF.test(l));
  if (at < 0 || lines.slice(0, at).some((l) => l.startsWith('##[error]'))) return false;
  const start = lines.lastIndexOf('##[endgroup]', at);
  return start >= 0 && lines.slice(start + 1, at).every((l) => !l);
}

export function changeOfBranch(branch, key) {
  const m = new RegExp(`^feature/(${key}-\\d+)(?![0-9A-Za-z])(.*)$`).exec(branch ?? '');
  if (!m) return null;
  const [slug, part = null] = m[2].split('--');
  return { change: m[1], part, archive: slug.endsWith('-archive') };
}

export function collectRepo(gh, slug, { key, role, intent = role === 'specs' }) {
  const errors = [];
  const notes = []; // no impiden calcular: se muestran como aviso
  const call = (args) => {
    const r = gh(args);
    if (r.status === 0) return r.stdout;
    errors.push(`gh ${args.slice(0, 2).join(' ')} (${slug}): ${String(r.stderr || r.error?.message || r.status).trim().split('\n')[0]}`);
    return null;
  };
  const json = (args, fallback) => {
    const out = call(args);
    if (out === null) return fallback;
    try { return JSON.parse(out); } catch {
      errors.push(`gh ${args.slice(0, 2).join(' ')} (${slug}): respuesta ilegible.`);
      return fallback;
    }
  };
  const list = (args) => {
    const rows = json([...args, '-R', slug, '--limit', String(LIMIT)], []);
    if (rows.length >= LIMIT) errors.push(`gh ${args.slice(0, 2).join(' ')} (${slug}): llegó al límite de ${LIMIT}; faltan datos.`);
    return rows;
  };

  const prs = [];
  for (const raw of list(['pr', 'list', '--state', 'all', '--json', 'number,headRefName,baseRefName,state,createdAt,mergedAt,mergedBy'])) {
    const branch = changeOfBranch(raw.headRefName, key);
    if (!branch) continue;
    const parent = branch.part === null;
    const detail = json(['pr', 'view', String(raw.number), '-R', slug, '--json', 'commits,comments'], {});
    const bot = (detail.comments ?? []).filter((c) => c.body?.includes('<!-- merge-bot -->'));
    const line = /([✔✘]) \*\*escenarios:\*\*/.exec(bot.at(-1)?.body ?? '');
    let intentApprovedAt = null;
    if (intent && parent) {
      const out = call(['api', `repos/${slug}/issues/${raw.number}/timeline`, '--paginate', '--jq',
        '.[] | select(.event == "labeled" and .label.name == "intent-approved") | .created_at']);
      intentApprovedAt = out?.split('\n').filter(Boolean).sort()[0] ?? null;
    }
    prs.push({
      repo: slug, role, number: raw.number, ...branch, branch: raw.headRefName, base: raw.baseRefName,
      state: raw.state, createdAt: raw.createdAt, mergedAt: raw.mergedAt || null,
      byBot: raw.mergedAt ? Boolean(raw.mergedBy?.is_bot || raw.mergedBy?.login?.startsWith('app/')) : null,
      firstCommitAt: (detail.commits ?? []).map((c) => c.authoredDate).sort()[0] ?? null,
      intentApprovedAt, scenarios: line ? line[1] === '✔' : null,
    });
  }

  /** Por qué un job fallido no llegó al servidor; null si llegó o si no se puede saber. */
  const missed = (job) => {
    if (!job.runner_id && !job.steps?.length) return 'no-iniciado';
    const r = gh(['api', `repos/${slug}/actions/jobs/${job.id}/logs`]);
    if (r.status === 0) return serverOff(r.stdout) ? 'servidor-apagado' : null;
    notes.push(`no se pudo leer el log del despliegue ${job.id}; cuenta como falla (${String(r.stderr || r.error?.message || r.status).trim().split('\n')[0]}).`);
    return null;
  };

  /** Lo que falle aquí no invalida las demás métricas: la corrida cuenta como inestable, con aviso. */
  const soft = (args) => { const r = gh(args); try { return r.status === 0 ? JSON.parse(r.stdout) : {}; } catch { return {}; } };

  /** Resultados de las pruebas de un intento: [{name, status}]; [] si no llegó a correrlas; null si no se puede saber. */
  const attemptCases = (id, attempt, artifacts) => {
    if (artifacts.length) {
      const cases = [];
      for (const a of artifacts) {
        const r = a.expired ? { status: 1 } : gh(['api', `repos/${slug}/actions/artifacts/${a.id}/zip`], { binary: true });
        if (r.status !== 0) return null;
        try { cases.push(...unzip(r.stdout, (f) => f.endsWith('.xml')).flatMap((f) => parseJUnit(f.text))); } catch { return null; }
      }
      return cases.length ? cases.map((c) => ({ name: c.classname && !c.name.startsWith(c.classname) ? `${c.classname} ${c.name}` : c.name, status: c.status })) : null;
    }
    if (attempt.conclusion === 'cancelled') return [];
    const steps = (soft(['api', `repos/${slug}/actions/runs/${id}/attempts/${attempt.n}/jobs?per_page=100`]).jobs ?? [])
      .filter((j) => j.conclusion === 'failure').flatMap((j) => j.steps ?? []).filter((s) => /^Run (task|pnpm (run |test)|npm (run |test))/.test(s.name));
    return steps.length && steps.every((s) => s.conclusion === 'skipped') ? [] : null;
  };

  /** ¿La corrida pasó al relanzarla porque una prueba es inestable? null si no; {tests, unread} si sí o si no se puede saber. */
  const flakyOf = (run) => {
    if (run.conclusion !== 'success' || !(run.attempt > 1)) return null;
    const all = (soft(['api', `repos/${slug}/actions/runs/${run.databaseId}/artifacts?per_page=100`]).artifacts ?? []).filter((a) => a.name.startsWith('junit'));
    const attempts = Array.from({ length: run.attempt }, (_, i) => {
      const a = soft(['api', `repos/${slug}/actions/runs/${run.databaseId}/attempts/${i + 1}`]);
      return { n: i + 1, start: Date.parse(a.run_started_at), conclusion: a.conclusion };
    });
    const results = attempts.map((a, i) => {
      const next = attempts[i + 1]?.start ?? Infinity;
      return attemptCases(run.databaseId, a, all.filter((x) => Date.parse(x.created_at) >= a.start && Date.parse(x.created_at) < next));
    });
    const named = (status) => new Set(results.flatMap((r) => (r ?? []).filter((c) => c.status === status).map((c) => c.name)));
    const passed = named('passed');
    const failed = [...named('failed')];
    const tests = failed.filter((t) => passed.has(t));
    if (tests.length) return { tests, unread: false };
    // Sobre el mismo código, una prueba que falló y no vuelve a aparecer tampoco se puede juzgar.
    if (!failed.length && results.slice(0, -1).every(Boolean)) return null;
    notes.push(`la corrida ${run.databaseId} de la CI pasó al relanzarla y no se pudo saber qué prueba había fallado; cuenta como inestable.`);
    return { tests: [], unread: true };
  };

  const ci = [];
  const deploys = [];
  // Por la API REST: `gh run list --json` no expone `attempt` en todas las versiones.
  const out = call(['api', `repos/${slug}/actions/runs?per_page=100`, '--paginate', '--jq',
    '.workflow_runs[] | {databaseId: .id, workflowName: .name, conclusion, event, headBranch: .head_branch, attempt: .run_attempt, createdAt: .created_at, updatedAt: .updated_at}']);
  let runs = [];
  try { runs = (out ?? '').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)); } catch {
    errors.push(`gh api actions/runs (${slug}): respuesta ilegible.`);
  }
  for (const run of runs) {
    if (run.workflowName === 'ci') {
      ci.push({ repo: slug, branch: run.headBranch, event: run.event, conclusion: run.conclusion, attempt: run.attempt ?? 1, updatedAt: run.updatedAt, flaky: flakyOf(run) });
      continue;
    }
    if (!DEPLOY_WORKFLOW.test(run.workflowName) || run.conclusion === 'skipped' || run.event === 'pull_request') continue;
    const wholeRun = /staging/i.test(run.workflowName);
    // Todos los intentos: cuenta el último que llegó al servidor, para que relanzar no borre una falla real.
    const byName = new Map();
    for (const job of json(['api', `repos/${slug}/actions/runs/${run.databaseId}/jobs?filter=all&per_page=100`], {}).jobs ?? []) {
      const staging = /staging/i.test(job.name) || (wholeRun && !/promote/i.test(job.name));
      if (staging && (job.conclusion === 'success' || job.conclusion === 'failure')) byName.set(job.name, [...(byName.get(job.name) ?? []), job]);
    }
    for (const attempts of byName.values()) {
      let result = null;
      for (const job of attempts.sort((x, y) => (y.run_attempt ?? 1) - (x.run_attempt ?? 1))) {
        const ok = job.conclusion === 'success';
        const reached = ok ? null : missed(job);
        result ??= { ok, reached };
        if (!reached) { result = { ok, reached }; break; }
      }
      deploys.push({ repo: slug, ...result, at: run.createdAt });
    }
  }
  return { prs, ci, deploys, errors, notes };
}
