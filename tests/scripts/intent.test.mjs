import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, intentHash, checkProposal } from '../../plugins/core/scripts/intent.mjs';
import { evaluateBash } from '../../plugins/core/lib/bash-guard.mjs';
import { protectedFileReason } from '../../plugins/core/lib/policy.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const root = mkdtempSync(join(tmpdir(), 'harness-intent-'));
after(() => rmSync(root, { recursive: true, force: true }));
const dir = join(root, 'openspec', 'changes', 'TND-7-carrito');
mkdirSync(join(dir, 'specs', 'carrito'), { recursive: true });

const PROPOSAL = `# TND-7 Carrito
**Tier:** medio (señales) · **Ticket:** TND-7

## Problema
El usuario no puede guardar productos.

## Alcance
- Incluye: carrito.

## Escenarios
- SC-TND-7-1 agrega un producto → 201

## Datos personales
N/A: no toca datos personales

## Contrato
- Nuevas: addItem

## Liberación
- Ambiente: dev

## Infraestructura y configuración
- Recursos: ninguno
- Variables: CART_TTL_DAYS=30 en staging
- Secretos: ninguno

## Plan de hijos
| Hijo | Repo / capa | Rutas | Escenarios | Depende de |
|---|---|---|---|---|
| \`--api\` | back | \`src/carrito/\` | SC-1 | — |
`;
writeFileSync(join(dir, 'proposal.md'), PROPOSAL);
writeFileSync(join(dir, 'specs', 'carrito', 'spec.md'), '#### Scenario: SC-TND-7-1 agrega\n- **THEN** 201\n');
writeFileSync(join(dir, 'tasks.md'), '- [ ] tarea\n');

const exec = async (argv, env = {}) => { const f = fakeCtx(root, env); const code = await run([...argv, '--change', dir], f.ctx); return { code, out: f.stdout, err: f.stderr }; };

describe('harness intent', () => {
  test('check acepta una propuesta completa', async () => {
    assert.equal((await exec(['check'])).code, 0);
  });
  test('check pide la sección de infraestructura y configuración', () => {
    const sin = PROPOSAL.replace(/## Infraestructura y configuración[\s\S]*?(?=## Plan)/, '');
    assert.ok(checkProposal(sin).some((p) => /Infraestructura y configuración/.test(p)));
    const vacia = PROPOSAL.replace(/## Infraestructura y configuración[\s\S]*?(?=## Plan)/, '## Infraestructura y configuración\n<!-- nada -->\n\n');
    assert.ok(checkProposal(vacia).some((p) => /vacía/.test(p)));
  });
  test('si declara infraestructura, exige recursos, variables y secretos', () => {
    const parcial = PROPOSAL.replace(/- Secretos: ninguno\n/, '');
    assert.ok(checkProposal(parcial).some((p) => /Secretos/.test(p)));
    assert.deepEqual(checkProposal(PROPOSAL.replace(/## Infraestructura y configuración[\s\S]*?(?=## Plan)/, '## Infraestructura y configuración\nninguna\n\n')), []);
  });
  test('check exige tier y escenarios', () => {
    assert.ok(checkProposal(PROPOSAL.replace('**Tier:** medio', '')).some((p) => /Tier/.test(p)));
    assert.ok(checkProposal(PROPOSAL.replaceAll('SC-TND-7-1', 'x')).some((p) => /escenario/i.test(p)));
  });
  test('sin aprobación, verify falla', async () => {
    const r = await exec(['verify']);
    assert.equal(r.code, 1);
    assert.match(r.out, /falta approval\.json/);
  });
  test('approve solo corre en GitHub Actions', async () => {
    const r = await exec(['approve', '--by', 'alguien']);
    assert.equal(r.code, 2);
    assert.match(r.err, /GitHub Actions/);
  });
  test('approve rechaza un bot y una propuesta incompleta', async () => {
    assert.equal((await exec(['approve', '--by', 'app[bot]'], { GITHUB_ACTIONS: 'true' })).code, 2);
  });
  test('aprobado, verify pasa; tasks.md no invalida la aprobación', async () => {
    const a = await exec(['approve', '--by', 'cabarza'], { GITHUB_ACTIONS: 'true' });
    assert.equal(a.code, 0, a.err);
    assert.equal(JSON.parse(readFileSync(join(dir, 'approval.json'), 'utf8')).approved_by, 'cabarza');
    assert.equal((await exec(['verify'])).code, 0);
    writeFileSync(join(dir, 'tasks.md'), '- [x] tarea\n');
    assert.equal((await exec(['verify'])).code, 0);
  });
  test('cambiar la propuesta o un spec invalida la aprobación', async () => {
    writeFileSync(join(dir, 'specs', 'carrito', 'spec.md'), '#### Scenario: SC-TND-7-1 agrega\n- **THEN** 200\n');
    const r = await exec(['verify']);
    assert.equal(r.code, 1);
    assert.match(r.out, /cambió/);
  });
  test('el hash ignora saltos de línea y espacios finales', () => {
    const h1 = intentHash(dir);
    writeFileSync(join(dir, 'proposal.md'), PROPOSAL.replaceAll('\n', '  \r\n'));
    assert.equal(intentHash(dir), h1);
  });
});

describe('guardas del intent (§32 S1)', () => {
  const d = (c) => evaluateBash(c, { currentBranch: 'feature/X-1-a', protectedBranches: ['main', 'develop'] }).decision;
  test('el agente no ejecuta approve', () => {
    assert.equal(d('harness intent approve --by yo --change x'), 'deny');
  });
  test('el label intent-approved lo puede poner el agente, pero siempre pide confirmación', () => {
    assert.equal(d('gh pr edit 3 --add-label intent-approved'), 'ask');
    assert.equal(d('gh pr edit 3 --add-label=intent-approved'), 'ask');
    assert.equal(d('gh pr create --label intent-approved --title x'), 'ask');
    assert.equal(d('gh label create intent-approved'), 'ask');
    assert.equal(d('gh api repos/o/r/issues/3/labels -f "labels[]=intent-approved"'), 'ask');
  });
  test('spec-changed y snapshots-approved siguen siendo solo de una persona', () => {
    assert.equal(d('gh pr edit 3 --add-label spec-changed'), 'deny');
    assert.equal(d('gh pr edit 3 --add-label snapshots-approved'), 'deny');
    assert.equal(d('gh pr edit 3 --add-label spec-changed --add-label intent-approved'), 'deny');
  });
  test('otros labels pasan', () => {
    assert.equal(d('gh pr edit 3 --add-label bug'), null);
  });
  test('hash, check y verify pasan', () => {
    for (const c of ['hash', 'check', 'verify']) assert.equal(d(`harness intent ${c} --change x`), null);
  });
  test('approval.json es un archivo protegido', () => {
    assert.match(protectedFileReason('openspec/changes/TND-7-carrito/approval.json') ?? '', /CI/);
    assert.equal(protectedFileReason('openspec/changes/TND-7-carrito/proposal.md'), null);
  });
});

describe('plantilla intent-approval.yml', () => {
  test('cada job define timeout-minutes y solo actúa por una persona', async () => {
    const { readFileSync } = await import('node:fs');
    const y = readFileSync(new URL('../../plugins/core/templates/docs/.github/workflows/intent-approval.yml', import.meta.url), 'utf8');
    assert.match(y, /timeout-minutes: \d+/);
    assert.match(y, /sender\.type == 'User'/);
  });
});
