import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { run, mergePackageJson, render, slugify } from '../../plugins/core/scripts/scaffold.mjs';
import { checkReadme } from '../../plugins/core/scripts/readme-check.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';
import { walk } from '../../plugins/core/scripts/_util.mjs';

const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'harness-scaffold-')); dirs.push(d); return d; };
const VARS = ['--var', 'PROJECT=Acme', '--var', 'REPO=acme-back', '--var', 'DESCRIPTION=API de Acme', '--var', 'TICKET_KEY=PROJ', '--var', 'HUB_REPO=acme-docs'];

describe('harness scaffold', () => {
  for (const type of ['nest', 'expo', 'liquibase', 'astro', 'docs', 'tofu']) {
    test(`${type}: genera archivos sin variables pendientes y con README válido`, async () => {
      const dest = tmp();
      const f = fakeCtx(dest, {});
      assert.equal(await run([type, '--dest', dest, ...VARS], f.ctx), 0, f.stdout + f.stderr);
      for (const p of ['README.md', 'CHANGELOG.md', 'Taskfile.yml', 'package.json', '.github/workflows/ci.yml', '.github/workflows/guard-direct-push.yml', 'lefthook.yml']) {
        assert.ok(existsSync(join(dest, p)), `${type}: falta ${p}`);
      }
      const readme = readFileSync(join(dest, 'README.md'), 'utf8');
      assert.ok(checkReadme(readme).ok, JSON.stringify(checkReadme(readme)));
      const pkg = readFileSync(join(dest, 'package.json'), 'utf8');
      assert.match(pkg, /"packageManager": "pnpm@\d+\.\d+\.\d+"/, 'corepack exige versión exacta');
      assert.doesNotMatch(pkg, /"markdownlint-cli2": "\^0\.1/, 'markdownlint-cli2 < 0.24 arrastra js-yaml/markdown-it vulnerables');
      assert.ok(existsSync(join(dest, '.release-please-manifest.json')), 'el manifiesto inicial va en el bootstrap');
    });
  }

  test('despliegue: capas por tipo, scripts ejecutables, actions fijadas por SHA y slug del proyecto', async () => {
    assert.equal(slugify('Ácme Pagos SpA'), 'acme-pagos-spa');
    const kinds = { nest: 'aws-ec2-ssm', liquibase: 'aws-ec2-ssm', expo: 'aws-s3-cloudfront', astro: 'aws-s3-cloudfront' };
    for (const [type, target] of Object.entries(kinds)) {
      const dest = tmp();
      const f = fakeCtx(dest, {});
      assert.equal(await run([type, '--dest', dest, ...VARS, '--var', 'PROJECT=Acme Pagos'], f.ctx), 0, f.stdout + f.stderr);
      for (const w of ['cd-dev', 'cd-staging', 'cd-prod', 'promote-main', 'sync-develop']) {
        const yml = readFileSync(join(dest, '.github', 'workflows', `${w}.yml`), 'utf8');
        for (const m of yml.matchAll(/uses: ([^\s]+)/g)) assert.match(m[1], /@[0-9a-f]{40}$/, `${type}/${w}: ${m[1]} sin SHA`);
        assert.doesNotMatch(yml, /run:[^\n]*\$\{\{\s*(steps|needs|github\.(head_ref|event))/, `${type}/${w}: expresiones en run (usa env)`);
      }
      const env = readFileSync(join(dest, 'deploy', 'deploy.env'), 'utf8');
      assert.match(env, new RegExp(`^TARGET=${target}\\b`, 'm'));
      assert.match(env, /^PROJECT_SLUG=acme-pagos\b/m);
      for (const sh of ['deploy/scripts/load-env.sh', 'deploy/scripts/smoke.sh', 'deploy/scripts/open-pr.sh', `deploy/targets/${target}/run.sh`]) {
        assert.ok(statSync(join(dest, sh)).mode & 0o100, `${type}: ${sh} no es ejecutable`);
      }
      for (const e of ['dev', 'staging', 'prod']) assert.match(readFileSync(join(dest, 'deploy', 'envs', `${e}.env`), 'utf8'), /^AWS_ROLE=/m);
      assert.match(readFileSync(join(dest, 'Taskfile.yml'), 'utf8'), /deploy: \.\/deploy\/Taskfile\.yml/);
      const loaded = spawnSync('deploy/scripts/load-env.sh', ['staging'], { cwd: dest, encoding: 'utf8' });
      assert.equal(loaded.status, 0, loaded.stderr);
      assert.match(loaded.stdout, /^DEPLOY_ENV=staging$/m);
      assert.match(loaded.stdout, /^AWS_ROLE=$/m);
      assert.doesNotMatch(loaded.stdout, /#/, 'sin comentarios en $GITHUB_ENV');
    }
    const tofu = tmp();
    assert.equal(await run(['tofu', '--dest', tofu, ...VARS], fakeCtx(tofu, {}).ctx), 0);
    assert.ok(!existsSync(join(tofu, 'deploy')), 'el repo de infraestructura no despliega');
    assert.match(readFileSync(join(tofu, 'infra', 'tofu', 'modules', 'ecr', 'main.tf'), 'utf8'), /image_tag_mutability = "IMMUTABLE"/);
    assert.match(readFileSync(join(tofu, 'infra', 'tofu', 'modules', 'github-oidc', 'main.tf'), 'utf8'), /job_workflow_ref:/);
  });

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

  test('plantillas markdown: separadores de tabla con espacios (MD060) y PR template sin MD041', () => {
    const tpl = join(import.meta.dirname, '..', '..', 'plugins', 'core', 'templates');
    for (const abs of walk(tpl).filter((f) => f.endsWith('.md'))) {
      assert.doesNotMatch(readFileSync(abs, 'utf8'), /^\|-/m, abs);
    }
    assert.match(readFileSync(join(tpl, 'common', '.github', 'pull_request_template.md'), 'utf8'), /^<!-- markdownlint-disable-file MD041 -->/);
  });

  test('liquibase: SQL formateado, validador con la clave del proyecto e imagen 5.x funcional', async () => {
    const dest = tmp();
    const f = fakeCtx(dest, {});
    assert.equal(await run(['liquibase', '--dest', dest, ...VARS], f.ctx), 0, f.stdout + f.stderr);
    assert.ok(!walk(join(dest, 'changelog')).some((x) => x.endsWith('.xml')), 'sin XML en changelog/');
    assert.match(readFileSync(join(dest, 'changelog', 'db.changelog-e2e.yaml'), 'utf8'), /path: seeds\/e2e\//);
    const docker = readFileSync(join(dest, 'Dockerfile'), 'utf8');
    assert.match(docker, /lpm add postgresql/);
    assert.match(docker, /LIQUIBASE_SEARCH_PATH=\/liquibase/);
    const task = readFileSync(join(dest, 'Taskfile.yml'), 'utf8');
    assert.doesNotMatch(task, /"'\{\{/, 'sin comillas anidadas');
    assert.doesNotMatch(task, /^\s*-\s*'?podman /m, 'el motor sale de CTR');
    assert.match(readFileSync(join(dest, 'scripts', 'check-changesets.mjs'), 'utf8'), /\^PROJ-\\d\+/);
    const tests = spawnSync(process.execPath, ['--test', 'scripts/'], { cwd: dest, encoding: 'utf8' });
    assert.equal(tests.status, 0, tests.stdout + tests.stderr);
    const check = spawnSync(process.execPath, ['scripts/check-changesets.mjs'], { cwd: dest, encoding: 'utf8' });
    assert.equal(check.status, 0, check.stdout + check.stderr);
  });

  test('nest/expo/astro: el scaffold sin app no rompe verify y el contrato no arrastra faker', async () => {
    const tpl = join(import.meta.dirname, '..', '..', 'plugins', 'core', 'templates');
    for (const t of ['nest', 'expo']) {
      const task = readFileSync(join(tpl, t, 'Taskfile.yml'), 'utf8');
      assert.doesNotMatch(task, /^\s*-\s*'?pnpm (lint|test|build)\b/m, `${t}: scripts de la app con --if-present`);
      assert.match(task, /if \[ -f tsconfig\.json \]/, `${t}: typecheck con guarda`);
    }
    assert.doesNotMatch(readFileSync(join(tpl, 'nest', 'package.json'), 'utf8'), /"@redocly\/cli": "\^1\./, '@redocly/cli 1.x arrastra @faker-js/faker vulnerable');
  });

  test('nest/expo: Jest recibe --ci, test-integrity corre en CI con el CLI fijado y Docker no exige prisma ni git', async () => {
    const dest = tmp();
    assert.equal(await run(['nest', '--dest', dest, ...VARS], fakeCtx(dest, {}).ctx), 0);
    const task = readFileSync(join(dest, 'Taskfile.yml'), 'utf8');
    assert.doesNotMatch(task, / -- --ci/, 'pnpm 10 reenvía el --: Jest tomaría --ci como patrón');
    assert.match(task, /^  ci:[\s\S]*- task: integrity/m);
    const ci = readFileSync(join(dest, '.github', 'workflows', 'ci.yml'), 'utf8');
    const version = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'plugins', 'core', '.claude-plugin', 'plugin.json'), 'utf8')).version;
    assert.ok(ci.includes(`ref: v${version}`), 'CLI harness fijado al tag del plugin');
    assert.match(ci, /fetch-depth: 0/);
    assert.match(readFileSync(join(dest, 'Dockerfile'), 'utf8'), /if \[ -f prisma\/schema\.prisma \]/);
    assert.match(readFileSync(join(dest, 'package.json'), 'utf8'), /"prepare": "lefthook install \|\| /);
    assert.match(readFileSync(join(dest, '.gitignore'), 'utf8'), /^\.claude\/worktrees\/$/m);
  });

  test('pr-title no valida la promoción develop → main', () => {
    const wf = readFileSync(join(import.meta.dirname, '..', '..', 'plugins', 'core', 'templates', 'common', '.github', 'workflows', 'pr-title.yml'), 'utf8');
    assert.match(wf, /github\.head_ref == 'develop' && github\.base_ref == 'main'/);
  });

  test('utilidades', () => {
    assert.equal(render('pnpm@@@PNPM_VERSION@@ @@X@@', { PNPM_VERSION: '10' }), 'pnpm@10 @@X@@');
    assert.deepEqual(mergePackageJson('{"a":1}', '{"a":2,"b":3}').added, ['b']);
  });
});
