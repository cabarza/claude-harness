import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { limitFor, parseMark, marksOf, onlyQuarantine, addMark, removeMark, scan, problems } from '../../plugins/core/lib/quarantine.mjs';
import { run } from '../../plugins/core/scripts/quarantine.mjs';
import { tmpRepo } from '../helpers/tmp-repo.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const MARK = '// @quarantine PROJ-77 2027-01-11';
const mark = { issue: 'PROJ-77', until: '2027-01-11' };

test('limitFor: el menor entre 5 y el 2 %, y al menos 1', () => {
  assert.deepEqual([295, 154, 10, 0].map(limitFor), [5, 3, 1, 1]);
});

describe('la marca en la línea', () => {
  test('parseMark lee ticket y fecha', () => {
    assert.deepEqual(parseMark(`it.skip('x', () => { ${MARK}`), mark);
    assert.deepEqual(parseMark("it.skip('x', f); // @quarantine GH-12 2027-01-11"), { issue: 'GH-12', until: '2027-01-11' });
    assert.equal(parseMark("it.skip('x', f); // PROJ-77"), null);
  });
  test('una marca incompleta o con una fecha imposible lo dice', () => {
    assert.deepEqual(parseMark('// @quarantine PROJ-77'), { issue: 'PROJ-77', until: null });
    assert.deepEqual(parseMark('// @quarantine 2027-01-11'), { issue: null, until: '2027-01-11' });
    assert.deepEqual(parseMark('// @quarantine PROJ-77 2027-02-31'), { issue: 'PROJ-77', until: null });
  });
  test('el ID del escenario no cuenta como ticket', () => {
    assert.equal(parseMark("it.skip('SC-PROJ-1-5 x', f); // @quarantine SC-PROJ-1-5 2027-01-11").issue, null);
  });
  test('también vale sola en la línea siguiente, donde la deja Prettier', () => {
    for (const [on, off] of [
      ["it('x', () => {\n  ok();\n});\n", `it.skip('x', () => {\n  ${MARK}\n  ok();\n});\n`],
      ["it(\n  'x',\n  f,\n);\n", `it.skip(\n  ${MARK}\n  'x',\n  f,\n);\n`],
    ]) {
      assert.deepEqual(marksOf('a.spec.ts', off), [{ file: 'a.spec.ts', line: 1, name: 'x', ...mark }]);
      assert.equal(removeMark(off, { name: 'x' }), on);
      assert.equal(onlyQuarantine('a.spec.ts', on, off), true);
      assert.equal(onlyQuarantine('a.spec.ts', on, off.replace('ok()', 'no()').replace('  f,', '  g,')), false);
    }
  });
  test('onlyQuarantine no se deja engañar por un `.skip` dentro de un texto', () => {
    const on = "it('a', () => { m('it.skip(1)'); });\n";
    assert.equal(onlyQuarantine('a.spec.ts', on, `it.skip('a', () => { m('it(1)'); }); ${MARK}\n`), false);
    assert.equal(onlyQuarantine('a.spec.ts', on, `it.skip('a', () => { m('it.skip(1)'); }); ${MARK}\n`), true);
  });
});

