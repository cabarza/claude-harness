import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../../plugins/core/scripts/test-integrity.mjs';
import { tmpRepo } from '../helpers/tmp-repo.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

// develop con un test bloqueado; la rama feature lo modifica.
function repoWithLockedTest() {
  const r = tmpRepo({ files: { 'src/a.spec.ts': "it('a', () => expect(1).toBe(1));\n", '.harness/locked-tests': 'src/a.spec.ts\n' } });
  r.run('switch', '-q', '-c', 'feature/PROJ-1-x');
  r.write('src/a.spec.ts', "it('a', () => expect(2).toBe(2));\n");
  r.commit('test: cambia test bloqueado');
  return r;
}
const exec = async (r, argv, env = {}) => {
  const f = fakeCtx(r.dir, env);
  const code = await run(['--base', 'develop', ...argv], f.ctx);
  return { code, out: f.stdout };
};

describe('harness test-integrity: tests bloqueados y labels', () => {
  const repos = [];
  after(() => repos.forEach((r) => r.cleanup()));
  const repo = () => { const r = repoWithLockedTest(); repos.push(r); return r; };

  test('en CI sin label: falla', async () => {
    const r = await exec(repo(), [], { CI: 'true', HARNESS_PR: '1' });
    assert.equal(r.code, 1);
    assert.match(r.out, /\[test-bloqueado\] src\/a\.spec\.ts/);
  });

  test('en CI con label spec-changed: pasa y el test puede seguir bloqueado', async () => {
    const r = await exec(repo(), [], { CI: 'true', HARNESS_PR: '1', HARNESS_LABELS: 'spec-changed' });
    assert.equal(r.code, 0, r.out);
  });

  test('fuera de la CI: queda pendiente, no falla, e ignora HARNESS_LABELS y --labels', async () => {
    const rp = repo();
    const r = await exec(rp, [], { HARNESS_LABELS: 'spec-changed' });
    assert.equal(r.code, 0);
    assert.match(r.out, /pendiente\(s\) de aprobación en el PR/);
    const j = await exec(rp, ['--labels', 'spec-changed', '--json'], {});
    const o = JSON.parse(j.out);
    assert.equal(o.pending.length, 1);
    assert.equal(o.violations.length, 0);
  });

  test('CI por push (sin HARNESS_PR): pendiente, no falla', async () => {
    const r = await exec(repo(), [], { CI: 'true' });
    assert.equal(r.code, 0);
    assert.match(r.out, /pendiente/);
  });

  test('--strict (SubagentStop): falla fuera de la CI', async () => {
    const r = await exec(repo(), ['--strict'], { HARNESS_LABELS: 'spec-changed' });
    assert.equal(r.code, 1);
  });

  test('fuera de la CI: .only sigue fallando', async () => {
    const rp = repo();
    rp.write('src/b.spec.ts', "it.only('b', () => {});\n");
    rp.commit('test: b');
    const r = await exec(rp, [], {});
    assert.equal(r.code, 1);
    assert.match(r.out, /\[focus\]/);
  });

  test('quitar un test del bloqueo sin spec: pendiente local, falla en CI', async () => {
    const rp = tmpRepo({ files: { 'src/a.spec.ts': 'x\n', '.harness/locked-tests': 'src/a.spec.ts\n' } });
    repos.push(rp);
    rp.run('switch', '-q', '-c', 'feature/PROJ-1-x');
    rp.write('.harness/locked-tests', '');
    rp.commit('chore: desbloquea');
    assert.equal((await exec(rp, [], {})).code, 0);
    assert.equal((await exec(rp, [], { CI: '1', HARNESS_PR: '1' })).code, 1);
  });
});

