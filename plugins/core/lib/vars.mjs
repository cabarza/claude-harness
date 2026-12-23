// Manifiesto deploy/vars.yaml: qué variables existen, de dónde sale cada valor y dónde va (`harness env`).
import { parseYaml } from './yaml-lite.mjs';

export const VAR_ENVS = ['dev', 'staging', 'prod', 'all'];
const NAME_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
// Frenos e identidades del harness: cambiarlos desde una variable desarmaría el merge bot, la infra o el despliegue.
const RESERVED_RE = /^(MERGE_BOT_|INFRA_|HARNESS_|GITHUB_)|^DEPLOY_ENABLED$|^HUB_REPO$|_APP_CLIENT_ID$/;
const SECRET_RE = /SECRET|TOKEN|PASSWORD|PRIVATE_KEY/;
const PATH_RE = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/;
const safeRelative = (p) => typeof p === 'string' && /^[A-Za-z0-9_./-]+$/.test(p) && !p.startsWith('/') && !p.split('/').includes('..');

export function parseVars(text) {
  let doc;
  try { doc = parseYaml(text); } catch (e) { return { tofuDir: null, backend: {}, vars: [], errors: [`vars.yaml inválido: ${e.message}`] }; }
  const errors = [];
  const tofuDir = doc.tofu_dir ? String(doc.tofu_dir) : null;
  if (tofuDir !== null && !safeRelative(tofuDir)) errors.push('tofu_dir debe ser una ruta relativa dentro del repo.');
  const backend = {};
  for (const [k, v] of Object.entries(doc.backend ?? {})) {
    if (!['bucket', 'region', 'key'].includes(k) || !/^[A-Za-z0-9_./-]+$/.test(String(v))) errors.push(`backend.${k} no válido (bucket, region o key).`);
    else backend[k] = String(v);
  }
  const seen = new Set();
  const vars = (Array.isArray(doc.vars) ? doc.vars : []).map((v, i) => {
    const name = String(v?.name ?? '');
    const at = `vars[${i}] (${name || 'sin name'})`;
    const fail = (msg) => errors.push(`${at}: ${msg}`);
    const repos = Array.isArray(v?.repos) ? v.repos.map(String) : [];
    const env = String(v?.env ?? '');
    const output = v?.output === undefined || v.output === null ? null : String(v.output);
    const value = v?.value === undefined || v.value === null ? null : String(v.value);
    const format = v?.format ? String(v.format) : null;
    const file = v?.file ? String(v.file) : null;
    if (!NAME_RE.test(name)) fail('name inválido (MAYÚSCULAS, dígitos y _).');
    else if (RESERVED_RE.test(name)) fail('nombre reservado: es un freno o una identidad del harness y lo cambia una persona.');
    else if (SECRET_RE.test(name)) fail('parece un secreto: va en deploy/secrets.yaml (`harness secrets`).');
    if (!repos.length || !repos.every((r) => /^[A-Za-z0-9_.-]+$/.test(r))) fail('repos debe listar al menos un repo.');
    if (!VAR_ENVS.includes(env)) fail(`env debe ser ${VAR_ENVS.join(', ')}.`);
    if ((output === null) === (value === null)) fail('define output o value, solo uno.');
    if (output !== null && !PATH_RE.test(output)) fail('output debe ser una ruta como app.staging.id.');
    if (format !== null && !format.includes('{}')) fail('format debe contener {}.');
    if (file !== null && file !== `deploy/envs/${env}.env`) fail(`file solo puede ser deploy/envs/${env === 'all' || !VAR_ENVS.includes(env) ? '<env>' : env}.env, con env dev, staging o prod.`);
    for (const r of repos) {
      const key = `${r}|${env}|${file ?? ''}|${name}`;
      if (seen.has(key)) fail(`declaración duplicada para ${r}.`);
      seen.add(key);
    }
    return { name, repos, env, output, value, format, file, description: v?.description ? String(v.description) : '' };
  });
  if (vars.some((v) => v.output !== null) && !tofuDir) errors.push('Falta tofu_dir: hay variables que salen de un output.');
  return { tofuDir, backend, vars, errors };
}
