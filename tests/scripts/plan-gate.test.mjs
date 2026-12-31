import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyPlan, PlanError } from '../../plugins/core/lib/plan-rules.mjs';
import { run, digest } from '../../plugins/core/scripts/plan-gate.mjs';

const AWS = 'registry.opentofu.org/hashicorp/aws';
const rc = (type, actions, after, { before = null, unknown = {}, address = `${type}.x`, importing, ...extra } = {}) => ({
  address, type, mode: 'managed', provider_name: AWS,
  change: { actions, before, after, after_unknown: unknown, ...(importing ? { importing } : {}) }, ...extra,
});
const res = (type, extra = {}) => ({ address: `${type}.x`, mode: 'managed', type, expressions: {}, ...extra });
const config = (resources = [res('aws_sns_topic')], extra = {}) => ({
  provider_config: { aws: { full_name: AWS } }, root_module: { resources }, ...extra,
});
const plan = (changes, extra = {}) => ({ format_version: '1.2', resource_changes: changes, configuration: config(), ...extra });
const verdict = (changes, extra) => classifyPlan(plan(changes, extra)).verdict;

const ssm = { name: '/acme/staging/X', type: 'String', value: 'v' };
const dns = { name: 'api.staging.acme.cl', type: 'A' };
const sg = { name: 'web', tags: { a: '1' }, tags_all: { a: '1' }, ingress: [] };
const logs = (days) => ({ name: '/acme/staging', retention_in_days: days });
const alarm = { alarm_name: 'acme-staging-cpu', alarm_actions: ['arn:aws:sns:us-east-1:1:t'], ok_actions: null, insufficient_data_actions: null };
const create = (type, after, opts) => [rc(type, ['create'], after, opts)];
const update = (type, before, after, opts) => [rc(type, ['update'], after, { before, ...opts })];

describe('classifyPlan: se aplica solo', () => {
  const cases = {
    'plan vacío': [],
    'no-op': [rc('aws_iam_role', ['no-op'], { name: 'r' }, { before: { name: 'r' } })],
    'lectura de un data source': [rc('aws_iam_policy_document', ['read'], {}, { mode: 'data' })],
    'parámetro SSM String': create('aws_ssm_parameter', ssm),
    'log group': create('aws_cloudwatch_log_group', logs(7)),
    'sube la retención de logs': update('aws_cloudwatch_log_group', logs(7), logs(30)),
    'alarma que avisa a SNS': create('aws_cloudwatch_metric_alarm', alarm),
    'tópico SNS sin política': create('aws_sns_topic', { name: 'acme-staging-alerts' }, { unknown: { policy: true, arn: true } }),
    'DNS de staging': create('aws_route53_record', dns),
    'DNS de staging con nombre relativo a la zona': create('aws_route53_record', { ...dns, name: 'api.staging' }),
    'DNS con la etiqueta dev': create('aws_route53_record', { ...dns, name: 'api.dev.acme.cl' }),
    'log group cifrado desde el inicio': create('aws_cloudwatch_log_group', { ...logs(7), kms_key_id: 'arn:aws:kms:us-east-1:1:key/a' }),
    'solo tags en un log group': update('aws_cloudwatch_log_group', { ...logs(7), tags: { a: '1' } }, { ...logs(7), tags: { a: '2' } }),
  };
  for (const [name, changes] of Object.entries(cases)) test(name, () => assert.equal(verdict(changes), 'auto'));
});

