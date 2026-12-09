import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, mergePackageJson, render } from '../../plugins/core/scripts/scaffold.mjs';
import { checkReadme } from '../../plugins/core/scripts/readme-check.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'harness-scaffold-')); dirs.push(d); return d; };
const VARS = ['--var', 'PROJECT=PiggyBank', '--var', 'REPO=piggy-bank-back', '--var', 'DESCRIPTION=API de PiggyBank', '--var', 'TICKET_KEY=PBK', '--var', 'HUB_REPO=piggy-bank-docs'];

describe('harness scaffold', () => {
  for (const type of ['nest', 'expo', 'liquibase', 'astro', 'docs']) {
    test(`${type}: genera archivos sin variables pendientes y con README válido`, async () => {
      const dest = tmp();
      const f = fakeCtx(dest, {});
      assert.equal(await run([type, '--dest', dest, ...VARS], f.ctx), 0, f.stdout + f.stderr);
      for (const p of ['README.md', 'CHANGELOG.md', 'Taskfile.yml', 'package.json', '.github/workflows/ci.yml', '.github/workflows/guard-direct-push.yml', 'lefthook.yml']) {
        assert.ok(existsSync(join(dest, p)), `${type}: falta ${p}`);
      }
      const readme = readFileSync(join(dest, 'README.md'), 'utf8');
      assert.ok(checkReadme(readme).ok, JSON.stringify(checkReadme(readme)));
      assert.match(readFileSync(join(dest, 'package.json'), 'utf8'), /"packageManager": "pnpm@10"/);
    });
  }

  test('no sobrescribe y fusiona package.json sin tocar la versión', async () => {
    const dest = tmp();
    writeFileSync(join(dest, 'README.md'), '# mío\n');
    writeFileSync(join(dest, 'package.json'), JSON.stringify({ name: 'x', version: '1.2.3', scripts: { prepare: 'husky' } }));
    const f = fakeCtx(dest, {});
    await run(['nest', '--dest', dest, ...VARS, '--json'], f.ctx);
    const s = JSON.parse(f.stdout);
    assert.ok(s.skipped.includes('README.md'));
    assert.ok(s.merged.includes('package.json'));
    assert.equal(readFileSync(join(dest, 'README.md'), 'utf8'), '# mío\n');
    const pkg = JSON.parse(readFileSync(join(dest, 'package.json'), 'utf8'));
    assert.equal(pkg.version, '1.2.3');
    assert.equal(pkg.scripts.prepare, 'husky');
    assert.ok(pkg.scripts['contract:lint']);
  });

  test('dry-run no escribe y faltan variables → exit 2', async () => {
    const dest = tmp();
    const f = fakeCtx(dest, {});
    assert.equal(await run(['docs', '--dest', dest, ...VARS, '--dry-run'], f.ctx), 0);
    assert.ok(!existsSync(join(dest, 'README.md')));
    assert.equal(await run(['docs', '--dest', dest], fakeCtx(dest, {}).ctx), 2);
  });

  test('utilidades', () => {
    assert.equal(render('pnpm@@@PNPM_VERSION@@ @@X@@', { PNPM_VERSION: '10' }), 'pnpm@10 @@X@@');
    assert.deepEqual(mergePackageJson('{"a":1}', '{"a":2,"b":3}').added, ['b']);
  });
});
