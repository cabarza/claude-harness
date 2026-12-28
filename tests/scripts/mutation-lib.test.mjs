import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { isLogic, changedRanges, summarize, calibrationCount } from '../../plugins/core/lib/mutation.mjs';
import { mutationEvidencePath, readMutationEvidence } from '../../plugins/core/lib/evidence.mjs';
import { diffAgainst } from '../../plugins/core/lib/git.mjs';
import { tmpRepo } from '../helpers/tmp-repo.mjs';

const m = (status, statusReason, mutatorName = 'BooleanLiteral') => ({ status, statusReason, mutatorName, replacement: 'secreto', location: { start: { line: 4 } } });
const rep = (...mutants) => ({ schemaVersion: '1', files: { 'src/a.ts': { source: 'x', mutants } } });
const R = ['src/a.ts:1-9'];

describe('mutation: líneas de lógica', () => {
  test('isLogic', () => {
    for (const p of ['src/a.ts', 'src/x/b.tsx', 'src/c.mjs']) assert.equal(isLogic(p), true, p);
    for (const p of ['src/a.spec.ts', 'src/a.int-spec.ts', 'test/a.ts', 'src/x/test/a.ts', 'src/a.d.ts', 'src/generated/p.ts', 'src/__mocks__/a.ts',
      'src/a.module.ts', 'src/main.ts', 'src/a.json', 'scripts/a.mjs']) assert.equal(isLogic(p), false, p);
  });
  test('changedRanges: altas, ediciones y renombres; no eliminaciones, pruebas ni cambios sin commitear', () => {
    const big = Array.from({ length: 30 }, (_, i) => `export const v${i} = ${i};`);
    const r = tmpRepo({ files: { 'src/edit.ts': 'a\nb\nc\nd\n', 'src/del.ts': 'a\nb\nc\n', 'src/viejo.ts': `${big.join('\n')}\n`, 'src/fuera.ts': 'x\n' } });
    r.run('branch', 'base');
    r.write('src/edit.ts', 'a\nB\nC\nd\ne\n');
    r.write('src/del.ts', 'a\nc\n');
    r.write('src/nuevo ñ.ts', '1\n2\n3\n');
    r.run('mv', 'src/viejo.ts', 'src/movido.ts');
    big[9] = 'export const v9 = 0;';
    r.write('src/movido.ts', `${big.join('\n')}\n`);
    r.run('rm', '-q', 'src/fuera.ts');
    for (const p of ['src/a.spec.ts', 'src/a.module.ts', 'src/generated/g.ts', 'test/a.int-spec.ts']) r.write(p, 'x\n');
    r.commit();
    r.write('src/del.ts', 'a\nc\nsin commitear\n');
    assert.deepEqual(changedRanges({ cwd: r.dir, base: 'base' }), ['src/edit.ts:2-3', 'src/edit.ts:5-5', 'src/movido.ts:10-10', 'src/nuevo ñ.ts:1-3']);
  });
  test('una línea agregada que empieza con «++ » no se confunde con un encabezado', () => {
    const r = tmpRepo({ files: { 'src/a.ts': 'a\n' } });
    r.run('branch', 'base');
    r.write('src/a.ts', 'a\n++ b/src/otro.ts\nc\n'); r.commit();
    assert.deepEqual(changedRanges({ cwd: r.dir, base: 'base' }), ['src/a.ts:2-3']);
  });
  test('changedRanges no depende de la configuración de diff del usuario', () => {
    const r = tmpRepo({ files: { 'src/a.ts': 'a\n' } });
    r.run('branch', 'base');
    r.write('src/a.ts', 'a\nb\n'); r.commit();
    for (const [k, v] of [['diff.noprefix', 'true'], ['diff.mnemonicPrefix', 'true'], ['color.ui', 'always'], ['diff.interHunkContext', '9']]) r.run('config', k, v);
    assert.deepEqual(changedRanges({ cwd: r.dir, base: 'base' }), ['src/a.ts:2-2']);
  });
  test('una ruta con caracteres de glob es un error', () => {
    const r = tmpRepo({ files: { 'src/a.ts': 'a\n' } });
    r.run('branch', 'base');
    r.write('src/[id].ts', 'x\n'); r.commit();
    assert.throws(() => changedRanges({ cwd: r.dir, base: 'base' }), /src\/\[id\]\.ts/);
  });
  test('una base que no existe es un error, no «sin cambios»', () => {
    const r = tmpRepo({ files: { 'src/a.ts': 'a\n' } });
    assert.throws(() => changedRanges({ cwd: r.dir, base: 'no-existe' }));
  });
});

