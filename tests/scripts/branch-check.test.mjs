import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { checkBranch, run } from '../../plugins/core/scripts/branch-check.mjs';
import { tmpRepo } from '../helpers/tmp-repo.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

describe('checkBranch: nombres', () => {
  const valid = [
    ['feature/PROJ-123-login-otp', 'padre'],
    ['feature/GH-45-fix-header', 'padre'],
    ['feature/AB2-9-x', 'padre'],
    ['feature/PROJ-123-login-otp--back', 'hijo'],
    ['feature/PROJ-123-login-otp--mobile-ui', 'hijo'],
    ['fix/PROJ-9-null-pointer', 'fix'],
    ['release-please--branches--main', 'release'],
    ['release-please--branches--main--components--api', 'release'],
    ['develop', 'develop'],
    ['main', 'main'],
  ];
  for (const [branch, kind] of valid) {
    test(`válida: ${branch}`, () => {
      const r = checkBranch({ branch });
      assert.equal(r.ok, true, r.errors.join());
      assert.equal(r.kind, kind);
    });
  }
  const invalid = [
    'feature/login-otp', 'feature/proj-123-login', 'feature/PROJ-123-Login', 'feature/PROJ-123-login_otp',
    'feature/PROJ-123-login/back', 'feature/PROJ-123-login---back', 'feature/PROJ-123-', 'fix/PROJ-1-a--b',
    'feat/PROJ-1-a', 'hotfix/PROJ-1-a', 'PROJ-1-a', 'feature/P-1-a', 'HEAD', '',
  ];
  for (const branch of invalid) {
    test(`inválida: "${branch}"`, () => {
      const r = checkBranch({ branch });
      assert.equal(r.ok, false);
      assert.ok(r.errors.length > 0);
    });
  }
  test('main/develop sin base: ok con advertencia', () => {
    assert.equal(checkBranch({ branch: 'main' }).warnings.length, 1);
    assert.equal(checkBranch({ branch: 'develop' }).warnings.length, 1);
  });
});

describe('checkBranch: bases', () => {
  const cases = [
    ['feature/PROJ-1-a', 'develop', true],
    ['feature/PROJ-1-a', 'main', false],
    ['feature/PROJ-1-a--back', 'feature/PROJ-1-a', true],
    ['feature/PROJ-1-a--back', 'develop', false],
    ['feature/PROJ-1-a--back', 'feature/PROJ-2-a', false],
    ['fix/PROJ-1-a', 'main', true],
    ['fix/PROJ-1-a', 'develop', false],
    ['develop', 'main', true],
    ['develop', 'feature/PROJ-1-a', false],
    ['release-please--branches--main', 'main', true],
    ['release-please--branches--main', 'develop', false],
    ['main', 'develop', false],
    ['feature/PROJ-1-a', 'origin/develop', true],
    ['feature/PROJ-1-a', 'refs/heads/develop', true],
  ];
  for (const [branch, base, ok] of cases) {
    test(`${branch} → ${base}: ${ok ? 'ok' : 'error'}`, () => {
      const r = checkBranch({ branch, base });
      assert.equal(r.ok, ok, r.errors.join());
      if (!ok) assert.ok(r.errors.length);
    });
  }
  test('mensaje indica la base esperada', () => {
    assert.match(checkBranch({ branch: 'feature/PROJ-1-a--back', base: 'develop' }).errors[0], /feature\/PROJ-1-a/);
  });
});

describe('run', () => {
  test('--help y uso incorrecto', async () => {
    const c = fakeCtx(process.cwd());
    assert.equal(await run(['--help'], c.ctx), 0);
    assert.match(c.stdout, /Uso: harness branch-check/);
    assert.equal(await run(['--foo'], fakeCtx(process.cwd()).ctx), 2);
  });

  test('usa la rama actual y GITHUB_BASE_REF', async (t) => {
    const repo = tmpRepo({ branch: 'develop' });
    t.after(() => repo.cleanup());
    repo.run('checkout', '-q', '-b', 'feature/PROJ-7-perfil');
    let c = fakeCtx(repo.dir);
    assert.equal(await run([], c.ctx), 0);
    assert.match(c.stdout, /^OK: feature\/PROJ-7-perfil \[padre\]/);

    c = fakeCtx(repo.dir, { GITHUB_BASE_REF: 'main' });
    assert.equal(await run([], c.ctx), 1);
    assert.match(c.stdout, /Base incorrecta/);

    c = fakeCtx(repo.dir, { GITHUB_BASE_REF: 'main' });
    assert.equal(await run(['--base', 'develop', '--json'], c.ctx), 0);
    assert.equal(JSON.parse(c.stdout).expectedBase, 'develop');
  });

  test('--branch explícito inválido', async () => {
    const c = fakeCtx(process.cwd());
    assert.equal(await run(['--branch', 'mi-rama'], c.ctx), 1);
    assert.match(c.stdout, /Nombre de rama inválido/);
  });
});
