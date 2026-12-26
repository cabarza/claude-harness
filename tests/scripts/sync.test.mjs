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
function fakeGh(logFile, { tag = true, tagged = '9.9.9' } = {}) {
  const f = join(root, `gh${n++}`);
  writeFileSync(f, `#!/bin/sh\necho "$@" >> ${logFile}\ncase "$1 $2" in\n  "api repos/acme/claude-harness/git/ref/tags/v9.9.9") ${tag ? 'exit 0' : 'exit 1'};;\n  "api repos/acme/claude-harness/contents/package.json?ref=v9.9.9") ${tagged ? `echo '{"version":"${tagged}"}'; exit 0` : 'exit 1'};;\n  "pr create") echo "https://example.invalid/pr/1"; exit 0;;\nesac\nexit 0\n`);
  chmodSync(f, 0o755);
  return f;
}

describe('harness sync', () => {
  test('plan: sube el pin de un ci.yml y re-renderiza merge-bot.yml', () => {
    const r = repo({ '.github/workflows/ci.yml': CI_OLD, '.github/workflows/merge-bot.yml': render(tpl('common/.github/workflows/merge-bot.yml'), { HARNESS_VERSION: '0.2.1' }), 'README.md': 'x' });
    const ch = plan({ cwd: r.dir, ref: 'origin/develop', version: '9.9.9' });
    assert.deepEqual(ch.map((c) => c.path).sort(), ['.github/workflows/ci.yml', '.github/workflows/merge-bot.yml', '.github/workflows/pr-signal.yml']);
    assert.match(ch.find((c) => c.path.endsWith('ci.yml')).after, /ref: v9\.9\.9/);
    assert.equal(ch.find((c) => c.path.endsWith('merge-bot.yml')).after, render(tpl('common/.github/workflows/merge-bot.yml'), { HARNESS_VERSION: '9.9.9' }));
  });
  test('plan: re-renderiza los workflows de infra', () => {
    const r = repo({ '.github/workflows/infra-apply.yml': 'name: infra-apply\n', '.github/workflows/infra-plan.yml': 'name: infra-plan\n' });
    const ch = plan({ cwd: r.dir, ref: 'origin/develop', version: '9.9.9' });
    assert.deepEqual(ch.map((c) => c.path).sort(), ['.github/workflows/infra-apply.yml', '.github/workflows/infra-plan.yml']);
    for (const c of ch) assert.equal(c.after, render(tpl(`tofu/${c.path}`), { HARNESS_VERSION: '9.9.9' }));
  });
  test('plan: re-renderiza los workflows del coordinador de releases', () => {
    const r = repo({ '.github/workflows/release-candidate.yml': 'name: x\n', '.github/workflows/release-deploy.yml': 'name: x\n' });
    const ch = plan({ cwd: r.dir, ref: 'origin/develop', version: '9.9.9' });
    assert.equal(ch.length, 2);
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
  test('--apply: aborta si el tag apunta a otra versión o no se puede comprobar', async () => {
    for (const [tagged, re] of [['9.9.8', /el tag v9\.9\.9 contiene la versión 9\.9\.8/], [null, /no pude leer la versión del tag v9\.9\.9/]]) {
      const r = repo({ '.github/workflows/ci.yml': CI_OLD }); const log = join(root, `log${n++}`);
      const f = fakeCtx(root, { HARNESS_GH_BIN: fakeGh(log, { tagged }) });
      assert.equal(await run([r.dir, '--version', '9.9.9', '--apply', '--owner', 'acme'], f.ctx), 1);
      assert.match(f.stdout, re);
      assert.doesNotMatch(readFileSync(log, 'utf8'), /pr create/);
      assert.equal(sh(r.dir, 'ls-remote', '--heads', 'origin', 'chore/harness-9.9.9'), '');
    }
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
  describe('recorte de minutos en repos existentes', () => {
    const CI = (on) => `name: ci\non:\n${on}permissions:\n  contents: read\njobs: {}\n`;
    const OLD_ON = '  push:\n    branches-ignore: [main]\n  pull_request:\n    # labels\n    types: [opened, labeled]\n';
    const NEW_ON = '  pull_request:\n    branches: [develop, main]\n    # labels\n    types: [opened, labeled]\n';
    const TRACKER = 'on:\n  pull_request:\n    types: [closed]\njobs:\n  comment:\n    if: github.event.pull_request.merged == true\n    env:\n      KEY: ZZZ\n';
    const changesOf = (files, warnings = []) => Object.fromEntries(plan({ cwd: repo(files).dir, ref: 'origin/develop', version: '9.9.9', warnings }).map((c) => [c.path.split('/').pop(), c.after]));

    test('ci.yml: sin push y solo PR hacia develop o main, conservando lo demás; idempotente', () => {
      const warnings = [];
      const out = changesOf({ '.github/workflows/ci.yml': CI(OLD_ON) }, warnings)['ci.yml'];
      assert.equal(out, CI(NEW_ON));
      assert.deepEqual(changesOf({ '.github/workflows/ci.yml': out }, warnings), {});
      assert.deepEqual(warnings, []);
    });
    test('ci.yml con disparadores propios: no se toca y se avisa', () => {
      const warnings = [];
      const custom = CI('  push:\n    branches-ignore: [main]\n  pull_request:\n  schedule:\n    - cron: "0 1 * * *"\n');
      assert.deepEqual(changesOf({ '.github/workflows/ci.yml': custom }, warnings), {});
      assert.match(warnings.join(), /ci\.yml/);
    });
    test('borra pr-title, re-renderiza guard y en tracker-sync cambia solo el if', () => {
      const out = changesOf({
        '.github/workflows/pr-title.yml': 'uses: amannn/action-semantic-pull-request@abc\n',
        '.github/workflows/guard-direct-push.yml': 'on: push\n',
        '.github/workflows/tracker-sync.yml': TRACKER,
      });
      assert.equal(out['pr-title.yml'], null);
      assert.equal(out['guard-direct-push.yml'], tpl('common/.github/workflows/guard-direct-push.yml'));
      assert.match(out['tracker-sync.yml'], /merged_by\.type != 'Bot'/);
      assert.match(out['tracker-sync.yml'], /KEY: ZZZ/);
    });
    test('donde hay merge bot, agrega pr-signal.yml; idempotente', () => {
      const bot = render(tpl('common/.github/workflows/merge-bot.yml'), { HARNESS_VERSION: '9.9.9' });
      const out = changesOf({ '.github/workflows/merge-bot.yml': bot });
      assert.equal(out['pr-signal.yml'], tpl('common/.github/workflows/pr-signal.yml'));
      assert.deepEqual(changesOf({ '.github/workflows/merge-bot.yml': bot, '.github/workflows/pr-signal.yml': out['pr-signal.yml'] }), {});
    });
    test('release-please: agrega target-branch: main, conserva lo demás; idempotente y avisa si no sabe dónde', () => {
      const RP = 'jobs:\n  r:\n    steps:\n      - uses: googleapis/release-please-action@abc\n        with:\n          token: t\n          manifest-file: .release-please-manifest.json\n      - run: echo fin\n';
      const out = changesOf({ '.github/workflows/release-please.yml': RP })['release-please.yml'];
      assert.equal(out, RP.replace('manifest.json\n', 'manifest.json\n          target-branch: main\n'));
      assert.deepEqual(changesOf({ '.github/workflows/release-please.yml': out }), {});
      const warnings = [];
      assert.deepEqual(changesOf({ '.github/workflows/release-please.yml': 'uses: googleapis/release-please-action@abc\n' }, warnings), {});
      assert.match(warnings.join(), /release-please\.yml.*target-branch/);
    });
    test('image.yml y web.yml: el build de PR queda solo hacia develop o main; idempotente', () => {
      const IMAGE = 'on:\n  pull_request:\n  push:\n    branches: [develop]\npermissions:\n  contents: read\n';
      const WEB = 'on:\n  push:\n    branches: [develop]\n  pull_request:\npermissions:\n  contents: read\n';
      for (const [file, text] of [['image.yml', IMAGE], ['web.yml', WEB]]) {
        const out = changesOf({ [`.github/workflows/${file}`]: text })[file];
        assert.equal(out, text.replace('  pull_request:\n', '  pull_request:\n    branches: [develop, main]\n'));
        assert.deepEqual(changesOf({ [`.github/workflows/${file}`]: out }), {});
      }
    });
    test('image.yml con pull_request propio (paths) no se toca y avisa', () => {
      const warnings = [];
      assert.deepEqual(changesOf({ '.github/workflows/image.yml': 'on:\n  pull_request:\n    paths: [Dockerfile]\njobs: {}\n' }, warnings), {});
      assert.match(warnings.join(), /image\.yml/);
    });
    test('--apply borra pr-title.yml con git rm', async () => {
      const a = repo({ '.github/workflows/pr-title.yml': 'uses: amannn/action-semantic-pull-request@abc\n', 'README.md': 'x' });
      const f = fakeCtx(root, { HARNESS_GH_BIN: fakeGh(join(root, 'gh3.log')) });
      assert.equal(await run([a.dir, '--version', '9.9.9', '--apply', '--owner', 'acme'], f.ctx), 0, f.stdout + f.stderr);
      assert.equal(sh(a.origin, 'ls-tree', '--name-only', 'chore/harness-9.9.9', '.github/workflows/').trim(), '');
    });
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
