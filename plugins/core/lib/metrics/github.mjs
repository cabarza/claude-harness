// Datos de GitHub para `harness metrics`. Solo lectura, vía `gh`. Lo que no se puede leer queda en `errors`.
const LIMIT = 1000;
const DEPLOY_WORKFLOW = /deploy|^cd-|web|staging/i;

export function changeOfBranch(branch, key) {
  const m = new RegExp(`^feature/(${key}-\\d+)(?![0-9A-Za-z])(.*)$`).exec(branch ?? '');
  if (!m) return null;
  const [slug, part = null] = m[2].split('--');
  return { change: m[1], part, archive: slug.endsWith('-archive') };
}

export function collectRepo(gh, slug, { key, role, intent = role === 'specs' }) {
  const errors = [];
  const call = (args) => {
    const r = gh(args);
    if (r.status === 0) return r.stdout;
    errors.push(`gh ${args.slice(0, 2).join(' ')} (${slug}): ${String(r.stderr || r.error?.message || r.status).trim()}`);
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

  const ci = [];
  const deploys = [];
  const runs = list(['run', 'list', '--json', 'databaseId,workflowName,conclusion,event,headBranch,attempt,createdAt,updatedAt']);
  for (const run of runs) {
    if (run.workflowName === 'ci') {
      ci.push({ repo: slug, branch: run.headBranch, event: run.event, conclusion: run.conclusion, attempt: run.attempt ?? 1, updatedAt: run.updatedAt });
      continue;
    }
    if (!DEPLOY_WORKFLOW.test(run.workflowName) || run.conclusion === 'skipped' || run.event === 'pull_request') continue;
    const wholeRun = /staging/i.test(run.workflowName);
    for (const job of json(['run', 'view', String(run.databaseId), '-R', slug, '--json', 'jobs'], {}).jobs ?? []) {
      const staging = /staging/i.test(job.name) || (wholeRun && !/promote/i.test(job.name));
      if (staging && (job.conclusion === 'success' || job.conclusion === 'failure')) {
        deploys.push({ repo: slug, ok: job.conclusion === 'success', at: run.createdAt });
      }
    }
  }
  return { prs, ci, deploys, errors };
}