describe('classifyPlan: espera a una persona', () => {
  const cases = {
    delete: [rc('aws_ssm_parameter', ['delete'], null, { before: ssm })],
    replace: [rc('aws_ssm_parameter', ['delete', 'create'], ssm, { before: ssm })],
    forget: [rc('aws_ssm_parameter', ['forget'], null, { before: ssm })],
    import: create('aws_ssm_parameter', ssm, { importing: { id: 'x' } }),
    'movimiento sin cambios': [rc('aws_ssm_parameter', ['no-op'], ssm, { before: ssm, previous_address: 'aws_ssm_parameter.old' })],
    'rol IAM': create('aws_iam_role', { name: 'r' }),
    'security group nuevo': create('aws_security_group', sg),
    'security group cambia ingress': update('aws_security_group', sg, { ...sg, ingress: [{ from_port: 22 }] }),
    'solo tags en un security group': update('aws_security_group', sg, { ...sg, tags: { a: '2' }, tags_all: { a: '2' } }),
    'tags más un valor desconocido': update('aws_security_group', sg, { ...sg, tags: {} }, { unknown: { ingress: [{ cidr_blocks: true }] } }),
    SecureString: create('aws_ssm_parameter', { ...ssm, type: 'SecureString' }),
    'deja de ser SecureString': update('aws_ssm_parameter', { ...ssm, type: 'SecureString' }, ssm),
    'SSM con overwrite': create('aws_ssm_parameter', { ...ssm, overwrite: true }),
    'SSM sin nombre conocido': create('aws_ssm_parameter', { type: 'String' }, { unknown: { name: true } }),
    'SSM de production': create('aws_ssm_parameter', { ...ssm, name: '/acme/production/X' }),
    'dirección de production': create('aws_cloudwatch_log_group', logs(7), { address: 'module.app["production"].aws_cloudwatch_log_group.x' }),
    'DNS sin etiqueta de ambiente': create('aws_route53_record', { ...dns, name: 'api.acme.cl' }),
    'DNS CAA': create('aws_route53_record', { ...dns, type: 'CAA' }),
    'DNS con allow_overwrite': create('aws_route53_record', { ...dns, allow_overwrite: true }),
    'alarma con acción de EC2': create('aws_cloudwatch_metric_alarm', { ...alarm, alarm_actions: ['arn:aws:automate:us-east-1:ec2:stop'] }),
    'alarma que invoca una Lambda': create('aws_cloudwatch_metric_alarm', { ...alarm, ok_actions: ['arn:aws:lambda:us-east-1:1:function:f'] }),
    'alarma con acciones desconocidas': create('aws_cloudwatch_metric_alarm', { ...alarm, alarm_actions: null }, { unknown: { alarm_actions: true } }),
    'DNS de un dominio .dev': create('aws_route53_record', { ...dns, name: 'www.acme.dev' }),
    'DNS de un dominio .dev con punto final': create('aws_route53_record', { ...dns, name: 'www.acme.dev.' }),
    'DNS que cambia de tipo': update('aws_route53_record', dns, { ...dns, type: 'CNAME' }),
    'DNS que cambia de set_identifier': update('aws_route53_record', { ...dns, set_identifier: 'a' }, { ...dns, set_identifier: 'b' }),
    'quita la retención de logs': update('aws_cloudwatch_log_group', logs(7), logs(0)),
    'cambia la clave de cifrado de logs': update('aws_cloudwatch_log_group', logs(7), { ...logs(7), kms_key_id: 'arn:aws:kms:us-east-1:1:key/a' }),
    'clave de cifrado de logs desconocida': update('aws_cloudwatch_log_group', logs(7), logs(7), { unknown: { kms_key_id: true } }),
    'baja la retención 30→7': update('aws_cloudwatch_log_group', logs(30), logs(7)),
    'baja la retención sin límite→7': update('aws_cloudwatch_log_group', logs(0), logs(7)),
  };
  for (const [name, changes] of Object.entries(cases)) test(name, () => assert.equal(verdict(changes), 'human'));

  test('SNS con política en la configuración', () => {
    const c = config([res('aws_sns_topic', { expressions: { policy: { constant_value: '{}' } } })]);
    assert.equal(verdict(create('aws_sns_topic', { name: 't' }, { unknown: { policy: true } }), { configuration: c }), 'human');
  });
});

