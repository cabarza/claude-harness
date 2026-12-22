// Las plantillas de workflows se renderizan con scaffold y se validan con actionlint (expresiones, funciones,
// contextos y sintaxis). Un `split()` inexistente en Actions pasó la validación YAML y rompió 5 repos (§32).
// Sin actionlint en el PATH la prueba se omite; en CI HARNESS_REQUIRE_ACTIONLINT=1 la vuelve obligatoria.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { run as scaffold } from '../../plugins/core/scripts/scaffold.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const bin = process.env.ACTIONLINT || 'actionlint';
const has = spawnSync(bin, ['-version'], { encoding: 'utf8' }).status === 0;
const required = process.env.HARNESS_REQUIRE_ACTIONLINT === '1';
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const VARS = ['--var', 'PROJECT=Acme', '--var', 'REPO=acme-x', '--var', 'DESCRIPTION=x', '--var', 'TICKET_KEY=PROJ', '--var', 'HUB_REPO=acme-docs'];

describe('plantillas de workflows con actionlint', () => {
  test('actionlint disponible en CI', { skip: !required }, () => assert.ok(has, 'HARNESS_REQUIRE_ACTIONLINT=1 pero no hay actionlint en el PATH'));
  for (const type of ['nest', 'expo', 'liquibase', 'astro', 'docs', 'tofu']) {
    test(`${type}: sin hallazgos`, { skip: !has && 'sin actionlint' }, async () => {
      const dest = mkdtempSync(join(tmpdir(), 'harness-lint-')); dirs.push(dest);
      const f = fakeCtx(dest, {});
      assert.equal(await scaffold([type, '--dest', dest, ...VARS], f.ctx), 0, f.stderr);
      const wf = join(dest, '.github', 'workflows');
      if (!existsSync(wf)) return;
      const files = readdirSync(wf).filter((n) => /\.ya?ml$/.test(n)).map((n) => join('.github', 'workflows', n));
      // shellcheck y pyflakes varían según el runner; aquí solo importa la sintaxis y las expresiones.
      const r = spawnSync(bin, ['-shellcheck=', '-pyflakes=', ...files], { cwd: dest, encoding: 'utf8' });
      assert.equal(r.status, 0, `${type}:\n${r.stdout}${r.stderr}`);
    });
  }
});
