// Cálculo y texto del reporte de `harness metrics`. Lo que no se puede calcular es null o `sin-datos`.
const MIN_SAMPLES = 5; // con menos, una mediana o un p95 no dicen nada
const TOKENS_MARGIN = 1.2;
const E2E_LIMIT_S = 15 * 60;
export const ABSENCE_MS = 4 * 60 * 60 * 1000;

const ms = (from, to) => (from && to ? Date.parse(to) - Date.parse(from) : null);
const earliest = (values) => values.filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
const sum = (values) => values.reduce((a, b) => a + b, 0);
const median = (values) => {
  const v = [...values].sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
};
const counters = (rows) => ({
  input: sum(rows.map((r) => r.input)), output: sum(rows.map((r) => r.output)),
  cacheRead: sum(rows.map((r) => r.cacheRead)), cacheWrite: sum(rows.map((r) => r.cacheWrite)),
});

function changeReport(id, { usage, waits, prs, incomplete, coverage }) {
  const used = usage.filter((u) => u.change === id);
  const mine = prs.filter((p) => p.change === id);
  const parents = mine.filter((p) => !p.part && !p.archive && p.base === 'develop');
  const children = mine.filter((p) => p.part);
  const merged = parents.filter((p) => p.state === 'MERGED');
  // Abierto si queda un padre abierto, o un repo con hijos cuyo padre todavía no se mergea.
  const open = parents.some((p) => p.state === 'OPEN') || children.some((c) => !merged.some((p) => p.repo === c.repo));
  const start = earliest([...used.map((u) => u.ts), ...mine.map((p) => p.createdAt)]);
  const end = open || !merged.length ? null : merged.map((p) => p.mergedAt).sort().at(-1);

  const own = waits.filter((w) => w.change === id);
  const present = own.filter((w) => w.ms <= ABSENCE_MS).map((w) => w.ms);
  const approved = parents.find((p) => p.intentApprovedAt);
  const code = [...parents].filter((p) => p.role !== 'specs').sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  const green = code && earliest(prs.ci
    .filter((r) => r.repo === code.repo && r.branch === code.branch && r.event === 'pull_request' && r.conclusion === 'success' && r.updatedAt >= code.createdAt)
    .map((r) => r.updatedAt));

  // Claude Code borra sesiones: si el primer PR es anterior a lo más antiguo leído, faltan datos.
  const firstPr = earliest(mine.map((p) => p.createdAt));
  const partialSince = firstPr && coverage && Date.parse(firstPr) < Date.parse(coverage) ? coverage : null;
  // Sin la marca de mensaje humano no se ven las esperas de turno: cualquier total sería menor que el real.
  const blind = used.some((u) => u.noOrigin);

  const byModel = {};
  for (const u of used) (byModel[u.model] ??= []).push(u);
  return {
    id, start, end, durationMs: ms(start, end), incomplete, partialSince, hasPr: mine.length > 0,
    tasks: children.map((c) => ({ part: c.part, ms: ms(c.firstCommitAt, c.mergedAt) })),
    intentWaitMs: approved ? ms(approved.createdAt, approved.intentApprovedAt) : null,
    turnWait: own.length && !blind ? { medianMs: median(present), totalMs: sum(present), count: present.length, absences: own.length - present.length } : null,
    merges: { bot: mine.filter((p) => p.byBot === true).length, person: mine.filter((p) => p.byBot === false).length },
    greenMs: green ? ms(code.createdAt, green) : null,
    tokens: used.length ? {
      main: counters(used.filter((u) => !u.subagent)), subagent: counters(used.filter((u) => u.subagent)),
      byModel: Object.fromEntries(Object.entries(byModel).map(([m, rows]) => [m, counters(rows)])),
    } : null,
  };
}

const outputOf = (c) => c.tokens.main.output + c.tokens.subagent.output;
const tokensOf = (changes) => changes.filter((c) => c.end && c.tokens && !c.partialSince).map(outputOf);
const greensOf = (changes) => changes.filter((c) => c.end && c.greenMs !== null).map((c) => c.greenMs);

