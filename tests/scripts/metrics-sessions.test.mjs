import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSession, projectSlug, readSessions } from '../../plugins/core/lib/metrics/sessions.mjs';

const at = (m) => `2026-01-01T10:${String(m).padStart(2, '0')}:00.000Z`;
const human = (m, text, extra = {}) => ({ type: 'user', uuid: `u${m}`, timestamp: at(m), origin: { kind: 'human' }, message: { content: text }, ...extra });
const bot = (m, id, out, content = []) => ({ type: 'assistant', timestamp: at(m), message: { id, model: 'x', usage: { input_tokens: 1, output_tokens: out }, content } });
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n');
const parse = (rows, extra = '') => parseSession(jsonl(rows) + extra, { key: 'PROJ', session: 's', subagent: false });

test('asigna lo anterior a la primera clave y no cambia con dos claves a la vez', () => {
  const r = parse([bot(0, 'a', 5), human(1, 'sigue PROJ-1'), bot(2, 'b', 5),
    bot(3, 'c', 5, [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls PROJ-2 PROJ-3' } }])]);
  assert.deepEqual(r.usage.map((u) => u.change), ['PROJ-1', 'PROJ-1', 'PROJ-1']);
});
test('sin claves queda sin atribuir', () => assert.equal(parse([bot(0, 'a', 5)]).usage[0].change, null));
test('un id repetido cuenta una vez con el máximo', () => {
  const r = parse([bot(0, 'a', 2), bot(0, 'a', 9)]);
  assert.deepEqual([r.usage.length, r.usage[0].output], [1, 9]);
});
test('espera de turno sí; mensaje en cola no', () => {
  const r = parse([bot(0, 'a', 1), human(5, 'ok'), bot(6, 'b', 1), human(7, 'además', { promptSource: 'queued' })]);
  assert.deepEqual(r.waits.map((w) => [w.kind, w.ms]), [['turno', 300000]]);
});
test('espera de AskUserQuestion', () => {
  const r = parse([bot(0, 'a', 1, [{ type: 'tool_use', id: 'q', name: 'AskUserQuestion', input: {} }]),
    { type: 'user', uuid: 'r', timestamp: at(2), toolUseResult: {}, message: { content: [{ type: 'tool_result', tool_use_id: 'q' }] } }]);
  assert.deepEqual(r.waits.map((w) => [w.kind, w.ms]), [['pregunta', 120000]]);
});
test('un subagente no genera esperas de turno', () => {
  const r = parseSession(jsonl([bot(0, 'a', 1), human(5, 'x')]), { key: 'PROJ', session: 's', subagent: true });
  assert.deepEqual([r.waits.length, r.usage[0].subagent], [0, true]);
});
test('última línea cortada', () => {
  const r = parse([bot(0, 'a', 1)], '\n{"type":"assist');
  assert.deepEqual([r.usage.length, r.bad], [1, 1]);
});
test('sin origin se marca', () => assert.equal(parse([{ type: 'user', uuid: 'u', timestamp: at(0), message: { content: 'hola' } }]).noOrigin, true));

test('readSessions lee solo las raíces dadas e incluye subagentes', () => {
  const config = mkdtempSync(join(tmpdir(), 'metrics-'));
  try {
    const put = (root, rel, rows) => {
      const file = join(config, 'projects', projectSlug(root), rel);
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, jsonl(rows));
    };
    put('/w/proj', 's1.jsonl', [bot(0, 'a', 1)]);
    put('/w/proj', 's1/subagents/agent-1.jsonl', [bot(1, 'b', 1)]);
    put('/w/otro', 's2.jsonl', [bot(2, 'c', 1)]);
    const r = readSessions(config, ['/w/proj', '/w/proj', '/w/no-existe'], 'PROJ');
    assert.deepEqual(r.usage.map((u) => [u.id, u.subagent]).sort(), [['a', false], ['b', true]]);
    assert.equal(r.lines, 2);
  } finally { rmSync(config, { recursive: true, force: true }); }
});
test('el encargo de un subagente sin origin no cuenta como sesión antigua', () => {
  const r = parseSession(jsonl([{ type: 'user', uuid: 'u', timestamp: at(0), message: { content: 'haz esto' } }]), { key: 'PROJ', session: 's', subagent: true });
  assert.equal(r.noOrigin, false);
});
test('las sesiones sin origin marcan sus registros', () => {
  const r = parse([{ type: 'user', uuid: 'u', timestamp: at(0), message: { content: 'hola' } }, bot(1, 'a', 1)]);
  assert.equal(r.usage[0].noOrigin, true);
});
test('la rama solo manda cuando cambia: una mención posterior se mantiene', () => {
  const on = (row) => ({ ...row, gitBranch: 'feature/PROJ-5-x' });
  const r = parse([on(bot(0, 'a', 1)), on(human(1, 'ahora propón PROJ-6')), on(bot(2, 'b', 1)), { ...bot(3, 'c', 1), gitBranch: 'feature/PROJ-7-y' }]);
  assert.deepEqual(r.usage.map((u) => u.change), ['PROJ-5', 'PROJ-6', 'PROJ-7']);
});
