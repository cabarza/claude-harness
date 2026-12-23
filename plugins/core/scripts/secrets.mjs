// harness secrets: ciclo de vida de los secretos de cada repo (acuerdo §32 S3-S5).
// El agente nunca ve un valor: `generate` crea el secreto y lo escribe directo en SSM (SecureString);
// `set` lo ingresa una persona por un prompt de terminal sin eco; `status` y `request` solo
// consultan que exista, nunca lo descifran.
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { parseYaml } from '../lib/yaml-lite.mjs';
import { loadProfile } from '../lib/engagement.mjs';
import { resolveProject, repoForPath } from '../lib/project.mjs';
import { appendAudit, redact } from '../lib/audit.mjs';
import { parseCli, UsageError, writeJson } from './_util.mjs';

const HELP = `Uso: harness secrets <acción> [opciones]

  status  [--env E] [--offline] [--json]  Qué secretos del manifiesto existen en SSM (sin descifrar)
  request [--env E]                       Lista los secretos externos que faltan y cómo ingresarlos (sale 3 si falta alguno)
  generate [NOMBRE] [--env E] [--rotate]  Crea los secretos "generated" que faltan, con valor aleatorio, directo a SSM (el valor no se imprime)
  set NOMBRE --env E                      SOLO UNA PERSONA, en su terminal: pide el valor sin eco y lo guarda en SSM

Manifiesto: deploy/secrets.yaml del repo.
  project_slug: miproyecto        # opcional; por defecto, el nombre del proyecto del perfil
  secrets:
    - { name: JWT_SECRET,      source: generated, bytes: 48, envs: [staging, prod] }
    - { name: MP_ACCESS_TOKEN, source: external,  envs: [staging, prod], description: Token de Mercado Pago }
Ruta en SSM: /<proyecto>/<ambiente>/<repo>/<NOMBRE> (SecureString con la clave KMS alias/<proyecto>-<ambiente>).
Opciones comunes: --repo <nombre> (por defecto, el del perfil), --dir <ruta del repo>, --region <r>.
Credenciales de AWS: las del entorno (AWS_PROFILE, OIDC o SSO); el binario es \`aws\` (HARNESS_AWS_BIN lo reemplaza).
`;

export const NAME_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
export const ENV_RE = /^[a-z][a-z0-9-]{1,19}$/;
const SOURCES = ['generated', 'external'];

/** Lee y valida deploy/secrets.yaml. Devuelve {secrets[], projectSlug, errors[]}. */
export function loadManifest(dir) {
  const file = join(dir, 'deploy', 'secrets.yaml');
  if (!existsSync(file)) return { secrets: [], projectSlug: null, errors: [`No existe ${file}.`] };
  let doc;
  try { doc = parseYaml(readFileSync(file, 'utf8')); } catch (e) { return { secrets: [], projectSlug: null, errors: [`secrets.yaml inválido: ${e.message}`] }; }
  const errors = [];
  const list = Array.isArray(doc.secrets) ? doc.secrets : [];
  const secrets = list.map((s, i) => {
    const name = String(s?.name ?? '');
    const source = String(s?.source ?? '');
    const envs = Array.isArray(s?.envs) ? s.envs.map(String) : [];
    if (!NAME_RE.test(name)) errors.push(`secrets[${i}]: nombre inválido "${name}" (MAYÚSCULAS, dígitos y _).`);
    if (!SOURCES.includes(source)) errors.push(`secrets[${i}] (${name}): source debe ser ${SOURCES.join(' o ')}.`);
    if (!envs.length) errors.push(`secrets[${i}] (${name}): faltan envs.`);
    for (const e of envs) if (!ENV_RE.test(e)) errors.push(`secrets[${i}] (${name}): ambiente inválido "${e}".`);
    const bytes = s?.bytes === undefined ? 48 : Number(s.bytes);
    if (source === 'generated' && !(bytes >= 16 && bytes <= 256)) errors.push(`secrets[${i}] (${name}): bytes entre 16 y 256.`);
    return { name, source, envs, bytes, description: s?.description ? String(s.description) : '' };
  });
  const names = secrets.map((s) => s.name);
  for (const d of new Set(names.filter((n, i) => names.indexOf(n) !== i))) errors.push(`Secreto duplicado: ${d}.`);
  return { secrets, projectSlug: doc.project_slug ? String(doc.project_slug) : null, errors };
}

export const ssmPath = ({ slug, env, repo, name }) => `/${slug}/${env}/${repo}/${name}`;
const kmsAlias = (slug, env) => `alias/${slug}-${env}`;

