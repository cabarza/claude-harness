import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { baseline, buildReport, renderText } from '../../plugins/core/lib/metrics/report.mjs';
import { projectSlug } from '../../plugins/core/lib/metrics/sessions.mjs';
import { run } from '../../plugins/core/scripts/metrics.mjs';
import { tmpRepo } from '../helpers/tmp-repo.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const t = (h, m = 0) => `2026-01-01T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`;
const HOUR = 3_600_000;
const usage = (id, output, extra = {}) => ({ id, session: 's', ts: t(8), model: 'x', subagent: false, change: 'PROJ-1', input: 1, output, cacheRead: 2, cacheWrite: 3, ...extra });
const wait = (id, ms) => ({ id, session: 's', ts: t(9), ms, kind: 'turno', change: 'PROJ-1' });
const pr = (extra) => ({ repo: 'o/api', role: 'api', number: 1, change: 'PROJ-1', part: null, archive: false, branch: 'feature/PROJ-1-x', base: 'develop', state: 'MERGED', createdAt: t(9), mergedAt: t(11), byBot: false, firstCommitAt: null, intentApprovedAt: null, scenarios: null, ...extra });
const api = {
  name: 'api', role: 'api', errors: [],
  prs: [
    pr({ number: 2, part: 'api', branch: 'feature/PROJ-1-x--api', base: 'feature/PROJ-1-x', firstCommitAt: t(9), mergedAt: t(10), byBot: true }),
    pr({ scenarios: true }),
  ],
  ci: [{ repo: 'o/api', branch: 'feature/PROJ-1-x', event: 'pull_request', conclusion: 'success', attempt: 1, updatedAt: t(9, 20) }],
  deploys: [{ repo: 'o/api', ok: true, at: t(12) }],
};
const specs = { name: 'specs', role: 'specs', errors: [], ci: [], deploys: [], prs: [pr({ repo: 'o/specs', role: 'specs', createdAt: t(8), intentApprovedAt: t(8, 10), mergedAt: t(8, 30) })] };
const fixture = () => ({
  usage: [usage('a', 100), usage('b', 50, { subagent: true }), usage('c', 50, { change: null })],
  waits: [wait('w1', 60_000), wait('w2', 5 * HOUR)],
  escapes: [], repos: [specs, api], sessionStats: { bad: 0, lines: 10, noOrigin: 0 },
});
const metric = (r, id) => r.metrics.find((m) => m.id === id);

test('duración, tareas, espera del intent y ausencia', () => {
  const [c] = buildReport(fixture()).changes;
  assert.deepEqual([c.durationMs, c.tasks, c.intentWaitMs, c.greenMs], [3 * HOUR, [{ part: 'api', ms: HOUR }], 600_000, 1_200_000]);
  assert.deepEqual([c.turnWait.totalMs, c.turnWait.absences], [60_000, 1]);
  assert.deepEqual([c.tokens.main.output, c.tokens.subagent.output, c.merges], [100, 50, { bot: 1, person: 2 }]);
});
test('un repo con hijos sin padre mergeado deja el cambio abierto', () => {
  const f = fixture();
  f.repos = [specs, { ...api, prs: [api.prs[0]] }];
  const [c] = buildReport(f).changes;
  assert.deepEqual([c.end, c.durationMs], [null, null]);
});
test('las ocho métricas, en orden', () => {
  const r = buildReport(fixture());
  assert.deepEqual(r.metrics.map((m) => [m.id, m.state]), [
    ['escapes', 'verde'], ['spec-coverage', 'verde'], ['tokens-pr', 'sin-datos'], ['pr-verde', 'sin-datos'],
    ['flaky', 'verde'], ['falsos-positivos', 'sin-datos'], ['fan-out', 'informativo'], ['deploys', 'verde']]);
  assert.equal(r.unattributedPct, 25);
});
test('GitHub incompleto no da verde ni duración exacta', () => {
  const r = buildReport({ ...fixture(), repos: [specs, { ...api, errors: ['boom'] }] });
  for (const id of ['spec-coverage', 'flaky', 'deploys']) assert.equal(metric(r, id).state, 'sin-datos');
  assert.match(r.warnings.join('\n'), /api: boom/);
  assert.match(renderText(r), /incompleto/);
});
test('el texto muestra sin atribuir, escapes registrados y avisos', () => {
  const text = renderText(buildReport({ ...fixture(), waits: [], sessionStats: { bad: 0, lines: 10, noOrigin: 1 } }));
  assert.match(text, /Sin atribuir: 25 %/);
  assert.match(text, /0 registrados/);
  assert.match(text, /sin datos de espera/);
  assert.match(text, /tu cuenta/);
  assert.match(text, /Esperando tu respuesta +sin datos/);
});
test('sin sesiones los tokens son sin datos, no 0', () => {
  const [c] = buildReport({ ...fixture(), usage: [] }).changes;
  assert.equal(c.tokens, null);
});
test('todas las líneas ilegibles avisa de cambio de formato', () => {
  assert.match(buildReport({ ...fixture(), sessionStats: { bad: 4, lines: 4, noOrigin: 0 } }).warnings.join('\n'), /formato/);
});
test('--since y --change filtran', () => {
  assert.equal(buildReport({ ...fixture(), since: '2026-02-01' }).changes.length, 0);
  assert.equal(buildReport({ ...fixture(), change: 'PROJ-2' }).changes.length, 0);
});

