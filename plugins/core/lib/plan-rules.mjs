// Clasifica el JSON de `tofu show -json <plan>` (acuerdo §32 S6): qué cambios de infraestructura se pueden
// aplicar sin una persona. Lista de lo permitido; lo que no se reconoce espera. Las reglas viven solo aquí:
// nada del repo de infra puede ampliarlas.
export class PlanError extends Error {}

const PROVIDER = /\/hashicorp\/aws$/;
const PROD = /(^|[^a-z])prod(uction)?([^a-z]|$)/i;
const TAGS = new Set(['tags', 'tags_all']);
// Atributos que identifican un recurso, además de `name`: alarm_name, identifier, bucket, function_name…
const ID_KEY = /name|identifier|bucket|arn|^id$/;
const ID_TAGS = ['Name', 'Environment', 'Env', 'name', 'environment', 'env'];
// Con estos el proveedor puede ejecutar un programa (credential_process) o cambiar de cuenta.
const PROVIDER_CREDENTIALS = ['profile', 'shared_config_files', 'shared_credentials_files'];
const identity = (state) => (state ? [
  ...Object.entries(state).filter(([k]) => ID_KEY.test(k)).map(([, v]) => v),
  ...ID_TAGS.flatMap((k) => [state.tags?.[k], state.tags_all?.[k]]),
] : []).filter((v) => typeof v === 'string');
const DNS_TYPES = new Set(['A', 'AAAA', 'CNAME']);

