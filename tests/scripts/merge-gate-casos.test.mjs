// Casos reales del piloto, con el mismo molde (plan con escenarios abreviados, hijos de ajuste, repo de esquema,
// archivos fuera del plan). Si el gate vuelve a "no entender" un plan del agente, estas pruebas fallan.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../../plugins/core/scripts/merge-gate.mjs';
import { run as intent } from '../../plugins/core/scripts/intent.mjs';
import { codeHash, evidencePath } from '../../plugins/core/lib/evidence.mjs';
import { tmpRepo } from '../helpers/tmp-repo.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const FX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'plan-abreviado');
const ID = 'ABC-117-registro';
const root = mkdtempSync(join(tmpdir(), 'harness-casos-'));
after(() => rmSync(root, { recursive: true, force: true }));

async function hub() {
  const dir = join(root, 'hub');
  const c = join(dir, 'openspec', 'changes', ID);
  mkdirSync(join(c, 'specs', 'auth'), { recursive: true });
  cpSync(join(FX, 'proposal.md'), join(c, 'proposal.md'));
  writeFileSync(join(c, 'specs', 'auth', 'spec.md'), '#### Scenario: SC-ABC-117-1 pide link\n');
  const f = fakeCtx(root, { GITHUB_ACTIONS: 'true' });
  assert.equal(await intent(['approve', '--by', 'fde', '--change', c], f.ctx), 0, f.stderr);
  return dir;
}

/** Repo de código con la rama (hijo o padre) commiteada sobre su base. */
function repo({ name, role, branch, base, files }) {
  const r = tmpRepo({ files: { 'README.md': 'x' } });
  if (base !== 'develop') r.run('branch', base);
  r.run('update-ref', `refs/remotes/origin/${base}`, 'HEAD');
  r.run('switch', '-q', '-c', branch);
  for (const [p, c] of Object.entries(files)) r.write(p, c);
  r.commit('feat: cambio');
  r.write('.harness/client.yaml', `repo:\n  name: ${name}${role ? `\n  role: ${role}` : ''}\n`); // sin commitear: no es parte del PR
  return r;
}
function junit(dir, ids) {
  mkdirSync(join(dir, 'reports'), { recursive: true });
  writeFileSync(join(dir, 'reports', 'junit.xml'), `<testsuite>${ids.map((i) => `<testcase classname="auth" name="${i} ok"/>`).join('')}</testsuite>`);
}
async function gate(r, hubDir, head, base, extra = []) {
  if (head.includes('--')) {
    r.write(evidencePath(head), JSON.stringify({ version: 1, hash: codeHash(r.dir), at: '2026-01-01T00:00:00Z', testcases: [] }));
    r.run('add', evidencePath(head)); r.run('commit', '-q', '-m', 'chore: evidencia');
  } else extra = [...extra, '--ci-ran'];
  const f = fakeCtx(r.dir, {});
  const code = await run(['--head-ref', head, '--base-ref', base, '--checks', 'green', '--json', '--hub', hubDir, ...extra], f.ctx);
  return { code, ...JSON.parse(f.stdout || '{}'), err: f.stderr };
}
const failed = (res) => res.items.filter((i) => !i.ok).map((i) => i.id);

