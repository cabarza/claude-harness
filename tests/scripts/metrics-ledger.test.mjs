import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ledgerDir, mergeLedger, addEscape, readEscapes, markBlocks, savePhase, readPhase } from '../../plugins/core/lib/metrics/ledger.mjs';

let base, dir;
beforeEach(() => { base = mkdtempSync(join(tmpdir(), 'ledger-')); dir = ledgerDir({ CLAUDE_CONFIG_DIR: base }, 'acme'); });
afterEach(() => rmSync(base, { recursive: true, force: true }));

const u = (id, output, change = null) => ({ id, session: 's', ts: '2026-01-01T00:00:00Z', model: 'x', subagent: false, change, input: 0, output, cacheRead: 0, cacheWrite: 0 });

test('el directorio cuelga del config dir y del cliente, sin salirse', () => {
  assert.equal(dir, join(base, 'harness', 'metrics', 'acme'));
  assert.equal(ledgerDir({ CLAUDE_CONFIG_DIR: base }, '../x'), join(base, 'harness', 'metrics', '.._x'));
});
test('acumula sin duplicar y conserva lo que ya no está en las sesiones', () => {
  mergeLedger(dir, { usage: [u('a', 3, 'PROJ-1'), u('b', 1)], waits: [] });
  const all = mergeLedger(dir, { usage: [u('a', 7)], waits: [] });
  assert.deepEqual(all.usage.map((x) => [x.id, x.output, x.change]), [['a', 7, 'PROJ-1'], ['b', 1, null]]);
});
test('permisos 0600 y 0700', () => {
  mergeLedger(dir, { usage: [u('a', 1)], waits: [] });
  assert.equal(statSync(join(dir, 'usage.jsonl')).mode & 0o777, 0o600);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
});
test('una línea dañada del registro no detiene la lectura ni se borra en silencio', () => {
  mergeLedger(dir, { usage: [u('a', 1)], waits: [] });
  const file = join(dir, 'usage.jsonl');
  writeFileSync(file, `${readFileSync(file, 'utf8')}{roto\n`);
  assert.equal(mergeLedger(dir, { usage: [u('b', 1)], waits: [] }).usage.length, 2);
  assert.match(readFileSync(`${file}.bad`, 'utf8'), /roto/);
});
test('escapes', () => {
  addEscape(dir, { kind: 'pii', note: 'n', change: 'PROJ-1' });
  assert.equal(readEscapes(dir)[0].kind, 'pii');
  assert.throws(() => addEscape(dir, { kind: 'otro', note: 'n' }), /secreto\|pii/);
  assert.throws(() => addEscape(dir, { kind: 'pii', note: ' ' }), /--note/);
});

const b = (id) => ({ id, session: 's', ts: '2026-01-01T00:00:00Z', tool: 'Read', rule: 'Ruta fuera', change: null });
test('bloqueos: el veredicto sobrevive a una nueva lectura', () => {
  assert.equal(mergeLedger(dir, { usage: [], waits: [], blocks: [b('t1'), b('t2')] }).blocks.length, 2);
  markBlocks(dir, ['t1'], 'falso');
  const { blocks } = mergeLedger(dir, { usage: [], waits: [], blocks: [b('t1')] });
  assert.deepEqual(blocks.map((x) => [x.id, x.verdict]), [['t1', 'falso'], ['t2', undefined]]);
  assert.equal(statSync(join(dir, 'blocks.jsonl')).mode & 0o777, 0o600);
});
test('marcar un id desconocido no marca ninguno', () => {
  mergeLedger(dir, { usage: [], waits: [], blocks: [b('t1')] });
  assert.throws(() => markBlocks(dir, ['t1', 'nada'], 'falso'), /nada/);
  assert.equal(mergeLedger(dir, { usage: [], waits: [], blocks: [] }).blocks[0].verdict, undefined);
});

test('la fase se guarda una vez; reemplazarla exige --force', () => {
  assert.equal(readPhase(dir), null);
  const phase = { name: '2', since: '2026-01-01', baseline: { tokens: 100, greenMs: null } };
  savePhase(dir, phase, {});
  assert.throws(() => savePhase(dir, { ...phase, name: '3' }, {}), /--force/);
  assert.deepEqual(readPhase(dir), phase);
  savePhase(dir, { ...phase, name: '3' }, { force: true });
  assert.equal(readPhase(dir).name, '3');
  assert.equal(statSync(join(dir, 'phase.json')).mode & 0o777, 0o600);
});
