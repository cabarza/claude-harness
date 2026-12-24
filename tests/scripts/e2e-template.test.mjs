import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../plugins/core/scripts/scaffold.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const tpl = join(import.meta.dirname, '..', '..', 'plugins', 'core', 'templates', 'expo');
const read = (p) => readFileSync(join(tpl, p), 'utf8');
const hasCompose = spawnSync('docker', ['compose', 'version']).status === 0;

test('el compose no publica puertos, define los ocho servicios y usa las cuatro variables', () => {
  const compose = read('compose.e2e.yaml');
  assert.doesNotMatch(compose, /^\s*ports:/m);
  const services = [...compose.matchAll(/^  ([a-z0-9]+):$/gm)].map((m) => m[1]);
  assert.deepEqual(services, ['db', 'migrate', 'minio', 'createbuckets', 'mailpit', 'api', 'web', 'e2e']);
  for (const v of ['E2E_API_DIR', 'E2E_SCHEMA_DIR', 'E2E_APP_DIR', 'E2E_REPORTS_DIR']) assert.match(compose, new RegExp(`\\$\\{${v}:\\?`), v);
  assert.match(compose, /--contexts=e2e/);
  assert.match(compose, /network_mode: "service:web"/);
});

test('la imagen de Playwright y @playwright/test llevan la misma versión exacta', () => {
  const version = JSON.parse(read('e2e/package.json')).devDependencies['@playwright/test'];
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.match(read('e2e/Dockerfile'), new RegExp(`mcr\\.microsoft\\.com/playwright:v${version.replaceAll('.', '\\.')}-noble`));
});

test('el scaffold expo genera el ambiente y deja los E2E de bundle aparte', async () => {
  const dest = mkdtempSync(join(tmpdir(), 'harness-e2e-tpl-'));
  const vars = ['PROJECT=Acme', 'REPO=acme-front', 'DESCRIPTION=App', 'TICKET_KEY=PROJ', 'HUB_REPO=acme-docs'].flatMap((v) => ['--var', v]);
  const f = fakeCtx(dest, {});
  assert.equal(await run(['expo', '--dest', dest, ...vars], f.ctx), 0, f.stdout + f.stderr);
  for (const p of ['compose.e2e.yaml', 'e2e/Dockerfile', 'e2e/web.Dockerfile', 'e2e/nginx.conf', 'e2e/playwright.config.ts', 'e2e/support/mailpit.ts', 'e2e/package.json']) {
    assert.ok(readFileSync(join(dest, p), 'utf8').length, p);
  }
  assert.match(readFileSync(join(dest, 'playwright.config.ts'), 'utf8'), /testDir: 'e2e-release'/);
  if (hasCompose) {
    const env = { ...process.env, E2E_API_DIR: dest, E2E_SCHEMA_DIR: dest, E2E_APP_DIR: dest, E2E_REPORTS_DIR: dest };
    const r = spawnSync('docker', ['compose', '-f', join(dest, 'compose.e2e.yaml'), 'config', '-q'], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  }
  rmSync(dest, { recursive: true, force: true });
});

test('release:verify del scaffold expo tiene un smoke del bundle, su servidor y los navegadores', () => {
  assert.match(read('e2e-release/smoke.spec.ts'), /page\.goto\('\/'\)/);
  assert.match(JSON.parse(read('package.json')).devDependencies.serve ?? '', /^\^14\./);
  const task = /\n  release:verify:\n([\s\S]*?)\n  [a-z]/.exec(read('Taskfile.yml'))[1];
  assert.match(task, /playwright install --with-deps chromium webkit[\s\S]*pnpm e2e:web/);
});
