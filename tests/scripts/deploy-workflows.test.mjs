// cd-staging.yml y cd-prod.yml en los dos modos: PR por repo (sin RELEASE_REPO) y release coordinado (con RELEASE_REPO).
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync, cpSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseStagingLock } from '../../plugins/core/lib/promote/lock.mjs';
import { runTitle } from '../../plugins/core/lib/promote/deploy.mjs';

const at = (p) => fileURLToPath(new URL(`../../plugins/core/templates/${p}`, import.meta.url));
const tpl = (p) => readFileSync(at(p), 'utf8');
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'harness-cd-')); dirs.push(d); return d; };

function script(workflow, name) {
  const lines = workflow.split('\n');
  const start = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  assert.ok(start >= 0, `no hay paso «${name}»`);
  const run = lines.findIndex((l, i) => i > start && l.trim().startsWith('run:'));
  if (lines[run].trim() !== 'run: |') return lines[run].trim().slice('run:'.length).trim();
  const indent = lines[run].indexOf('run:') + 2;
  const out = [];
  for (const l of lines.slice(run + 1)) {
    if (l.trim() && l.length - l.trimStart().length < indent) break;
    out.push(l.slice(indent));
  }
  return out.join('\n');
}
function sh(body, { env = {}, bins = {}, cwd = tmp() } = {}) {
  const bin = tmp();
  for (const [n, b] of Object.entries(bins)) { writeFileSync(join(bin, n), `#!/bin/bash\n${b}\n`); chmodSync(join(bin, n), 0o755); }
  const out = join(bin, 'out'); writeFileSync(out, '');
  const r = spawnSync('bash', ['-e', '-c', body], { cwd, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: cwd, GITHUB_OUTPUT: out, GITHUB_ENV: out, ...env } });
  return { status: r.status, out: r.stdout + r.stderr, output: readFileSync(out, 'utf8'), cwd };
}
const HEX = 'a'.repeat(64);