const anyUnknown = (v) => v === true || (Boolean(v) && typeof v === 'object' && Object.values(v).some(anyUnknown));
const unknown = (change, key) => anyUnknown(change.after_unknown?.[key]);
export const canonical = (v) => (Array.isArray(v)
  ? `[${v.map(canonical).join(',')}]`
  : v && typeof v === 'object'
    ? `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
    : JSON.stringify(v ?? null));

const need = (change, keys) => keys.filter((k) => unknown(change, k)).map((k) => `«${k}» no se conoce hasta aplicar`);

// Son opcionales y calculados: sin escribirlos pueden salir «desconocidos», así que manda lo que dice la configuración.
const mayOverwrite = (change, conf, key) => {
  if (change.after?.[key] === true) return true;
  const written = conf?.expressions?.[key];
  if (written) return written.constant_value !== false;
  return !conf && unknown(change, key);
};

/** Tipos permitidos: cada regla devuelve los motivos que impiden aplicar solo (vacío = permitido). */
const RULES = {
  aws_ssm_parameter(change, conf) {
    const { before, after } = change;
    const out = need(change, ['name', 'type']);
    if ([before, after].some((s) => s && !['String', 'StringList'].includes(s.type))) out.push('solo parámetros String o StringList');
    if (mayOverwrite(change, conf, 'overwrite')) out.push('overwrite pisa un parámetro que ya existe');
    return out;
  },
  aws_cloudwatch_log_group(change) {
    const { before, after } = change;
    const out = need(change, ['name', 'retention_in_days']);
    const days = (s) => s?.retention_in_days || Infinity; // 0 o ausente = sin límite
    if (before && days(after) < days(before)) out.push('baja la retención de logs');
    if (before && days(before) !== Infinity && days(after) === Infinity) out.push('quita la retención de logs');
    if (before && (unknown(change, 'kms_key_id') || (before.kms_key_id || null) !== (after?.kms_key_id || null))) out.push('cambia la clave de cifrado de los logs');
    return out;
  },
  aws_cloudwatch_metric_alarm(change) {
    const keys = ['alarm_actions', 'ok_actions', 'insufficient_data_actions'];
    const out = need(change, keys);
    if (keys.some((k) => (change.after?.[k] ?? []).some((a) => !String(a).startsWith('arn:aws:sns:')))) out.push('solo alarmas cuyas acciones avisan por SNS');
    return out;
  },
  aws_sns_topic(change, conf) {
    const out = need(change, ['name']);
    const policy = change.after?.policy ?? null;
    if (!conf || conf.expressions?.policy || (policy !== null && policy !== change.before?.policy)) out.push('política de acceso del tópico');
    return out;
  },
  aws_route53_record(change, conf) {
    const { before, after } = change;
    const out = need(change, ['name', 'type']);
    if ([before, after].some((s) => s && !DNS_TYPES.has(s.type))) out.push('solo registros A, AAAA o CNAME');
    if (mayOverwrite(change, conf, 'allow_overwrite')) out.push('allow_overwrite pisa un registro que ya existe');
    // El proveedor borra y vuelve a crear el registro.
    if (before && ['type', 'set_identifier'].some((k) => (before[k] || null) !== (after?.[k] || null))) out.push('cambia el tipo o el set_identifier del registro');
    // «dev» al final es el dominio .dev, no un ambiente.
    const labels = String(after?.name ?? '').replace(/\.$/, '').split('.');
    if (!labels.includes('staging') && !labels.slice(0, -1).includes('dev')) out.push('el nombre no tiene la etiqueta staging o dev');
    return out;
  },
};

/** Tipos que se pueden aplicar solos. La sesión de rutina de infra-apply.yml debe tener permiso para cada uno. */
export const ROUTINE_TYPES = Object.keys(RULES);

const onlyTags = ({ actions, before, after, after_unknown: u }) => {
  if (actions.join() !== 'update' || !before || !after) return false;
  const rest = (s) => canonical(Object.fromEntries(Object.entries(s).filter(([k]) => !TAGS.has(k))));
  return rest(before) === rest(after) && !Object.entries(u ?? {}).some(([k, v]) => !TAGS.has(k) && anyUnknown(v));
};

/** Recursos de la configuración, con su dirección completa sin índices. */
export function configResources(plan) {
  const out = [];
  const visit = (mod, prefix) => {
    for (const r of mod?.resources ?? []) out.push({ ...r, address: `${prefix}${r.address}` });
    for (const [name, call] of Object.entries(mod?.module_calls ?? {})) visit(call.module, `${prefix}module.${name}.`);
  };
  visit(plan.configuration?.root_module, '');
  return out;
}

const listed = (r) => !['no-op', 'read'].includes(r.change.actions.join()) || r.change.importing || r.previous_address;

function reasonsFor(r, conf) {
  const { actions } = r.change;
  const out = [];
  if (!['create', 'update'].includes(actions.join())) out.push(`la acción «${actions.join('+')}» no se aplica sola`);
  if (r.change.importing) out.push('importa un recurso existente');
  if (r.previous_address) out.push('cambia la dirección de un recurso');
  if ([r.address, ...identity(r.change.before), ...identity(r.change.after)].some((s) => PROD.test(s))) out.push('es de prod');
  if (out.length) return out;
  if (!ROUTINE_TYPES.includes(r.type)) return [`el tipo ${r.type} no está en la lista de lo permitido`];
  return onlyTags(r.change) ? out : RULES[r.type](r.change, conf);
}

function globalReasons(plan, resources) {
  const out = new Set();
  if (!plan.configuration?.root_module) out.add('el plan no trae la configuración');
  for (const r of resources) {
    if (r.provisioners?.length) out.add(`provisioner en ${r.address}`);
    if (r.mode === 'data' && ['external', 'http'].includes(r.type)) out.add(`data source ${r.type} en ${r.address}`);
  }
  for (const p of Object.values(plan.configuration?.provider_config ?? {})) {
    for (const key of PROVIDER_CREDENTIALS) if (p.expressions?.[key]) out.add(`el proveedor ${p.name ?? 'aws'} define ${key}`);
  }
  const providers = [
    ...Object.values(plan.configuration?.provider_config ?? {}).map((p) => p.full_name),
    ...(plan.resource_changes ?? []).map((r) => r.provider_name),
  ];
  for (const p of providers) if (p && !PROVIDER.test(p)) out.add(`proveedor distinto de hashicorp/aws: ${p}`);
  if (plan.complete === false) out.add('el plan está incompleto');
  if (plan.deferred_changes?.length) out.add('hay cambios diferidos');
  if (plan.action_invocations?.length) out.add('el plan invoca acciones');
  return [...out];
}

/** Veredicto del plan: { verdict: 'auto'|'human', changes: [{address, actions, reasons}], global: [] }. */
export function classifyPlan(plan) {
  if (!/^1\./.test(plan?.format_version ?? '')) throw new PlanError(`Formato de plan desconocido: ${plan?.format_version ?? 'sin format_version'}.`);
  if (plan.errored === true) throw new PlanError('El plan terminó con errores.');
  const all = plan.resource_changes ?? [];
  if (!Array.isArray(all) || all.some((r) => !Array.isArray(r?.change?.actions))) throw new PlanError('resource_changes no tiene el formato esperado.');
  const resources = configResources(plan);
  const byAddress = new Map(resources.map((r) => [r.address, r]));
  const changes = all.filter(listed).map((r) => ({
    address: r.address, actions: r.change.actions, reasons: reasonsFor(r, byAddress.get(String(r.address).replace(/\[[^\]]*\]/g, ''))),
  }));
  const global = globalReasons(plan, resources);
  return { verdict: global.length || changes.some((c) => c.reasons.length) ? 'human' : 'auto', changes, global };
}
