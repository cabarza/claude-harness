import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { extractScenarios, parseJUnit, computeCoverage, run } from '../../plugins/core/scripts/spec-coverage.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';
import { tmpRepo } from '../helpers/tmp-repo.mjs';
import { codeHash, e2eEvidencePath } from '../../plugins/core/lib/evidence.mjs';

describe('extractScenarios', () => {
  test('IDs únicos en orden', () => {
    const md = `#### Scenario: OTP válido (SC-LOGIN-OTP-1)\n- WHEN ...\n#### Scenario: SC-LOGIN-OTP-2 expirado\nver SC-LOGIN-OTP-1.\nSC-LOGIN-OTP-12`;
    assert.deepEqual(extractScenarios(md), ['SC-LOGIN-OTP-1', 'SC-LOGIN-OTP-2', 'SC-LOGIN-OTP-12']);
  });
  test('ignora IDs mal formados', () => assert.deepEqual(extractScenarios('SC-1 sc-a-1 XSC-A-1 SC-A-'), []));
});

describe('parseJUnit', () => {
  test('Jest/Vitest: passed, failed, error, skipped y autocerrados', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites><testsuite name="auth">
  <testcase classname="login SC-A-1" name="acepta OTP" time="0.1"></testcase>
  <testcase classname="login" name="SC-A-2 rechaza &quot;OTP&quot; &amp; bloquea" time="0.1">
    <failure message="x"><![CDATA[expected <skipped> ]]></failure>
  </testcase>
  <testcase classname="login" name="SC-A-3 err"><error message="boom"/></testcase>
  <testcase classname="login" name="SC-A-4 pendiente"><skipped/></testcase>
  <testcase name='SC-A-5 auto' classname='x'/>
  <!-- <testcase name="SC-A-9 comentado"/> -->
</testsuite></testsuites>`;
    assert.deepEqual(parseJUnit(xml), [
      { name: 'acepta OTP', classname: 'login SC-A-1', status: 'passed' },
      { name: 'SC-A-2 rechaza "OTP" & bloquea', classname: 'login', status: 'failed' },
      { name: 'SC-A-3 err', classname: 'login', status: 'failed' },
      { name: 'SC-A-4 pendiente', classname: 'login', status: 'skipped' },
      { name: 'SC-A-5 auto', classname: 'x', status: 'passed' },
    ]);
  });
  test('Playwright y Maestro con system-out', () => {
    const xml = `<testsuites><testsuite name="e2e.spec.ts"><testcase name="SC-B-1 › login" classname="e2e.spec.ts" time="2"><system-out><![CDATA[<testcase name="falso"/>]]></system-out></testcase></testsuite>
<testsuite name="Maestro"><testcase id="flow" name="SC-B-2-login-flow" classname="flow"/></testsuite></testsuites>`;
    const r = parseJUnit(xml);
    assert.equal(r.length, 2);
    assert.ok(r.every((t) => t.status === 'passed'));
  });
});

describe('computeCoverage', () => {
  const testcases = [
    { name: 'SC-A-1 ok', classname: '', status: 'passed' },
    { name: 'SC-A-1 otro', classname: '', status: 'failed' },
    { name: 'x', classname: 'SC-A-2', status: 'failed' },
    { name: 'SC-A-3', classname: '', status: 'skipped' },
    { name: 'SC-A-12 no es SC-A-1x', classname: '', status: 'passed' },
  ];
  test('clasifica cubiertos, faltantes y fallidos', () => {
    assert.deepEqual(computeCoverage({ scenarios: ['SC-A-1', 'SC-A-2', 'SC-A-3', 'SC-A-4', 'SC-A-12'], testcases }), {
      covered: ['SC-A-1', 'SC-A-12'], missing: ['SC-A-4'], failing: ['SC-A-2', 'SC-A-3'],
    });
  });
  test('SC-A-1 no se cubre con SC-A-12 ni SC-A-1-2', () => {
    const r = computeCoverage({ scenarios: ['SC-A-1'], testcases: [{ name: 'SC-A-12', classname: '', status: 'passed' }, { name: 'SC-A-1-2', classname: '', status: 'passed' }] });
    assert.deepEqual(r.missing, ['SC-A-1']);
  });
  test('sin escenarios', () => assert.deepEqual(computeCoverage({ scenarios: [], testcases }), { covered: [], missing: [], failing: [] }));
});

describe('run', () => {
  const root = mkdtempSync(join(tmpdir(), 'spec-coverage-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  const w = (rel, content) => { const p = join(root, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, content); };
  const junit = (...cases) => `<testsuites><testsuite>${cases.map(([n, s]) => `<testcase name="${n}" classname="c">${s === 'failed' ? '<failure/>' : ''}</testcase>`).join('')}</testsuite></testsuites>`;

  w('openspec/changes/add-otp/specs/auth/spec.md', '#### Scenario: SC-OTP-1\n#### Scenario: SC-OTP-2\n');
  w('openspec/changes/perfil/specs/user/spec.md', '#### Scenario: SC-PERFIL-1\n');
  w('openspec/changes/archive/old/spec.md', 'SC-OLD-1\n');
  w('openspec/changes/add-otp/tasks.json', 'SC-IGNORED-1');
  w('apps/api/reports/junit.xml', junit(['SC-OTP-1 ok', 'passed'], ['SC-PERFIL-1 ok', 'passed']));
  w('apps/web/test-results/e2e/results.xml', junit(['SC-OTP-2 e2e', 'failed']));
  w('node_modules/pkg/junit.xml', junit(['SC-OTP-2 falso', 'passed']));

  test('--help y uso incorrecto', async () => {
    const c = fakeCtx(root);
    assert.equal(await run(['--help'], c.ctx), 0);
    assert.match(c.stdout, /Uso: harness spec-coverage/);
    assert.equal(await run(['--bad'], fakeCtx(root).ctx), 2);
    assert.equal(await run(['--change', 'nope'], fakeCtx(root).ctx), 2);
  });

  test('defaults: excluye archive/ y node_modules, falla por SC fallido', async () => {
    const c = fakeCtx(root);
    assert.equal(await run(['--json'], c.ctx), 1);
    const j = JSON.parse(c.stdout);
    assert.deepEqual(j.covered, ['SC-OTP-1', 'SC-PERFIL-1']);
    assert.deepEqual(j.failing, ['SC-OTP-2']);
    assert.deepEqual(j.missing, []);
    assert.equal(j.reports.length, 2);
    assert.equal(j.percent, 66);
  });

  test('--change limita los escenarios', async () => {
    const c = fakeCtx(root);
    assert.equal(await run(['--change', 'perfil'], c.ctx), 0);
    assert.match(c.stdout, /1\/1 escenarios cubiertos \(100 %\)/);
  });

  test('--reports explícito y escenarios sin test', async () => {
    const c = fakeCtx(root);
    assert.equal(await run(['--reports', 'apps/api/reports'], c.ctx), 1);
    assert.match(c.stdout, /SC-OTP-2: sin test/);
  });

  test('--specs con glob', async () => {
    const c = fakeCtx(root);
    assert.equal(await run(['--specs', 'openspec/changes/*/specs/user/*.md', '--json'], c.ctx), 0);
    assert.deepEqual(JSON.parse(c.stdout).covered, ['SC-PERFIL-1']);
  });

  test('sin escenarios: exit 0 con aviso', async () => {
    const c = fakeCtx(root);
    assert.equal(await run(['--specs', 'apps'], c.ctx), 0);
    assert.match(c.stderr, /no hay escenarios/);
  });
});

describe('spec-coverage con repo hub (§29 P1)', () => {
  test('--change se resuelve dentro de --specs', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const root = mkdtempSync(join(tmpdir(), 'hub-'));
    const hub = join(root, 'docs', 'openspec', 'changes', 'PROJ-1-x');
    mkdirSync(hub, { recursive: true });
    writeFileSync(join(hub, 'proposal.md'), '- SC-PROJ-1-1 WHEN x THEN y\n');
    mkdirSync(join(root, 'back', 'reports'), { recursive: true });
    writeFileSync(join(root, 'back', 'reports', 'junit.xml'), '<testsuite><testcase name="SC-PROJ-1-1 ok"/></testsuite>');
    const f = fakeCtx(join(root, 'back'), {});
    const code = await run(['--specs', '../docs/openspec', '--change', 'PROJ-1-x', '--reports', 'reports'], f.ctx);
    assert.equal(code, 0, f.stdout + f.stderr);
    rmSync(root, { recursive: true, force: true });
  });
});

test('--change suma los casos del E2E local mientras la evidencia esté vigente', async () => {
  const r = tmpRepo({ files: { 'openspec/changes/X-1-a/specs/s/spec.md': '#### Scenario: SC-X-1-1 recorrido\n', 'src/a.js': '1' } });
  const go = async () => { const f = fakeCtx(r.dir, {}); return { code: await run(['--change', 'X-1-a'], f.ctx), out: f.stdout }; };
  assert.equal((await go()).code, 1);
  r.write(e2eEvidencePath('X-1-a'), JSON.stringify({ version: 1, at: 'x', repos: { front: codeHash(r.dir) }, cases: [{ name: 'SC-X-1-1 ok', status: 'passed', seconds: 1 }] }));
  r.commit('chore: evidencia e2e');
  assert.equal((await go()).code, 0, (await go()).out);
  r.write('src/a.js', '2'); r.commit();
  assert.equal((await go()).code, 1, 'vencida no cuenta');
  r.cleanup();
});
