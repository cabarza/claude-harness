import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { parseTofuTest, toJUnit, run } from '../../plugins/core/scripts/tofu-test.mjs';
import { parseJUnit } from '../../plugins/core/scripts/spec-coverage.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const runLine = (name, status) => JSON.stringify({ type: 'test_run', '@message': `${name}... ${status}`, test_run: { path: 'tests/a.tftest.hcl', run: name, status } });
const SUMMARY = JSON.stringify({ type: 'test_summary', test_summary: { status: 'pass' } });
const dirs = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** modules: { nombre: { init: código, test: código, out: salida, tests: false para no tener pruebas } } */
function repo(modules) {
  const dir = mkdtempSync(join(tmpdir(), 'tofu test-')); dirs.push(dir);
  const put = (rel, text) => { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); };
  for (const [name, m] of Object.entries(modules)) {
    put(`infra/tofu/modules/${name}/main.tf`, '');
    if (m.tests !== false) put(`infra/tofu/modules/${name}/tests/a.tftest.hcl`, '');
    put(`fake/${name}.init`, String(m.init ?? 0));
    put(`fake/${name}.test`, String(m.test ?? 0));
    put(`fake/${name}.out`, `${m.out ?? ''}\n${m.cut ? '' : SUMMARY}\n`);
  }
  put('tofu', `#!/bin/sh
m=$(basename "\${1#-chdir=}")
echo "$m $2 $3" >> calls.log
if [ "$2" = test ]; then cat "fake/$m.out"; else echo "init de $m"; fi
exit $(cat "fake/$m.$2")
`);
  chmodSync(join(dir, 'tofu'), 0o755);
  return dir;
}
async function exec(dir, argv = ['--tofu', './tofu']) {
  const f = fakeCtx(dir, process.env);
  const code = await run(argv, f.ctx);
  const file = join(dir, 'reports', 'junit-tofu.xml');
  return { code, out: f.stdout, err: f.stderr, cases: existsSync(file) ? parseJUnit(readFileSync(file, 'utf8')) : null };
}
const names = (r) => r.cases.map((c) => [c.classname, c.name, c.status]);

test('parseTofuTest: error y estados desconocidos son falla', () => {
  const { cases, messages } = parseTofuTest([runLine('SC-PROJ-1-1-ok', 'pass'), runLine('b', 'fail'), runLine('c', 'error'), runLine('d', 'skip'), runLine('e', 'pending'), 'texto', 'null'].join('\n'));
  assert.deepEqual(cases.map((c) => c.status), ['passed', 'failed', 'failed', 'skipped', 'failed']);
  assert.ok(messages.includes('texto'));
});
test('el JUnit se lee con parseJUnit y escapa el XML', () => {
  const [c] = parseJUnit(toJUnit([{ file: 'red/tests/a.tftest.hcl', name: 'SC-PROJ-1-1 <a> & "b"', status: 'passed' }]));
  assert.deepEqual([c.classname, c.name, c.status], ['red/tests/a.tftest.hcl', 'SC-PROJ-1-1 <a> & "b"', 'passed']);
});
test('dos módulos en verde; el que no tiene pruebas se omite', async () => {
  const dir = repo({ red: { out: runLine('SC-PROJ-1-1-a', 'pass') }, base: { out: runLine('SC-PROJ-1-2-b', 'pass') }, vacio: { tests: false } });
  const r = await exec(dir);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(names(r), [['base/tests/a.tftest.hcl', 'SC-PROJ-1-2-b', 'passed'], ['red/tests/a.tftest.hcl', 'SC-PROJ-1-1-a', 'passed']]);
  assert.doesNotMatch(readFileSync(join(dir, 'calls.log'), 'utf8'), /vacio/);
  assert.match(r.out, /SC-PROJ-1-1-a\.\.\. pass/);
});
test('una prueba fallida no impide correr los demás módulos', async () => {
  const r = await exec(repo({ a: { test: 1, out: runLine('x', 'fail') }, b: { out: runLine('y', 'pass') } }));
  assert.equal(r.code, 1);
  assert.deepEqual(r.cases.map((c) => c.status), ['failed', 'passed']);
});
test('init que falla deja un caso fallido y no corre las pruebas', async () => {
  const dir = repo({ a: { init: 1 } });
  const r = await exec(dir);
  assert.equal(r.code, 1);
  assert.deepEqual(names(r), [['a', 'init', 'failed']]);
  assert.doesNotMatch(readFileSync(join(dir, 'calls.log'), 'utf8'), /a test/);
});
test('test que sale con error sin casos fallidos, o sin ningún caso, es falla', async () => {
  const cut = await exec(repo({ a: { test: 1, cut: true, out: `${runLine('x', 'pass')}\n{"type":"test_r` } }));
  assert.equal(cut.code, 1);
  assert.deepEqual(names(cut).at(-1), ['a', 'test', 'failed']);
  const none = await exec(repo({ a: { out: '' } }));
  assert.equal(none.code, 1);
  assert.deepEqual(names(none), [['a', 'test', 'failed']]);
});
test('salida cortada con código 0, o todo omitido, es falla', async () => {
  for (const m of [{ cut: true, out: runLine('x', 'pass') }, { out: runLine('x', 'skip') }]) {
    const r = await exec(repo({ a: m }));
    assert.equal(r.code, 1);
    assert.deepEqual(names(r).at(-1), ['a', 'test', 'failed']);
  }
});
test('módulos anidados y todos los formatos de prueba se ejecutan; .terraform no', async () => {
  const dir = repo({ uno: { out: runLine('x', 'pass') }, sub: { tests: false, out: runLine('y', 'pass') }, json: { tests: false, out: runLine('z', 'pass') } });
  const base = join(dir, 'infra/tofu/modules');
  for (const [d, f] of [['uno/sub', 'b.tofutest.hcl'], ['json/tests', 'c.tftest.json'], ['uno/.terraform/modules/ajeno/tests', 'd.tftest.hcl']]) {
    mkdirSync(join(base, d), { recursive: true });
    writeFileSync(join(base, d, f), '');
  }
  const r = await exec(dir);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.cases.map((c) => c.classname), ['json/tests/a.tftest.hcl', 'uno/tests/a.tftest.hcl', 'uno/sub/tests/a.tftest.hcl']);
});
test('sin ninguna prueba sale 1 y no deja el reporte anterior', async () => {
  const dir = repo({ a: { tests: false } });
  mkdirSync(join(dir, 'reports'));
  writeFileSync(join(dir, 'reports', 'junit-tofu.xml'), '<testsuite><testcase name="viejo"/></testsuite>');
  const r = await exec(dir);
  assert.equal(r.code, 1);
  assert.match(r.err, /no encontr/);
  assert.equal(r.cases, null);
});
test('--tofu acepta un comando con argumentos; un tofu inexistente es falla', async () => {
  const mods = { a: { out: runLine('x', 'pass') } };
  assert.equal((await exec(repo(mods), ['--tofu', 'env X=1 ./tofu'])).code, 0);
  assert.equal((await exec(repo(mods), ['--tofu', './no-existe'])).code, 1);
  assert.equal((await exec(repo(mods), ['--otra'])).code, 2);
});