describe('harness test-integrity: cuarentena', () => {
  const repos = [];
  after(() => repos.forEach((r) => r.cleanup()));
  const CI = { CI: 'true', HARNESS_PR: '1' };
  const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const mark = (n = 10) => `// @quarantine PROJ-77 ${day(n)}`;
  /** Rama con `after` sobre `before`; devuelve las reglas que incumple. */
  const rules = async (before, change, { env = CI, argv = [], locked = [] } = {}) => {
    const r = tmpRepo({ files: { ...before, '.harness/locked-tests': `${locked.join('\n')}\n` } });
    repos.push(r);
    r.run('switch', '-q', '-c', 'feature/PROJ-1-x');
    for (const [f, text] of Object.entries(change)) r.write(f, text);
    r.commit('test: x');
    const res = await exec(r, ['--json', ...argv], env);
    const o = JSON.parse(res.out);
    return { code: res.code, rules: o.violations.map((v) => v.rule), pending: o.pending.map((v) => v.rule) };
  };
  const added = async (line, file = 'src/b.spec.ts') => (await rules({}, { [file]: `${line}\n` })).rules;

  test('desactivar una prueba exige cuarentena: el ticket ya no basta', async () => {
    for (const l of ["it.skip('x', f); // PROJ-77", "it.skip.each([1])('x', f); // PROJ-77", "it.concurrent.skip('x', f); // PROJ-77", "xit('x', f); // PROJ-77", "test.fixme('x', f); // PROJ-77", 'test.skip(); // PROJ-77', "test.skip(true, 'x'); // PROJ-77", "describe.skip('x', f); // PROJ-77"]) {
      assert.deepEqual(await added(l), ['skip-sin-cuarentena'], l);
    }
    assert.deepEqual(await added('@Disabled // PROJ-77', 'src/test/java/ATest.java'), ['skip-sin-cuarentena']);
    for (const l of [`it.skip('x', f); ${mark()}`, `xit('x', f); ${mark()}`, `test.fixme('x', f); ${mark()}`]) assert.deepEqual(await added(l), [], l);
    assert.deepEqual(await added(`@Disabled("x") ${mark()}`, 'src/test/java/ATest.java'), []);
  });

  test('skip condicional y todo: basta el ticket', async () => {
    for (const l of ["test.skip(isMobile, 'motivo')", "it.todo('x')", "test.fixme(({ browserName }) => browserName === 'webkit', 'x')"]) {
      assert.deepEqual(await added(`${l}; // PROJ-77`), [], l);
      assert.deepEqual(await added(`${l};`), ['skip-sin-issue'], l);
    }
  });

  test('una marca que no es un comentario, incompleta o en código que no se entiende no sirve', async () => {
    for (const l of ["it.skip('x // @quarantine', f);", `const s = "it.skip('c') ${mark()}";`, "it.skip('x', f); // @quarantine PROJ-77", `if (x) /\`/.test(y);\nit.skip('x', f); // @quarantine PROJ-1 2099-01-01`]) {
      assert.ok((await added(l)).includes('skip-sin-cuarentena'), l);
    }
  });

  test('declarar una prueba con test.skip no es un skip condicional', async () => {
    for (const l of ['test.skip(NAME, f); // PROJ-1', "test.skip( // PROJ-1\n  'inestable', f);", 'test.skip(NAME, async () => { ok(); }); // PROJ-1']) assert.deepEqual(await added(l), ['skip-sin-cuarentena'], l);
  });

  test('skips condicionales normales de Playwright pasan con ticket, también en varias líneas', async () => {
    for (const l of ["test.skip(\n  browserName === 'firefox',\n  'PROJ-1 no soportado',\n);", 'if (isMobile) test.skip(); // PROJ-1', "test.skip(({ isMobile }) => isMobile, 'PROJ-1');", 'test.describe.skip; context.repo.skip(10);']) assert.deepEqual(await added(l), [], l);
  });

  test('líneas que empiezan con ++ y rutas con tildes no esconden un cambio', async () => {
    assert.ok((await added("++ i;\nit.skip('x', f); // PROJ-1")).includes('skip-sin-cuarentena'));
    assert.ok((await added("it.skip('x', f); // PROJ-1", 'src/año.spec.ts')).includes('skip-sin-cuarentena'));
  });

  test('prueba bloqueada: acepta solo poner, renovar o quitar la marca', async () => {
    const f = 'src/a.spec.ts';
    const on = "it('SC-PROJ-1-5 a', () => {\n  expect(1).toBe(1);\n});\n";
    const off = (n, l1 = `it.skip('SC-PROJ-1-5 a', () => { ${mark(n)}`) => on.replace(/^.*/, () => l1);
    const go = (a, b) => rules({ [f]: a }, { [f]: b }, { locked: [f] });
    assert.deepEqual((await go(on, off(10))).rules, []);
    assert.deepEqual((await go(off(3), off(12))).rules, []);
    assert.deepEqual((await go(off(3), on)).rules, []);
    const no = async (a, b) => assert.ok((await go(a, b)).rules.includes('test-bloqueado'), b);
    await no(on, off(10).replace('SC-PROJ-1-5 a', 'SC-PROJ-1-5 b'));
    await no(on, off(10).replace('toBe(1)', 'toBe(2)'));
    await no(on, `${off(10)}\n`);
    await no(on, on.replace('toBe(1);', `toBe(1); ${mark()}`));
    await no(off(3), off(3).replace(` ${mark(3)}`, ''));
    await no("it('a', () => {\n  x`\n-- uno\n`;\n});\n", `it.skip('a', () => { ${mark()}\n  x\`\n-- dos\n\`;\n});\n`);
  });

  test('vencida en un archivo que el PR no toca: falla, también en local; a un subagente solo se le informa', async () => {
    const before = { 'src/a.spec.ts': `it.skip('a', f); ${mark(-1)}\n` };
    const other = { 'src/x.ts': 'x\n' };
    assert.deepEqual((await rules(before, other)).rules, ['cuarentena-vencida']);
    assert.equal((await rules(before, other, { env: {} })).code, 1);
    const strict = await rules(before, other, { env: {}, argv: ['--strict'] });
    assert.equal(strict.code, 0);
    assert.deepEqual(strict.pending, ['cuarentena-vencida']);
  });

  test('demasiadas o a más de 14 días: falla. Un .skip antiguo sin marca no se informa', async () => {
    const q = (n, d = 10) => `it.skip('${n}', f); ${mark(d)}\n`;
    assert.deepEqual((await rules({}, { 'src/a.spec.ts': q('a') + q('b') })).rules, ['cuarentena-excedida']);
    assert.deepEqual((await rules({}, { 'src/a.spec.ts': q('a', 20) })).rules, ['cuarentena-invalida']);
    assert.deepEqual((await rules({ 'src/a.spec.ts': "it.skip('a', f); // PROJ-7\n" }, { 'src/x.ts': 'x\n' })).rules, []);
  });
});