describe('classifyPlan: hallazgos de la revisión', () => {
  const human = {
    'prod en alarm_name': create('aws_cloudwatch_metric_alarm', { ...alarm, alarm_name: 'acme-production-api' }),
    'prod en identifier, solo tags': update('aws_db_instance', { identifier: 'x-prod', tags: {} }, { identifier: 'x-prod', tags: { a: '1' } }),
    'prod en el tag Environment': update('aws_security_group', { ...sg, tags: { Environment: 'prod' } }, { ...sg, tags: { Environment: 'prod', a: '2' } }),
  };
  for (const [name, changes] of Object.entries(human)) test(name, () => assert.equal(verdict(changes), 'human'));

  // En un plan real allow_overwrite sale «desconocido» aunque nadie lo escriba: manda la configuración.
  for (const [type, key, after] of [['aws_ssm_parameter', 'overwrite', ssm], ['aws_route53_record', 'allow_overwrite', dns]]) {
    const run_ = (expressions) => verdict(create(type, after, { unknown: { [key]: true } }), { configuration: config([res(type, { expressions })]) });
    test(`${key} escrito como expresión → human`, () => assert.equal(run_({ [key]: { references: ['var.x'] } }), 'human'));
    test(`${key} sin escribir → auto`, () => assert.equal(run_({}), 'auto'));
    test(`${key} = false → auto`, () => assert.equal(run_({ [key]: { constant_value: false } }), 'auto'));
    test(`${key} desconocido sin configuración → human`, () => assert.equal(verdict(create(type, after, { unknown: { [key]: true } })), 'human'));
  }

  test('un valor SSM «production» no convierte el parámetro en prod', () => {
    assert.equal(verdict(create('aws_ssm_parameter', { ...ssm, value: 'production' })), 'auto');
  });

  for (const key of ['profile', 'shared_config_files', 'shared_credentials_files']) {
    test(`proveedor con ${key} → human`, () => {
      const c = config([], { provider_config: { aws: { full_name: AWS, expressions: { [key]: { constant_value: 'x' } } } } });
      assert.equal(verdict(create('aws_ssm_parameter', ssm), { configuration: c }), 'human');
    });
  }
});

describe('classifyPlan: motivos globales', () => {
  const ok = create('aws_ssm_parameter', ssm);
  const nested = (resources) => ({ module_calls: { app: { module: { module_calls: { inner: { module: { resources } } } } } } });
  const cases = {
    'provisioner en un módulo anidado': { configuration: config([], { root_module: nested([res('aws_ssm_parameter', { provisioners: [{ type: 'local-exec' }] })]) }) },
    'data external': { configuration: config([res('external', { mode: 'data' })]) },
    'data http': { configuration: config([res('http', { mode: 'data' })]) },
    'otro proveedor': { configuration: config([], { provider_config: { random: { full_name: 'registry.opentofu.org/hashicorp/random' } } }) },
    'plan incompleto': { complete: false },
    'cambios diferidos': { deferred_changes: [{}] },
    'sin configuración': { configuration: undefined },
  };
  for (const [name, extra] of Object.entries(cases)) {
    test(name, () => {
      const r = classifyPlan(plan(ok, extra));
      assert.equal(r.verdict, 'human');
      assert.ok(r.global.length > 0);
    });
  }
});

describe('classifyPlan: forma', () => {
  test('planes que no se entienden lanzan PlanError', () => {
    for (const bad of [{ format_version: '2.0' }, { format_version: '1.2', errored: true }, { format_version: '1.2', resource_changes: {} }, {}, null]) {
      assert.throws(() => classifyPlan(bad), PlanError);
    }
  });

  test('cada cambio lleva sus motivos', () => {
    const r = classifyPlan(plan([...create('aws_ssm_parameter', ssm), ...create('aws_iam_role', { name: 'r' })]));
    assert.deepEqual(r.changes[0].reasons, []);
    assert.ok(r.changes[1].reasons.length > 0);
  });
});

const gate = async (content, args = []) => {
  const dir = mkdtempSync(join(tmpdir(), 'plan-gate-'));
  const file = join(dir, 'plan.json');
  if (content !== null) writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  let stdout = ''; let stderr = '';
  const code = await run([file, ...args], { cwd: dir, env: {}, stdout: { write: (t) => { stdout += t; } }, stderr: { write: (t) => { stderr += t; } } });
  rmSync(dir, { recursive: true, force: true });
  return { code, stdout, stderr };
};

describe('digest', () => {
  const two = [...create('aws_ssm_parameter', ssm), ...create('aws_cloudwatch_log_group', logs(7))];
  const prov = (command) => ({ configuration: config([res('aws_ssm_parameter', { provisioners: [{ type: 'local-exec', expressions: { command: { constant_value: command } } }] })]) });

  test('no depende del orden', () => {
    const reordered = [...two].reverse().map((r) => ({ ...r, change: Object.fromEntries(Object.entries(r.change).reverse()) }));
    assert.equal(digest(plan(reordered)), digest(plan(two)));
    assert.match(digest(plan(two)), /^[0-9a-f]{64}$/);
  });

  test('cambia con un valor nuevo', () => {
    assert.notEqual(digest(plan(create('aws_ssm_parameter', { ...ssm, value: 'otro' }))), digest(plan(create('aws_ssm_parameter', ssm))));
  });

  test('cambia con el comando de un provisioner', () => {
    assert.notEqual(digest(plan(two, prov('echo a'))), digest(plan(two, prov('echo b'))));
  });
});