/** Con qué se compara una fase: las medianas de lo cerrado antes de su inicio (null con muy pocos datos). */
export function baseline(changes, since) {
  const before = changes.filter((c) => c.end && Date.parse(c.end) < Date.parse(since));
  const of = (values) => (values.length < MIN_SAMPLES ? null : median(values));
  const tokens = tokensOf(before);
  return { tokens: of(tokens), greenMs: of(greensOf(before)), count: tokens.length };
}

/** p95 por rango más cercano. */
const p95 = (values) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];

function metrics({ changes, prs, ci, deploys, escapes, blocks, e2e, e2eIncomplete, incomplete, base }) {
  const none = (id, detail, value = '—') => ({ id, value, state: 'sin-datos', detail });
  const verdict = (ok) => (ok ? 'verde' : 'rojo');
  const ratio = (id, good, total, passes, { detail, unit, extra = '' }) => {
    if (incomplete) return none(id, 'datos de GitHub incompletos');
    if (!total) return none(id, `sin ${unit}${extra}`);
    const pct = (good / total) * 100;
    return { id, value: `${good} de ${total} (${Math.round(pct)} %)`, state: verdict(passes(pct)), detail: `${detail}${extra}` };
  };

  const tokensMetric = () => {
    const values = tokensOf(changes);
    const value = values.length ? `${num(median(values))} de salida (mediana por cambio cerrado)` : '—';
    if (incomplete) return none('tokens-pr', 'datos de GitHub incompletos', value);
    if (typeof base?.tokens !== 'number') return none('tokens-pr', 'sin línea base', value);
    if (values.length < MIN_SAMPLES) return none('tokens-pr', `${values.length} de ${MIN_SAMPLES} cambios cerrados necesarios`, value);
    return { id: 'tokens-pr', value, state: verdict(median(values) <= base.tokens * TOKENS_MARGIN), detail: `límite: línea base de ${num(base.tokens)} + 20 %` };
  };
  const greenMetric = () => {
    const green = median(greensOf(changes));
    const value = green === null ? '—' : `${time(green)} (mediana)`;
    const from = typeof base?.greenMs === 'number' ? `; línea base del PR verde: ${time(base.greenMs)}` : '';
    if (incomplete || e2eIncomplete) return none('pr-verde', `datos ${incomplete ? 'de GitHub' : 'de E2E'} incompletos${from}`, value);
    if (e2e.length < MIN_SAMPLES) return none('pr-verde', `E2E: ${e2e.length} de ${MIN_SAMPLES} corridas necesarias para el p95${from}`, value);
    const limit = p95(e2e.map((r) => r.seconds));
    return { id: 'pr-verde', value, state: verdict(limit < E2E_LIMIT_S), detail: `E2E p95 ${time(limit * 1000)} (límite 15 m) en ${e2e.length} corridas${from}` };
  };
  const blocksMetric = () => {
    if (!blocks.length) return none('falsos-positivos', 'sin bloqueos');
    const wrong = blocks.filter((b) => b.verdict === 'falso').length;
    const pending = blocks.filter((b) => !b.verdict).length;
    const pct = (wrong / blocks.length) * 100;
    if (pending) return none('falsos-positivos', `${pending} por revisar: harness metrics blocks`, `${blocks.length} bloqueos`);
    return { id: 'falsos-positivos', value: `${wrong} de ${blocks.length} (${Math.round(pct)} %)`, state: verdict(pct < 10), detail: 'bloqueos que una persona marcó como equivocados' };
  };
  const fanOutMetric = () => {
    const used = changes.filter((c) => c.end && c.tokens && !c.partialSince && c.tokens.subagent.output > 0);
    const value = used.length ? `${num(median(used.map(outputOf)))} de salida y ${time(median(used.map((c) => c.durationMs)))} (medianas de ${used.length} cambio(s) con subagentes)` : '—';
    return { id: 'fan-out', value, state: 'informativo', detail: 'no bloquea la fase: falta una prueba comparativa' };
  };

  const arrived = deploys.filter((d) => !d.reached);
  const missed = ['no-iniciado', 'servidor-apagado'].map((r) => [deploys.filter((d) => d.reached === r).length, r.replace('-', ' ')]).filter(([n]) => n);
  const missedText = missed.length ? `; no llegaron al servidor: ${deploys.length - arrived.length} (${missed.map((m) => m.join(' ')).join(', ')})` : '';
  const covered = prs.filter((p) => !p.part && p.scenarios !== null);
  const finished = ci.filter((r) => r.conclusion === 'success' || r.conclusion === 'failure');
  const unstable = finished.filter((r) => r.flaky);
  const names = [...new Set(unstable.flatMap((r) => r.flaky.tests))];
  const unstableText = names.length ? `; ${names.slice(0, 3).map((t) => `«${t.length > 90 ? `…${t.slice(-90)}` : t}»`).join(', ')}${names.length > 3 ? ` y ${names.length - 3} más` : ''}` : '';
  return [
    { id: 'escapes', value: `${escapes.length} registrados`, state: escapes.length ? 'rojo' : 'verde', detail: 'registro manual' },
    ratio('spec-coverage', covered.filter((p) => p.scenarios).length, covered.length, (p) => p === 100, { detail: 'PRs padre con escenarios en verde', unit: 'PRs padre evaluados por el bot' }),
    tokensMetric(),
    greenMetric(),
    ratio('flaky', unstable.length, finished.length, (p) => p < 2, { detail: 'CI donde una prueba falla y pasa sobre el mismo código', unit: 'corridas de CI', extra: unstableText }),
    blocksMetric(),
    fanOutMetric(),
    ratio('deploys', arrived.filter((d) => d.ok).length, arrived.length, (p) => p >= 90, { detail: 'staging; proxy: job correcto, no mide rollback', unit: 'despliegues a staging', extra: missedText }),
  ];
}

