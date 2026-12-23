import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, chmodSync, existsSync, readFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../plugins/core/scripts/evidence.mjs';
import { codeHash, evidencePath, readEvidence } from '../../plugins/core/lib/evidence.mjs';
import { tmpRepo } from '../helpers/tmp-repo.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const root = mkdtempSync(join(tmpdir(), 'harness-evidence-'));
after(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
/** PATH con un `task` falso: ejecuta `script` en el cwd del repo. */
function env(script) {
  const bin = join(root, `bin${n++}`);
  mkdirSync(bin);
  writeFileSync(join(bin, 'task'), `#!/bin/sh\n${script}\n`);
  chmodSync(join(bin, 'task'), 0o755);
  return { ...process.env, PATH: `${bin}:${process.env.PATH}` };
}
const JUNIT = `mkdir -p reports && printf '<testsuite><testcase classname="c" name="SC-X-1-1 ok"/></testsuite>' > reports/junit.xml`;
const repo = () => tmpRepo({ branch: 'feature/X-1-a--api', files: { '.gitignore': 'reports/\n', 'src/a.js': '1' } });
const go = async (r, argv, e = env(JUNIT)) => { const f = fakeCtx(r.dir, e); const code = await run(argv, f.ctx); return { code, out: f.stdout, err: f.stderr }; };

describe('harness evidence', () => {
  test('codeHash ignora la evidencia y cambia con el código', () => {
    const r = repo();
    const h = codeHash(r.dir);
    r.write('.harness/evidence/x.json', '{}'); r.commit();
    assert.equal(codeHash(r.dir), h);
    r.write('src/a.js', '2'); r.commit();
    assert.notEqual(codeHash(r.dir), h);
  });
  test('la huella no depende de core.quotePath (rutas con acentos)', () => {
    const r = repo();
    r.write('docs/decisión.md', 'x'); r.commit();
    r.run('config', 'core.quotePath', 'false');
    const local = codeHash(r.dir);
    r.run('config', 'core.quotePath', 'true');
    assert.equal(codeHash(r.dir), local);
  });
  test('solo se excluyen los .json de evidencia: otro archivo en la carpeta cuenta', () => {
    const r = repo();
    const h = codeHash(r.dir);
    r.write('.harness/evidence/truco.js', 'x'); r.commit();
    assert.notEqual(codeHash(r.dir), h);
  });
  test('run corre task ci y escribe huella y casos, sin salidas del comando', async () => {
    const r = repo();
    const res = await go(r, ['run']);
    assert.equal(res.code, 0, res.err);
    const p = evidencePath('feature/X-1-a--api');
    assert.equal(p, '.harness/evidence/feature-X-1-a--api.json');
    const ev = JSON.parse(readFileSync(join(r.dir, p), 'utf8'));
    assert.equal(ev.hash, codeHash(r.dir));
    assert.deepEqual(ev.testcases, [{ name: 'SC-X-1-1 ok', classname: 'c', status: 'passed' }]);
    assert.deepEqual(Object.keys(ev).sort(), ['at', 'hash', 'testcases', 'version']);
  });
  test('árbol sucio → 1 sin correr task', async () => {
    const r = repo();
    r.write('src/b.js', 'x');
    const res = await go(r, ['run'], env('touch ran'));
    assert.equal(res.code, 1);
    assert.match(res.err, /src\/b\.js/);
    assert.ok(!existsSync(join(r.dir, 'ran')));
  });
  test('task ci que falla → sin archivo', async () => {
    const r = repo();
    assert.equal((await go(r, ['run'], env('exit 1'))).code, 1);
    assert.ok(!existsSync(join(r.dir, evidencePath('feature/X-1-a--api'))));
  });
  test('task ci que modifica archivos versionados → sin archivo', async () => {
    const r = repo();
    const res = await go(r, ['run'], env('echo 9 > src/a.js'));
    assert.equal(res.code, 1);
    assert.match(res.err, /src\/a\.js/);
  });
  test('los JUnit de una corrida anterior no cuentan', async () => {
    const r = repo();
    r.write('reports/junit-viejo.xml', '<testsuite><testcase name="SC-X-1-9 viejo"/></testsuite>');
    utimesSync(join(r.dir, 'reports/junit-viejo.xml'), new Date(0), new Date(0));
    await go(r, ['run']);
    assert.deepEqual(readEvidence(r.dir, 'feature/X-1-a--api'), null, 'sin commit no hay evidencia');
    r.commit('chore: evidencia');
    assert.deepEqual(readEvidence(r.dir, 'feature/X-1-a--api').testcases.map((t) => t.name), ['SC-X-1-1 ok']);
  });
  test('check: falta, vigente y vencida', async () => {
    const r = repo();
    assert.equal((await go(r, ['check'])).code, 1);
    await go(r, ['run']); r.commit('chore: evidencia');
    assert.equal((await go(r, ['check'])).code, 0);
    r.write('src/a.js', '3'); r.commit();
    const res = await go(r, ['check']);
    assert.equal(res.code, 1);
    assert.match(res.err, /cambió/);
  });
  test('uso', async () => {
    assert.equal((await go(repo(), [])).code, 2);
    assert.equal((await go(repo(), ['run', '--cmd', 'true'])).code, 2);
  });
});
