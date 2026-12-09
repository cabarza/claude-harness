import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { classify, destructiveSql, depLines, run } from '../../plugins/core/scripts/triage.mjs';
import { tmpRepo } from '../helpers/tmp-repo.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const one = (path, added = [], removed = [], status = 'M') => classify({ files: [{ status, path }], diff: { [path]: { added, removed } } });
const ids = (r) => r.signals.map((s) => s.id);

describe('classify: bajo', () => {
  test('sin archivos es bajo', () => assert.equal(classify({ files: [], diff: {} }).tier, 'bajo'));
  test('docs, tests y estilos son bajo aunque mencionen jwt o secret', () => {
    const r = classify({
      files: [{ status: 'M', path: 'README.md' }, { status: 'A', path: 'docs/adr/001.md' },
        { status: 'M', path: 'src/auth/jwt.guard.spec.ts' }, { status: 'M', path: 'src/app.module.css' }],
      diff: { 'README.md': { added: ['usa jwt y secret'], removed: [] }, 'src/auth/jwt.guard.spec.ts': { added: ["const secret = 'x'"], removed: [] } },
    });
    assert.equal(r.tier, 'bajo');
    assert.deepEqual(new Set(ids(r)), new Set(['docs', 'tests', 'estilos']));
  });
  test('refactor de código sin señales es bajo', () => assert.equal(one('src/users/users.service.ts', ['return a + b;']).tier, 'bajo'));
  test('author.service.ts no es auth', () => assert.equal(one('src/author/author.service.ts', ['x']).tier, 'bajo'));
});

describe('classify: medio', () => {
  test('OpenAPI sin cambios de security', () => {
    const r = one('api/openapi.yaml', ['  /users/{id}:', '    get:'], []);
    assert.equal(r.tier, 'medio');
    assert.ok(ids(r).includes('contrato-api'));
  });
  test('AsyncAPI y contracts/', () => {
    assert.equal(one('events/asyncapi.yaml', ['x']).tier, 'medio');
    assert.equal(one('contracts/user.schema.json', ['x']).tier, 'medio');
    assert.equal(one('platform-contracts/schemas/a.json', ['x']).tier, 'medio');
  });
  test('Liquibase aditivo', () => {
    const r = one('db/changelog/changes/001-users.yaml', ['- changeSet:', '    changes:', '      - createTable:', '          tableName: users'], [], 'A');
    assert.equal(r.tier, 'medio');
    assert.ok(ids(r).includes('liquibase-aditivo'));
    assert.equal(one('src/db/changelog-002.sql', ['CREATE INDEX idx_a ON a(b);'], [], 'A').tier, 'medio');
  });
  test('dependencia nueva y cambio de major en package.json', () => {
    const r = one('package.json', ['    "zod": "^3.23.0",', '    "react": "^19.0.0"'], ['    "react": "^18.3.1"']);
    assert.equal(r.tier, 'medio');
    assert.ok(r.signals.some((s) => s.id === 'dependencia-nueva' && s.detail.includes('zod')));
    assert.ok(r.signals.some((s) => s.id === 'dependencia-major' && s.detail.includes('react')));
  });
  test('bump menor no es señal; scripts y version tampoco', () => {
    const r = one('package.json', ['    "react": "^18.3.2",', '  "version": "2.0.0",', '    "test": "node --test"'], ['    "react": "^18.3.1",', '  "version": "1.0.0",']);
    assert.equal(r.tier, 'bajo');
  });
  test('pom.xml y build.gradle', () => {
    assert.equal(one('pom.xml', ['<artifactId>foo</artifactId>']).tier, 'medio');
    assert.equal(one('app/build.gradle', ["implementation 'com.x:y:1.0'"]).tier, 'medio');
  });
  test('FROM nuevo en Dockerfile', () => {
    const r = one('apps/api/Dockerfile', ['FROM node:22-alpine@sha256:abc AS build']);
    assert.equal(r.tier, 'medio');
    assert.ok(ids(r).includes('ci-imagen-nueva'));
  });
});