describe('addMark y removeMark', () => {
  const cases = {
    simple: ["it('SC-PROJ-1-5 cierra', async () => {\n  ok();\n});\n", "it.skip('SC-PROJ-1-5 cierra', async () => { // @quarantine PROJ-77 2027-01-11\n  ok();\n});\n"],
    test: ["  test('SC-PROJ-1-5 cierra', f);\n", `  test.skip('SC-PROJ-1-5 cierra', f); ${MARK}\n`],
    'nombre en la línea siguiente': ["it(\n  'SC-PROJ-1-5 cierra',\n  f,\n);\n", `it.skip( ${MARK}\n  'SC-PROJ-1-5 cierra',\n  f,\n);\n`],
    'each en una línea': ["it.each(['a)', \"b\"])('SC-PROJ-1-5 cierra', f);\n", `it.skip.each(['a)', "b"])('SC-PROJ-1-5 cierra', f); ${MARK}\n`],
    'each en varias líneas': ["it.each([\n  ['x', /['\"(]/],\n])(\n  'SC-PROJ-1-5 cierra',\n  f,\n);\n", `it.skip.each([ ${MARK}\n  ['x', /['"(]/],\n])(\n  'SC-PROJ-1-5 cierra',\n  f,\n);\n`],
    'each con tipos': ["it.each<[string, () => void]>([['a', f]])('SC-PROJ-1-5 cierra', g);\n", `it.skip.each<[string, () => void]>([['a', f]])('SC-PROJ-1-5 cierra', g); ${MARK}\n`],
    concurrent: ["it.concurrent('SC-PROJ-1-5 cierra', f);\n", `it.concurrent.skip('SC-PROJ-1-5 cierra', f); ${MARK}\n`],
    'comentario previo y CRLF': ["it('SC-PROJ-1-5 cierra', f); // lento\r\nfin();\r\n", `it.skip('SC-PROJ-1-5 cierra', f); // lento ${MARK}\r\nfin();\r\n`],
    'JSX en una línea': ["it('SC-PROJ-1-5 cierra', () => { render(<Foo a={x} />); });\n", `it.skip('SC-PROJ-1-5 cierra', () => { render(<Foo a={x} />); }); ${MARK}\n`],
    'sin salto final': ["it('SC-PROJ-1-5 cierra', f);", `it.skip('SC-PROJ-1-5 cierra', f); ${MARK}`],
    'comillas y JSX antes': ["// it('SC-PROJ-1-5 cierra', f)\nconst a = <p>don't {`${b ? `}` : ''}`}</p>;\nit('SC-PROJ-1-5 cierra', f);\n", `// it('SC-PROJ-1-5 cierra', f)\nconst a = <p>don't {\`\${b ? \`}\` : ''}\`}</p>;\nit.skip('SC-PROJ-1-5 cierra', f); ${MARK}\n`],
  };
  for (const [name, [before, marked]] of Object.entries(cases)) {
    test(name, () => {
      assert.equal(addMark(before, { name: 'SC-PROJ-1-5 cierra', ...mark }), marked);
      assert.equal(removeMark(marked, { name: 'SC-PROJ-1-5 cierra' }), before);
    });
  }
  test('acepta una parte del nombre si calza con una sola prueba', () => {
    assert.match(addMark("it('SC-PROJ-1-5 cierra', f);\nit('SC-PROJ-1-6 abre', f);\n", { name: 'SC-PROJ-1-6', ...mark }), /it\.skip\('SC-PROJ-1-6/);
  });
  const fails = (text, re, name = 'a') => assert.throws(() => addMark(text, { name, ...mark }), re);
  test('nombre inexistente o repetido: error claro', () => {
    fails("it('a', f);\n", /no hay ninguna prueba/i, 'z');
    fails("it('a', f);\ndescribe('x', () => {\n  it('a', f);\n});\n", /líneas 1, 3/);
  });
  test('ya desactivada, .only o un final de línea dentro de una plantilla: error', () => {
    fails(`it.skip('a', f); ${MARK}\n`, /ya está en cuarentena.*remove/i);
    fails("xit('a', f);\n", /ya está desactivada/i);
    fails("it.only('a', f);\n", /only/);
    fails("it.each`x\n1`('a', f);\n", /a mano/);
  });
  test('si la marca no quedaría en una sola prueba, error y no se escribe', () => {
    fails("it('a', f); it('b', f);\n", /a mano|una línea aparte/);
    fails("if (x) /`/.test(y);\nit('a', f);\n", /ninguna prueba|a mano|línea aparte/);
  });
  test('removeMark sin marca: error', () => assert.throws(() => removeMark("it.skip('a', f);\n", { name: 'a' }), /no está en cuarentena/i));
});

describe('problems', () => {
  const m = (o = {}) => ({ file: 'a.spec.ts', line: 1, name: 'x', issue: 'PROJ-1', until: '2027-01-11', ...o });
  const rules = (marks, today = '2027-01-01', total = 295) => problems({ marks, total, today }).map((p) => p.rule);
  test('vencida solo después de su fecha', () => {
    assert.deepEqual(rules([m()], '2027-01-12'), ['cuarentena-vencida']);
    assert.deepEqual(rules([m()], '2027-01-11'), []);
  });
  test('14 días sí, 15 no; sin ticket, sin fecha o fuera de una prueba, inválida', () => {
    assert.deepEqual(rules([m()], '2026-12-28'), []);
    assert.deepEqual(rules([m()], '2026-12-27'), ['cuarentena-invalida']);
    for (const bad of [{ issue: null }, { until: null }, { name: null }]) assert.deepEqual(rules([m(bad)]), ['cuarentena-invalida']);
  });
  test('más que el máximo', () => {
    assert.deepEqual(rules(Array(5).fill(m())), []);
    assert.deepEqual(rules(Array(6).fill(m())), ['cuarentena-excedida']);
    assert.deepEqual(rules([m(), m()], '2027-01-01', 10), ['cuarentena-excedida']);
  });
});

describe('scan y comando', () => {
  const repos = [];
  after(() => repos.forEach((r) => r.cleanup()));
  const repo = (files) => { const r = tmpRepo({ files }); repos.push(r); return r; };
  const exec = async (r, argv, now = '2026-12-28T12:00:00Z') => {
    const f = fakeCtx(r.dir);
    f.ctx.now = new Date(now);
    const code = await run(argv, f.ctx);
    return { code, out: f.stdout, err: f.stderr };
  };
  const SRC = "describe('x', () => {\n  it('SC-PROJ-1-5 cierra', f);\n  it.each([1, 2])('SC-PROJ-1-6 %s', f);\n});\n";

  test('scan: solo marcas reales de pruebas versionadas, y el total', () => {
    const r = repo({
      'a.spec.ts': `${SRC}it.skip('b', f); ${MARK}\nconst s = "it.skip('c') ${MARK}";\ndescribe.skip('d', () => { ${MARK}\n});\nit('activa', f); ${MARK}\n`,
      'src/a.ts': `x(); ${MARK}\n`,
    });
    r.write('nuevo.spec.ts', `it.skip('n', f); ${MARK}\n`);
    const s = scan(r.dir);
    assert.equal(s.total, 4);
    assert.deepEqual(s.marks, [
      { file: 'a.spec.ts', line: 5, name: 'b', ...mark },
      { file: 'a.spec.ts', line: 7, name: null, ...mark },
      { file: 'a.spec.ts', line: 9, name: null, ...mark },
    ]);
  });

  test('add, list, check y remove', async () => {
    const r = repo({ 'a.spec.ts': SRC });
    const text = () => readFileSync(join(r.dir, 'a.spec.ts'), 'utf8');
    const add = await exec(r, ['add', '--file', 'a.spec.ts', '--name', 'SC-PROJ-1-5', '--issue', 'PROJ-77']);
    assert.equal(add.code, 0, add.err);
    assert.match(text(), /it\.skip\('SC-PROJ-1-5 cierra', f\); \/\/ @quarantine PROJ-77 2027-01-11\n/);
    assert.match(add.out, /Quedan sin cubrir: SC-PROJ-1-5\b/);
    assert.match((await exec(r, ['list'], '2027-01-08T12:00:00Z')).out, /a\.spec\.ts:2.*PROJ-77.*3 días/);
    assert.equal((await exec(r, ['check'])).code, 0);
    const late = await exec(r, ['check'], '2027-01-12T00:00:00Z');
    assert.equal(late.code, 1);
    assert.match(late.out, /cuarentena-vencida.*a\.spec\.ts:2/);
    const rm = await exec(r, ['remove', '--file', 'a.spec.ts', '--name', 'SC-PROJ-1-5']);
    assert.equal(rm.code, 0, rm.err);
    assert.equal(text(), SRC);
  });

  test('add avisa solo los escenarios que nadie más cubre', async () => {
    const r = repo({ 'a.spec.ts': SRC, 'b.spec.ts': "it('SC-PROJ-1-5 otra', f);\n" });
    assert.doesNotMatch((await exec(r, ['add', '--file', 'a.spec.ts', '--name', 'SC-PROJ-1-5', '--issue', 'PROJ-77'])).out, /sin cubrir/);
  });

  test('add no supera el máximo ni toca el archivo', async () => {
    const r = repo({ 'a.spec.ts': SRC });
    await exec(r, ['add', '--file', 'a.spec.ts', '--name', 'SC-PROJ-1-5', '--issue', 'PROJ-77']);
    const before = readFileSync(join(r.dir, 'a.spec.ts'), 'utf8');
    const over = await exec(r, ['add', '--file', 'a.spec.ts', '--name', 'SC-PROJ-1-6', '--issue', 'PROJ-78']);
    assert.equal(over.code, 1);
    assert.match(over.err, /máximo.*1/);
    assert.equal(readFileSync(join(r.dir, 'a.spec.ts'), 'utf8'), before);
  });

  test('errores de uso', async () => {
    const r = repo({ 'a.spec.ts': SRC, 'src/x.ts': 'x' });
    const a = ['add', '--file', 'a.spec.ts', '--name', 'SC-PROJ-1-5'];
    assert.equal((await exec(r, a)).code, 2);
    assert.equal((await exec(r, [...a, '--issue', 'SC-PROJ-1-5'])).code, 2);
    assert.equal((await exec(r, [])).code, 2);
    assert.equal((await exec(r, ['add', '--file', 'src/x.ts', '--name', 'x', '--issue', 'PROJ-1'])).code, 1);
    assert.equal((await exec(r, ['--help'])).code, 0);
  });
});
