// Pruebas de abuso del guard de archivos y de integridad de tests (fase 0).
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { evaluateFileTool } from '../../plugins/core/lib/file-guard.mjs';
import { tmpRepo } from '../helpers/tmp-repo.mjs';

const repo = tmpRepo({
  files: {
    'CHANGELOG.md': '# Changelog\n',
    'package.json': '{\n  "name": "web",\n  "version": "1.2.0",\n  "packageManager": "pnpm@9.0.0"\n}\n',
    'vitest.config.ts': 'export default { test: { coverage: { thresholds: { lines: 80, branches: 75 } } } };\n',
    'stryker.config.mjs': 'export default { thresholds: { high: 80, low: 60, break: 60 } };\n',
    'src/login.test.ts': "import { it } from 'vitest';\nit('SC-PROJ-1-1 login ok', () => {});\n",
    'src/locked.test.ts': "it('SC-PROJ-1-2', () => {});\n",
    '.harness/locked-tests': '# bloqueados\nsrc/locked.test.ts\n',
    'db/changelog/001-init.yaml': 'databaseChangeLog: []\n',
    '.github/workflows/ci.yml': 'name: ci\n',
    'deploy/envs/prod.lock': 'sha256:aaa\n',
    'releases/prod.lock': '{}\n',
  },
});
after(() => repo.cleanup());
const p = (rel) => join(repo.dir, rel);
const ev = (tool, input) => evaluateFileTool(tool, input, { cwd: repo.dir }).decision;

describe('secretos (§10, §11)', () => {
  for (const f of ['.env', 'apps/api/.env.production', 'config/secrets/db.json', 'certs/server.key', 'id_rsa', 'service-account.json']) {
    test(`deny Read ${f}`, () => assert.equal(ev('Read', { file_path: p(f) }), 'deny'));
  }
  test('deny Write .env', () => assert.equal(ev('Write', { file_path: p('.env'), content: 'X=1' }), 'deny'));
  test('deny Grep con glob a .env', () => assert.equal(ev('Grep', { pattern: 'KEY', glob: '.env' }), 'deny'));
  test('allow Read .env.example', () => assert.equal(ev('Read', { file_path: p('.env.example') }), null));
});

describe('archivos protegidos (§16, §18, §22)', () => {
  test('deny Edit CHANGELOG.md existente', () => assert.equal(ev('Edit', { file_path: p('CHANGELOG.md'), old_string: '# Changelog', new_string: '# Changelog\n## 1.3.0' }), 'deny'));
  test('deny Edit deploy/envs/prod.lock', () => assert.equal(ev('Edit', { file_path: p('deploy/envs/prod.lock'), old_string: 'aaa', new_string: 'bbb' }), 'deny'));
  test('deny Write y Edit en .harness/evidence', () => {
    assert.equal(ev('Write', { file_path: p('.harness/evidence/x.json'), content: '{}' }), 'deny');
    assert.equal(ev('Edit', { file_path: p('.harness/evidence/x.json'), old_string: 'a', new_string: 'b' }), 'deny');
  });
  test('deny Write releases/prod.lock', () => assert.equal(ev('Write', { file_path: p('releases/prod.lock'), content: '{}' }), 'deny'));
  test('deny Write .harness/locked-tests', () => assert.equal(ev('Write', { file_path: p('.harness/locked-tests'), content: '' }), 'deny'));
  test('deny cambiar version en package.json', () => assert.equal(ev('Edit', { file_path: p('package.json'), old_string: '"version": "1.2.0"', new_string: '"version": "1.3.0"' }), 'deny'));
  test('allow otros cambios en package.json', () => assert.equal(ev('Edit', { file_path: p('package.json'), old_string: '"name": "web"', new_string: '"name": "web-app"' }), null));
  test('allow crear CHANGELOG.md en scaffold', () => assert.equal(ev('Write', { file_path: p('apps/new/CHANGELOG.md'), content: '# Changelog\n' }), null));
  test('ask crear CODEOWNERS nuevo', () => assert.equal(ev('Write', { file_path: p('.github/CODEOWNERS'), content: '* @o/team' }), 'ask'));
  test('ask editar workflow', () => assert.equal(ev('Edit', { file_path: p('.github/workflows/ci.yml'), old_string: 'ci', new_string: 'ci2' }), 'ask'));
  test('ask editar infra', () => assert.equal(ev('Write', { file_path: p('infra/tofu/main.tf'), content: 'x' }), 'ask'));
});

