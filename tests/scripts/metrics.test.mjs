import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildReport, renderText } from '../../plugins/core/lib/metrics/report.mjs';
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
    ['flaky', 'verde'], ['falsos-positivos', 'sin-datos'], ['fan-out', 'sin-datos'], ['deploys', 'verde']]);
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
