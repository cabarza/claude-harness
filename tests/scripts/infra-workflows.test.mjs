// Plantillas de infra (§32 S6): el apply no puede saltarse harness plan-gate.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROUTINE_TYPES } from '../../plugins/core/lib/plan-rules.mjs';
import { repoInfo } from '../../plugins/core/scripts/merge-gate.mjs';
import { run as scaffold } from '../../plugins/core/scripts/scaffold.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const tpl = (n) => readFileSync(new URL(`../../plugins/core/templates/tofu/.github/workflows/${n}`, import.meta.url), 'utf8');
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** El script `run: |` del paso con ese nombre, sin la sangría del YAML. */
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

/** Los pasos del job, en orden, con su texto YAML. */
const steps = (workflow) => workflow.slice(workflow.indexOf('    steps:\n')).split(/\n(?=      - )/).slice(1)
  .map((text) => ({ name: /- name: (.*)/.exec(text)?.[1], text, if: /\n        if: (.*)/.exec(text)?.[1] }));

/** El JSON de `inline-session-policy: |` de un paso, con el bucket más largo que admite S3. */
const sessionPolicy = (text) => text.split('inline-session-policy: |\n')[1]?.split('\n').filter((l) => l.startsWith('            '))
  .map((l) => l.slice(12)).join('\n').replaceAll('${{ vars.INFRA_STATE_BUCKET }}', 'b'.repeat(63));