test('lo que solo aparece en sesiones, sin PR, se resume en una línea', () => {
  const f = fixture();
  f.usage.push(usage('z', 7000, { change: 'PROJ-9' }));
  const report = buildReport(f);
  assert.equal(report.changes.length, 2);
  const text = renderText(report);
  assert.match(text, /Solo en sesiones, sin PR: PROJ-9 \(salida 7k\)/);
  assert.doesNotMatch(text, /^PROJ-9/m);
});

function setup() {
  const base = mkdtempSync(join(tmpdir(), 'metrics-cli-'));
  const repo = tmpRepo({ files: { '.harness/client.yaml': 'repo:\n  role: api\n' } });
  repo.run('remote', 'add', 'origin', 'https://github.com/o/api.git');
  const gh = join(base, 'gh');
  writeFileSync(gh, '#!/bin/sh\n[ "$1" = api ] || echo "[]"\n');
  chmodSync(gh, 0o755);
  const put = (root, id, key) => {
    const dir = join(base, 'projects', projectSlug(root));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.jsonl`), JSON.stringify({ type: 'assistant', timestamp: t(8), gitBranch: `feature/${key}`, message: { id, model: 'x', usage: { output_tokens: 1 }, content: [] } }));
  };
  const c = () => fakeCtx(base, { CLAUDE_CONFIG_DIR: base, HARNESS_GH_BIN: gh });
  return { base, repo, put, c, cleanup: () => { repo.cleanup(); rmSync(base, { recursive: true, force: true }); } };
}

test('sin perfil y un repo: no lee la carpeta padre', async () => {
  const s = setup();
  try {
    s.put(s.repo.dir, 'mio', 'PROJ-1');
    s.put(tmpdir(), 'ajeno', 'PROJ-9');
    const f = s.c();
    assert.equal(await run([s.repo.dir, '--key', 'PROJ', '--json'], f.ctx), 0);
    assert.deepEqual(JSON.parse(f.stdout).changes.map((c) => c.id), ['PROJ-1']);
  } finally { s.cleanup(); }
});
test('escape add y uso incorrecto', async () => {
  const s = setup();
  try {
    assert.equal(await run(['escape', 'add', '--kind', 'pii', '--note', 'n', '--key', 'PROJ'], s.c().ctx), 0);
    const bad = s.c();
    assert.equal(await run(['escape', 'add', '--kind', 'otro', '--note', 'n', '--key', 'PROJ'], bad.ctx), 2);
    assert.match(bad.stderr, /secreto/);
    assert.equal(await run(['--key', 'PROJ'], s.c().ctx), 2);
    assert.equal(await run([s.repo.dir], s.c().ctx), 2);
    assert.equal(await run([s.repo.dir, '--key', 'PROJ', '--since', 'ayer'], s.c().ctx), 2);
  } finally { s.cleanup(); }
});
test('con sesiones sin origin la espera del cambio es sin datos, aunque haya preguntas', () => {
  const f = fixture();
  f.usage[0].noOrigin = true;
  assert.equal(buildReport(f).changes[0].turnWait, null);
});
test('--since elige los cambios pero no recorta sus totales', () => {
  const f = fixture();
  f.usage.push(usage('viejo', 1000, { ts: '2025-12-01T00:00:00Z' }));
  const [c] = buildReport({ ...f, since: '2026-01-01' }).changes;
  assert.deepEqual([c.tokens.main.output, c.start], [1100, '2025-12-01T00:00:00Z']);
});
test('un cambio anterior a las sesiones conservadas se marca parcial y no entra en la mediana', () => {
  const f = fixture();
  f.usage = f.usage.map((u) => ({ ...u, ts: t(10, 30) }));
  const r = buildReport(f);
  assert.equal(r.changes[0].partialSince, t(10, 30));
  assert.match(renderText(r), /parcial: faltan sesiones anteriores al 2026-01-01/);
  assert.equal(metric(r, 'tokens-pr').value, '—');
});
test('sin perfil, la carpeta padre de dos repos no se lee; se avisa y --sessions la suma', async () => {
  const s = setup();
  const parent = mkdtempSync(join(tmpdir(), 'metrics-root-'));
  try {
    const repos = ['api', 'app'].map((n) => {
      const dir = join(parent, n);
      mkdirSync(dir);
      return dir;
    });
    s.put(parent, 'raiz', 'PROJ-9');
    s.put(repos[0], 'repo', 'PROJ-1');
    const ids = async (extra) => {
      const f = s.c();
      assert.equal(await run([...repos, '--key', 'PROJ', '--json', ...extra], f.ctx), 0);
      return JSON.parse(f.stdout);
    };
    const without = await ids([]);
    assert.deepEqual(without.changes.map((c) => c.id), ['PROJ-1']);
    assert.match(without.warnings.join('\n'), /no se leyeron.*--sessions/);
    const withRoot = await ids(['--sessions', parent]);
    assert.deepEqual(withRoot.changes.map((c) => c.id).sort(), ['PROJ-1', 'PROJ-9']);
    assert.doesNotMatch(withRoot.warnings.join('\n'), /no se leyeron/);
  } finally { s.cleanup(); rmSync(parent, { recursive: true, force: true }); }
});

const deploy = (ok, reached = null) => ({ repo: 'o/api', ok, reached, at: t(12) });
test('los despliegues que no llegaron al servidor se cuentan aparte y a la vista', () => {
  const deploys = [...Array.from({ length: 9 }, () => deploy(true)), deploy(false), deploy(false, 'no-iniciado'), deploy(false, 'servidor-apagado')];
  const m = metric(buildReport({ ...fixture(), repos: [specs, { ...api, deploys, notes: ['no se pudo leer un log'] }] }), 'deploys');
  assert.deepEqual([m.value, m.state], ['9 de 10 (90 %)', 'verde']);
  assert.match(m.detail, /no llegaron al servidor: 2 \(1 no iniciado, 1 servidor apagado\)/);
  const none = metric(buildReport({ ...fixture(), repos: [specs, { ...api, deploys: [deploy(false, 'no-iniciado')] }] }), 'deploys');
  assert.equal(none.state, 'sin-datos');
  assert.match(none.detail, /no llegaron al servidor: 1/);
});
test('los avisos de lectura no marcan el repo como incompleto', () => {
  const r = buildReport({ ...fixture(), repos: [specs, { ...api, notes: ['log ilegible'] }] });
  assert.match(r.warnings.join('\n'), /api: log ilegible/);
  assert.equal(metric(r, 'deploys').state, 'verde');
});

const day = (n, h = 0) => `2026-02-${String(n).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00Z`;
/** Un cambio cerrado por día desde `from`, con esos tokens de salida. */
function closed(outputs, from = 1) {
  const items = outputs.map((output, i) => ({ id: `PROJ-${100 + from + i}`, d: from + i, output }));
  return {
    usage: items.map((x) => usage(`u${x.id}`, x.output, { change: x.id, ts: day(x.d, 1) })),
    prs: items.map((x) => pr({ number: 100 + x.d, change: x.id, branch: `feature/${x.id}-x`, createdAt: day(x.d, 2), mergedAt: day(x.d, 3), scenarios: true })),
  };
}
const PHASE = { name: '2', since: '2026-02-10', baseline: { tokens: 100, greenMs: 600_000 } };
const inPhase = (outputs, extra = {}) => {
  const { usage: u, prs } = closed(outputs, 10);
  return buildReport({ usage: u, waits: [], escapes: [], sessionStats: { bad: 0, lines: 1, noOrigin: 0 }, repos: [{ ...api, prs, ci: [], deploys: [] }], phase: PHASE, ...extra });
};

test('tokens: hasta 20 % sobre la línea base es verde', () => {
  assert.equal(metric(inPhase([10, 50, 120, 300, 400]), 'tokens-pr').state, 'verde');
  assert.equal(metric(inPhase([10, 50, 121, 300, 400]), 'tokens-pr').state, 'rojo');
});
test('tokens: con menos de 5 cambios, sin línea base o con GitHub incompleto no hay veredicto', () => {
  assert.equal(metric(inPhase([1, 1, 1, 1]), 'tokens-pr').state, 'sin-datos');
  const five = [1, 1, 1, 1, 1];
  assert.equal(metric(inPhase(five, { phase: { ...PHASE, baseline: { tokens: null, greenMs: null } } }), 'tokens-pr').state, 'sin-datos');
  const r = inPhase(five);
  assert.equal(metric(r, 'tokens-pr').state, 'verde');
  const { usage: u, prs } = closed(five, 10);
  const broken = buildReport({ usage: u, waits: [], escapes: [], sessionStats: { bad: 0, lines: 1, noOrigin: 0 }, repos: [{ ...api, prs, errors: ['boom'] }], phase: PHASE });
  assert.equal(metric(broken, 'tokens-pr').state, 'sin-datos');
});
test('PR verde: decide el p95 de E2E de la fase', () => {
  const e2e = (...s) => s.map((seconds, i) => ({ at: day(11, i), seconds }));
  const state = (runs, extra = {}) => metric(inPhase([1], { e2e: { runs, errors: [], untimed: 0, ...extra } }), 'pr-verde').state;
  assert.equal(state(e2e(1, 1, 1, 1, 899)), 'verde');
  assert.equal(state(e2e(1, 1, 1, 1, 900)), 'rojo');
  assert.equal(state(e2e(...Array(19).fill(1), 5000)), 'verde', 'p95 por rango más cercano: 19 de 20');
  assert.equal(state(e2e(1, 1, 1, 1)), 'sin-datos');
  assert.equal(state([...e2e(1, 1, 1, 1), { at: day(1), seconds: 1 }]), 'sin-datos', 'las anteriores a la fase no cuentan');
  assert.equal(state(e2e(1, 1, 1, 1, 1), { errors: ['api: sin fetch'] }), 'sin-datos', 'lo que no se leyó podría ser lo lento');
  assert.match(metric(inPhase([1], { e2e: { runs: e2e(1, 1, 1, 1, 1), errors: [], untimed: 0 } }), 'pr-verde').detail, /línea base.*10 m/);
});
const block = (n, extra = {}) => ({ id: `t${n}`, session: 's', ts: day(11), tool: 'Read', rule: 'Ruta fuera', change: null, verdict: 'correcto', ...extra });
test('falsos positivos: solo con todos los bloqueos de la fase revisados', () => {
  const many = (wrong, total) => Array.from({ length: total }, (_, i) => block(i, i < wrong ? { verdict: 'falso' } : {}));
  const m = (blocks) => metric(inPhase([1], { blocks }), 'falsos-positivos');
  assert.equal(m([]).state, 'sin-datos');
  assert.equal(m(many(1, 20)).state, 'verde');
  assert.equal(m(many(2, 20)).state, 'rojo');
  assert.deepEqual([m([block(1), block(2, { verdict: undefined })]).state, m([block(1), block(2, { verdict: undefined })]).detail], ['sin-datos', '1 por revisar: harness metrics blocks']);
  assert.equal(m([block(1), block(2, { verdict: undefined, ts: day(1) }), block(3, { verdict: undefined, ts: null })]).state, 'verde', 'los anteriores a la fase o sin fecha son solo históricos');
});
test('una falla anterior a la fase queda solo en el histórico', () => {
  const r = inPhase([1], { repos: [{ ...api, prs: [...closed([1], 10).prs, pr({ createdAt: day(1), mergedAt: day(1, 1), scenarios: false })], ci: [], deploys: [{ repo: 'o/api', ok: false, reached: null, at: day(1) }, { repo: 'o/api', ok: true, reached: null, at: day(12) }] }] });
  const past = (id) => r.history.find((m) => m.id === id).value;
  assert.deepEqual([metric(r, 'spec-coverage').value, past('spec-coverage')], ['1 de 1 (100 %)', '1 de 2 (50 %)']);
  assert.deepEqual([metric(r, 'deploys').value, past('deploys')], ['1 de 1 (100 %)', '1 de 2 (50 %)']);
  const text = renderText(r);
  assert.match(text, /fase «2», desde 2026-02-10/);
  assert.match(text, /spec-coverage +1 de 1 \(100 %\) · histórico: 1 de 2 \(50 %\)/);
  assert.match(text, /Falta en verde para cerrar la fase: .*tokens-pr/);
  assert.doesNotMatch(text, /Falta en verde.*fan-out/);
});
test('--since manda sobre la fase; sin fase ni --since no hay histórico aparte', () => {
  const r = inPhase([1, 1], { since: '2026-02-11' });
  assert.equal(metric(r, 'spec-coverage').value, '1 de 1 (100 %)');
  assert.equal(r.changes.length, 1);
  assert.equal(buildReport(fixture()).history, null);
  assert.doesNotMatch(renderText(buildReport(fixture())), /histórico|Falta en verde/);
});
test('fan-out informativo: tokens y duración de los cambios con subagentes', () => {
  const m = metric(buildReport(fixture()), 'fan-out');
  assert.match(m.value, /150 de salida.*3 h 0 m.*1 cambio/);
});
test('línea base: medianas de lo cerrado antes de la fecha', () => {
  const c = (end, output, greenMs) => ({ end, greenMs, partialSince: null, tokens: { main: { output }, subagent: { output: 0 } } });
  const changes = [...[10, 20, 30, 40, 50].map((o, i) => c(day(i + 1), o, i < 4 ? 5 : null)), c(day(10), 999, 999), c(null, 999, 999), { ...c(day(3), 999, 7), partialSince: 'x' }];
  assert.deepEqual(baseline(changes, '2026-02-10'), { tokens: 30, greenMs: 5, count: 5 });
  assert.deepEqual(baseline(changes.slice(0, 4), '2026-02-10'), { tokens: null, greenMs: null, count: 4 }, 'menos de 5 no son una línea base');
});

test('phase start: valida, no guarda con GitHub incompleto y no se pisa', async () => {
  const s = setup();
  const file = join(s.base, 'harness', 'metrics', 'proj', 'phase.json');
  const start = async (...extra) => {
    const f = s.c();
    return { code: await run(['phase', 'start', s.repo.dir, '--key', 'PROJ', ...extra], f.ctx), out: f.stdout, err: f.stderr };
  };
  try {
    s.put(s.repo.dir, 'a', 'PROJ-1');
    assert.equal((await start('--since', '2026-01-01')).code, 2);
    assert.equal((await start('--name', '2')).code, 2);
    assert.equal((await start('--name', '2', '--since', '2999-01-01')).code, 2);
    writeFileSync(join(s.base, 'gh'), '#!/bin/sh\necho boom >&2; exit 1\n');
    assert.equal((await start('--name', '2', '--since', '2026-01-01')).code, 1);
    assert.equal(existsSync(file), false);
    writeFileSync(join(s.base, 'gh'), '#!/bin/sh\n[ "$1" = api ] || echo "[]"\n');
    const ok = await start('--name', '2', '--since', '2026-01-01');
    assert.equal(ok.code, 0, ok.err);
    const before = readFileSync(file, 'utf8');
    assert.equal((await start('--name', '3', '--since', '2026-01-02')).code, 2);
    assert.equal(readFileSync(file, 'utf8'), before);
  } finally { s.cleanup(); }
});
test('blocks lista los pendientes con su detalle, sin GitHub, y mark los resuelve', async () => {
  const s = setup();
  try {
    const dir = join(s.base, 'projects', projectSlug(s.repo.dir));
    mkdirSync(dir, { recursive: true });
    const row = (id, ts) => [
      { type: 'assistant', timestamp: ts, message: { id: `m${id}`, model: 'x', usage: {}, content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: `/privado/${id}.txt` } }] } },
      { type: 'user', uuid: id, timestamp: ts, message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: `PreToolUse:Read hook error: [harness] Ruta fuera del engagement activo (/w): /privado/${id}.txt` }] } }];
    writeFileSync(join(dir, 's.jsonl'), [...row('t1', day(1)), ...row('t2', day(12))].map((x) => JSON.stringify(x)).join('\n'));
    writeFileSync(join(s.base, 'gh'), '#!/bin/sh\ntouch "$(dirname "$0")/llamado"; exit 1\n');
    const cli = async (...a) => { const f = s.c(); return { code: await run(['blocks', ...a, '--key', 'PROJ'], f.ctx), out: f.stdout, err: f.stderr }; };
    const all = await cli(s.repo.dir);
    assert.equal(all.code, 0, all.err);
    assert.match(all.out, /t1[\s\S]*\/privado\/t1\.txt[\s\S]*t2/);
    const ledger = join(s.base, 'harness', 'metrics', 'proj');
    assert.doesNotMatch(readFileSync(join(ledger, 'blocks.jsonl'), 'utf8'), /privado/);
    writeFileSync(join(ledger, 'phase.json'), JSON.stringify(PHASE));
    const phase = await cli(s.repo.dir);
    assert.doesNotMatch(phase.out, /t1/);
    assert.match(phase.out, /t2/);
    assert.match((await cli(s.repo.dir, '--all')).out, /t1/);
    assert.equal((await cli('mark', 't1')).code, 2);
    assert.equal((await cli('mark', 't1', '--false', '--ok')).code, 2);
    assert.equal((await cli('mark', '--false')).code, 2);
    assert.equal((await cli('mark', 't1', 't2', '--false')).code, 0);
    rmSync(join(dir, 's.jsonl'));
    assert.match((await cli(s.repo.dir, '--all')).out, /Sin bloqueos por revisar/);
    writeFileSync(join(ledger, 'blocks.jsonl'), `${JSON.stringify(block(7, { verdict: undefined }))}\n`);
    assert.match((await cli(s.repo.dir)).out, /detalle no disponible/);
    assert.equal(existsSync(join(s.base, 'llamado')), false);
  } finally { s.cleanup(); }
});

test('un PR abierto antes de la fase y mergeado en ella cuenta en la fase', () => {
  const r = inPhase([1], { repos: [{ ...api, deploys: [], ci: [], prs: [pr({ createdAt: day(5), mergedAt: day(12), scenarios: false }), pr({ createdAt: day(12), mergedAt: day(13), scenarios: true })] }] });
  assert.deepEqual([metric(r, 'spec-coverage').value, metric(r, 'spec-coverage').state], ['1 de 2 (50 %)', 'rojo']);
});

test('flaky cuenta pruebas inestables, no relanzamientos, y las nombra', () => {
  const f = fixture();
  const ci = (extra) => ({ ...api.ci[0], attempt: 2, flaky: null, ...extra });
  const go = (list) => { f.repos = [specs, { ...api, ci: list }]; return metric(buildReport(f), 'flaky'); };
  assert.equal(go([ci()]).state, 'verde');
  const m = go([ci({ flaky: { tests: ['cierra las conexiones'], unread: false } }), ci({ flaky: { tests: [], unread: true } }), ci()]);
  assert.equal(m.state, 'rojo');
  assert.match(m.value, /67 %|2 de 3/);
  assert.match(m.detail, /«cierra las conexiones»/);
});
