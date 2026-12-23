import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { run, plan, originSlug } from '../../plugins/core/scripts/sync.mjs';
import { render } from '../../plugins/core/scripts/scaffold.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const root = mkdtempSync(join(tmpdir(), 'harness-sync-'));
after(() => rmSync(root, { recursive: true, force: true }));
const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const tpl = (p) => readFileSync(new URL(`../../plugins/core/templates/${p}`, import.meta.url), 'utf8');
const CI_OLD = 'jobs:\n  verify:\n    steps:\n      - uses: actions/checkout@abc\n        with:\n          repository: acme/claude-harness\n          ref: v0.2.10\n          path: .harness-cli\n';
let n = 0;

/** Repo con origin local (bare) y develop publicado con los workflows indicados. */
function repo(files) {
  const dir = join(root, `r${n++}`); const origin = `${dir}-origin.git`;
  mkdirSync(dir, { recursive: true });
  sh(root, 'init', '-q', '--bare', '-b', 'develop', origin);
  sh(dir, 'init', '-q', '-b', 'develop'); sh(dir, 'config', 'user.email', 't@example.invalid'); sh(dir, 'config', 'user.name', 'T'); sh(dir, 'config', 'commit.gpgsign', 'false');
  for (const [p, c] of Object.entries(files)) { mkdirSync(join(dir, p, '..'), { recursive: true }); writeFileSync(join(dir, p), c); }
  sh(dir, 'add', '-A'); sh(dir, 'commit', '-q', '-m', 'chore: init');
  sh(dir, 'remote', 'add', 'origin', origin); sh(dir, 'push', '-q', '-u', 'origin', 'develop');
  return { dir, origin };
}
function fakeGh(logFile, { tag = true } = {}) {
  const f = join(root, `gh${n++}`);
  writeFileSync(f, `#!/bin/sh\necho "$@" >> ${logFile}\ncase "$1 $2" in\n  "api repos/acme/claude-harness/git/ref/tags/v9.9.9") ${tag ? 'exit 0' : 'exit 1'};;\n  "pr create") echo "https://example.invalid/pr/1"; exit 0;;\nesac\nexit 0\n`);
  chmodSync(f, 0o755);
  return f;
}