for (const layer of ['deploy-container', 'deploy-static']) {
  describe(layer, () => {
    const prod = tpl(`${layer}/.github/workflows/cd-prod.yml`);
    const staging = tpl(`${layer}/.github/workflows/cd-staging.yml`);

    test('la aprobación se comprueba antes de pedir credenciales', () => {
      assert.ok(prod.indexOf('harness promote verify') > 0);
      assert.ok(prod.indexOf('harness promote verify') < prod.indexOf('configure-aws-credentials'));
      assert.doesNotMatch(prod, /continue-on-error/);
    });
    test('los dos modos se excluyen y solo corre desde main', () => {
      const mode = (EVENT, RELEASE_REPO, GITHUB_REF = 'refs/heads/main') => sh(script(prod, 'Modo de despliegue'), { env: { EVENT, RELEASE_REPO, GITHUB_REF } });
      assert.equal(mode('push', '').status, 0);
      const c = mode('workflow_dispatch', 'acme/acme-infra');
      assert.equal(c.status, 0, c.out);
      assert.match(c.output, /^name=acme-infra$/m);
      assert.notEqual(mode('push', 'acme/acme-infra').status, 0);
      assert.notEqual(mode('workflow_dispatch', '').status, 0);
      assert.notEqual(mode('workflow_dispatch', 'acme/acme-infra', 'refs/heads/develop').status, 0);
    });
    test('el título de la corrida es el que busca el coordinador', () => {
      assert.equal(runTitle('E', 'R', 'Q'), 'cd-prod E R Q');
      assert.match(prod, /format\('cd-prod \{0\} \{1\} \{2\}', inputs\.env, inputs\.release, inputs\.request\)/);
    });
    test('los inputs llegan a los scripts solo como variables de entorno', () => {
      for (const l of prod.split('\n').filter((x) => /\$\{\{ *inputs\./.test(x))) assert.match(l, /^\s*([A-Z_]+|run-name): /, l);
    });
    test('el token para leer el release es de solo lectura y solo del repo de infra', () => {
      const step = prod.slice(prod.indexOf('- id: release-token'));
      const text = step.slice(0, step.indexOf('\n      - ', 5));
      assert.deepEqual(text.match(/permission-[a-z-]+: \w+/g), ['permission-contents: read', 'permission-pull-requests: read']);
      assert.match(text, /repositories: \$\{\{ steps\.mode\.outputs\.name \}\}/);
    });
    test('revert por repo solo en el modo por repo', () => {
      assert.match(prod.slice(prod.indexOf('\n  revert:')), /if: failure\(\) && github\.event_name == 'push'/);
    });
    test('staging publica release-lock después del smoke, con el formato que lee el coordinador', () => {
      const i = staging.indexOf('name: release-lock');
      assert.ok(i > staging.indexOf('task deploy:smoke'));
      const cwd = tmp();
      const key = layer === 'deploy-static' ? 'ARTIFACT_SHA256=' : 'IMAGE_DIGEST=sha256:';
      writeFileSync(join(cwd, 'release.lock'), `RELEASE_TAG=v1.2.0\n${key}${HEX}\n`);
      const r = sh(script(staging, 'Lock para el release del producto'), { cwd, env: { GITHUB_SHA: 'b'.repeat(40) } });
      assert.equal(r.status, 0, r.out);
      assert.equal(parseStagingLock(readFileSync(join(cwd, 'release.lock'), 'utf8')).commit, 'b'.repeat(40));
    });
    test('con RELEASE_REPO no se abre el PR de promoción por repo', () => {
      assert.match(staging.slice(staging.indexOf('\n  promote:')), /if: needs\.release\.outputs\.deployed == 'true' && vars\.RELEASE_REPO == ''/);
    });
  });
}

/** Encadena pasos como Actions: lo que uno escribe en $GITHUB_ENV pisa las variables del job para los siguientes. */
function chain(layer, steps, { bins, lock }) {
  const cwd = tmp();
  for (const l of ['deploy-common', layer]) cpSync(at(`${l}/deploy`), join(cwd, 'deploy'), { recursive: true });
  const envFile = join(cwd, 'deploy', 'envs', 'prod.env');
  writeFileSync(envFile, readFileSync(envFile, 'utf8').replace(/^AWS_ROLE=.*$/m, 'AWS_ROLE=arn:x').replace(/^BUCKET=.*$/m, 'BUCKET=b'));
  const common = join(cwd, 'deploy', 'deploy.env');
  writeFileSync(common, readFileSync(common, 'utf8').replace(/@@([A-Z_]+)@@/g, 'acme').replace(/^SCHEMA_REPO=acme.*$/m, 'SCHEMA_REPO='));
  writeFileSync(join(cwd, 'release.lock'), lock);
  const wf = tpl(`${layer}/.github/workflows/cd-prod.yml`);
  let env = { EVENT: 'workflow_dispatch', RELEASE_ENV: 'prod', RELEASE_REPO: 'acme/acme-infra' };
  let out = '';
  for (const name of steps) {
    const r = sh(script(wf, name), { cwd, env, bins });
    out += r.out;
    if (r.status) return { status: r.status, out };
    env = { ...env, ...Object.fromEntries(r.output.split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])) };
  }
  return { status: 0, out };
}
describe('los pasos encadenados conservan el ambiente aunque deploy.env defina TARGET', () => {
  const bins = { aws: 'exit 0', task: 'echo "task $*"' };
  test('contenedor', () => {
    const r = chain('deploy-container', ['Configuración del ambiente y lock', 'Deploy'], { bins, lock: `RELEASE_TAG=v1\nIMAGE_DIGEST=sha256:${HEX}\n` });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /task deploy:run ENV=prod /);
  });
  test('estático', () => {
    const r = chain('deploy-static', ['Configuración del ambiente', 'Deploy (verifica el SHA-256 del bundle)'], { bins, lock: `RELEASE_TAG=v1\nARTIFACT_SHA256=${HEX}\n` });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /task deploy:run ENV=prod /);
  });
});

