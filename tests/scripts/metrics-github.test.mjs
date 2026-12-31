import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { changeOfBranch, collectRepo } from '../../plugins/core/lib/metrics/github.mjs';

const ok = (data) => ({ status: 0, stdout: typeof data === 'string' ? data : JSON.stringify(data), stderr: '' });
const pr = (number, head, base, extra = {}) => ({ number, headRefName: head, baseRefName: base, state: 'MERGED', createdAt: '2026-01-01T10:00:00Z', mergedAt: '2026-01-01T11:00:00Z', mergedBy: { login: 'ana', is_bot: false }, ...extra });
const run = (databaseId, workflowName, extra = {}) => ({ databaseId, workflowName, conclusion: 'success', event: 'push', headBranch: 'develop', attempt: 1, createdAt: '2026-01-01T12:00:00Z', updatedAt: '2026-01-01T12:05:00Z', ...extra });
const job = (name, conclusion, extra = {}) => ({ id: 1, name, conclusion, runner_id: 5, steps: [{}], ...extra });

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
  const jobsOf = /\/actions\/runs\/(\d+)\/jobs/.exec(args[1]);
  if (jobsOf) return ok({ jobs: jobs[jobsOf[1]] ?? [] });
  if (args[1].includes('/logs')) return ok('error de la aplicación');
  if (args[0] === 'api' && args[1].includes('/actions/runs')) return ok(runs.map((r) => JSON.stringify(r)).join('\n'));
  if (args[0] === 'api') return ok('2026-01-01T10:10:00Z\n2026-01-01T10:50:00Z\n');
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
  assert.equal(calls.some((c) => /runs\/(13|14)\/jobs/.test(c)), false);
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

/** Un despliegue con un único job; `log` es la respuesta de gh al pedir su log. */
function deployOf(j, log) {
  const seen = [];
  const r = collectRepo((args) => {
    seen.push(args.join(' '));
    if (args[0] === 'pr') return ok([]);
    if (args[1].includes('/logs')) return log;
    if (args[1].includes('/jobs')) return ok({ jobs: [j] });
    return ok(JSON.stringify(run(10, 'deploy')));
  }, 'o/api', { key: 'PROJ', role: 'api' });
  return { ...r, deploy: r.deploys[0], askedLog: seen.some((c) => c.includes('/logs')) };
}
test('un job que nunca partió no llegó al servidor, sin pedir su log', () => {
  const r = deployOf(job('staging', 'failure', { runner_id: 0, steps: [] }));
  assert.deepEqual([r.deploy.ok, r.deploy.reached, r.askedLog], [false, 'no-iniciado', false]);
});
test('servidor apagado se reconoce en el log; cualquier otro error es falla', () => {
  const reached = (...lines) => deployOf(job('staging', 'failure'), ok(lines.map((l) => `2026-01-01T00:00:00.0000000Z ${l}`).join('\n'))).deploy.reached;
  const off = 'aws: [ERROR]: An error occurred (InvalidInstanceId) when calling the SendCommand operation: Instances not in a valid state';
  const start = ['##[group]Run deploy.sh', '\u001b[36;1mdeploy.sh\u001b[0m', '##[endgroup]', ''];
  assert.equal(reached(...start, off, '##[error]Process completed with exit code 254.'), 'servidor-apagado');
  assert.equal(reached(...start, 'despliegue no sano'), null);
  assert.equal(reached(...start, 'la versión nueva no responde', off), null, 'ya había corrido algo: el despliegue pudo tumbar el servidor');
  assert.equal(reached(...start, 'no sano', '##[error]exit 1', ...start, off), null, 'el fallo fue antes, en otro paso');
  assert.equal(reached('##[group]Run x', `\u001b[36;1mgrep "${off}"\u001b[0m`, '##[endgroup]', 'no sano'), null, 'el texto del script no es un error');
});
test('un log ilegible cuenta como falla y avisa, sin marcar el repo como incompleto', () => {
  const r = deployOf(job('staging', 'failure'), { status: 1, stdout: '', stderr: 'HTTP 410' });
  assert.deepEqual([r.deploy.ok, r.deploy.reached, r.errors], [false, null, []]);
  assert.match(r.notes[0], /log.*HTTP 410/);
});
test('una falla real no desaparece al relanzar con el servidor apagado', () => {
  const attempts = (...list) => collectRepo((args) => {
    if (args[0] === 'pr') return ok([]);
    if (args[1].includes('/logs')) return ok('no sano');
    if (args[1].includes('/jobs')) { assert.match(args[1], /filter=all/); return ok({ jobs: list }); }
    return ok(JSON.stringify(run(10, 'deploy')));
  }, 'o/api', { key: 'PROJ', role: 'api' }).deploys.map((d) => [d.ok, d.reached]);
  const never = { runner_id: 0, steps: [] };
  assert.deepEqual(attempts(job('staging', 'failure', { run_attempt: 1 }), job('staging', 'failure', { ...never, run_attempt: 2 })), [[false, null]]);
  assert.deepEqual(attempts(job('staging', 'failure', { run_attempt: 1 }), job('staging', 'success', { run_attempt: 2 })), [[true, null]], 'como antes: cuenta el último que llegó');
  assert.deepEqual(attempts(job('staging', 'failure', { ...never, run_attempt: 1 }), job('staging', 'failure', { ...never, run_attempt: 2 })), [[false, 'no-iniciado']]);
});
test('un despliegue correcto no pide el log', () => {
  const r = deployOf(job('staging', 'success'));
  assert.deepEqual([r.deploy.ok, r.deploy.reached, r.askedLog], [true, null, false]);
});