describe('classify: alto', () => {
  test('security: [] añadido en OpenAPI', () => {
    const r = one('openapi.yaml', ['      security: []']);
    assert.equal(r.tier, 'alto');
    assert.ok(ids(r).includes('openapi-security-vacia'));
  });
  test('security eliminado o scopes cambiados', () => {
    assert.equal(one('api/openapi.json', [], ['      "security": [']).tier, 'alto');
    assert.ok(ids(one('openapi.yml', ['        - oauth: [users:write]'], ['        - oauth: [users:read]'])).includes('openapi-scopes'));
  });
  test('x-data-classification personal', () => {
    assert.ok(ids(one('api/openapi.yaml', ['          x-data-classification: personal'])).includes('dato-personal'));
    assert.equal(one('api/openapi.yaml', ['          x-data-classification: public']).tier, 'medio');
  });
  test('paths de auth', () => {
    for (const p of ['src/auth/auth.service.ts', 'src/common/roles.guard.ts', 'src/guards/x.ts', 'src/oauth-client.ts',
      'src/main/java/x/SecurityConfig.java', 'src/strategies/jwt.strategy.ts', 'src/x/logging.interceptor.ts']) {
      assert.equal(one(p, ['x']).tier, 'alto', p);
    }
  });
  test('Liquibase destructivo y sin rollback', () => {
    const r = one('db/changelog/changes/003.yaml', ['- changeSet:', '    changes:', '      - dropColumn:', '          columnName: email'], [], 'A');
    assert.equal(r.tier, 'alto');
    assert.ok(ids(r).includes('liquibase-destructivo'));
    assert.ok(ids(r).includes('liquibase-sin-rollback'));
    const withRb = one('db/changelog/changes/004.xml', ['<dropTable tableName="x"/>', '<rollback><createTable tableName="x"/></rollback>'], [], 'A');
    assert.ok(!ids(withRb).includes('liquibase-sin-rollback'));
    assert.equal(withRb.tier, 'alto');
  });
  test('SQL destructivo en changelog', () => {
    assert.equal(one('db/changelog/005.sql', ['ALTER TABLE users ALTER COLUMN age TYPE bigint;']).tier, 'alto');
    assert.equal(one('db/changelog/006.sql', ['DELETE FROM sessions;']).tier, 'alto');
    assert.equal(one('db/changelog/007.sql', ['UPDATE users', 'SET active = true;']).tier, 'alto');
    assert.equal(one('db/changelog/008.sql', ['UPDATE users SET active = true WHERE id = 1;'], [], 'A').tier, 'medio');
  });
  test('SQL formateado: cabecera y --rollback por changeset', () => {
    const ok = ['--liquibase formatted sql', '', '--changeset eq:PROJ-1-01-create-x', 'CREATE TABLE x (id int);', '--rollback DROP TABLE x;'];
    const r = one('changelog/changes/0001-x.sql', ok, [], 'A');
    assert.ok(!ids(r).includes('liquibase-sin-rollback'));
    assert.ok(!ids(r).includes('liquibase-sql-sin-formato'));
    assert.equal(r.tier, 'medio');
    assert.ok(ids(one('changelog/changes/0002-x.sql', ok.slice(0, 4), [], 'A')).includes('liquibase-sin-rollback'));
    assert.ok(ids(one('changelog/seeds/e2e/0001-x.sql', ok.slice(1), [], 'A')).includes('liquibase-sql-sin-formato'));
    assert.ok(!ids(one('db/changelog/sql/legacy.sql', ['UPDATE x SET a = 1 WHERE id = 1;'], [], 'A')).includes('liquibase-sql-sin-formato'), 'sqlFile de un XML: fuera de la convención');
  });
  test('addColumn NOT NULL sin default', () => {
    assert.ok(ids(one('db/changelog/009.yaml', ['- addColumn:', '    columns:', '      - column:', '          constraints:', '            nullable: false'], [], 'A')).includes('liquibase-not-null'));
  });
  test('modificar un changeSet existente', () => {
    assert.ok(ids(one('db/changelog/001.yaml', ['  tableName: users2'], ['  tableName: users'])).includes('liquibase-modificado'));
  });
  test('CHANGELOG.md no es Liquibase', () => assert.equal(one('CHANGELOG.md', ['## 1.0.0']).tier, 'bajo'));
  test('palabras clave de crypto, CORS y CSP', () => {
    assert.ok(ids(one('src/main.ts', ['app.enableCors({ origin: "*" });'])).includes('seguridad-cors'));
    assert.ok(ids(one('src/x.ts', ["import bcrypt from 'bcrypt';"])).includes('seguridad-bcrypt'));
    assert.ok(ids(one('src/x.ts', ["res.set('Content-Security-Policy', x)"])).includes('seguridad-csp'));
    assert.ok(ids(one('src/x.ts', ['const s = process.env.JWT_SECRET;'])).includes('seguridad-secret'));
  });
  test('permisos móviles y deep links', () => {
    assert.ok(ids(one('apps/mobile/app.json', ['    "android": { "permissions": ["CAMERA"] }'])).includes('movil-permisos'));
    assert.ok(ids(one('apps/mobile/app.config.ts', ["  scheme: 'myapp',"])).includes('movil-deep-links'));
    assert.equal(one('android/app/src/main/AndroidManifest.xml', ['<uses-permission/>']).tier, 'alto');
    assert.equal(one('ios/App/Info.plist', ['<key>x</key>']).tier, 'alto');
    assert.equal(one('apps/mobile/app.json', ['  "name": "x"']).tier, 'bajo');
  });
  test('pipelines, IaC y deploy', () => {
    const r = one('.github/workflows/ci.yml', ['      - uses: actions/checkout@v4']);
    assert.equal(r.tier, 'alto');
    assert.ok(ids(r).includes('ci-action-nueva'));
    assert.equal(one('infra/main.tf', ['x']).tier, 'alto');
    assert.equal(one('modules/net.tofu', ['x']).tier, 'alto');
    assert.equal(one('deploy/compose.prod.yml', ['x']).tier, 'alto');
    assert.equal(one('Taskfile.yml', ['  ci:lint:']).tier, 'alto');
    assert.equal(one('Taskfile.yml', ['  dev:']).tier, 'bajo');
  });
  test('tercero que recibe datos', () => {
    const r = one('package.json', ['    "posthog-react-native": "^3.0.0"']);
    assert.equal(r.tier, 'alto');
    assert.ok(ids(r).includes('tercero-datos'));
    assert.equal(one('package.json', ['    "@sentry/react-native": "^6.0.0"']).tier, 'alto');
    assert.ok(ids(one('src/a.ts', ["import { getAnalytics } from 'firebase/analytics';"])).includes('tercero-datos'));
    assert.ok(ids(one('src/notify.ts', ['await fetch(cfg.webhookUrl, { method: "POST" });'])).includes('webhook'));
  });
  test('tier final = máximo, señales ordenadas por tier', () => {
    const r = classify({
      files: [{ status: 'M', path: 'README.md' }, { status: 'M', path: 'openapi.yaml' }, { status: 'M', path: 'src/auth/a.ts' }],
      diff: { 'openapi.yaml': { added: ['x'], removed: [] } },
    });
    assert.equal(r.tier, 'alto');
    assert.deepEqual(r.signals.map((s) => s.tier), ['alto', 'medio', 'bajo']);
  });
});