describe('contenedor: repone la versión anterior si falla después de desplegar', () => {
  const wf = tpl('deploy-container/.github/workflows/cd-prod.yml');
  const body = script(wf, 'Reponer la versión anterior');
  const env = { RELEASE_ENV: 'prod', PROJECT_SLUG: 'acme', IMAGE_NAME: 'acme-api', KIND: 'service' };
  const bins = { task: 'echo "task $*"; cat "$RUNNER_TEMP/published.lock"', aws: 'echo "aws $*" >&2' };
  test('servicio: despliega el digest anterior y corrige el registro', () => {
    const cwd = tmp(); writeFileSync(join(cwd, 'published.lock'), `RELEASE_TAG=anterior\nIMAGE_DIGEST=sha256:${HEX}\n`);
    const r = sh(body, { cwd, env, bins });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /task deploy:run ENV=prod LOCK=.*published\.lock/);
    assert.match(r.out, new RegExp(`aws ssm put-parameter .*/acme/prod/deploy/acme-api --value sha256:${HEX}`));
  });
  test('migración o primer despliegue: no toca nada', () => {
    const cwd = tmp(); writeFileSync(join(cwd, 'published.lock'), 'x');
    assert.doesNotMatch(sh(body, { cwd, env: { ...env, KIND: 'migration' }, bins }).out, /task/);
    const r = sh(body, { env, bins });
    assert.equal(r.status, 0); assert.doesNotMatch(r.out, /task/);
  });
  test('corre tras una falla del despliegue o del smoke, solo en modo coordinado', () => {
    assert.match(wf, /name: Reponer la versión anterior\n\s+if: failure\(\) && github\.event_name == 'workflow_dispatch' && \(steps\.deploy\.outcome == 'failure' \|\| steps\.deploy\.outcome == 'success'\)/);
  });
});

describe('contenedor: no redespliega lo que ya corre', () => {
  const body = script(tpl('deploy-container/.github/workflows/cd-prod.yml'), 'Lo que ya corre');
  const go = (current, env = {}) => sh(body, { bins: { aws: current ? `echo ${current}` : 'echo ParameterNotFound >&2; exit 254' }, env: { EVENT: 'workflow_dispatch', RELEASE_ENV: 'prod', PROJECT_SLUG: 'acme', IMAGE_NAME: 'acme-api', IMAGE_DIGEST: `sha256:${HEX}`, ...env } });
  test('mismo digest en prod: omite', () => assert.match(go(`sha256:${HEX}`).output, /skip=true/));
  test('otro digest, primer despliegue, ensayo o modo por repo: despliega', () => {
    for (const r of [go('sha256:otro'), go(''), go(`sha256:${HEX}`, { RELEASE_ENV: 'staging' }), go(`sha256:${HEX}`, { EVENT: 'push' })]) {
      assert.equal(r.status, 0, r.out);
      assert.doesNotMatch(r.output, /skip=true/);
    }
  });
});

describe('contenedor: guarda lo que corre antes de desplegar', () => {
  const body = script(tpl('deploy-container/.github/workflows/cd-prod.yml'), 'Lo que ya corre');
  const env = { EVENT: 'workflow_dispatch', RELEASE_ENV: 'staging', PROJECT_SLUG: 'acme', IMAGE_NAME: 'acme-api', IMAGE_DIGEST: 'sha256:x' };
  test('queda en published.lock, también en un ensayo', () => {
    const r = sh(body, { env, bins: { aws: `case "$*" in */staging/*) echo sha256:${HEX};; *) exit 1;; esac` } });
    assert.equal(r.status, 0, r.out);
    assert.match(readFileSync(join(r.cwd, 'published.lock'), 'utf8'), new RegExp(`^RELEASE_TAG=[A-Za-z0-9._-]+\\nIMAGE_DIGEST=sha256:${HEX}\\n$`));
  });
  test('un error de AWS detiene antes de desplegar', () => assert.notEqual(sh(body, { env, bins: { aws: 'echo AccessDenied >&2; exit 254' } }).status, 0));
});

