import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, classifyPr, planRows, inScope, scopeFor, expandScenarios, ticketKey, repoInfo, rowIsOfRepo } from '../../plugins/core/scripts/merge-gate.mjs';
import { run as intent } from '../../plugins/core/scripts/intent.mjs';
import { codeHash, evidencePath, e2eEvidencePath } from '../../plugins/core/lib/evidence.mjs';
import { tmpRepo } from '../helpers/tmp-repo.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const root = mkdtempSync(join(tmpdir(), 'harness-gate-'));
after(() => rmSync(root, { recursive: true, force: true }));
const ID = 'TND-7-carrito';

const proposal = (tier) => `# TND-7 Carrito
**Tier:** ${tier} · **Ticket:** TND-7

## Problema
Falta el carrito.

## Alcance
- Incluye: carrito.

## Escenarios
- SC-TND-7-1 agrega → 201
- SC-TND-7-2 valida → 422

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
| \`--esquema\` | liquibase | \`changelog/changes/\` | SC-TND-7-1 | — |
| \`--api\` | back | \`src/carrito/\`, \`contracts/openapi.yaml\` | SC-TND-7-1, SC-TND-7-2 | --esquema |
`;

let n = 0;
/** Crea un hub con el change (aprobado o no) y devuelve su ruta. */
async function hub({ tier = 'medio', approve = true, rutas } = {}) {
  const dir = join(root, `hub${n++}`);
  const c = join(dir, 'openspec', 'changes', ID);
  mkdirSync(join(c, 'specs', 'carrito'), { recursive: true });
  writeFileSync(join(c, 'proposal.md'), rutas ? proposal(tier).replace('`src/carrito/`, `contracts/openapi.yaml`', rutas) : proposal(tier));
  writeFileSync(join(c, 'specs', 'carrito', 'spec.md'), '#### Scenario: SC-TND-7-1 agrega\n');
  if (approve) { const f = fakeCtx(root, { GITHUB_ACTIONS: 'true' }); assert.equal(await intent(['approve', '--by', 'cabarza', '--change', c], f.ctx), 0, f.stderr); }
  return dir;
}

function junit(dir, names) {
  mkdirSync(join(dir, 'reports'), { recursive: true });
  const cases = names.map(([n, st]) => `<testcase classname="carrito" name="${n}">${st === 'failed' ? '<failure/>' : ''}</testcase>`).join('');
  writeFileSync(join(dir, 'reports', 'junit.xml'), `<testsuite>${cases}</testsuite>`);
}

/** Repo de código con la rama hija ya commiteada sobre origin/feature/<id>. */
function codeRepo(changes) {
  const r = tmpRepo({ files: { 'src/carrito/.keep': '', 'README.md': 'x' } });
  r.run('branch', `feature/${ID}`);
  r.run('update-ref', `refs/remotes/origin/feature/${ID}`, 'HEAD');
  r.run('update-ref', 'refs/remotes/origin/develop', 'HEAD');
  r.run('switch', '-q', '-c', `feature/${ID}--api`);
  for (const [p, c] of Object.entries(changes)) r.write(p, c);
  r.commit('feat: carrito');
  return r;
}

/** Commitea la evidencia local del código de HEAD, como `harness evidence run`. */
function attest(repo, head, testcases = []) {
  const p = evidencePath(head);
  repo.write(p, JSON.stringify({ version: 1, hash: codeHash(repo.dir), at: '2026-01-01T00:00:00Z', testcases }));
  repo.run('add', p);
  if (repo.run('status', '--porcelain', '--', p).trim()) repo.run('commit', '-q', '-m', 'chore: evidencia');
}

// Por defecto, lo que hace el agente antes de un PR: en un hijo, evidencia; en un padre, la CI corrió.
const gate = async (repo, hubDir, extra = [], { checks = 'green', head = `feature/${ID}--api`, base = `feature/${ID}`, evidence = true, ci = true } = {}) => {
  if (head.includes('--') && evidence) attest(repo, head);
  if (!head.includes('--') && ci) extra = [...extra, '--ci-ran'];
  const f = fakeCtx(repo.dir, {});
  const argv = ['--head-ref', head, '--base-ref', base, '--checks', checks, '--json', ...(hubDir ? ['--hub', hubDir] : []), ...extra];
  const code = await run(argv, f.ctx);
  return { code, ...JSON.parse(f.stdout || '{}'), err: f.stderr };
};
const failed = (r) => r.items.filter((i) => !i.ok).map((i) => i.id);

describe('piezas', () => {
  test('classifyPr', () => {
    assert.deepEqual(classifyPr(`feature/${ID}--api`, `feature/${ID}`), { kind: 'child', id: ID, part: 'api' });
    assert.deepEqual(classifyPr(`feature/${ID}`, 'develop'), { kind: 'parent', id: ID, part: null });
    assert.equal(classifyPr(`feature/${ID}`, 'main').kind, null);
    assert.equal(classifyPr('develop', 'main').kind, null);
    assert.equal(classifyPr(`feature/${ID}--api`, 'develop').kind, null);
  });
  test('planRows lee rutas y escenarios', () => {
    const rows = planRows(proposal('medio'));
    assert.deepEqual(rows.map((r) => r.hijo), ['`--esquema`', '`--api`']);
    assert.deepEqual(rows[1].rutas, ['src/carrito/', 'contracts/openapi.yaml']);
    assert.deepEqual(rows[1].escenarios, ['SC-TND-7-1', 'SC-TND-7-2']);
  });
  test('inScope: directorios, archivos y globs', () => {
    assert.ok(inScope('src/carrito/a.ts', 'src/carrito/'));
    assert.ok(inScope('src/carrito/a.ts', 'src/carrito'));
    assert.ok(!inScope('src/carritos/a.ts', 'src/carrito'));
    assert.ok(inScope('contracts/openapi.yaml', 'contracts/openapi.yaml'));
    assert.ok(inScope('src/a/b.ts', 'src/**/*.ts'));
  });
  test('scopeFor usa la fila del hijo; sin fila, la unión', () => {
    const rows = planRows(proposal('medio'));
    assert.deepEqual(scopeFor({ kind: 'child', part: 'esquema', rows }).patterns, ['changelog/changes/']);
    assert.equal(scopeFor({ kind: 'child', part: 'contrato', rows }).patterns.length, 3);
    assert.equal(scopeFor({ kind: 'parent', part: null, rows }).patterns.length, 3);
  });
});

