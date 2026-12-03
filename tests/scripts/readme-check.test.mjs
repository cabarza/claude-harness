import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkReadme, run } from '../../plugins/core/scripts/readme-check.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const FULL_ES = `# Servicio de usuarios

## Propósito
x
## Arquitectura y stack
## Requisitos
## Inicio rápido
\`\`\`sh
task setup
# esto es un comentario, no un H1
\`\`\`
## Comandos del Taskfile
## Variables de entorno
## Pruebas
## Despliegue
## Versionado
## Contribución
## Licencia y ownership
`;

const FULL_EN = `# Users API
## Purpose
## Architecture
## Prerequisites
## Getting Started
## Commands
## Environment Variables
## Testing
## Deployment
## Releases
## Contributing
## License
`;

describe('checkReadme', () => {
  test('README completo en español (con tildes y extras) es válido', () => {
    const r = checkReadme(FULL_ES);
    assert.deepEqual(r, { ok: true, missing: [], errors: [], warnings: [] });
  });
  test('alias en inglés y mayúsculas', () => assert.equal(checkReadme(FULL_EN).ok, true));
  test('sin tildes también vale', () => {
    assert.equal(checkReadme(FULL_ES.replace('Propósito', 'PROPOSITO').replace('Inicio rápido', 'inicio rapido')).ok, true);
  });
  test('reporta secciones faltantes con el nombre canónico', () => {
    const r = checkReadme(FULL_ES.replace('## Despliegue\n', '').replace('## Licencia y ownership\n', ''));
    assert.equal(r.ok, false);
    assert.deepEqual(r.missing, ['Despliegue', 'Licencia']);
  });
  test('H3 no cuenta como sección', () => {
    assert.deepEqual(checkReadme(FULL_ES.replace('## Pruebas', '### Pruebas')).missing, ['Pruebas']);
  });
  test('H1 ausente o duplicado', () => {
    assert.match(checkReadme(FULL_ES.replace('# Servicio de usuarios', '')).errors[0], /Falta el título/);
    const r = checkReadme(`${FULL_ES}\n# Otro título\n`);
    assert.equal(r.ok, false);
    assert.match(r.errors[0], /único H1/);
  });
  test('advierte posibles secretos sin fallar', () => {
    const r = checkReadme(`${FULL_ES}\nAWS: AKIAABCDEFGHIJKLMNOP\npassword=hunter2\n-----BEGIN RSA PRIVATE KEY-----\n`);
    assert.equal(r.ok, true);
    assert.equal(r.warnings.length, 3);
  });
  test('nombres de variables no son secretos', () => {
    assert.deepEqual(checkReadme(`${FULL_ES}\n- \`DB_PASSWORD\`: contraseña de la base\n`).warnings, []);
  });
});

describe('run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'readme-check-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  test('--help', async () => {
    const c = fakeCtx(dir);
    assert.equal(await run(['--help'], c.ctx), 0);
    assert.match(c.stdout, /Propósito \| Purpose/);
  });
  test('README.md por defecto en cwd', async () => {
    writeFileSync(join(dir, 'README.md'), FULL_ES);
    const c = fakeCtx(dir);
    assert.equal(await run([], c.ctx), 0);
    assert.match(c.stdout, /^OK/);
  });
  test('--file y --json con faltantes', async () => {
    writeFileSync(join(dir, 'OTRO.md'), '# X\n## Purpose\n');
    const c = fakeCtx(dir);
    assert.equal(await run(['--file', 'OTRO.md', '--json'], c.ctx), 1);
    const json = JSON.parse(c.stdout);
    assert.equal(json.ok, false);
    assert.equal(json.missing.length, 10);
  });
  test('archivo inexistente', async () => {
    assert.equal(await run(['--file', 'NOPE.md'], fakeCtx(dir).ctx), 1);
  });
  test('opción desconocida', async () => assert.equal(await run(['-x'], fakeCtx(dir).ctx), 2));
});
