// La web lee la URL de la API al abrirse: así producción publica el mismo bundle que se probó en staging.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const tpl = join(import.meta.dirname, '..', '..', 'plugins', 'core', 'templates', 'expo');
const read = (p) => readFileSync(join(tpl, p), 'utf8');
const { apiUrl } = await import(join(tpl, 'src', 'config', 'runtime-config.ts'));
const root = mkdtempSync(join(tmpdir(), 'harness-rc-'));
after(() => rmSync(root, { recursive: true, force: true }));

test('en web usa config.js y en móvil la variable', () => {
  assert.equal(apiUrl({ __APP_CONFIG__: { apiUrl: 'https://a' } }, 'https://b'), 'https://a');
  assert.equal(apiUrl({ __APP_CONFIG__: { apiUrl: '' } }, 'https://b'), 'https://b');
  assert.equal(apiUrl({}, 'https://b'), 'https://b');
  assert.throws(() => apiUrl({}, ''), /Falta la URL/);
});

test('el bundle debe cargar config.js antes que la app, en todas sus páginas', () => {
  const check = (pages) => {
    const dist = mkdtempSync(join(root, 'd-'));
    for (const [p, html] of Object.entries(pages)) { mkdirSync(join(dist, p, '..'), { recursive: true }); writeFileSync(join(dist, p), html); }
    return spawnSync(process.execPath, [join(tpl, 'scripts', 'check-config-js.mjs'), dist], { encoding: 'utf8' });
  };
  const cfg = '<script src="/config.js"></script>'; const app = '<script src="/_expo/static/js/web/entry-1.js" defer></script>';
  assert.equal(check({ 'index.html': `<head>${cfg}</head><body>${app}</body>` }).status, 0);
  for (const bad of [{ 'index.html': app }, { 'index.html': app + cfg }, { 'index.html': `<!-- ${cfg} -->${app}` }, { 'index.html': `<script src="/config.js" defer></script>${app}` }, { 'index.html': cfg + app, 'login/index.html': app }, {}]) {
    const r = check(bad);
    assert.equal(r.status, 1, JSON.stringify(bad));
    assert.match(r.stderr, /config\.js/);
  }
});

test('release:build lo comprueba, y el smoke y los E2E pasan por config.js', () => {
  const task = /\n  release:build:\n([\s\S]*?)\n  [a-z]/.exec(read('Taskfile.yml'))[1];
  assert.match(task, /check-config-js\.mjs dist[\s\S]*tar -czf/);
  assert.match(read('e2e-release/smoke.spec.ts'), /route\('\*\*\/config\.js'/);
  const [build, serve] = read('e2e/web.Dockerfile').split(/^FROM .*nginx.*$/m);
  assert.doesNotMatch(build, /EXPO_PUBLIC_API_URL/);
  assert.match(serve, /__APP_CONFIG__[^\n]*config\.js/);
});
