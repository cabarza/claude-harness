import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../plugins/core/scripts/merge-gate.mjs';
import { run as intent } from '../../plugins/core/scripts/intent.mjs';
import { codeHash, evidencePath, mutationEvidencePath } from '../../plugins/core/lib/evidence.mjs';
import { tmpRepo } from '../helpers/tmp-repo.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const root = mkdtempSync(join(tmpdir(), 'harness-gate-mut-'));
after(() => rmSync(root, { recursive: true, force: true }));
const ID = 'TND-7-carrito';
const HEAD = `feature/${ID}`;
let n = 0;

async function hub(tier = 'medio') {
  const dir = join(root, `hub${n++}`);
  const c = join(dir, 'openspec', 'changes', ID);
  mkdirSync(join(c, 'specs', 'carrito'), { recursive: true });
  writeFileSync(join(c, 'proposal.md'), `# TND-7 Carrito
**Tier:** ${tier} · **Ticket:** TND-7

## Problema
Falta el carrito.

## Alcance
- Incluye: carrito.

## Escenarios
- SC-TND-7-1 agrega → 201

## Datos personales
N/A: no toca datos personales

## Contrato
- Nuevas: addItem

## Liberación
- Ambiente: dev

## Infraestructura y configuración
ninguna

## Plan de hijos
| Hijo | Repo / capa | Rutas | Escenarios | Depende de |
|---|---|---|---|---|
| \`--api\` | back | \`src/\`, \`.harness/\` | SC-TND-7-1 | — |
`);
  writeFileSync(join(c, 'specs', 'carrito', 'spec.md'), '#### Scenario: SC-TND-7-1 agrega\n');
  const f = fakeCtx(root, { GITHUB_ACTIONS: 'true' });
  assert.equal(await intent(['approve', '--by', 'ana', '--change', c], f.ctx), 0, f.stderr);
  return dir;
}

const client = (extra) => `repo:\n  name: tienda-back\n  role: api\n${extra}`;
const past = (i, o = {}) => [mutationEvidencePath(`TND-${100 + i}-x`), JSON.stringify({ version: 1, hash: 'sha256:x', ranges: [], total: 20, detected: 5, ...o })];
/** Repo con la rama padre; `calibrated` evidencias ya integradas en develop. */
function repo({ line = 'mutation: required\n', calibrated = 5, changes = { 'src/a.ts': 'export const a = 1;\n' }, head = HEAD, files = {} } = {}) {
  const r = tmpRepo({ files: { 'src/.keep': '', '.gitignore': 'reports/\n', '.harness/client.yaml': client(line), ...Object.fromEntries(Array.from({ length: calibrated }, (_, i) => past(i))), ...files } });
  for (const b of ['develop', HEAD]) r.run('update-ref', `refs/remotes/origin/${b}`, 'HEAD');
  r.run('switch', '-q', '-c', head);
  for (const [p, c] of Object.entries(changes)) r.write(p, c);
  r.commit('feat: carrito');
  r.write('reports/junit.xml', '<testsuite><testcase classname="c" name="SC-TND-7-1"/></testsuite>');
  return r;
}
function attest(r, o = {}) {
  const e = { version: 1, hash: codeHash(r.dir), ranges: ['src/a.ts:1-1'], at: '2026-01-01T00:00:00Z', total: 20, detected: 15, undetected: [], excused: [], ...o };
  r.write(mutationEvidencePath(ID), JSON.stringify(e)); r.commit('chore: evidencia');
  return r;
}
async function gate(r, h, { head = HEAD, base = 'develop' } = {}) {
  const f = fakeCtx(r.dir, {});
  await run(['--head-ref', head, '--base-ref', base, '--checks', 'green', '--ci-ran', '--reports', 'reports', '--hub', h, '--json'], f.ctx);
  const res = JSON.parse(f.stdout);
  return { ...res, m: res.items.find((i) => i.id === 'mutation'), failed: res.items.filter((i) => !i.ok).map((i) => i.id) };
}

