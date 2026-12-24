import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeOfBranch, collectRepo } from '../../plugins/core/lib/metrics/github.mjs';

const ok = (data) => ({ status: 0, stdout: typeof data === 'string' ? data : JSON.stringify(data), stderr: '' });
const pr = (number, head, base, extra = {}) => ({ number, headRefName: head, baseRefName: base, state: 'MERGED', createdAt: '2026-01-01T10:00:00Z', mergedAt: '2026-01-01T11:00:00Z', mergedBy: { login: 'ana', is_bot: false }, ...extra });
const run = (databaseId, workflowName, extra = {}) => ({ databaseId, workflowName, conclusion: 'success', event: 'push', headBranch: 'develop', attempt: 1, createdAt: '2026-01-01T12:00:00Z', updatedAt: '2026-01-01T12:05:00Z', ...extra });
const job = (name, conclusion) => ({ name, conclusion });

const prs = [
  pr(1, 'feature/PROJ-1-x--api', 'feature/PROJ-1-x', { mergedBy: { login: 'app/bot', is_bot: true } }),
  pr(2, 'feature/PROJ-1-x', 'develop'),
  pr(3, 'chore/x', 'develop'),
];
const runs = [
  run(10, 'deploy'), run(11, 'deploy'), run(12, 'deploy'),
  run(13, 'deploy', { conclusion: 'skipped' }),
  run(14, 'web', { event: 'pull_request' }),
  run(20, 'ci', { event: 'pull_request', headBranch: 'feature/PROJ-1-x', attempt: 2 }),
];
const jobs = {
  10: [job('staging', 'success'), job('production', 'failure')],
  11: [job('staging', 'failure')],
  12: [job('staging', 'cancelled')],
};
const calls = [];
const fakeGh = (args) => {
  calls.push(args.join(' '));
  if (args[0] === 'pr' && args[1] === 'list') return ok(prs);
  if (args[0] === 'pr' && args[1] === 'view') {
    return ok(args[2] === '1'
      ? { commits: [{ authoredDate: '2026-01-01T09:30:00Z' }, { authoredDate: '2026-01-01T09:00:00Z' }], comments: [] }
      : { commits: [], comments: [{ body: '<!-- merge-bot -->\n- ✘ **escenarios:** falta' }, { body: '<!-- merge-bot -->\n- ✔ **escenarios:** 2 en verde' }] });
  }
  if (args[0] === 'api' && args[1].includes('/actions/runs')) return ok(runs.map((r) => JSON.stringify(r)).join('\n'));
  if (args[0] === 'api') return ok('2026-01-01T10:10:00Z\n2026-01-01T10:50:00Z\n');
  if (args[0] === 'run' && args[1] === 'view') return ok({ jobs: jobs[args[2]] ?? [] });
  return { status: 1, stdout: '', stderr: 'no esperado' };
};
const collect = (role = 'api', opts = {}) => collectRepo(fakeGh, 'o/api', { key: 'PROJ', role, ...opts });

test('rama a cambio', () => {
  assert.deepEqual(changeOfBranch('feature/PROJ-1-x--api', 'PROJ'), { change: 'PROJ-1', part: 'api', archive: false });
  assert.equal(changeOfBranch('feature/PROJ-1-archive', 'PROJ').archive, true);
  assert.equal(changeOfBranch('chore/x', 'PROJ'), null);
  assert.equal(changeOfBranch('feature/PROJECT-1', 'PROJ'), null);
});
test('PR: bot, primer commit y escenarios del último comentario', () => {
  const [child, parent, ...rest] = collect().prs;
  assert.equal(rest.length, 0);
  assert.deepEqual([child.byBot, child.part, child.firstCommitAt, child.scenarios], [true, 'api', '2026-01-01T09:00:00Z', null]);
  assert.deepEqual([parent.byBot, parent.part, parent.scenarios, parent.intentApprovedAt], [false, null, true, null]);
});
test('el intent se consulta solo donde se pide', () => {
  assert.equal(collect('specs').prs[1].intentApprovedAt, '2026-01-01T10:10:00Z');
  assert.equal(collect('api', { intent: true }).prs[1].intentApprovedAt, '2026-01-01T10:10:00Z');
});
test('solo jobs de staging, sin saltados ni cancelados, y sin ver corridas de PR', () => {
  calls.length = 0;
  const r = collect();
  assert.deepEqual(r.deploys.map((d) => d.ok), [true, false]);
  assert.equal(calls.some((c) => c.startsWith('run view 14') || c.startsWith('run view 13')), false);
  assert.deepEqual(r.ci.map((c) => [c.branch, c.attempt]), [['feature/PROJ-1-x', 2]]);
  assert.deepEqual(r.errors, []);
});
test('una llamada fallida queda en errors', () => {
  const r = collectRepo(() => ({ status: 1, stdout: '', stderr: 'boom' }), 'o/api', { key: 'PROJ', role: 'api' });
  assert.match(r.errors[0], /boom/);
});
test('llegar al límite de 1000 queda en errors', () => {
  const many = Array.from({ length: 1000 }, (_, i) => pr(i, 'chore/x', 'develop'));
  const r = collectRepo((a) => ok(a[0] === 'pr' ? many : ''), 'o/api', { key: 'PROJ', role: 'api' });
  assert.match(r.errors[0], /1000/);
});
test('las corridas se piden por la API REST: `gh run list` no expone attempt en todas las versiones', () => {
  calls.length = 0;
  collect();
  assert.equal(calls.some((c) => c.startsWith('run list')), false);
  assert.ok(calls.some((c) => c.startsWith('api repos/o/api/actions/runs') && c.includes('run_attempt')));
});
test('el error de gh se resume en una línea', () => {
  const r = collectRepo(() => ({ status: 1, stdout: '', stderr: 'campo desconocido\nuno\ndos' }), 'o/api', { key: 'PROJ', role: 'api' });
  assert.doesNotMatch(r.errors[0], /uno/);
});