/** Corre el script como Actions (`bash -e`) con tofu y harness falsos. */
function execute(body, code, { gate = 'digest: abc123', env = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-wf-')); dirs.push(dir);
  const fake = (name, content) => { writeFileSync(join(dir, name), `#!/bin/sh\n${content}\n`); chmodSync(join(dir, name), 0o755); };
  fake('tofu', 'echo "{}"');
  fake('git', 'echo tree999');
  fake('harness', `echo "$@" >> ${join(dir, 'args.log')}; printf '%s\\n' '${gate}'; exit ${code}`);
  const summary = join(dir, 'summary.md');
  const output = join(dir, 'output.txt');
  writeFileSync(summary, '');
  writeFileSync(output, '');
  const r = spawnSync('bash', ['-e', '-c', body], {
    cwd: dir, encoding: 'utf8',
    env: { PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: output, APROBAR: '', REPO: 'acme/infra', ...env },
  });
  let args = '';
  try { args = readFileSync(join(dir, 'args.log'), 'utf8'); } catch { /* sin llamadas */ }
  return { status: r.status, summary: readFileSync(summary, 'utf8'), output: readFileSync(output, 'utf8'), args };
}

describe('infra-apply.yml', () => {
  const wf = tpl('infra-apply.yml');

  test('clasifica antes de aplicar, con el CLI fijado al tag', () => {
    assert.match(wf, /ref: v@@HARNESS_VERSION@@/);
    assert.match(wf, /aprobar:/);
    assert.ok(wf.indexOf('harness plan-gate') > 0);
    assert.ok(wf.indexOf('harness plan-gate') < wf.indexOf('apply -input=false tfplan'));
    assert.doesNotMatch(wf, /continue-on-error|always\(\)/);
  });

  test('el input llega al script solo como variable de entorno', () => {
    const uses = wf.split('\n').filter((l) => l.includes('${{ inputs.aprobar }}'));
    assert.deepEqual(uses.map((l) => l.trim()), ['APROBAR: ${{ inputs.aprobar }}']);
  });

  test('el digest queda atado al árbol de infra/', () => {
    assert.match(execute(script(wf, 'Clasificar el plan'), 0).args, /plan-gate .*--tree tree999/);
  });

  test('el paso termina con el exit de plan-gate y explica cómo aprobar', () => {
    const body = script(wf, 'Clasificar el plan');
    assert.equal(execute(body, 0).status, 0);
    const human = execute(body, 4);
    assert.equal(human.status, 4);
    assert.match(human.summary, /gh workflow run infra-apply\.yml -R acme\/infra --ref develop -f aprobar=abc123/);
    const broken = execute(body, 1);
    assert.equal(broken.status, 1);
    assert.doesNotMatch(broken.summary, /aprobar=/);
  });
});

describe('infra-apply.yml: permisos de cada sesión', () => {
  const wf = tpl('infra-apply.yml');
  const all = steps(wf);
  const at = (name) => { const i = all.findIndex((x) => x.name === name); assert.ok(i >= 0, `no hay paso «${name}»`); return i; };
  const session = (name) => all[at(name)];
  const sessions = () => all.filter((x) => x.text.includes('configure-aws-credentials'));

  test('planifica solo con lectura y sin escribir el bloqueo', () => {
    assert.deepEqual(sessions().map((x) => x.name), ['Sesión de lectura', 'Sesión de rutina', 'Sesión completa']);
    assert.ok(at('Sesión de lectura') < at('Init'));
    assert.ok(at('Clasificar el plan') < at('Sesión de rutina'));
    assert.ok(at('Sesión completa') < at('Apply del plan'));
    const read = session('Sesión de lectura');
    assert.equal(read.if, undefined);
    assert.match(read.text, /managed-session-policies: arn:aws:iam::aws:policy\/ReadOnlyAccess\n/);
    assert.deepEqual(JSON.parse(sessionPolicy(read.text)).Statement.flatMap((x) => x.Action), ['kms:Decrypt', 'secretsmanager:GetSecretValue']);
    assert.match(all[at('Plan guardado')].text, / plan .*-lock=false/);
  });

  test('completa solo con el digest aprobado; cualquier otro valor es rutina', () => {
    assert.equal(session('Sesión completa').if, "steps.gate.outputs.permisos == 'completos'");
    assert.equal(session('Sesión de rutina').if, "steps.gate.outputs.permisos != 'completos'");
    assert.match(all[at('Clasificar el plan')].text, /\n        id: gate\n/);
    assert.doesNotMatch(session('Sesión completa').text, /session-polic/);
    assert.match(session('Sesión de rutina').text, /managed-session-policies: arn:aws:iam::aws:policy\/ReadOnlyAccess\n/);
    assert.equal(all[at('Apply del plan')].if, undefined, 'no corre si falló un paso anterior');
  });

  test('Clasificar entrega los permisos y el digest al resto del job', () => {
    const body = script(wf, 'Clasificar el plan');
    assert.equal(execute(body, 0, { gate: 'digest: abc123\npermisos: completos' }).output, 'digest=abc123\npermisos=completos\n');
    assert.equal(execute(body, 0).output, 'digest=abc123\npermisos=\n');
    const later = 'digest: abc123\npermisos: rutina\npermisos: completos';
    assert.equal(execute(body, 0, { gate: later }).output, 'digest=abc123\npermisos=rutina\n', 'manda la primera línea');
  });

  test('un rechazo de AWS deja en el resumen cómo aprobar el plan', () => {
    const step = all[at('Explicar un rechazo de AWS')];
    assert.equal(step.if, "failure() && (steps.rutina.outcome == 'failure' || steps.apply.outcome == 'failure') && steps.gate.outputs.permisos != 'completos'");
    assert.match(session('Sesión de rutina').text, /\n        id: rutina\n/);
    assert.match(all[at('Apply del plan')].text, /\n        id: apply\n/);
    const { status, summary } = execute(script(wf, 'Explicar un rechazo de AWS'), 0, { env: { DIGEST: 'abc123' } });
    assert.equal(status, 0);
    assert.match(summary, /gh workflow run infra-apply\.yml -R acme\/infra --ref develop -f aprobar=abc123/);
    assert.match(summary, /digest nuevo/);
    assert.match(summary, /INFRA_ALLOW_DESTROY=true/, 'un recurso a medio crear se reemplaza');
  });

  describe('política de rutina', () => {
    const raw = () => sessionPolicy(session('Sesión de rutina').text);
    const statements = () => JSON.parse(raw()).Statement;
    const list = (v) => [v ?? []].flat();
    const WRITES = {
      aws_ssm_parameter: 'ssm:PutParameter',
      aws_cloudwatch_log_group: 'logs:CreateLogGroup',
      aws_cloudwatch_metric_alarm: 'cloudwatch:PutMetricAlarm',
      aws_sns_topic: 'sns:CreateTopic',
      aws_route53_record: 'route53:ChangeResourceRecordSets',
    };

    test('cabe en el límite de AWS', () => assert.ok(raw().length <= 2048, `${raw().length} caracteres`));

    test('alcanza para cada tipo que plan-gate deja aplicar solo', () => {
      const actions = statements().flatMap((x) => list(x.Action));
      for (const type of ROUTINE_TYPES) assert.ok(actions.includes(WRITES[type]), `${type} no tiene permiso en la sesión de rutina`);
    });

    test('sin IAM, cómputo, comodines ni borrados, salvo el archivo de bloqueo', () => {
      for (const x of statements()) {
        assert.equal(x.Effect, 'Allow');
        for (const a of list(x.Action)) {
          assert.match(a, /^(ssm|logs|cloudwatch|sns|route53|s3|kms):[A-Za-z0-9]+$/);
          if (a.includes('Delete')) assert.deepEqual(list(x.Resource), [`arn:aws:s3:::${'b'.repeat(63)}/*.tflock`]);
        }
        for (const arn of [...list(x.Resource), ...list(x.NotResource)]) assert.doesNotMatch(arn, /^arn:aws:\*/, 'AWS no admite comodín en el servicio');
      }
    });

    test('no escribe en prod', () => {
      const x = statements().find((y) => list(y.Action).includes('ssm:PutParameter'));
      assert.equal(x.Resource, undefined);
      const glob = (g) => new RegExp(`^${g.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')}$`);
      const writable = (arn) => !x.NotResource.some((g) => glob(g).test(arn));
      const arn = (service, rest) => `arn:aws:${service}:us-east-1:1:${rest}`;
      for (const [service, rest] of [['ssm', 'parameter/acme/prod/X'], ['ssm', 'parameter/acme-prod'], ['logs', 'log-group:/acme/prod/api:*'],
        ['logs', 'log-group:acme-prod:*'], ['cloudwatch', 'alarm:acme-prod-cpu'], ['sns', 'acme-prod-alerts'], ['sns', 'acme-prod']]) {
        assert.equal(writable(arn(service, rest)), false, `${service} ${rest}`);
      }
      for (const [service, rest] of [['ssm', 'parameter/acme/staging/X'], ['logs', 'log-group:/acme/staging:*'], ['cloudwatch', 'alarm:acme-staging-product'], ['sns', 'acme-staging']]) {
        assert.equal(writable(arn(service, rest)), true, `${service} ${rest}`);
      }
    });

    test('DNS: solo crear o cambiar A, AAAA y CNAME de staging o dev', () => {
      const x = statements().find((y) => list(y.Action).includes('route53:ChangeResourceRecordSets'));
      assert.deepEqual(x.Condition, {
        'ForAllValues:StringLike': { 'route53:ChangeResourceRecordSetsNormalizedRecordNames': ['staging.*', '*.staging.*', 'dev.*', '*.dev.*'] },
        'ForAllValues:StringEquals': {
          'route53:ChangeResourceRecordSetsRecordTypes': ['A', 'AAAA', 'CNAME'],
          'route53:ChangeResourceRecordSetsActions': ['CREATE', 'UPSERT'],
        },
      });
    });
  });
});

describe('infra-plan.yml', () => {
  test('informa el veredicto: human no rompe el PR, un plan ilegible sí', () => {
    const body = script(tpl('infra-plan.yml'), 'Plan y veredicto en el resumen del job');
    assert.equal(execute(body, 4).status, 0);
    assert.equal(execute(body, 1).status, 1);
  });
});

describe('presupuesto: lo fija una persona', () => {
  const root = (n) => readFileSync(new URL(`../../plugins/core/templates/tofu/infra/tofu/providers/aws/${n}`, import.meta.url), 'utf8');

  test('el monto y los correos no tienen valor por defecto ni sugerencia', () => {
    for (const name of ['monthly_budget_usd', 'budget_emails']) {
      const block = new RegExp(`variable "${name}" \\{\\n([\\s\\S]*?)\\n\\}`).exec(root('variables.tf'))?.[1];
      assert.ok(block, `falta la variable ${name}`);
      assert.doesNotMatch(block, /default/);
      assert.match(block, /nullable\s+= false/);
      const example = root('terraform.tfvars.example').split('\n').filter((l) => l.includes(name));
      assert.equal(example.length, 1);
      assert.match(example[0], /^# /);
      assert.doesNotMatch(example[0], /\d/);
    }
  });

  test('plan y apply leen las variables de GitHub que define la persona', () => {
    for (const wf of ['infra-plan.yml', 'infra-apply.yml'].map(tpl)) {
      assert.match(wf, /\n      TF_VAR_monthly_budget_usd: \$\{\{ vars\.INFRA_MONTHLY_BUDGET_USD \}\}\n/);
      assert.match(wf, /\n      TF_VAR_budget_emails: \$\{\{ vars\.INFRA_BUDGET_EMAILS \}\}\n/);
    }
  });

  test('cambiarlo siempre espera a una persona', () => assert.ok(!ROUTINE_TYPES.includes('aws_budgets_budget')));
});

describe('repo de infra: escenarios visibles para el merge bot', () => {
  const file = (n) => readFileSync(new URL(`../../plugins/core/templates/tofu/${n}`, import.meta.url), 'utf8');

  test('la CI trae el CLI fijado al tag antes de task ci y publica el JUnit aunque falle', () => {
    const ci = tpl('ci.yml');
    assert.match(ci, /ref: v@@HARNESS_VERSION@@/);
    assert.ok(ci.indexOf('.harness-cli/plugins/core/bin" >> "$GITHUB_PATH"') > 0);
    assert.ok(ci.indexOf('GITHUB_PATH') < ci.indexOf('run: task ci'));
    const upload = ci.slice(ci.indexOf('run: task ci'));
    assert.match(upload, /if: always\(\)[\s\S]*name: junit[\s\S]*reports\/\*\*\/\*\.xml/);
  });

  test('verify corre las pruebas; en CI sin el CLI falla y en local avisa', () => {
    const tasks = file('Taskfile.yml');
    assert.match(tasks, /\n  verify:\n    cmds:\n(      - task: \w+\n)*      - task: test\n/);
    const cmd = /- '(if command -v harness.*)'$/m.exec(tasks)[1].replace('{{.TOFU}}', 'tofu');
    assert.match(tasks, /markdownlint-cli2 .*"#\*\*\/\.terraform" "#\.harness-cli"/, 'el lint no revisa lo que la CI descarga');
    assert.match(cmd, /harness tofu-test --tofu "tofu"/);
    const sh = (env) => spawnSync('/bin/sh', ['-c', cmd], { env: { PATH: '/no-existe', ...env }, encoding: 'utf8' }).status;
    assert.deepEqual([sh({ CI: 'true' }), sh({})], [1, 0]);
  });

  test('client.yaml identifica el repo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-infra-')); dirs.push(dir);
    const vars = ['PROJECT=Acme', 'REPO=acme-infra', 'DESCRIPTION=x', 'TICKET_KEY=PROJ'].flatMap((v) => ['--var', v]);
    assert.equal(await scaffold(['tofu', '--dest', dir, ...vars], fakeCtx(dir, {}).ctx), 0);
    assert.match(readFileSync(join(dir, '.gitignore'), 'utf8'), /^infra\/tofu\/modules\/\*\*\/\.terraform\.lock\.hcl$/m, 'las pruebas de módulos no ensucian el árbol');
    assert.deepEqual(repoInfo(dir), { name: 'acme-infra', role: 'infra' });
  });
});