export function buildReport({ usage, waits, escapes, repos, sessionStats, blocks = [], e2e = { runs: [], errors: [], untimed: 0 }, phase = null, since = null, change = null }) {
  const after = (ts) => !since || Date.parse(ts) >= Date.parse(since);
  const prs = repos.flatMap((r) => r.prs);
  const ci = repos.flatMap((r) => r.ci);
  prs.ci = ci;
  const incomplete = repos.some((r) => r.errors.length);
  // Cada cambio se calcula con todos sus datos; --since solo elige cuáles entran y acota las métricas.
  const data = { usage, waits, prs, incomplete, coverage: earliest(usage.map((u) => u.ts)) };
  const used = usage.filter((u) => after(u.ts));

  const active = prs.filter((p) => after(p.createdAt) || (p.mergedAt && after(p.mergedAt)));
  const ids = new Set([...used, ...active].map((x) => x.change).filter(Boolean));
  const every = [...new Set([...usage, ...prs].map((x) => x.change).filter(Boolean))]
    .map((id) => changeReport(id, data)).sort((a, b) => String(a.start).localeCompare(String(b.start)));
  const all = every.filter((c) => ids.has(c.id));

  // Las métricas se calculan para el período (--since o la fase) y, aparte, para todo el historial.
  const from = since ?? phase?.since ?? null;
  const metricsFrom = (start) => {
    const inside = (ts) => !start || Boolean(ts && Date.parse(ts) >= Date.parse(start));
    return metrics({
      changes: every.filter((c) => inside(c.end)), prs: prs.filter((p) => inside(p.mergedAt ?? p.createdAt)), ci: ci.filter((r) => inside(r.updatedAt)),
      deploys: repos.flatMap((r) => r.deploys).filter((d) => inside(d.at)), escapes: escapes.filter((e) => inside(e.ts)),
      blocks: blocks.filter((b) => inside(b.ts)), e2eIncomplete: e2e.errors.length > 0, e2e: e2e.runs.filter((r) => inside(r.at)), incomplete, base: phase?.baseline,
    });
  };

  const total = sum(used.map((u) => u.output));
  const warnings = repos.flatMap((r) => [...r.errors, ...(r.notes ?? [])].map((e) => `${r.name}: ${e}`));
  warnings.push(...e2e.errors);
  if (e2e.untimed) warnings.push(`${e2e.untimed} evidencia(s) E2E antiguas sin duración: no entran en el p95.`);
  const { bad, lines, noOrigin } = sessionStats;
  if (lines && bad === lines) warnings.push('Ninguna línea de sesión se pudo leer: el formato de las sesiones pudo cambiar.');
  else if (bad) warnings.push(`${bad} línea(s) de sesión ilegibles.`);
  if (noOrigin) warnings.push(`${noOrigin} sesión(es) antiguas sin datos de espera (no marcan los mensajes humanos).`);
  warnings.push('Los merges que el agente hace con tu cuenta se cuentan como persona.');

  return {
    changes: change ? all.filter((c) => c.id === change) : all,
    unattributedPct: total ? Math.round((sum(used.filter((u) => !u.change).map((u) => u.output)) / total) * 100) : null,
    period: from && { name: since ? null : phase.name, since: from },
    metrics: metricsFrom(from),
    history: from ? metricsFrom(null) : null,
    closed: every,
    warnings,
  };
}