describe('harness test-integrity: contrato de la API sin change', () => {
  const CI = { CI: 'true', HARNESS_PR: '1' };
  const check = async (branch, env, file = 'contracts/openapi.yaml', fn = (r) => r.write(file, 'b: 1\n')) => {
    const r = tmpRepo({ files: { [file]: 'a: 1\n' } });
    try {
      r.run('switch', '-q', '-c', 'pr');
      fn(r);
      r.commit();
      if (branch) r.run('switch', '-q', '-c', branch); else r.run('checkout', '-q', '--detach');
      return await exec(r, [], env);
    } finally { r.cleanup(); }
  };
  test('en la CI del PR falla si la rama no lleva ticket', async () => {
    const r = await check('arreglos', CI);
    assert.equal(r.code, 1);
    assert.match(r.out, /\[contrato-sin-change\] contracts\/openapi\.yaml/);
    assert.equal((await check('arreglos', CI, undefined, (x) => x.run('rm', '-q', 'contracts/openapi.yaml'))).code, 1, 'borrarlo también cuenta');
  });
  test('la CI trabaja sin rama: usa GITHUB_HEAD_REF, y sin ella no adivina', async () => {
    assert.equal((await check(null, { ...CI, GITHUB_HEAD_REF: 'arreglos' })).code, 1);
    assert.equal((await check(null, { ...CI, GITHUB_HEAD_REF: 'feature/PROJ-1-x' })).code, 0);
    assert.equal((await check(null, CI)).code, 0);
  });
  test('pasa en la rama de un change, en develop → main, fuera de la CI y con otros archivos', async () => {
    for (const b of ['feature/PROJ-1-x', 'feature/PROJ-1-x--api', 'fix/PROJ-2-y', 'develop', 'release-please--branches--main']) {
      assert.equal((await check(null, { ...CI, GITHUB_HEAD_REF: b })).code, 0, b);
    }
    assert.equal((await check('arreglos', {})).code, 0);
    assert.equal((await check('arreglos', CI, 'contracts/README.md')).code, 0);
  });
});