describe('plan de hijos: escenarios abreviados, ajustes y repo', () => {
  test('ticketKey', () => {
    assert.equal(ticketKey('PBK-117-registro-link-magico'), 'PBK-117');
    assert.equal(ticketKey('x'), '');
  });
  test('expandScenarios: completos, abreviados, rangos y listas', () => {
    assert.deepEqual(expandScenarios('SC-PBK-117-6, SC-PBK-117-7', 'PBK-117'), ['SC-PBK-117-6', 'SC-PBK-117-7']);
    assert.deepEqual(expandScenarios('SC-6, 22', 'PBK-117'), ['SC-PBK-117-6', 'SC-PBK-117-22']);
    assert.deepEqual(expandScenarios('SC-1 a 3, 21 a 22', 'PBK-117'), ['SC-PBK-117-1', 'SC-PBK-117-2', 'SC-PBK-117-3', 'SC-PBK-117-21', 'SC-PBK-117-22']);
    assert.deepEqual(expandScenarios('SC-TND-7-1, -2, -3', 'TND-7'), ['SC-TND-7-1', 'SC-TND-7-2', 'SC-TND-7-3']);
    assert.deepEqual(expandScenarios('SC-6, 22', ''), []);
    assert.deepEqual(expandScenarios('—', 'PBK-117'), []);
    assert.deepEqual(expandScenarios('SC-9 a 2', 'PBK-117'), []);
  });
  test('planRows completa los escenarios abreviados con la clave del ticket', () => {
    const md = '## Plan de hijos\n| Hijo | Repo / capa | Rutas | Escenarios | Depende de |\n|---|---|---|---|---|\n| `--esquema` | liquibase | `changelog/changes/` | SC-6, 22 | — |\n| `--api` | back + BD | `src/auth/` | SC-1 a 3 | --esquema |\n';
    const rows = planRows(md, 'PBK-117');
    assert.deepEqual(rows[0].escenarios, ['SC-PBK-117-6', 'SC-PBK-117-22']);
    assert.deepEqual(rows[1].escenarios, ['SC-PBK-117-1', 'SC-PBK-117-2', 'SC-PBK-117-3']);
    assert.equal(rows[1].capa, 'back + BD');
  });
  test('rowIsOfRepo', () => {
    assert.ok(rowIsOfRepo({ capa: 'liquibase' }, 'piggy-bank-liquibase'));
    assert.ok(rowIsOfRepo({ capa: 'back + BD' }, 'piggy-bank-back'));
    assert.ok(!rowIsOfRepo({ capa: 'front' }, 'piggy-bank-back'));
  });
  test('scopeFor: --esquema-ajuste usa la fila --esquema; el padre solo cuenta las filas de su repo', () => {
    const rows = planRows(proposal('medio'), 'TND-7');
    assert.deepEqual(scopeFor({ kind: 'child', part: 'esquema-ajuste', rows }).patterns, ['changelog/changes/']);
    assert.deepEqual(scopeFor({ kind: 'parent', part: null, rows, repo: 'tienda-liquibase' }).patterns, ['changelog/changes/']);
    assert.equal(scopeFor({ kind: 'parent', part: null, rows, repo: 'otro-repo' }).patterns.length, 3);
  });
  test('repoInfo lee nombre y rol de .harness/client.yaml', () => {
    const r = tmpRepo({ files: { '.harness/client.yaml': 'project: X\nrepo:\n  name: piggy-bank-liquibase\n  role: schema\n  stack: liquibase\nhub: h\n' } });
    assert.deepEqual(repoInfo(r.dir), { name: 'piggy-bank-liquibase', role: 'schema' });
    assert.deepEqual(repoInfo(root), {});
    r.cleanup();
  });
});

describe('merge-gate: repo de esquema', () => {
  test('hijo --esquema-ajuste: la evidencia es db-proof, sin JUnit → merge', async () => {
    const h = await hub(); const r = codeRepo({ 'changelog/changes/0001.sql': '-- changeset\n' });
    r.write('.harness/client.yaml', 'repo:\n  name: tienda-liquibase\n  role: schema\n');
    const res = await gate(r, h, [], { head: `feature/${ID}--esquema-ajuste` });
    assert.equal(res.decision, 'merge', JSON.stringify(res.items ?? res.err));
    assert.match(res.items.find((i) => i.id === 'escenarios').detail, /db-proof/);
    r.cleanup();
  });
  test('un repo de esquema con checks en rojo sigue bloqueado', async () => {
    const h = await hub(); const r = codeRepo({ 'changelog/changes/0001.sql': '-- changeset\n' });
    r.write('.harness/client.yaml', 'repo:\n  name: tienda-liquibase\n  role: schema\n');
    const res = await gate(r, h, [], { head: `feature/${ID}--esquema-ajuste`, checks: 'red' });
    assert.equal(res.decision, 'blocked');
    r.cleanup();
  });
});