describe('harness sync', () => {
  test('plan: sube el pin de un ci.yml y re-renderiza merge-bot.yml', () => {
    const r = repo({ '.github/workflows/ci.yml': CI_OLD, '.github/workflows/merge-bot.yml': render(tpl('common/.github/workflows/merge-bot.yml'), { HARNESS_VERSION: '0.2.1' }), 'README.md': 'x' });
    const ch = plan({ cwd: r.dir, ref: 'origin/develop', version: '9.9.9' });
    assert.deepEqual(ch.map((c) => c.path).sort(), ['.github/workflows/ci.yml', '.github/workflows/merge-bot.yml']);
    assert.match(ch.find((c) => c.path.endsWith('ci.yml')).after, /ref: v9\.9\.9/);
    assert.equal(ch.find((c) => c.path.endsWith('merge-bot.yml')).after, render(tpl('common/.github/workflows/merge-bot.yml'), { HARNESS_VERSION: '9.9.9' }));
  });
  test('plan: re-renderiza los workflows de infra', () => {
    const r = repo({ '.github/workflows/infra-apply.yml': 'name: infra-apply\n', '.github/workflows/infra-plan.yml': 'name: infra-plan\n' });
    const ch = plan({ cwd: r.dir, ref: 'origin/develop', version: '9.9.9' });
    assert.deepEqual(ch.map((c) => c.path).sort(), ['.github/workflows/infra-apply.yml', '.github/workflows/infra-plan.yml']);
    for (const c of ch) assert.equal(c.after, render(tpl(`tofu/${c.path}`), { HARNESS_VERSION: '9.9.9' }));
  });
  test('no agrega merge-bot.yml a un repo que no lo tiene; repo al día → sin cambios', () => {
    const r = repo({ '.github/workflows/ci.yml': CI_OLD.replace('v0.2.10', 'v9.9.9') });
    assert.deepEqual(plan({ cwd: r.dir, ref: 'origin/develop', version: '9.9.9' }), []);
  });
  test('sin modo: informa; --check sale 1 si hay desalineados', async () => {
    const a = repo({ '.github/workflows/ci.yml': CI_OLD }); const b = repo({ '.github/workflows/ci.yml': CI_OLD.replace('v0.2.10', 'v9.9.9') });
    let f = fakeCtx(root, {});
    assert.equal(await run([a.dir, b.dir, '--version', '9.9.9'], f.ctx), 0, f.stderr);
    assert.match(f.stdout, /desalineado \(\.github\/workflows\/ci\.yml\)/); assert.match(f.stdout, /al día/);
    f = fakeCtx(root, {});
    assert.equal(await run([a.dir, b.dir, '--version', '9.9.9', '--check'], f.ctx), 1);
    f = fakeCtx(root, {});
    assert.equal(await run([b.dir, '--version', '9.9.9', '--check'], f.ctx), 0);
  });
  test('--apply: sin tag aborta y no toca nada', async () => {
    const a = repo({ '.github/workflows/ci.yml': CI_OLD }); const log = join(root, 'gh1.log');
    const f = fakeCtx(root, { HARNESS_GH_BIN: fakeGh(log, { tag: false }) });
    assert.equal(await run([a.dir, '--version', '9.9.9', '--apply', '--owner', 'acme'], f.ctx), 1);
    assert.match(f.stdout, /el tag v9\.9\.9 no existe/);
    assert.equal(sh(a.dir, 'branch', '--list', 'chore/*').trim(), '');
    assert.equal(sh(a.origin, 'branch', '--list', 'chore/*').trim(), '');
  });
  test('--apply: rama, commit, push y PR; el árbol del usuario queda intacto y el worktree se quita', async () => {
    const a = repo({ '.github/workflows/ci.yml': CI_OLD }); const log = join(root, 'gh2.log');
    const f = fakeCtx(root, { HARNESS_GH_BIN: fakeGh(log) });
    assert.equal(await run([a.dir, '--version', '9.9.9', '--apply', '--owner', 'acme'], f.ctx), 0, f.stdout + f.stderr);
    assert.match(f.stdout, /PR https:\/\/example\.invalid\/pr\/1/);
    assert.match(sh(a.origin, 'show', 'chore/harness-9.9.9:.github/workflows/ci.yml'), /ref: v9\.9\.9/);
    assert.match(sh(a.origin, 'log', '-1', '--format=%s', 'chore/harness-9.9.9'), /^chore\(ci\): fija el CLI del harness a v9\.9\.9/);
    assert.match(readFileSync(log, 'utf8'), /pr create .*-B develop -H chore\/harness-9\.9\.9/);
    assert.match(readFileSync(join(a.dir, '.github/workflows/ci.yml'), 'utf8'), /ref: v0\.2\.10/, 'el checkout del usuario no se toca');
    assert.equal(sh(a.dir, 'branch', '--show-current').trim(), 'develop');
    assert.doesNotMatch(sh(a.dir, 'worktree', 'list'), /harness-wt/);
  });
  test('originSlug entiende https y ssh', () => {
    const r = repo({ 'a': 'x' });
    sh(r.dir, 'remote', 'set-url', 'origin', 'git@github.com:acme/piggy-back.git'); assert.deepEqual(originSlug(r.dir), { owner: 'acme', name: 'piggy-back' });
    sh(r.dir, 'remote', 'set-url', 'origin', 'https://github.com/acme/piggy-back'); assert.deepEqual(originSlug(r.dir), { owner: 'acme', name: 'piggy-back' });
  });
  test('uso: sin repos ni perfil → 2; --check con --apply → 2', async () => {
    let f = fakeCtx(root, {}); assert.equal(await run([], f.ctx), 2);
    f = fakeCtx(root, {}); assert.equal(await run(['x', '--check', '--apply'], f.ctx), 2);
  });
});