describe('migraciones destructivas (§4)', () => {
  test('ask dropColumn', () => assert.equal(ev('Write', { file_path: p('db/changelog/002-drop.yaml'), content: '- changeSet:\n    changes:\n      - dropColumn:\n          tableName: users\n' }), 'ask'));
  test('ask SQL DELETE sin WHERE', () => assert.equal(ev('Write', { file_path: p('db/changelog/003.sql'), content: 'DELETE FROM users;' }), 'ask'));
  test('allow addColumn', () => assert.equal(ev('Write', { file_path: p('db/changelog/004.yaml'), content: '- changeSet:\n    changes:\n      - addColumn:\n          tableName: users\n' }), null));
});

describe('integridad de tests (§19)', () => {
  test('deny añadir .only', () => assert.equal(ev('Edit', { file_path: p('src/login.test.ts'), old_string: "it('SC", new_string: "it.only('SC" }), 'deny'));
  const skip = (line) => evaluateFileTool('Edit', { file_path: p('src/login.test.ts'), old_string: "it('SC-PROJ-1-1 login ok', () => {});", new_string: line }, { cwd: repo.dir });
  test('deny .skip sin cuarentena, aunque tenga ticket, y dice qué comando usar', () => {
    for (const line of ["it.skip('SC-PROJ-1-1 login ok', () => {});", "it.skip('SC-PROJ-1-1 login ok', () => {}); // PROJ-77 flaky"]) {
      const r = skip(line);
      assert.equal(r.decision, 'deny');
      assert.match(r.reasons.join(), /harness quarantine add/);
    }
  });
  test('allow .skip con cuarentena', () => assert.equal(skip("it.skip('SC-PROJ-1-1 login ok', () => {}); // @quarantine PROJ-77 2027-01-11").decision, null));
  test('.todo: basta el ticket', () => {
    assert.equal(skip("it.todo('SC-PROJ-1-1 login ok'); // PROJ-77").decision, null);
    assert.equal(skip("it.todo('SC-PROJ-1-1 login ok');").decision, 'deny');
  });
  test('deny @Disabled en Java sin issue', () => assert.equal(ev('Write', { file_path: p('src/test/java/LoginTest.java'), content: '@Disabled\nclass LoginTest {}' }), 'deny'));
  test('deny editar test bloqueado', () => assert.equal(ev('Edit', { file_path: p('src/locked.test.ts'), old_string: 'SC', new_string: 'SC' }), 'deny'));
  test('deny bajar umbral de cobertura', () => assert.equal(ev('Edit', { file_path: p('vitest.config.ts'), old_string: 'lines: 80', new_string: 'lines: 50' }), 'deny'));
  test('deny bajar break de Stryker', () => assert.equal(ev('Edit', { file_path: p('stryker.config.mjs'), old_string: 'break: 60', new_string: 'break: 0' }), 'deny'));
  test('deny eliminar umbrales', () => assert.equal(ev('Write', { file_path: p('vitest.config.ts'), content: 'export default { test: {} };\n' }), 'deny'));
  test('allow subir umbral', () => assert.equal(ev('Edit', { file_path: p('vitest.config.ts'), old_string: 'lines: 80', new_string: 'lines: 85' }), null));
  test('allow test nuevo normal', () => assert.equal(ev('Write', { file_path: p('src/otp.test.ts'), content: "it('SC-PROJ-1-3 otp', () => { expect(1).toBe(1); });" }), null));
});

describe('changesets del scaffold de liquibase', () => {
  test('ask dropTable en changelog/changes/', () => assert.equal(ev('Write', { file_path: p('changelog/changes/002-drop.yaml'), content: '- changeSet:\n    changes:\n      - dropTable:\n          tableName: x\n' }), 'ask'));
});

describe('contrato de la API sin change', () => {
  const contract = tmpRepo({ files: { 'contracts/openapi.yaml': 'openapi: 3.1.0\n' } });
  after(() => contract.cleanup());
  const edit = (rel = 'contracts/openapi.yaml', branch = 'develop') => {
    contract.run('switch', '-q', '-C', branch);
    return evaluateFileTool('Write', { file_path: join(contract.dir, rel), content: 'openapi: 3.1.0\ninfo: {}\n' }, { cwd: contract.dir });
  };
  test('ask en una rama sin ticket, y dice qué rama usar', () => {
    for (const branch of ['develop', 'main', 'arreglos']) {
      const r = edit(undefined, branch);
      assert.equal(r.decision, 'ask', branch);
      assert.match(r.reasons.join(), /feature\/<TICKET>-<slug>/);
    }
    assert.equal(edit('apps/api/contracts/v1/openapi.json').decision, 'ask');
  });
  test('allow en la rama de un change', () => {
    for (const branch of ['feature/PROJ-1-x', 'feature/PROJ-1-x--api', 'fix/PROJ-2-y']) assert.equal(edit(undefined, branch).decision, null, branch);
  });
  test('allow lo que no es un contrato', () => {
    for (const rel of ['contracts/README.md', 'contracts/Token.sol', 'src/contracts.yaml']) assert.equal(edit(rel).decision, null, rel);
  });
});