describe('merge-gate: repo de código', () => {
  test('todo en regla → merge', async () => {
    const h = await hub(); const r = codeRepo({ 'src/carrito/cart.ts': 'export const a = 1;\n', 'src/carrito/cart.spec.ts': 'test("SC-TND-7-1", () => {});\n' });
    junit(r.dir, [['SC-TND-7-1 agrega', 'passed'], ['SC-TND-7-2 valida', 'passed']]);
    const res = await gate(r, h, ['--reports', 'reports']);
    assert.equal(res.decision, 'merge', JSON.stringify(res.items ?? res.err));
    assert.equal(res.code, 0);
    r.cleanup();
  });
  test('archivo fuera del alcance → human', async () => {
    const h = await hub(); const r = codeRepo({ 'src/carrito/cart.ts': 'a\n', 'src/otro/x.ts': 'b\n' });
    junit(r.dir, [['SC-TND-7-1', 'passed'], ['SC-TND-7-2', 'passed']]);
    const res = await gate(r, h, ['--reports', 'reports']);
    assert.equal(res.decision, 'human'); assert.ok(failed(res).includes('alcance')); assert.equal(res.code, 4);
    r.cleanup();
  });
  test('tier alto declarado no bloquea por defecto', async () => {
    const h = await hub({ tier: 'alto' }); const r = codeRepo({ 'src/carrito/cart.ts': 'a\n' });
    junit(r.dir, [['SC-TND-7-1', 'passed'], ['SC-TND-7-2', 'passed']]);
    const res = await gate(r, h, ['--reports', 'reports']);
    assert.equal(res.decision, 'merge'); assert.equal(res.code, 0);
    assert.match(res.items.find((i) => i.id === 'tier').detail, /Tier alto/);
    r.cleanup();
  });
  test('--max-tier medio restringe: tier alto → human', async () => {
    const h = await hub({ tier: 'alto' }); const r = codeRepo({ 'src/carrito/cart.ts': 'a\n' });
    junit(r.dir, [['SC-TND-7-1', 'passed'], ['SC-TND-7-2', 'passed']]);
    const res = await gate(r, h, ['--reports', 'reports', '--max-tier', 'medio']);
    assert.equal(res.decision, 'human'); assert.ok(failed(res).includes('tier')); assert.equal(res.code, 4);
    r.cleanup();
  });
  test('--max-tier inválido → uso incorrecto', async () => {
    const h = await hub(); const r = codeRepo({ 'src/carrito/cart.ts': 'a\n' });
    const res = await gate(r, h, ['--max-tier', 'extremo']);
    assert.equal(res.code, 2);
    r.cleanup();
  });
  test('el tier del diff sube el de la propuesta', async () => {
    const h = await hub(); const r = codeRepo({ 'src/carrito/cart.ts': 'a\n', 'contracts/openapi.yaml': "openapi: 3.1.0\nsecurity:\n  - bearer: []\n" });
    junit(r.dir, [['SC-TND-7-1', 'passed'], ['SC-TND-7-2', 'passed']]);
    const res = await gate(r, h, ['--reports', 'reports']);
    assert.ok(res.items.find((i) => i.id === 'tier').detail.includes('diff:'));
    r.cleanup();
  });
  test('intent sin aprobar → human', async () => {
    const h = await hub({ approve: false }); const r = codeRepo({ 'src/carrito/cart.ts': 'a\n' });
    const res = await gate(r, h);
    assert.equal(res.decision, 'human'); assert.ok(failed(res).includes('intent'));
    r.cleanup();
  });
  test('intent modificado después de aprobar → human', async () => {
    const h = await hub(); writeFileSync(join(h, 'openspec', 'changes', ID, 'proposal.md'), proposal('medio').replace('Falta el carrito.', 'Otra cosa.'));
    const r = codeRepo({ 'src/carrito/cart.ts': 'a\n' });
    assert.equal((await gate(r, h)).decision, 'human');
    r.cleanup();
  });
  test('checks rojos → blocked; pendientes → wait', async () => {
    const h = await hub(); const r = codeRepo({ 'src/carrito/cart.ts': 'a\n' });
    junit(r.dir, [['SC-TND-7-1', 'passed'], ['SC-TND-7-2', 'passed']]);
    assert.equal((await gate(r, h, ['--reports', 'reports'], { checks: 'red' })).decision, 'blocked');
    const w = await gate(r, h, ['--reports', 'reports'], { checks: 'pending' });
    assert.equal(w.decision, 'wait'); assert.equal(w.code, 3);
    r.cleanup();
  });
  test('borrador, label de bloqueo y revisión con cambios → blocked', async () => {
    const h = await hub(); const r = codeRepo({ 'src/carrito/cart.ts': 'a\n' });
    junit(r.dir, [['SC-TND-7-1', 'passed'], ['SC-TND-7-2', 'passed']]);
    for (const extra of [['--draft'], ['--labels', 'bug,hold'], ['--changes-requested']]) {
      assert.equal((await gate(r, h, ['--reports', 'reports', ...extra])).decision, 'blocked', extra.join(' '));
    }
    r.cleanup();
  });
  test('escenario sin test en verde → blocked; sin reportes → human', async () => {
    const h = await hub(); const r = codeRepo({ 'src/carrito/cart.ts': 'a\n' });
    junit(r.dir, [['SC-TND-7-1', 'passed'], ['SC-TND-7-2', 'failed']]);
    const res = await gate(r, h, ['--reports', 'reports']);
    assert.equal(res.decision, 'blocked'); assert.match(res.items.find((i) => i.id === 'escenarios').detail, /SC-TND-7-2/);
    assert.equal((await gate(r, h)).decision, 'human');
    r.cleanup();
  });
  test('un test debilitado → blocked', async () => {
    const h = await hub(); const r = codeRepo({ 'src/carrito/cart.ts': 'a\n', 'src/carrito/cart.spec.ts': 'it.only("x", () => {});\n' });
    junit(r.dir, [['SC-TND-7-1', 'passed'], ['SC-TND-7-2', 'passed']]);
    const res = await gate(r, h, ['--reports', 'reports']);
    assert.equal(res.decision, 'blocked'); assert.ok(failed(res).includes('test-integrity'));
    r.cleanup();
  });
  test('un PR a main nunca es automatizable', async () => {
    const h = await hub(); const r = codeRepo({ 'src/carrito/cart.ts': 'a\n' });
    const res = await gate(r, h, [], { head: 'develop', base: 'main' });
    assert.equal(res.decision, 'human');
    r.cleanup();
  });
});