/** Zip mínimo, como el que entrega GitHub: tamaños solo en el directorio central. */
function zip(files) {
  const locals = []; const central = []; let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(text));
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 6); l.writeUInt16LE(8, 8); l.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(text.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(at, 42);
    locals.push(l, Buffer.from(name), data); central.push(c, Buffer.from(name));
    at += 30 + name.length + data.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, dir, end]);
}
const junit = (cases) => zip({ 'reports/junit.xml': `<testsuite>${Object.entries(cases).map(([n, bad]) => `<testcase name="${n}">${bad ? '<failure/>' : ''}</testcase>`).join('')}</testsuite>` });

/** Corrida de CI relanzada: un elemento por intento, {junit, conclusion, steps, expired}. */
function rerun(attempts, extra = {}) {
  const seen = [];
  const at = (n, min) => `2026-01-0${n}T10:0${min}:00Z`;
  const r = collectRepo((args, opts) => {
    if (args[0] === 'pr') return ok([]);
    seen.push(args[1]);
    const zipOf = /artifacts\/(\d+)\/zip$/.exec(args[1]);
    if (zipOf) { assert.equal(opts?.binary, true); const a = attempts[zipOf[1] - 1]; return a.junit === 'roto' ? { status: 0, stdout: Buffer.from('no es un zip') } : { status: 0, stdout: a.junit }; }
    const one = /runs\/20\/attempts\/(\d+)(\/jobs)?/.exec(args[1]);
    if (one?.[2]) return ok({ jobs: [{ conclusion: 'failure', steps: attempts[one[1] - 1].steps ?? [{ name: 'Run task ci', conclusion: 'failure' }] }] });
    if (one) return ok({ run_started_at: at(one[1], 0), conclusion: attempts[one[1] - 1].conclusion ?? (Number(one[1]) === attempts.length ? 'success' : 'failure') });
    if (args[1].includes('/runs/20/artifacts')) return ok({ artifacts: attempts.flatMap((a, i) => (a.junit ? [{ id: i + 1, name: 'junit', expired: Boolean(a.expired), created_at: at(i + 1, 5) }] : [])).reverse() });
    return ok(JSON.stringify(run(20, 'ci', { attempt: attempts.length, ...extra })));
  }, 'o/api', { key: 'PROJ', role: 'api' });
  return { flaky: r.ci[0].flaky, notes: r.notes, errors: r.errors, calls: seen.length };
}
const good = { junit: junit({ a: false, b: false }) };

test('flaky: la misma prueba falla y después pasa', () => {
  const r = rerun([{ junit: junit({ a: true, b: false }) }, good]);
  assert.deepEqual(r.flaky, { tests: ['a'], unread: false });
  assert.deepEqual([r.notes, r.errors], [[], []]);
});
test('flaky: relanzada por otra cosa no cuenta (sin pruebas fallidas, o sin llegar a correrlas)', () => {
  assert.equal(rerun([good, good]).flaky, null);
  assert.equal(rerun([{ steps: [{ name: 'checkout', conclusion: 'failure' }, { name: 'Run task ci', conclusion: 'skipped' }] }, good]).flaky, null);
  assert.equal(rerun([{ conclusion: 'cancelled' }, good]).flaky, null);
});
test('flaky: un JUnit vencido, ausente o ilegible cuenta y se avisa', () => {
  for (const first of [{ ...good, expired: true }, {}, { junit: 'roto' }, { junit: zip({ 'reports/otro.txt': 'x' }) }, { junit: junit({ 'no aparece después': true }) }]) {
    const r = rerun([first, good]);
    assert.deepEqual(r.flaky, { tests: [], unread: true });
    assert.match(r.notes[0], /corrida 20/);
  }
  assert.equal(rerun([{ junit: junit({ a: true }) }, {}]).flaky.unread, true);
});
test('flaky: un solo intento o sin terminar en verde no hace llamadas extra', () => {
  assert.equal(rerun([good]).calls, 1);
  const red = rerun([{ junit: junit({ a: true }) }, { junit: junit({ a: true }) }], { conclusion: 'failure' });
  assert.deepEqual([red.calls, red.flaky], [1, null]);
});