describe('casos del piloto', () => {
  test('hijo de ajuste en el repo de esquema (como liquibase #16) → merge', async () => {
    const h = await hub();
    const r = repo({ name: 'acme-liquibase', role: 'schema', branch: `feature/${ID}--esquema-ajuste`, base: `feature/${ID}`, files: { 'changelog/changes/0001-registro.sql': '-- changeset\n' } });
    const res = await gate(r, h, `feature/${ID}--esquema-ajuste`, `feature/${ID}`);
    assert.equal(res.decision, 'merge', JSON.stringify(res.items));
    r.cleanup();
  });
  test('hijo de back que toca archivos fuera del plan (como back #45) → human por alcance', async () => {
    const h = await hub();
    const r = repo({ name: 'acme-back', role: 'api', branch: `feature/${ID}--api`, base: `feature/${ID}`, files: { 'src/auth/auth.service.ts': 'a\n', 'src/app.module.ts': 'b\n', 'package.json': '{}\n', '.env.example': 'X=1\n' } });
    junit(r.dir, ['SC-ABC-117-1', 'SC-ABC-117-2', 'SC-ABC-117-3', 'SC-ABC-117-4']);
    const res = await gate(r, h, `feature/${ID}--api`, `feature/${ID}`, ['--reports', 'reports']);
    assert.equal(res.decision, 'human'); assert.deepEqual(failed(res), ['alcance']); assert.equal(res.code, 4);
    r.cleanup();
  });
  test('hijo de back dentro del plan, escenarios abreviados "SC-1 a 4" con test en verde → merge', async () => {
    const h = await hub();
    const r = repo({ name: 'acme-back', role: 'api', branch: `feature/${ID}--api`, base: `feature/${ID}`, files: { 'src/auth/auth.service.ts': 'a\n', 'src/auth/auth.service.spec.ts': 't\n' } });
    junit(r.dir, ['SC-ABC-117-1', 'SC-ABC-117-2', 'SC-ABC-117-3', 'SC-ABC-117-4']);
    const res = await gate(r, h, `feature/${ID}--api`, `feature/${ID}`, ['--reports', 'reports']);
    assert.equal(res.decision, 'merge', JSON.stringify(res.items));
    r.cleanup();
  });
  test('faltan los tests de un escenario del rango → blocked', async () => {
    const h = await hub();
    const r = repo({ name: 'acme-back', role: 'api', branch: `feature/${ID}--api`, base: `feature/${ID}`, files: { 'src/auth/auth.service.ts': 'a\n' } });
    junit(r.dir, ['SC-ABC-117-1', 'SC-ABC-117-2', 'SC-ABC-117-3']);
    const res = await gate(r, h, `feature/${ID}--api`, `feature/${ID}`, ['--reports', 'reports']);
    assert.equal(res.decision, 'blocked'); assert.match(res.items.find((i) => i.id === 'escenarios').detail, /SC-ABC-117-4/);
    r.cleanup();
  });
  test('PR padre sin client.yaml: exige los escenarios de todo el plan y dice por qué', async () => {
    const h = await hub();
    const r = repo({ name: 'acme-back', role: 'api', branch: `feature/${ID}`, base: 'develop', files: { 'src/auth/auth.service.ts': 'a\n' } });
    junit(r.dir, ['SC-ABC-117-1', 'SC-ABC-117-2', 'SC-ABC-117-3', 'SC-ABC-117-4']);
    const scenarios = async () => (await gate(r, h, `feature/${ID}`, 'develop', ['--reports', 'reports'])).items.find((i) => i.id === 'escenarios');
    assert.doesNotMatch((await scenarios()).detail, /client\.yaml/);
    rmSync(join(r.dir, '.harness', 'client.yaml'));
    const without = await scenarios();
    assert.equal(without.ok, false);
    assert.match(without.detail, /Falta repo\.name en \.harness\/client\.yaml/);
    r.cleanup();
  });
  test('PR padre en back: no exige los escenarios de los otros repos → merge', async () => {
    const h = await hub();
    const r = repo({ name: 'acme-back', role: 'api', branch: `feature/${ID}`, base: 'develop', files: { 'src/auth/auth.service.ts': 'a\n' } });
    junit(r.dir, ['SC-ABC-117-1', 'SC-ABC-117-2', 'SC-ABC-117-3', 'SC-ABC-117-4']);
    const res = await gate(r, h, `feature/${ID}`, 'develop', ['--reports', 'reports']);
    assert.equal(res.decision, 'merge', JSON.stringify(res.items));
    r.cleanup();
  });
});