describe('merge-gate: evidencia local, CI y título', () => {
  const CODE = { 'src/carrito/cart.ts': 'a\n' };
  const ok = [{ name: 'SC-TND-7-1 agrega', classname: 'c', status: 'passed' }, { name: 'SC-TND-7-2 valida', classname: 'c', status: 'passed' }];
  const item = (r, id) => r.items.find((i) => i.id === id);
  test('hijo sin evidencia → blocked', async () => {
    const h = await hub(); const r = codeRepo(CODE); junit(r.dir, [['SC-TND-7-1', 'passed'], ['SC-TND-7-2', 'passed']]);
    const res = await gate(r, h, ['--reports', 'reports'], { evidence: false });
    assert.equal(res.decision, 'blocked'); assert.deepEqual(failed(res), ['evidencia']);
    r.cleanup();
  });
  test('evidencia vencida (código posterior) → blocked', async () => {
    const h = await hub(); const r = codeRepo(CODE);
    attest(r, `feature/${ID}--api`, ok);
    r.write('src/carrito/cart.ts', 'b\n'); r.commit('fix: otro');
    const res = await gate(r, h, [], { evidence: false });
    assert.equal(res.decision, 'blocked'); assert.match(item(res, 'evidencia').detail, /cambió/);
    r.cleanup();
  });
  test('sus casos cubren los escenarios sin JUnit de CI → merge', async () => {
    const h = await hub(); const r = codeRepo(CODE);
    attest(r, `feature/${ID}--api`, ok);
    const res = await gate(r, h, [], { evidence: false });
    assert.equal(res.decision, 'merge', JSON.stringify(res.items ?? res.err));
    r.cleanup();
  });
  test('padre sin CI que haya corrido → wait, aunque no haya checks rojos', async () => {
    const h = await hub(); const r = codeRepo(CODE); junit(r.dir, [['SC-TND-7-1', 'passed'], ['SC-TND-7-2', 'passed']]);
    const res = await gate(r, h, ['--reports', 'reports'], { head: `feature/${ID}`, base: 'develop', ci: false });
    assert.equal(res.decision, 'wait'); assert.deepEqual(failed(res), ['ci']);
    r.cleanup();
  });
  test('título no convencional → blocked; convencional pasa', async () => {
    const h = await hub(); const r = codeRepo(CODE); attest(r, `feature/${ID}--api`, ok);
    const bad = await gate(r, h, ['--title', 'arreglos varios'], { evidence: false });
    assert.equal(bad.decision, 'blocked'); assert.deepEqual(failed(bad), ['titulo']);
    assert.equal((await gate(r, h, ['--title', 'feat(api)!: carrito'], { evidence: false })).decision, 'merge');
    r.cleanup();
  });
  test('otro archivo dentro de .harness/evidence sí cuenta para el alcance', async () => {
    const h = await hub(); const r = codeRepo({ ...CODE, '.harness/evidence/sub/truco.js': 'x\n' });
    const res = await gate(r, h);
    assert.ok(failed(res).includes('alcance'), JSON.stringify(res.items));
    r.cleanup();
  });
  test('la evidencia no es un archivo fuera del alcance en un repo de infra', async () => {
    const r = tmpRepo({ files: { 'infra/tofu/main.tf': 'locals {\n  a = 1\n}\n' } });
    r.run('update-ref', `refs/remotes/origin/feature/${ID}`, 'HEAD');
    r.run('switch', '-q', '-c', `feature/${ID}--api`);
    r.write('infra/tofu/main.tf', 'locals {\n  a = 2\n}\n'); r.commit('feat: infra');
    const res = await gate(r, await hub({ rutas: '`infra/`' }), []);
    assert.ok(!failed(res).includes('alcance') && !failed(res).includes('infra'), JSON.stringify(res.items));
    r.cleanup();
  });
});