function time(value) {
  if (value === null) return 'sin datos';
  const minutes = Math.round(value / 60000);
  const h = Math.floor(minutes / 60);
  return h ? `${h} h ${minutes % 60} m` : `${minutes} m`;
}

function num(value) {
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
  return value >= 1e3 ? `${Math.round(value / 1e3)}k` : String(Math.round(value));
}

export function renderText(report) {
  const out = [];
  const row = (label, value) => out.push(`  ${label.padEnd(26)}${value}`);
  for (const c of report.changes.filter((x) => x.hasPr)) {
    out.push(`${c.id}${c.incomplete ? '   (incompleto: falló GitHub)' : ''}`);
    row('Duración total', c.durationMs === null ? (c.end ? 'sin datos' : 'abierto') : time(c.durationMs));
    if (c.tasks.length) row('Tareas', c.tasks.map((t) => `${t.part} ${time(t.ms)}`).join(' · '));
    row('Aprobación del intent', time(c.intentWaitMs));
    const w = c.turnWait;
    row('Esperando tu respuesta', w ? `${time(w.totalMs)} en ${w.count} (mediana ${time(w.medianMs)}); ausencias: ${w.absences}` : 'sin datos');
    row('PR verde', time(c.greenMs));
    row('Merges', `bot ${c.merges.bot} · persona ${c.merges.person}`);
    const t = c.tokens;
    if (c.partialSince) row('Sesiones', `parcial: faltan sesiones anteriores al ${c.partialSince.slice(0, 10)} (tokens y esperas)`);
    row('Tokens', t ? ['main', 'subagent'].map((k) => `${k === 'main' ? 'principal' : 'subagentes'}: entrada ${num(t[k].input)}, salida ${num(t[k].output)}, caché leída ${num(t[k].cacheRead)}, escrita ${num(t[k].cacheWrite)}`).join(`\n${' '.repeat(28)}`) : 'sin datos');
    if (t) for (const [model, m] of Object.entries(t.byModel)) row(`  ${model}`, `salida ${num(m.output)}`);
    out.push('');
  }
  if (!report.changes.length) out.push('Sin cambios en el período.', '');
  const loose = report.changes.filter((c) => !c.hasPr && c.tokens)
    .map((c) => `${c.id} (salida ${num(c.tokens.main.output + c.tokens.subagent.output)})`);
  if (loose.length) out.push(`Solo en sesiones, sin PR: ${loose.join(', ')}`, '');
  out.push(`Sin atribuir: ${report.unattributedPct === null ? 'sin datos' : `${report.unattributedPct} % de los tokens de salida`}`, '');
  const { period } = report;
  out.push(`Métricas (§23)${period ? `: ${period.name ? `fase «${period.name}», ` : ''}desde ${period.since}` : ''}`);
  for (const m of report.metrics) {
    const past = report.history?.find((h) => h.id === m.id).value;
    out.push(`  ${m.state.padEnd(13)}${m.id.padEnd(18)}${m.value}${past ? ` · histórico: ${past}` : ''} — ${m.detail}`);
  }
  if (period?.name) {
    const left = report.metrics.filter((m) => !['verde', 'informativo'].includes(m.state)).map((m) => m.id);
    out.push('', left.length ? `Falta en verde para cerrar la fase: ${left.join(', ')}.` : 'Todas las métricas que cierran la fase están en verde.');
  }
  out.push('', 'Avisos', ...report.warnings.map((w) => `  - ${w}`));
  return `${out.join('\n')}\n`;
}