/** Binario de aws con región y perfil del entorno. Las pruebas lo reemplazan con HARNESS_AWS_BIN. */
function awsCall(args, { env, region }) {
  const bin = env.HARNESS_AWS_BIN || 'aws';
  const full = [...args, ...(region ? ['--region', region] : []), '--output', 'json'];
  const r = spawnSync(bin, full, { encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 8 * 1024 * 1024 });
  return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error };
}

/** ¿Existe el parámetro? Usa describe-parameters: no devuelve el valor ni su ciphertext. */
export function exists(path, opts) {
  const r = awsCall(['ssm', 'describe-parameters', '--parameter-filters', `Key=Name,Option=Equals,Values=${path}`], opts);
  if (r.error) throw new Error(`No se pudo ejecutar aws: ${r.error.message}`);
  if (r.code !== 0) throw new Error(`aws ssm describe-parameters falló: ${redact(r.stderr).trim().slice(0, 300)}`);
  try { return (JSON.parse(r.stdout).Parameters ?? []).length > 0; } catch { throw new Error('Respuesta de aws no interpretable.'); }
}

/**
 * Escribe el valor vía --cli-input-json: nunca viaja por argv ni queda en el historial. Tiene que ser un archivo
 * regular: AWS CLI lo lee dos veces, así que /dev/stdin falla (socket de Node: ENXIO; tubería: JSON vacío).
 * Va en un directorio 0700 (en memoria si hay XDG_RUNTIME_DIR) y se borra siempre.
 */
function put({ path, value, key, overwrite }, opts) {
  const body = JSON.stringify({ Name: path, Value: value, Type: 'SecureString', KeyId: key, Overwrite: overwrite, Description: 'Gestionado por harness secrets' });
  const dir = mkdtempSync(join(opts.env.XDG_RUNTIME_DIR || tmpdir(), 'harness-secret-'));
  let r;
  try {
    const file = join(dir, 'input.json');
    writeFileSync(file, body, { mode: 0o600, flag: 'wx' });
    r = awsCall(['ssm', 'put-parameter', '--cli-input-json', `file://${file}`], opts);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (r.error) throw new Error(`No se pudo ejecutar aws: ${r.error.message}`);
  if (r.code !== 0) throw new Error(`aws ssm put-parameter falló: ${redact(r.stderr).split(value).join('***').trim().slice(0, 300)}`);
}

function audit(ctx, entry) {
  try { appendAudit({ ts: new Date().toISOString(), client: ctx.env?.HARNESS_CLIENT ?? 'default', kind: 'secrets', ...entry }, ctx.env); } catch { /* la bitácora no bloquea */ }
}

/** Lee un valor sin eco desde la terminal. Falla si no hay TTY: así el agente no puede usarlo. */
export function promptHidden(label, stdin = process.stdin, stderr = process.stderr) {
  if (!stdin.isTTY || !stderr.isTTY) throw new UsageError('`set` solo se ejecuta en una terminal interactiva de una persona (no por el agente).');
  return new Promise((resolveValue) => {
    stderr.write(label);
    let buf = '';
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    const onData = (ch) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n' || c === '\u0004') { stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); stderr.write('\n'); return resolveValue(buf); }
        if (c === '\u0003') { stdin.setRawMode(false); stderr.write('\n'); process.exit(130); }
        if (c === '\u007f') buf = buf.slice(0, -1); else buf += c;
      }
    };
    stdin.on('data', onData);
  });
}

function context(opts, ctx) {
  const dir = opts.dir ?? ctx.cwd;
  const manifest = loadManifest(dir);
  if (manifest.errors.length) throw new UsageError(manifest.errors.join('\n'));
  let profile = null;
  try { profile = loadProfile(ctx.env); } catch { /* sin perfil: se exige --repo y project_slug */ }
  const project = profile ? resolveProject(profile) : null;
  const slug = manifest.projectSlug ?? (project?.name ? slugify(project.name) : null);
  const repo = opts.repo ?? (project ? repoForPath(project, dir)?.name : null);
  if (!slug) throw new UsageError('Falta project_slug en deploy/secrets.yaml (o un perfil con project.name).');
  if (!repo) throw new UsageError('No pude deducir el repo: usa --repo <nombre>.');
  return { manifest, slug, repo, region: opts.region ?? ctx.env.AWS_REGION ?? ctx.env.AWS_DEFAULT_REGION ?? null };
}

const slugify = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