describe('mutation: puntaje', () => {
  test('detectados sobre detectados + sobrevivientes + sin cobertura', () => {
    const s = summarize(rep(m('Killed'), m('Timeout'), m('Survived'), m('NoCoverage'), m('CompileError')), R);
    assert.deepEqual([s.total, s.detected, s.timeout, s.survived, s.noCoverage, s.invalid, s.score], [4, 2, 1, 1, 1, 1, 50]);
    assert.deepEqual(s.undetected[0], { file: 'src/a.ts', line: 4, mutator: 'BooleanLiteral' });
    assert.doesNotMatch(JSON.stringify(s), /secreto/);
  });
  test('excluir mutantes no sube el puntaje', () => {
    const s = summarize(rep(m('Killed'), m('Ignored', 'Ignored using a comment'), m('Ignored', 'Ignored because of excluded mutation "EqualityOperator"'),
      m('Ignored', 'Ignored because of excluded mutation "StringLiteral"', 'StringLiteral'), m('Ignored', 'equivalente: el orden no importa')), R);
    assert.deepEqual([s.total, s.detected, s.excused.length], [3, 1, 1]);
    assert.equal(s.excused[0].reason, 'equivalente: el orden no importa');
    assert.equal(summarize(rep(m('Ignored'), m('Ignored', '  ')), R).total, 2);
  });
  test('59,9 % no se redondea a 60', () => {
    assert.equal(summarize(rep(...Array(599).fill(m('Killed')), ...Array(401).fill(m('Survived'))), R).score, 59);
  });
  test('sin mutantes: puntaje null y archivo listado', () => {
    const s = summarize({ files: {} }, [...R, 'src/b.ts:1-1', 'src/b.ts:4-5']);
    assert.equal(s.score, null);
    assert.deepEqual(s.withoutMutants, ['src/a.ts', 'src/b.ts']);
  });
  test('estado pendiente o desconocido, o reporte sin files: error', () => {
    assert.throws(() => summarize(rep(m('Pending')), R), /Pending/);
    assert.throws(() => summarize(rep(m('Raro')), R), /Raro/);
    assert.throws(() => summarize({}, R), /reporte/);
    assert.throws(() => summarize({ files: { 'src/a.ts': {} } }, R), /reporte/);
  });
});

describe('mutation: evidencia', () => {
  const ev = (o = {}) => JSON.stringify({ version: 1, hash: 'sha256:x', ranges: R, at: '2026-01-01T00:00:00Z', total: 20, detected: 15, undetected: [], ...o });
  test('readMutationEvidence valida; calibrationCount cuenta solo las útiles de la base', () => {
    const r = tmpRepo({ files: { a: '1' } });
    assert.equal(mutationEvidencePath('X-1-a'), '.harness/evidence/mutation-X-1-a.json');
    assert.equal(readMutationEvidence(r.dir, 'X-1-a'), null);
    const put = (id, body) => { r.write(mutationEvidencePath(id), body); r.commit(); };
    put('X-1-a', ev()); put('X-2-b', ev({ total: 9, detected: 9 })); put('X-3-c', '{'); put('X-4-d', ev({ detected: 21 })); put('X-5-e', ev({ total: 10, detected: 2 }));
    assert.equal(readMutationEvidence(r.dir, 'X-1-a').total, 20);
    for (const id of ['X-3-c', 'X-4-d']) assert.equal(readMutationEvidence(r.dir, id), null);
    for (const bad of [{ version: 2 }, { hash: 1 }, { ranges: 'x' }, { total: -1 }, { total: '20' }, { detected: 1.5 }]) {
      put('X-6-f', ev(bad)); assert.equal(readMutationEvidence(r.dir, 'X-6-f'), null, JSON.stringify(bad));
    }
    assert.equal(calibrationCount(r.dir, 'HEAD'), 2);
    assert.equal(calibrationCount(r.dir, 'no-existe'), 0);
  });
});

test('un diff de más de 1 MB no se lee como vacío', () => {
  const r = tmpRepo({ files: { 'src/a.ts': 'a\n' } });
  r.run('branch', 'base');
  r.write('src/a.ts', `a\n${'x'.repeat(1.5 * 1024 * 1024)}\n`); r.commit();
  assert.deepEqual(changedRanges({ cwd: r.dir, base: 'base' }), ['src/a.ts:2-2']);
  assert.ok(diffAgainst({ cwd: r.dir, base: 'base' }).length > 1024 * 1024);
});