describe('merge-gate: mutation required', () => {
  test('cumple el mínimo → merge', async () => {
    const res = await gate(attest(repo()), await hub());
    assert.equal(res.decision, 'merge', JSON.stringify(res.items));
    assert.match(res.m.detail, /75 %/);
  });
  test('falta, está vencida o se midieron otras líneas → blocked', async () => {
    const h = await hub();
    for (const [r, re] of [
      [repo(), /harness mutation run/],
      [attest(repo(), { hash: 'sha256:vieja' }), /cambió/],
      [attest(repo(), { ranges: ['src/b.ts:1-1'] }), /otras líneas/],
      [attest(repo(), { ranges: [] }), /otras líneas/],
      [attest(repo(), { detected: 21 }), /harness mutation run/],
    ]) {
      const res = await gate(r, h);
      assert.equal(res.decision, 'blocked'); assert.deepEqual(res.failed, ['mutation']); assert.match(res.m.detail, re);
    }
  });
  test('bajo el mínimo bloquea y nombra lo no detectado; el puntaje escrito no se cree', async () => {
    const undetected = Array.from({ length: 7 }, (_, i) => ({ file: 'src/a.ts', line: i + 1, mutator: 'BooleanLiteral' }));
    const res = await gate(attest(repo(), { detected: 1, score: 100, undetected }), await hub());
    assert.equal(res.decision, 'blocked');
    assert.match(res.m.detail, /5 %/); assert.match(res.m.detail, /src\/a\.ts:5/); assert.doesNotMatch(res.m.detail, /src\/a\.ts:6/);
  });
  test('calibración: con menos de 5 evidencias útiles en la base solo avisa', async () => {
    const h = await hub();
    let res = await gate(attest(repo({ calibrated: 4 }), { detected: 1 }), h);
    assert.equal(res.decision, 'merge'); assert.match(res.m.detail, /[Cc]alibración/);
    // Las que agrega la propia rama no cuentan, ni las que tienen pocos mutantes.
    res = await gate(attest(repo({ calibrated: 4, changes: { 'src/a.ts': 'export const a = 1;\n', ...Object.fromEntries([past(50)]) } }), { detected: 1 }), h);
    assert.equal(res.m.ok, true);
    res = await gate(attest(repo({ calibrated: 4, files: Object.fromEntries([past(60, { total: 9 })]) }), { detected: 1 }), h);
    assert.equal(res.m.ok, true);
    // La evidencia se exige también en calibración.
    assert.equal((await gate(repo({ calibrated: 0 }), h)).decision, 'blocked');
  });
  test('menos de 10 mutantes: informativo, salvo que sea por excluirlos', async () => {
    const h = await hub();
    assert.equal((await gate(attest(repo(), { total: 9, detected: 0 }), h)).m.ok, true);
    assert.equal((await gate(attest(repo(), { total: 0, detected: 0 }), h)).m.ok, true);
    const excused = Array.from({ length: 10 }, (_, i) => ({ file: 'src/a.ts', line: i, mutator: 'X', reason: 'r' }));
    assert.equal((await gate(attest(repo(), { total: 2, detected: 1, excused }), h)).m.ok, false);
    assert.equal((await gate(attest(repo(), { total: 0, detected: 0, excused }), h)).m.ok, false);
  });
  test('sin líneas de lógica o en tier bajo no se exige; manda el tier mayor', async () => {
    const medio = await hub();
    assert.equal((await gate(repo({ changes: { 'src/a.spec.ts': "test('SC-TND-7-1', () => {});\n" } }), medio)).m.ok, true);
    const bajo = await hub('bajo');
    const low = await gate(repo(), bajo);
    assert.equal(low.tier, 'bajo'); assert.equal(low.m.ok, true);
    const high = await gate(repo({ changes: { 'src/auth/token.guard.ts': "import { createHash } from 'node:crypto';\n" } }), bajo);
    assert.notEqual(high.tier, 'bajo'); assert.equal(high.m.ok, false);
  });
  test('avisa si hay código fuera de src/, que no se mide', async () => {
    const res = await gate(repo({ changes: { 'apps/api/x.ts': 'export const a = 1;\n' } }), await hub());
    assert.equal(res.m.ok, true); assert.match(res.m.detail, /apps\/api\/x\.ts/);
  });
  test('una ruta que no se puede medir bloquea', async () => {
    const res = await gate(repo({ changes: { 'src/[id].ts': 'export const a = 1;\n' } }), await hub());
    assert.equal(res.m.ok, false); assert.match(res.m.detail, /\[id\]/);
  });
  test('se activa desde la base: el PR no la puede apagar; sin la clave o en un hijo no aparece', async () => {
    const h = await hub();
    const off = await gate(repo({ changes: { 'src/a.ts': 'export const a = 1;\n', '.harness/client.yaml': client('') } }), h);
    assert.equal(off.m.ok, false);
    assert.equal((await gate(repo({ line: '' }), h)).m, undefined);
    const head = `${HEAD}--api`;
    const child = repo({ head });
    child.write(evidencePath(head), JSON.stringify({ version: 1, hash: codeHash(child.dir), at: 'x', testcases: [] })); child.commit();
    assert.equal((await gate(child, h, { head, base: HEAD })).m, undefined);
  });
});