function targets(manifest, { name, env }) {
  const out = [];
  for (const s of manifest.secrets) {
    if (name && s.name !== name) continue;
    for (const e of s.envs) if (!env || e === env) out.push({ ...s, env: e });
  }
  if (name && !out.length) throw new UsageError(`"${name}" no está en el manifiesto${env ? ` para ${env}` : ''}.`);
  return out;
}

export async function run(argv, ctx) {
  const out = ctx.stdout; const err = ctx.stderr;
  try {
    const [action, ...rest] = argv;
    if (!action || action === '--help' || action === '-h') { out.write(HELP); return action ? 0 : 2; }
    const positional = rest.filter((a, i) => !a.startsWith('-') && !['--env', '--repo', '--dir', '--region'].includes(rest[i - 1]));
    const name = positional[0] ?? null;
    const o = parseCli(rest.filter((a) => a !== name), {
      env: { type: 'string' }, repo: { type: 'string' }, dir: { type: 'string' }, region: { type: 'string' },
      offline: { type: 'boolean' }, json: { type: 'boolean' }, rotate: { type: 'boolean' },
    });
    if (o.help) { out.write(HELP); return 0; }
    if (o.env && !ENV_RE.test(o.env)) throw new UsageError(`Ambiente inválido: ${o.env}`);
    if (!['status', 'request', 'generate', 'set'].includes(action)) throw new UsageError(`Acción desconocida: ${action}`);
    const c = context(o, ctx);
    const aws = { env: ctx.env, region: c.region };
    const rows = targets(c.manifest, { name, env: o.env }).map((t) => ({ ...t, path: ssmPath({ slug: c.slug, env: t.env, repo: c.repo, name: t.name }) }));

    if (action === 'status' || action === 'request') {
      for (const r of rows) r.present = o.offline ? null : exists(r.path, aws);
      if (action === 'status') {
        if (o.json) writeJson(out, rows.map(({ name: n, source, env, path, present }) => ({ name: n, source, env, path, present })));
        else for (const r of rows) out.write(`${r.present === null ? '?' : r.present ? '✔' : '✘'}\t${r.env}\t${r.name}\t${r.source}\t${r.path}\n`);
        return rows.some((r) => r.present === false) ? 3 : 0;
      }
      const missing = rows.filter((r) => r.source === 'external' && !r.present);
      const gen = rows.filter((r) => r.source === 'generated' && !r.present);
      if (gen.length) out.write(`Generables pendientes (el agente los crea con \`harness secrets generate\`): ${gen.map((r) => `${r.name}@${r.env}`).join(', ')}\n`);
      if (!missing.length) { out.write('No faltan secretos externos.\n'); return 0; }
      out.write('Faltan secretos externos. Ejecútalos tú, en tu terminal (el valor no pasa por el agente):\n\n');
      for (const r of missing) out.write(`  harness secrets set ${r.name} --env ${r.env}${c.repo ? ` --repo ${c.repo}` : ''}   # ${r.description || 'sin descripción'}\n`);
      return 3;
    }

    if (action === 'generate') {
      let made = 0;
      for (const r of rows.filter((x) => x.source === 'generated')) {
        const present = exists(r.path, aws);
        if (present && !o.rotate) continue;
        put({ path: r.path, value: randomBytes(r.bytes).toString('base64url'), key: kmsAlias(c.slug, r.env), overwrite: present }, aws);
        audit(ctx, { action: present ? 'rotate' : 'generate', path: r.path });
        out.write(`${present ? 'rotado' : 'creado'}\t${r.env}\t${r.name}\n`);
        made++;
      }
      if (!made) out.write('Nada que generar: todos los secretos generables existen.\n');
      return 0;
    }

    // set: solo una persona
    if (!name || !o.env) throw new UsageError('Uso: harness secrets set NOMBRE --env <ambiente>');
    const [t] = rows;
    if (t.source !== 'external') throw new UsageError(`${t.name} es "generated": lo crea \`harness secrets generate\`.`);
    const read = ctx.readSecret ?? ((label) => promptHidden(label));
    const value = String(await read(`Valor de ${t.name} (${t.env}): `)).replace(/[\r\n]+$/, '');
    if (!value) throw new UsageError('Valor vacío: no se guardó nada.');
    const present = exists(t.path, aws);
    put({ path: t.path, value, key: kmsAlias(c.slug, t.env), overwrite: present }, aws);
    audit(ctx, { action: present ? 'replace' : 'set', path: t.path });
    out.write(`${present ? 'reemplazado' : 'guardado'}\t${t.env}\t${t.name}\t${t.path}\n`);
    return 0;
  } catch (e) {
    err.write(`harness secrets: ${e.message}\n`);
    return e instanceof UsageError ? 2 : 1;
  }
}
