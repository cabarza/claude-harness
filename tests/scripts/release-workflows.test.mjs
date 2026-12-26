// Coordinador de releases en el repo de infra: qué puede hacer cada workflow y cómo reacciona a cada resultado.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';

const tpl = (n) => readFileSync(new URL(`../../plugins/core/templates/tofu/.github/workflows/${n}`, import.meta.url), 'utf8');
const candidate = tpl('release-candidate.yml');
const deploy = tpl('release-deploy.yml');
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function script(workflow, name) {
  const lines = workflow.split('\n');
  const start = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  assert.ok(start >= 0, `no hay paso «${name}»`);
  const run = lines.findIndex((l, i) => i > start && l.trim() === 'run: |');
  const indent = lines[run].indexOf('run:') + 2;
  const out = [];
  for (const l of lines.slice(run + 1)) {
    if (l.trim() && l.length - l.trimStart().length < indent) break;
    out.push(l.slice(indent));
  }
  return out.join('\n');
}
const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Repo de infra con origin local y un gh falso que registra sus llamadas. */
function setup({ gh = '', harness = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-rel-')); dirs.push(dir);
  const repo = join(dir, 'repo'); mkdirSync(join(repo, 'releases'), { recursive: true });
  sh(dir, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  sh(repo, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.email', 't@example.invalid'], ['user.name', 'T'], ['commit.gpgsign', 'false']]) sh(repo, 'config', k, v);
  writeFileSync(join(repo, 'releases', 'prod.lock'), 'viejo\n');
  sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'chore: init');
  sh(repo, 'remote', 'add', 'origin', join(dir, 'origin.git')); sh(repo, 'push', '-q', 'origin', 'main');
  const before = sh(repo, 'rev-parse', 'HEAD');
  const bin = (n, body) => { writeFileSync(join(dir, n), `#!/bin/bash\necho "${n} $*" >> ${dir}/calls.log\n${body}\n`); chmodSync(join(dir, n), 0o755); };
  bin('gh', gh); bin('harness', harness);
  const run = (body, env = {}) => {
    const outFile = join(dir, 'output'); writeFileSync(outFile, '');
    const r = spawnSync('bash', ['-e', '-c', body], { cwd: repo, encoding: 'utf8', env: { PATH: `${dir}:${process.env.PATH}`, HOME: dir, RUNNER_TEMP: dir, GITHUB_OUTPUT: outFile, GITHUB_STEP_SUMMARY: join(dir, 'summary'), GITHUB_REPOSITORY: 'acme/acme-infra', GITHUB_RUN_ID: '9', GITHUB_RUN_ATTEMPT: '1', RUN_URL: 'https://example.invalid/9', ...env } });
    let calls = ''; try { calls = readFileSync(join(dir, 'calls.log'), 'utf8'); } catch { /* sin llamadas */ }
    return { status: r.status, out: r.stdout + r.stderr, output: readFileSync(outFile, 'utf8'), calls };
  };
  return { dir, repo, before, run };
}

describe('workflows del coordinador', () => {
  for (const [name, wf] of Object.entries({ candidate, deploy })) {
    test(`${name}: nunca pide credenciales de AWS y usa el CLI fijado`, () => {
      assert.doesNotMatch(wf, /id-token|configure-aws-credentials|AWS_/);
      assert.match(wf, /ref: v@@HARNESS_VERSION@@/);
      assert.doesNotMatch(wf, /continue-on-error/);
    });
    test(`${name}: ningún dato de fuera se interpola en un run`, () => {
      let inRun = -1;
      for (const l of wf.split('\n')) {
        const ind = l.length - l.trimStart().length;
        if (inRun >= 0 && l.trim() && ind <= inRun) inRun = -1;
        if (inRun >= 0 || /^\s*(- )?run: [^|]/.test(l)) assert.doesNotMatch(l, /\$\{\{/, l);
        if (/^\s*(- )?run: \|/.test(l)) inRun = ind;
      }
    });
    test(`${name}: el token de la App de despliegue solo pide actions`, () => {
      const step = wf.slice(wf.indexOf('- id: deploy-token'));
      const perms = step.slice(0, step.indexOf('\n      - ', 5)).match(/permission-[a-z-]+: \w+/g);
      assert.deepEqual(perms, [`permission-actions: ${name === 'deploy' ? 'write' : 'read'}`]);
    });
  }
  test('release-deploy solo corre en main al cambiar un lock y no se cancela', () => {
    assert.match(deploy, /push:\n\s+branches: \[main\]\n\s+paths: \['releases\/\*\.lock'\]/);
    assert.doesNotMatch(deploy, /workflow_dispatch/);
    assert.match(deploy, /cancel-in-progress: false/);
  });
  test('release.yaml de plantilla solo trae el ejemplo comentado', () => {
    const text = readFileSync(new URL('../../plugins/core/templates/tofu/deploy/release.yaml', import.meta.url), 'utf8');
    assert.ok(text.split('\n').every((l) => !l || l.startsWith('#')));
  });
});

describe('release-deploy.yml', () => {
  const push = (s, files) => {
    for (const [f, c] of Object.entries(files)) writeFileSync(join(s.repo, f), c);
    sh(s.repo, 'add', '-A'); sh(s.repo, 'commit', '-q', '-m', 'chore(release): prod');
    return { BEFORE: s.before, GITHUB_SHA: sh(s.repo, 'rev-parse', 'HEAD') };
  };
  test('reconoce el ambiente y rescata el lock anterior', () => {
    const s = setup();
    const r = s.run(script(deploy, 'Ambiente del release'), push(s, { 'releases/prod.lock': 'nuevo\n' }));
    assert.equal(r.status, 0, r.out);
    assert.match(r.output, /^env=prod$/m);
    assert.equal(readFileSync(join(s.dir, 'previous.lock'), 'utf8'), 'viejo\n');
  });
  test('primer release: no hay lock anterior y no falla', () => {
    const s = setup();
    const r = s.run(script(deploy, 'Ambiente del release'), push(s, { 'releases/staging.lock': 'nuevo\n' }));
    assert.equal(r.status, 0, r.out);
    assert.match(r.output, /^env=staging$/m);
  });
  test('revertir el primer release borra el lock: no hay nada que desplegar y termina bien', () => {
    const s = setup();
    rmSync(join(s.repo, 'releases', 'prod.lock'));
    const r = s.run(script(deploy, 'Ambiente del release'), push(s, {}));
    assert.equal(r.status, 0, r.out);
    assert.doesNotMatch(r.output, /env=/);
    for (const name of ['Desplegar en orden']) {
      const i = deploy.indexOf(`- name: ${name}`);
      assert.match(deploy.slice(i, i + 200), /if: steps\.target\.outputs\.env != ''/);
    }
  });
  test('los dos ambientes a la vez, o un lock desconocido, se rechazan', () => {
    for (const files of [{ 'releases/prod.lock': 'n\n', 'releases/staging.lock': 'n\n' }, { 'releases/otro.lock': 'n\n' }]) {
      const s = setup();
      assert.notEqual(s.run(script(deploy, 'Ambiente del release'), push(s, files)).status, 0);
    }
  });
  const fix = script(deploy, 'PR de corrección');
  test('falla con corrección: abre el PR hacia main', () => {
    const s = setup();
    writeFileSync(join(s.dir, 'correction.lock'), 'corregido\n');
    const r = s.run(fix, { TARGET: 'prod' });
    assert.equal(r.status, 0, r.out);
    assert.match(r.calls, /gh pr create --base main --head release\/correccion-prod/);
    assert.equal(sh(join(s.dir, 'origin.git'), 'show', 'release/correccion-prod:releases/prod.lock'), 'corregido');
  });
  test('sin archivo de corrección (tiempo agotado) no abre nada', () => {
    const s = setup();
    assert.equal(s.run(fix, { TARGET: 'prod' }).status, 0);
    assert.doesNotMatch(s.run(fix, { TARGET: 'prod' }).calls, /pr create/);
  });
  test('si la corrección es igual al lock actual no abre un PR vacío', () => {
    const s = setup();
    writeFileSync(join(s.dir, 'correction.lock'), 'viejo\n');
    const r = s.run(fix, { TARGET: 'prod' });
    assert.equal(r.status, 0, r.out);
    assert.doesNotMatch(r.calls, /pr create/);
  });
  test('si relanzar funciona, cierra el PR de corrección', () => {
    const s = setup({ gh: '[ "$1 $2" = "pr list" ] && echo 12; exit 0' });
    const r = s.run(script(deploy, 'Cerrar la corrección pendiente'), { TARGET: 'prod' });
    assert.equal(r.status, 0, r.out);
    assert.match(r.calls, /gh pr close 12/);
  });
});

describe('release-candidate.yml', () => {
  const open = script(candidate, 'PR del release');
  const write = (s) => { writeFileSync(join(s.repo, 'releases', 'prod.lock'), 'nuevo\n'); writeFileSync(join(s.dir, 'body.md'), 'tabla\n'); };
  test('abre el PR y, si ya existe, lo actualiza', () => {
    let s = setup(); write(s);
    let r = s.run(open, { TARGET: 'prod' });
    assert.equal(r.status, 0, r.out);
    assert.match(r.calls, /gh pr create --base main --head release\/prod --title chore\(release\): prod \d{4}-\d\d-\d\d/);
    assert.equal(sh(join(s.dir, 'origin.git'), 'show', 'release/prod:releases/prod.lock'), 'nuevo');
    s = setup({ gh: '[ "$1 $2" = "pr list" ] && echo 7; exit 0' }); write(s);
    r = s.run(open, { TARGET: 'prod' });
    assert.equal(r.status, 0, r.out);
    assert.match(r.calls, /gh pr edit 7/);
    assert.doesNotMatch(r.calls, /pr create/);
  });
  test('continuar tras una falla solo si la persona lo marca', () => {
    const body = script(candidate, 'Armar el release');
    for (const [FORCE, re] of [['true', /--force/], ['false', /^((?!--force).)*$/s]]) {
      const s = setup();
      assert.match(s.run(body, { TARGET: 'prod', FORCE }).calls, re);
    }
  });
  test('sin cambios termina bien y con problemas falla', () => {
    const body = script(candidate, 'Armar el release');
    for (const [code, status, ready] of [[0, 0, true], [3, 0, false], [1, 1, false]]) {
      const s = setup({ harness: `exit ${code}` });
      const r = s.run(body, { TARGET: 'prod' });
      assert.equal(r.status, status, r.out);
      assert.equal(/ready=true/.test(r.output), ready);
    }
  });
});