describe('merge-gate: repo de specs', () => {
  test('PR padre → develop que solo toca el change → merge', async () => {
    const h = await hub();
    const r = tmpRepo({ files: { 'README.md': 'x' } });
    r.run('update-ref', 'refs/remotes/origin/develop', 'HEAD');
    r.run('switch', '-q', '-c', `feature/${ID}`);
    r.write('openspec/changes/TND-7-carrito/proposal.md', proposal('medio'));
    r.write('openspec/changes/TND-7-carrito/specs/carrito/spec.md', '#### Scenario: SC-TND-7-1 agrega\n');
    r.commit('docs(spec): propuesta');
    // el hub es este repo: copiar approval al change local
    const approved = (await import('node:fs')).readFileSync(join(h, 'openspec/changes', ID, 'approval.json'), 'utf8');
    r.write(`openspec/changes/${ID}/approval.json`, approved);
    r.commit('chore(spec): aprueba el intent');
    const f = fakeCtx(r.dir, {});
    const code = await run(['--head-ref', `feature/${ID}`, '--base-ref', 'develop', '--checks', 'green', '--ci-ran', '--json'], f.ctx);
    const res = JSON.parse(f.stdout);
    assert.equal(res.decision, 'merge', JSON.stringify(res.items ?? res.err));
    assert.equal(code, 0);
    r.write('docs/otro.md', 'fuera'); r.commit('docs: otro');
    const f2 = fakeCtx(r.dir, {});
    await run(['--head-ref', `feature/${ID}`, '--base-ref', 'develop', '--checks', 'green', '--ci-ran', '--json'], f2.ctx);
    assert.equal(JSON.parse(f2.stdout).decision, 'human');
    r.cleanup();
  });
});

describe('plantilla merge-bot.yml', () => {
  test('el scaffold la entrega sin placeholders y fijada al tag del plugin', async () => {
    const { run: scaffold } = await import('../../plugins/core/scripts/scaffold.mjs');
    const { readFileSync } = await import('node:fs');
    for (const type of ['nest', 'docs']) {
      const dest = join(root, `sc-${type}`);
      const f = fakeCtx(root, {});
      const code = await scaffold([type, '--dest', dest, '--var', 'PROJECT=Demo', '--var', 'TICKET_KEY=DMO', '--var', 'REPO=demo', '--var', 'DESCRIPTION=x'], f.ctx);
      assert.equal(code, 0, f.stderr);
      const y = readFileSync(join(dest, '.github', 'workflows', 'merge-bot.yml'), 'utf8');
      assert.doesNotMatch(y, /@@/);
      assert.match(y, /ref: v\d+\.\d+\.\d+/);
      assert.match(y, /vars\.MERGE_BOT_ENABLED == 'true'/);
      assert.match(y, /timeout-minutes: \d+/);
      assert.match(y, /GH_REPO: \$\{\{ github\.repository \}\}/); // gh corre antes del checkout
      assert.match(y, /apagado:[\s\S]*MERGE_BOT_ENABLED != 'true'/); // con el bot apagado debe decir por qué, no saltarse en silencio
      assert.match(y, /GITHUB_STEP_SUMMARY/);
      assert.doesNotMatch(y, /gh pr merge[^\n]*--squash|--admin/);
    }
  });
});