describe('helpers', () => {
  test('destructiveSql', () => {
    assert.deepEqual(destructiveSql('DROP TABLE x;'), ['DROP']);
    assert.deepEqual(destructiveSql('DELETE FROM x WHERE id = 1;'), []);
    assert.deepEqual(destructiveSql('-- DROP TABLE x\nCREATE TABLE y (id int);'), []);
  });
  test('depLines', () => {
    assert.deepEqual(depLines(['  "a": "^1.0.0",', '  "b": "workspace:*"', '  "build": "tsc"']), { a: '^1.0.0', b: 'workspace:*' });
  });
});

describe('run', () => {
  const setup = () => {
    const repo = tmpRepo({ branch: 'develop', files: { 'README.md': '# x\n', 'src/a.ts': 'export const a = 1;\n' } });
    repo.run('checkout', '-q', '-b', 'feature/PROJ-1-x');
    return repo;
  };

  test('--help y opción desconocida', async () => {
    const c = fakeCtx(process.cwd());
    assert.equal(await run(['--help'], c.ctx), 0);
    assert.match(c.stdout, /Uso: harness triage/);
    const c2 = fakeCtx(process.cwd());
    assert.equal(await run(['--nope'], c2.ctx), 2);
    assert.equal(await run(['--fail-on', 'bajo'], fakeCtx(process.cwd()).ctx), 2);
  });

  test('diff real contra la base, incluye archivos sin trackear', async (t) => {
    const repo = setup();
    t.after(() => repo.cleanup());
    repo.write('docs/guia.md', 'hola\n');
    repo.commit('docs: guia');
    let c = fakeCtx(repo.dir);
    assert.equal(await run(['--base', 'develop', '--label'], c.ctx), 0);
    assert.equal(c.stdout, 'tier:bajo\n');

    repo.write('src/auth/session.ts', 'export {}\n'); // sin trackear
    repo.write('api/openapi.yaml', 'paths:\n  /a:\n    get:\n      security: []\n');
    repo.commit('feat: api');
    c = fakeCtx(repo.dir);
    assert.equal(await run(['--base', 'develop', '--json'], c.ctx), 0);
    const json = JSON.parse(c.stdout);
    assert.equal(json.tier, 'alto');
    assert.equal(json.base, 'develop');
    assert.ok(json.signals.some((s) => s.id === 'openapi-security-vacia'));
    assert.ok(json.signals.some((s) => s.id === 'auth' && s.path === 'src/auth/session.ts'));

    c = fakeCtx(repo.dir);
    assert.equal(await run(['--base', 'develop', '--fail-on', 'alto'], c.ctx), 1);
    assert.match(c.stdout, /Tier: alto/);
    assert.match(c.stdout, /\[alto\] auth/);
  });

  test('--fail-on medio no falla con tier bajo', async (t) => {
    const repo = setup();
    t.after(() => repo.cleanup());
    repo.write('src/a.ts', 'export const a = 2;\n');
    const c = fakeCtx(repo.dir);
    assert.equal(await run(['--base', 'develop', '--fail-on', 'medio'], c.ctx), 0);
    assert.match(c.stdout, /Tier: bajo/);
  });
});

describe('triage: menciones que no son uso (falsos positivos)', () => {
  test('comentarios y nombres parecidos no suben a alto', () => {
    for (const line of ['// TODO: revisar el secret del cliente', 'const secretary = getSecretary();', 'const corsica = 1;', 'log.info("webhook recibido")']) {
      const r = classify({ files: [{ status: 'M', path: 'src/x.ts' }], diff: { 'src/x.ts': { added: [line], removed: [] } } });
      assert.equal(r.tier, 'bajo', line);
    }
  });
});