describe('digest atado al código', () => {
  test('--tree cambia el digest: otro código de infra no reutiliza la aprobación', async () => {
    const p = plan(create('aws_iam_role', { name: 'r' }));
    const a = JSON.parse((await gate(p, ['--tree', 'aaa', '--json'])).stdout).digest;
    assert.equal((await gate(p, ['--tree', 'aaa', '--approve', a])).code, 0);
    assert.equal((await gate(p, ['--tree', 'bbb', '--approve', a])).code, 4);
  });
});

describe('harness plan-gate', () => {
  const allowed = plan(create('aws_ssm_parameter', ssm));
  const denied = plan(create('aws_iam_role', { name: 'r' }));

  test('permitido sale con 0 y human con 4', async () => {
    assert.equal((await gate(allowed)).code, 0);
    const r = await gate(denied);
    assert.equal(r.code, 4);
    assert.match(r.stdout, /^digest: [0-9a-f]{64}$/m);
    assert.match(r.stdout, /aws_iam_role\.x \(create\): /);
  });

  test('solo el digest exacto aprueba', async () => {
    const ok = await gate(denied, ['--approve', digest(denied), '--json']);
    assert.equal(ok.code, 0);
    assert.equal(JSON.parse(ok.stdout).approved, true);
    assert.equal((await gate(denied, ['--approve', digest(allowed)])).code, 4);
    assert.equal((await gate(denied, ['--approve', ''])).code, 4);
  });

  test('permisos: rutina en auto, completos solo con el digest, nada si espera', async () => {
    const perms = async (p, args = []) => {
      const text = /^permisos: (.*)$/m.exec((await gate(p, args)).stdout)?.[1] ?? null;
      assert.equal(JSON.parse((await gate(p, [...args, '--json'])).stdout).permissions, text);
      return text;
    };
    assert.equal(await perms(allowed), 'rutina');
    assert.equal(await perms(allowed, ['--approve', digest(denied)]), 'rutina');
    assert.equal(await perms(allowed, ['--approve', digest(allowed)]), 'completos');
    assert.equal(await perms(denied), null);
    assert.equal(await perms(denied, ['--approve', digest(denied)]), 'completos');
  });

  test('un plan ilegible sale con 1 aunque se apruebe', async () => {
    const errored = { ...denied, errored: true };
    for (const content of [null, 'no es json S3CR3T0', errored]) {
      const r = await gate(content, ['--approve', digest(denied)]);
      assert.equal(r.code, 1);
      assert.ok(!r.stderr.includes('S3CR3T0'));
    }
  });

  test('sin archivo es error de uso', async () => {
    assert.equal(await run([], { cwd: '.', env: {}, stdout: { write() {} }, stderr: { write() {} } }), 2);
  });

  test('no imprime valores del plan', async () => {
    const secret = plan(create('aws_ssm_parameter', { ...ssm, type: 'SecureString', value: 'S3CR3T0' }));
    for (const args of [[], ['--json']]) assert.ok(!(await gate(secret, args)).stdout.includes('S3CR3T0'));
  });

  test('plan real de OpenTofu', async () => {
    const file = fileURLToPath(new URL('../fixtures/tofu-plan/plan.json', import.meta.url));
    const r = await gate(readFileSync(file, 'utf8'), ['--json']);
    assert.equal(r.code, 4);
    const out = JSON.parse(r.stdout);
    assert.deepEqual(out.global, []);
    const reasons = Object.fromEntries(out.changes.map((c) => [c.address, c.reasons]));
    for (const a of ['aws_ssm_parameter.ok', 'aws_cloudwatch_log_group.ok', 'aws_route53_record.ok', 'aws_sns_topic.ok']) assert.deepEqual(reasons[a], [], a);
    for (const a of ['aws_iam_role.no', 'aws_ssm_parameter.secure']) assert.ok(reasons[a].length > 0, a);
  });
});