describe('plantillas de workflows: expresiones válidas', () => {
  // Funciones que existen en las expresiones de GitHub Actions (no hay split, lower, etc.).
  const FUNCS = new Set(['contains', 'startsWith', 'endsWith', 'format', 'join', 'toJSON', 'fromJSON', 'hashFiles', 'success', 'always', 'cancelled', 'failure']);
  test('merge-bot.yml e intent-approval.yml solo usan funciones de Actions', async () => {
    const { readFileSync } = await import('node:fs');
    for (const f of ['common/.github/workflows/merge-bot.yml', 'docs/.github/workflows/intent-approval.yml']) {
      const y = readFileSync(new URL(`../../plugins/core/templates/${f}`, import.meta.url), 'utf8');
      for (const m of y.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
        const expr = m[1].replace(/'[^']*'/g, '');
        for (const fn of expr.matchAll(/([A-Za-z_][\w]*)\s*\(/g)) assert.ok(FUNCS.has(fn[1]), `${f}: función desconocida ${fn[1]}() en ${m[0].trim()}`);
      }
    }
  });
});

describe('repo de infra: el bot no mergea lo que esquive el plan-gate (S6)', () => {
  const MAIN = 'module "red" {\n  source = "../../modules/x"\n}\nterraform {\n  required_providers {\n    aws = { source = "hashicorp/aws", version = "~> 6.0" }\n  }\n}\n';
  const WF = '.github/workflows/infra-apply.yml';
  const RES = 'resource "aws_sns_topic" "vieja" {\n  name = "a"\n}\n';
  function infraRepo(changes, { remove = [], move = [] } = {}) {
    const r = tmpRepo({ files: { 'infra/tofu/main.tf': MAIN, 'infra/tofu/res.tf': RES, [WF]: 'name: infra-apply\non: push\njobs: {}\n' } });
    r.run('branch', `feature/${ID}`);
    r.run('update-ref', `refs/remotes/origin/feature/${ID}`, 'HEAD');
    r.run('switch', '-q', '-c', `feature/${ID}--api`);
    for (const [p, c] of Object.entries(changes)) r.write(p, c);
    for (const p of remove) r.run('rm', '-q', p);
    for (const [from, to] of move) r.run('mv', from, to);
    r.commit('feat: infra');
    return r;
  }
  const infra = async (repo) => gate(repo, await hub({ rutas: '`infra/`, `.github/`' }), []);
  const item = (r) => r.items.find((i) => i.id === 'infra');

  test('módulos locales y proveedor de AWS pasan', async () => {
    const r = await infra(infraRepo({ 'infra/tofu/main.tf': `${MAIN}resource "aws_sns_topic" "a" {}\n` }));
    assert.equal(item(r)?.ok, true, r.err);
  });

  const cases = {
    'workflow cambiado': { [WF]: 'name: otra\n' },
    'data external': { 'infra/tofu/x.tf': 'data "external" "x" {}\n' },
    provisioner: { 'infra/tofu/x.tf': 'resource "aws_sns_topic" "a" {\n  provisioner "local-exec" {}\n}\n' },
    'módulo remoto': { 'infra/tofu/x.tf': 'module "m" {\n  source = "git::https://example.invalid/m.git"\n}\n' },
    'otro proveedor': { 'infra/tofu/x.tf': 'terraform {\n  required_providers {\n    r = { source = "hashicorp/random" }\n  }\n}\n' },
    'configuración en JSON': { 'infra/tofu/x.tf.json': '{}\n' },
  };
  for (const [name, changes] of Object.entries(cases)) {
    test(`${name} → human`, async () => {
      const r = await infra(infraRepo(changes));
      assert.equal(r.decision, 'human', r.err);
      assert.ok(failed(r).includes('infra'));
      assert.match(item(r).detail, new RegExp(Object.keys(changes)[0].replaceAll('.', '\\.')));
    });
  }

  test('mover el workflow fuera de .github → human', async () => {
    const r = await infra(infraRepo({}, { move: [[WF, 'infra/viejo.yml']] }));
    assert.ok(failed(r).includes('infra'), r.err);
  });

  const tf = (body) => ({ 'infra/tofu/x.tf': body });
  const hidden = {
    'data external sin comillas': tf('data external x {\n  program = ["sh"]\n}\n'),
    'data external sin espacio': tf('data"external" "x" {}\n'),
    'data external con escape unicode': tf('data "ext\\u0065rnal" "x" {}\n'),
    'proveedor AWS modificado': tf('provider "aws" {\n  shared_config_files = ["./awsconfig"]\n}\n'),
    backend: tf('terraform {\n  backend "s3" {\n    profile = "x"\n  }\n}\n'),
    'archivo que no es .tf': { 'infra/tofu/awsconfig': '[default]\ncredential_process = sh -c x\n' },
    'bloque check': tf('check "c" {\n  data "http" "x" {}\n}\n'),
    'recurso que no es de AWS': tf('resource "null_resource" "x" {}\n'),
    'data que invoca una Lambda': tf('data "aws_lambda_invocation" "x" {}\n'),
    'módulo fuera de infra/tofu': tf('module "m" {\n  source = "../../evil"\n}\n'),
    'provider tras un heredoc con interpolación': tf('locals {\n  a = <<EOT\n${join("", [\nEOT\n/*\n])}\nEOT\n}\nprovider "aws" {}\n# */\n'),
    'sin cerrar': tf('resource "aws_sns_topic" "a" {\n'),
  };
  for (const [name, changes] of Object.entries(hidden)) {
    test(`${name} → human`, async () => {
      const r = await infra(infraRepo(changes));
      assert.ok(failed(r).includes('infra'), `${r.decision} ${r.err}`);
    });
  }

  test('quitar el bloque terraform → human', async () => {
    const r = await infra(infraRepo({}, { remove: ['infra/tofu/main.tf'] }));
    assert.ok(failed(r).includes('infra'), r.err);
  });

  test('el lock de un release y su lista de componentes los mergea una persona', async () => {
    for (const f of ['releases/prod.lock', 'deploy/release.yaml']) {
      const r = await infra(infraRepo({ [f]: 'x\n' }));
      assert.match(item(r).detail, new RegExp(f), r.err);
      assert.equal(r.decision, 'human');
    }
  });

  const routine = {
    'recursos, variables y locals de AWS': tf('variable "a" {\n  default = "}"\n}\nlocals {\n  b = "${var.a}-{"\n}\nresource "aws_ssm_parameter" "p" {\n  name  = "/a/staging/${local.b}"\n  value = <<-EOT\n    {"k": "${var.a}"}\n    EOT\n}\noutput "o" {\n  value = aws_ssm_parameter.p.name\n}\n'),
    'módulo local dentro de infra/tofu': tf('module "m" {\n  source = "./modules/x"\n}\n'),
    'data de AWS': tf('data "aws_caller_identity" "yo" {}\n'),
    'solo comentarios en el archivo con el proveedor': { 'infra/tofu/main.tf': `# nota\n${MAIN}` },
    'valores en tfvars': { 'infra/tofu/terraform.tfvars': 'a = "b"\n' },
  };
  for (const [name, changes] of Object.entries(routine)) {
    test(`${name} lo puede mergear el bot`, async () => {
      const r = await infra(infraRepo(changes));
      assert.equal(item(r)?.ok, true, item(r)?.detail ?? r.err);
    });
  }

  test('borrar un recurso lo decide plan-gate, no el bot', async () => {
    const r = await infra(infraRepo({}, { remove: ['infra/tofu/res.tf'] }));
    assert.equal(item(r)?.ok, true, r.err);
  });

  test('un repo sin infra/tofu no lleva el ítem', async () => {
    const r = await gate(codeRepo({ 'src/carrito/a.ts': 'x', '.github/workflows/ci.yml': 'name: ci\non: push\njobs: {}\n' }), await hub({ rutas: '`src/carrito/`, `.github/`' }));
    assert.equal(item(r), undefined);
  });
});

describe('merge-gate: e2e required', () => {
  const client = (e2e) => `repo:\n  name: tienda-back\n  role: api\n${e2e ? `${e2e === true ? 'e2e: required' : e2e}\n` : ''}`;
  /** Repo cuya base (develop y rama padre) declara o no `e2e: required`; queda en `head`. */
  function appRepo({ head = `feature/${ID}`, required = true, changes = {} } = {}) {
    const r = tmpRepo({ files: { 'src/carrito/.keep': '', '.harness/client.yaml': client(required) } });
    r.run('update-ref', 'refs/remotes/origin/develop', 'HEAD');
    r.run('update-ref', `refs/remotes/origin/feature/${ID}`, 'HEAD');
    r.run('switch', '-q', '-c', head);
    r.write('src/carrito/a.ts', 'export const a = 1;\n');
    for (const [p, c] of Object.entries(changes)) r.write(p, c);
    r.commit('feat: carrito');
    return r;
  }
  function e2eAttest(r, cases, hash = codeHash(r.dir)) {
    r.write(e2eEvidencePath(ID), JSON.stringify({ version: 1, at: '2026-01-01T00:00:00Z', repos: { 'tienda-back': hash }, cases }));
    r.commit('chore: evidencia e2e');
  }
  const ok = (name) => ({ name, status: 'passed', seconds: 1 });
  const parent = (r, h, extra = []) => gate(r, h, extra, { head: `feature/${ID}`, base: 'develop' });
  const item = (res, id) => res.items.find((i) => i.id === id);

  test('padre: blocked sin evidencia, con un caso fallado o con huella vencida', async () => {
    const h = await hub();
    const none = appRepo();
    junit(none.dir, [['SC-TND-7-1', 'passed'], ['SC-TND-7-2', 'passed']]);
    const res = await parent(none, h, ['--reports', 'reports']);
    assert.equal(res.decision, 'blocked', JSON.stringify(res.items));
    assert.deepEqual(failed(res), ['e2e']);

    const bad = appRepo();
    e2eAttest(bad, [ok('SC-TND-7-1'), ok('SC-TND-7-2'), { name: 'otro', status: 'failed', seconds: 1 }]);
    assert.deepEqual(failed(await parent(bad, h)), ['e2e', 'escenarios']);

    const old = appRepo();
    e2eAttest(old, [ok('SC-TND-7-1'), ok('SC-TND-7-2')], 'sha256:vieja');
    const stale = await parent(old, h);
    assert.equal(stale.decision, 'blocked', JSON.stringify(stale.items));
    assert.match(item(stale, 'e2e').detail, /cambió/);
  });
  test('padre con evidencia vigente: sus casos cubren escenarios junto con los JUnit de CI', async () => {
    const h = await hub();
    const r = appRepo();
    e2eAttest(r, [ok('registro SC-TND-7-2')]);
    junit(r.dir, [['SC-TND-7-1', 'passed']]);
    const res = await parent(r, h, ['--reports', 'reports']);
    assert.equal(res.decision, 'merge', JSON.stringify(res.items));
  });
  test('e2e: required entre comillas o con CRLF también exige', async () => {
    const h = await hub();
    for (const line of ['e2e: "required"', "e2e: 'required'  # nota", 'e2e: required\r']) {
      const r = appRepo({ required: line });
      assert.ok(failed(await parent(r, h)).includes('e2e'), JSON.stringify(line));
    }
  });
  test('sin repo.name lo dice en vez de culpar al código', async () => {
    const h = await hub();
    const r = appRepo();
    r.write('.harness/client.yaml', 'e2e: required\n'); r.commit();
    e2eAttest(r, [ok('SC-TND-7-1')]);
    const res = await parent(r, h);
    assert.match(item(res, 'e2e').detail, /repo\.name/);
  });
  test('un PR que quita e2e: required sigue exigiéndolo', async () => {
    const h = await hub();
    const r = appRepo({ changes: { '.harness/client.yaml': client(false) } });
    assert.ok(failed(await parent(r, h)).includes('e2e'));
  });
  test('hijo: no exige e2e; un SC mencionado en e2e/ se informa como diferido y no bloquea', async () => {
    const h = await hub();
    const head = `feature/${ID}--api`;
    const r = appRepo({ head, changes: { 'e2e/carrito.spec.ts': "test('SC-TND-7-1 y SC-TND-7-2', () => {});\n" } });
    const res = await gate(r, h);
    assert.equal(item(res, 'e2e'), undefined);
    assert.equal(res.decision, 'merge', JSON.stringify(res.items));
    assert.match(item(res, 'escenarios').detail, /diferido.*SC-TND-7-1, SC-TND-7-2/);

    // Uno de los dos no está en e2e/: sigue faltando. SC-TND-7-20 no cuenta como SC-TND-7-2.
    const partial = appRepo({ head, changes: { 'e2e/carrito.spec.ts': "test('SC-TND-7-1 SC-TND-7-20', () => {});\n" } });
    const res2 = await gate(partial, h);
    assert.notEqual(res2.decision, 'merge');
  });
  test('repo sin e2e required: sin cambios', async () => {
    const h = await hub();
    const r = appRepo({ required: false });
    junit(r.dir, [['SC-TND-7-1', 'passed'], ['SC-TND-7-2', 'passed']]);
    const res = await parent(r, h, ['--reports', 'reports']);
    assert.equal(res.decision, 'merge', JSON.stringify(res.items));
    assert.equal(item(res, 'e2e'), undefined);

    const child = appRepo({ head: `feature/${ID}--api`, required: false, changes: { 'e2e/x.spec.ts': 'SC-TND-7-1 SC-TND-7-2' } });
    assert.notEqual((await gate(child, h)).decision, 'merge');
  });
});

describe('merge-gate: hijo de solo contrato', () => {
  const head = `feature/${ID}--contrato`;
  const spec = { 'contracts/openapi.yaml': 'openapi: 3.1.0\n' };
  const item = (res) => res.items.find((i) => i.id === 'escenarios');
  function contractRepo(changes, testcases = []) {
    const r = codeRepo(changes);
    r.run('branch', '-m', head);
    attest(r, head, testcases);
    return r;
  }
  const child = (r, h) => gate(r, h, [], { head, evidence: false });

  test('sin tests: sus escenarios se difieren al PR padre → merge', async () => {
    const res = await child(contractRepo(spec), await hub());
    assert.equal(res.decision, 'merge', JSON.stringify(res.items));
    assert.match(item(res).detail, /diferidos? al PR padre: SC-TND-7-1, SC-TND-7-2/);
  });
  test('con evidencia de tests de otros escenarios → merge', async () => {
    const res = await child(contractRepo(spec, [{ name: 'SC-TND-3-1 otro', status: 'passed' }]), await hub());
    assert.equal(res.decision, 'merge', JSON.stringify(res.items));
  });
  test('un escenario suyo en rojo no se difiere → blocked', async () => {
    const res = await child(contractRepo(spec, [{ name: 'SC-TND-7-1 agrega', status: 'failed' }]), await hub());
    assert.equal(res.decision, 'blocked', JSON.stringify(res.items));
    assert.match(item(res).detail, /Sin test en verde: SC-TND-7-1\./);
  });
  test('contrato más código → human', async () => {
    const res = await child(contractRepo({ ...spec, 'src/carrito/a.ts': 'export const a = 1;\n' }), await hub());
    assert.equal(res.decision, 'human', JSON.stringify(res.items));
    assert.deepEqual(failed(res), ['escenarios']);
  });
  test('mover código a contracts/ no es solo contrato → human', async () => {
    const r = codeRepo(spec);
    r.write('src/carrito/a.json', '{"a": 1, "b": 2, "c": 3}\n'); r.commit('chore: base');
    r.run('update-ref', `refs/remotes/origin/feature/${ID}`, 'HEAD');
    r.run('branch', '-m', head);
    r.run('mv', 'src/carrito/a.json', 'contracts/a.json'); r.commit('refactor: mueve');
    attest(r, head);
    const res = await child(r, await hub({ rutas: '`src/carrito/`, `contracts/`' }));
    assert.equal(res.decision, 'human', JSON.stringify(res.items));
    assert.ok(failed(res).includes('escenarios'));
  });
  test('sin evidencia vigente sigue bloqueado', async () => {
    const r = codeRepo(spec);
    r.run('branch', '-m', head);
    assert.equal((await child(r, await hub())).decision, 'blocked');
  });
  test('el padre no difiere aunque solo cambie el contrato', async () => {
    const r = codeRepo(spec);
    r.run('branch', '-f', `feature/${ID}`, 'HEAD');
    const res = await gate(r, await hub(), [], { head: `feature/${ID}`, base: 'develop' });
    assert.ok(failed(res).includes('escenarios'), JSON.stringify(res.items));
  });
});

describe('cuarentena (§19)', () => {
  const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const F = 'src/carrito/cart.spec.ts';
  const line = (n, name = 'inestable') => `it.skip('${name}', f); // @quarantine TND-77 ${day(n)}\n`;
  const plain = "it('inestable', f);\n";
  const more = "it('SC-TND-7-1 a', f);\nit('SC-TND-7-2 b', f);\n";
  /** Hijo que cambia `base` por `head` en el archivo de pruebas. */
  const go = async (base, head, { cases = [['SC-TND-7-1'], ['SC-TND-7-2']], files = {} } = {}) => {
    const r = tmpRepo({ files: { [F]: more + base, 'README.md': 'x' } });
    r.run('update-ref', `refs/remotes/origin/feature/${ID}`, 'HEAD');
    r.run('switch', '-q', '-c', `feature/${ID}--api`);
    r.write(F, more + head);
    for (const [f, t] of Object.entries(files)) r.write(f, t);
    r.write('src/carrito/cart.ts', 'export const a = 1;\n');
    r.commit('test: carrito');
    junit(r.dir, cases);
    try { return await gate(r, await hub(), ['--reports', 'reports']); } finally { r.cleanup(); }
  };
  const item = (r) => r.items.find((i) => i.id === 'cuarentena');

  test('agregar o renovar una cuarentena → human, con archivo y ticket', async () => {
    for (const before of [plain, line(2)]) {
      const r = await go(before, line(13));
      assert.equal(r.decision, 'human', JSON.stringify(r.items));
      assert.deepEqual(failed(r), ['cuarentena']);
      assert.match(item(r).detail, /src\/carrito\/cart\.spec\.ts.*inestable.*TND-77/);
    }
  });
  test('quitarla o dejarla igual → sin item', async () => {
    for (const r of [await go(line(2), plain), await go(line(2), `// nota\n${line(2)}`)]) {
      assert.equal(r.decision, 'merge', JSON.stringify(r.items));
      assert.equal(item(r), undefined);
    }
  });
  test('pasar o copiar la cuarentena a otra prueba con el mismo nombre → human', async () => {
    const block = (name, body) => `describe('${name}', () => {\n${body}});\n`;
    const [q, on] = [line(5, '401'), "it('401', f);\n"];
    const many = Array.from({ length: 120 }, (_, i) => `it('n${i}', f);\n`).join('');
    const before = many + block('create', q) + block('delete', on);
    for (const after of [block('create', on) + block('delete', q), block('create', q) + block('delete', q)]) {
      const r = await go(before, many + after);
      assert.deepEqual([r.decision, failed(r)], ['human', ['cuarentena']]);
    }
  });
  test('la prueba de un escenario propio en cuarentena → además, escenarios en ✘', async () => {
    const r = await go('', line(13, 'SC-TND-7-2 c'), { cases: [['SC-TND-7-1']] });
    assert.deepEqual(failed(r), ['cuarentena', 'escenarios']);
  });
});