describe('estático: recuerda y repone lo publicado', () => {
  const prod = tpl('deploy-static/.github/workflows/cd-prod.yml');
  const saved = script(prod, 'Lo que está publicado');
  const save = (content) => sh(saved, { env: { BUCKET: 'b' }, bins: { aws: content === null ? 'echo "An error occurred (404) when calling the HeadObject operation: Not Found" >&2; exit 1' : `printf '${content}' > "\${@: -1}"` } });
  test('guarda el lock publicado', () => {
    const r = save(`RELEASE_TAG=v1\\nARTIFACT_SHA256=${HEX}\\n`);
    assert.equal(r.status, 0, r.out);
    assert.equal(readFileSync(join(r.cwd, 'published.lock'), 'utf8'), `RELEASE_TAG=v1\nARTIFACT_SHA256=${HEX}\n`);
  });
  test('primer despliegue o contenido inesperado: no hay nada que reponer', () => {
    for (const c of [null, 'RELEASE_TAG=$(id)\\nARTIFACT_SHA256=x\\n', `RELEASE_TAG=v1\\nARTIFACT_SHA256=${HEX}\\nid\\n`]) {
      const r = save(c);
      assert.equal(r.status, 0, r.out);
      assert.ok(!existsSync(join(r.cwd, 'published.lock')), String(c));
    }
  });
  test('un error de AWS no se confunde con el primer despliegue', () => {
    assert.notEqual(sh(saved, { env: { BUCKET: 'b' }, bins: { aws: 'echo "Could not connect to the endpoint" >&2; exit 1' } }).status, 0);
  });
  test('si falla, repone con el bundle anterior y no con el nuevo', () => {
    const cwd = tmp();
    mkdirSync(join(cwd, 'deploy', 'out'), { recursive: true });
    writeFileSync(join(cwd, 'deploy', 'out', 'site.tar.gz'), 'nuevo');
    writeFileSync(join(cwd, 'published.lock'), 'x');
    const r = sh(script(prod, 'Reponer lo que estaba publicado'), { cwd, env: { RELEASE_ENV: 'prod' }, bins: { task: '[ ! -f deploy/out/site.tar.gz ] && echo "$*"' } });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /deploy:run ENV=prod LOCK=.*published\.lock/);
  });
  test('run.sh publica release.lock sin caché y no como asset con hash', () => {
    const cwd = tmp();
    mkdirSync(join(cwd, 'deploy', 'out'), { recursive: true }); mkdirSync(join(cwd, 'deploy', 'config')); mkdirSync(join(cwd, 'dist'));
    writeFileSync(join(cwd, 'dist', 'index.html'), 'x'); writeFileSync(join(cwd, 'deploy', 'config', 'prod.js'), 'y');
    utimesSync(join(cwd, 'dist', 'index.html'), new Date(0), new Date(0));
    spawnSync('tar', ['-czf', 'deploy/out/site.tar.gz', '-C', 'dist', '.'], { cwd });
    const sum = spawnSync('sha256sum', ['deploy/out/site.tar.gz'], { cwd, encoding: 'utf8' }).stdout.split(' ')[0];
    writeFileSync(join(cwd, 'l.lock'), `RELEASE_TAG=v3\nARTIFACT_SHA256=${sum}\n`);
    const r = sh(`bash ${at('deploy-static/deploy/targets/aws-s3-cloudfront/run.sh')} prod l.lock`, { cwd, env: { BUCKET: 'b', DISTRIBUTION_ID: 'd', AWS_REGION: 'us-east-1' }, bins: { aws: 'echo "aws $*"; [ "$1" = s3 ] && { cat "$3/release.lock"; echo "mtime $(stat -c %Y "$3/index.html")"; }; exit 0' } });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, new RegExp(`RELEASE_TAG=v3\\nARTIFACT_SHA256=${sum}`));
    // aws s3 sync omite un archivo del mismo tamaño si el del bucket es más nuevo: al reponer, index.html quedaría viejo.
    assert.ok(Number(/mtime (\d+)/.exec(r.out)[1]) > Date.now() / 1000 - 600, 'conserva la fecha del build');
    const [assets, fresh] = r.out.split('\n').filter((l) => l.startsWith('aws s3 sync'));
    assert.match(assets, /--exclude release\.lock/);
    assert.match(fresh, /--include release\.lock.*no-cache/);
  });
});

describe('github-oidc: ensayo', () => {
  const main = tpl('tofu/infra/tofu/modules/github-oidc/main.tf');
  test('apagado por defecto y solo amplía el rol de staging', () => {
    assert.match(tpl('tofu/infra/tofu/modules/github-oidc/variables.tf'), /variable "rehearsal" \{[^}]*default\s+= false/);
    assert.match(main, /prod\s+= \[\{ ref = "refs\/heads\/main", workflow = "cd-prod\.yml@refs\/heads\/main" \}\]/);
    assert.match(main, /staging = concat\([\s\S]*?var\.rehearsal \? \[\{ ref = "refs\/heads\/main", workflow = "cd-prod\.yml@refs\/heads\/main" \}\] : \[\]/);
  });
});
