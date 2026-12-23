// harness env: variables de entorno de cada ambiente, generadas desde deploy/vars.yaml del repo de infra.
// Valores no secretos (outputs de OpenTofu o fijos) hacia variables de GitHub o deploy/envs/<ambiente>.env,
// más la documentación. Los secretos siguen en `harness secrets`.
import { existsSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { git } from '../lib/git.mjs';
import { loadProfile } from '../lib/engagement.mjs';
import { resolveProject } from '../lib/project.mjs';
import { appendAudit, redact } from '../lib/audit.mjs';
import { parseVars, VAR_ENVS } from '../lib/vars.mjs';
import { loadManifest } from './secrets.mjs';
import { originSlug } from './sync.mjs';
import { parseCli, UsageError } from './_util.mjs';

const HELP = `Uso: harness env <acción> [opciones]   (desde el repo de infra)

  status [--env E]          Declarado contra real: falta, difiere y sin declarar (sale 3 si algo falta o difiere)
  apply  [--env E]          Carga las variables que difieren y actualiza deploy/envs/<ambiente>.env (van por PR)
  docs   [--check]          Genera docs/variables.md (--check: sale 1 si está desactualizado)

Manifiesto: deploy/vars.yaml.
  tofu_dir: infra/tofu/providers/aws
  backend: { bucket: mi-bucket, region: us-east-1 }
  vars:
    - name: DEPLOY_INSTANCE_ID
      repos: [mi-api]
      env: staging                      # dev | staging | prod | all
      output: app.staging.instance_id   # ruta en \`tofu output -json\` (o value: fijo); format: "https://{}"
      file: deploy/envs/staging.env     # opcional: escribe en el archivo en vez de una variable de GitHub
      description: Instancia donde se despliega
dev, staging y prod van al environment de GitHub (prod → production); all va a nivel de repo y también lo lee prod.
\`apply\` usa el manifiesto y el backend.tf de origin/develop. Necesita sesión de AWS (AWS_PROFILE, SSO u OIDC).
Opciones: --dir <repo de infra>, --repos-dir <carpeta de los repos> (por defecto, los del perfil).
`;

const BASE = 'origin/develop';
const GH_ENV = { dev: 'dev', staging: 'staging', prod: 'production', all: null };
const FILE_VALUE_RE = /^[A-Za-z0-9_.,:/@%+=?~-]*$/; // load-env.sh hace `source`: nada de espacios, comillas ni $

function exec(bin, args, { env, cwd } = {}) {
  const r = spawnSync(bin, args, { encoding: 'utf8', cwd, env: { ...process.env, ...env }, maxBuffer: 16 * 1024 * 1024 });
  if (r.error) throw new Error(`No se pudo ejecutar ${bin}: ${r.error.message}`);
  return r;
}
const why = (r) => redact(r.stderr || r.stdout).trim().slice(0, 400);

/** Outputs del estado remoto. Usa un directorio temporal con solo el backend.tf de la base: no toca el repo. */
function tofuOutputs({ infra, manifest, ref, env }) {
  const bin = env.HARNESS_TOFU_BIN || 'tofu';
  const rel = `${manifest.tofuDir}/backend.tf`;
  const backendTf = ref ? git(['show', `${ref}:${rel}`], { cwd: infra, allowFail: true }) : (existsSync(join(infra, rel)) ? readFileSync(join(infra, rel), 'utf8') : null);
  if (backendTf === null) throw new Error(`No existe ${rel}${ref ? ` en ${ref}` : ''}.`);
  const dir = mkdtempSync(join(tmpdir(), 'harness-env-tofu-'));
  const cache = env.TF_PLUGIN_CACHE_DIR || join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'harness', 'tofu-plugins');
  mkdirSync(cache, { recursive: true });
  const tfEnv = { ...env, TF_PLUGIN_CACHE_DIR: cache, TF_IN_AUTOMATION: 'true' };
  try {
    writeFileSync(join(dir, 'backend.tf'), `${backendTf}\n`);
    const init = exec(bin, [`-chdir=${dir}`, 'init', '-input=false', ...Object.entries(manifest.backend).map(([k, v]) => `-backend-config=${k}=${v}`)], { env: tfEnv });
    if (init.status !== 0) throw new Error(`tofu init falló (¿sesión de AWS vencida? \`aws sso login\`): ${why(init)}`);
    const out = exec(bin, [`-chdir=${dir}`, 'output', '-json'], { env: tfEnv });
    if (out.status !== 0) throw new Error(`tofu output falló: ${why(out)}`);
    return JSON.parse(out.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function resolveValue(v, outputs) {
  let value = v.value;
  if (v.output !== null) {
    const [first, ...rest] = v.output.split('.');
    const o = outputs[first];
    if (o?.sensitive) throw new Error(`${v.name}: el output "${first}" es sensitive; no se copia a una variable.`);
    value = rest.reduce((acc, k) => acc?.[k], o?.value);
    if (value === undefined || value === null || value === '') throw new Error(`${v.name}: no existe el output "${v.output}" (¿falta aplicar la infra?).`);
    if (!['string', 'number', 'boolean'].includes(typeof value)) throw new Error(`${v.name}: el output "${v.output}" no es un valor simple.`);
  }
  const text = v.format ? v.format.replaceAll('{}', String(value)) : String(value);
  if (redact(text) !== text) throw new Error(`${v.name}: el valor parece un secreto; usa \`harness secrets\`.`);
  if (/[\r\n]/.test(text) || (v.file && !FILE_VALUE_RE.test(text))) throw new Error(`${v.name}: el valor tiene caracteres que no se puede escribir en ${v.file ?? 'una variable'}.`);
  return text;
}

const fileValue = (text, name) => new RegExp(`^${name}=(.*)$`, 'm').exec(text)?.[1];
const setLine = (text, name, value) => (fileValue(text, name) !== undefined
  ? text.replace(new RegExp(`^${name}=.*$`, 'm'), () => `${name}=${value}`)
  : `${text}${text && !text.endsWith('\n') ? '\n' : ''}${name}=${value}\n`);

/** Ruta local de cada repo del manifiesto: --repos-dir/<nombre> o el perfil. */
function repoDirs(names, { reposDir, env }) {
  let profileRepos = [];
  if (!reposDir) {
    const p = loadProfile(env);
    if (p.active && !p.error) profileRepos = resolveProject(p).repos;
  }
  return new Map(names.map((n) => {
    const dir = reposDir ? join(reposDir, n) : profileRepos.find((r) => r.name === n)?.path;
    if (!dir || !existsSync(join(dir, '.git'))) throw new UsageError(`No encuentro el repo ${n}: usa --repos-dir <carpeta> o declara project.repos en el perfil.`);
    return [n, dir];
  }));
}

function docsMarkdown(manifest, dirs) {
  const cell = (s) => String(s).replaceAll('|', '\\|');
  const rows = manifest.vars.flatMap((v) => v.repos.map((repo) => ({ ...v, repo })))
    .sort((a, b) => a.repo.localeCompare(b.repo) || a.name.localeCompare(b.name) || a.env.localeCompare(b.env));
  const where = (v) => (v.file ? `archivo \`${v.file}\`` : v.env === 'all' ? 'variable de GitHub (repo)' : `variable de GitHub (environment \`${GH_ENV[v.env]}\`)`);
  const source = (v) => (v.output !== null ? `output \`${v.output}\`${v.format ? ` como \`${v.format}\`` : ''}` : `fijo \`${v.value}\``);
  const secrets = [...dirs].sort(([a], [b]) => a.localeCompare(b)).flatMap(([repo, dir]) => {
    const m = loadManifest(dir);
    return m.errors.length ? [] : m.secrets.map((s) => `| \`${s.name}\` | ${repo} | ${s.envs.join(', ')} | ${s.source} | ${cell(s.description)} |`);
  });
  return `<!-- Generado por \`harness env docs\` desde deploy/vars.yaml. No editar a mano. -->
# Variables de entorno

## Configuración

| Variable | Repo | Ambiente | Origen | Destino | Descripción |
|---|---|---|---|---|---|
${rows.map((v) => `| \`${v.name}\` | ${v.repo} | ${v.env} | ${cell(source(v))} | ${where(v)} | ${cell(v.description)} |`).join('\n')}

## Secretos (solo nombres; los valores viven en SSM)

| Secreto | Repo | Ambientes | Origen | Descripción |
|---|---|---|---|---|
${secrets.join('\n')}
`;
}

export async function run(argv, ctx) {
  const out = ctx.stdout;
  try {
    const [action, ...rest] = argv;
    if (!action || action === '--help' || action === '-h') { out.write(HELP); return action ? 0 : 2; }
    if (!['status', 'apply', 'docs'].includes(action)) throw new UsageError(`Acción desconocida: ${action}`);
    const o = parseCli(rest, { env: { type: 'string' }, dir: { type: 'string' }, 'repos-dir': { type: 'string' }, check: { type: 'boolean' } });
    if (o.help) { out.write(HELP); return 0; }
    if (o.env && !VAR_ENVS.includes(o.env)) throw new UsageError(`--env debe ser ${VAR_ENVS.join(', ')}.`);
    const infra = resolve(ctx.cwd, o.dir ?? '.');
    const reposDir = o['repos-dir'] ? resolve(ctx.cwd, o['repos-dir']) : null;

    // apply lee lo revisado por PR; status prefiere lo mismo y, antes del primer merge, el árbol local.
    let ref = null; let text = null;
    if (action !== 'docs') {
      const fetch = exec('git', ['fetch', '-q', 'origin', 'develop'], { cwd: infra, env: ctx.env });
      if (fetch.status !== 0 && action === 'apply') throw new Error(`git fetch falló: ${why(fetch)}`);
      text = git(['show', `${BASE}:deploy/vars.yaml`], { cwd: infra, allowFail: true });
      if (text !== null) ref = BASE;
      else if (action === 'apply') throw new Error(`No existe deploy/vars.yaml en ${BASE}: mergea primero el PR que lo agrega.`);
    }
    if (text === null) {
      const f = join(infra, 'deploy', 'vars.yaml');
      if (!existsSync(f)) throw new UsageError(`No existe ${f}.`);
      text = readFileSync(f, 'utf8');
    }
    const manifest = parseVars(text);
    if (manifest.errors.length) throw new UsageError(manifest.errors.join('\n'));
    const dirs = repoDirs([...new Set(manifest.vars.flatMap((v) => v.repos))], { reposDir, env: ctx.env });

    if (action === 'docs') {
      const file = join(infra, 'docs', 'variables.md');
      const md = docsMarkdown(manifest, dirs);
      const current = existsSync(file) ? readFileSync(file, 'utf8') : null;
      if (o.check) { out.write(current === md ? 'docs/variables.md al día.\n' : 'docs/variables.md desactualizado: corre `harness env docs`.\n'); return current === md ? 0 : 1; }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, md);
      out.write(`Escrito ${file}\n`);
      return 0;
    }

    const selected = manifest.vars.filter((v) => !o.env || v.env === o.env);
    const owner = originSlug(infra)?.owner;
    const gh = ctx.env.HARNESS_GH_BIN || 'gh';
    const slugs = new Map();
    const slugOf = (repo) => {
      if (!slugs.has(repo)) {
        const s = originSlug(dirs.get(repo));
        if (!s || s.owner !== owner) throw new Error(`${repo}: su origin no es un repo de GitHub del mismo dueño que el de infra.`);
        slugs.set(repo, `${s.owner}/${s.name}`);
      }
      return slugs.get(repo);
    };
    const lists = new Map();
    const listed = (repo, ghEnv) => {
      const key = `${repo}|${ghEnv ?? ''}`;
      if (!lists.has(key)) {
        const r = exec(gh, ['variable', 'list', '-R', slugOf(repo), ...(ghEnv ? ['--env', ghEnv] : []), '--json', 'name,value'], { env: ctx.env });
        if (r.status !== 0) throw new Error(`No pude leer las variables de ${repo}${ghEnv ? ` (environment ${ghEnv}; si no existe, créalo en GitHub)` : ''}: ${why(r)}`);
        lists.set(key, new Map(JSON.parse(r.stdout).map((x) => [x.name, x.value])));
      }
      return lists.get(key);
    };

    // Todo se calcula antes de escribir: si un valor falla, no cambia nada.
    const outputs = selected.some((v) => v.output !== null) ? tofuOutputs({ infra, manifest, ref, env: ctx.env }) : {};
    const items = selected.flatMap((v) => {
      const value = resolveValue(v, outputs);
      return v.repos.map((repo) => {
        let current;
        if (v.file) {
          const path = join(dirs.get(repo), v.file);
          current = existsSync(path) ? fileValue(readFileSync(path, 'utf8'), v.name) : undefined;
        } else current = listed(repo, GH_ENV[v.env]).get(v.name);
        return { ...v, repo, value, current };
      });
    });
    const pending = items.filter((i) => i.current !== i.value);
    const dest = (i) => i.file ?? (GH_ENV[i.env] ? `environment ${GH_ENV[i.env]}` : 'repo');

    if (action === 'status') {
      for (const i of items) out.write(`${i.current === undefined ? 'falta' : i.current === i.value ? 'ok' : 'difiere'}\t${i.env}\t${i.repo}\t${i.name}\t${dest(i)}\t${i.current === i.value ? i.value : `${i.current ?? '—'} → ${i.value}`}\n`);
      const declared = new Set(manifest.vars.flatMap((v) => v.repos.map((r) => `${r}|${v.name}`)));
      for (const [key, vars] of lists) {
        const [repo, ghEnv] = key.split('|');
        const extra = [...vars.keys()].filter((name) => !declared.has(`${repo}|${name}`));
        if (extra.length) out.write(`sin declarar\t${repo}\t${ghEnv || 'repo'}\t${extra.sort().join(', ')}\n`);
      }
      return pending.length ? 3 : 0;
    }

    if (!pending.length) { out.write('Nada que aplicar: todo coincide con el manifiesto.\n'); return 0; }
    const touched = new Set();
    for (const i of pending) {
      if (i.file) {
        const path = join(dirs.get(i.repo), i.file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, setLine(existsSync(path) ? readFileSync(path, 'utf8') : '', i.name, i.value));
        touched.add(`${i.repo}/${i.file}`);
      } else {
        const ghEnv = GH_ENV[i.env];
        const r = exec(gh, ['variable', 'set', i.name, '-R', slugOf(i.repo), ...(ghEnv ? ['--env', ghEnv] : []), '--body', i.value], { env: ctx.env });
        if (r.status !== 0) throw new Error(`gh variable set ${i.name} en ${i.repo} falló: ${why(r)}`);
      }
      try { appendAudit({ ts: new Date().toISOString(), client: ctx.env?.HARNESS_CLIENT ?? 'default', kind: 'env', repo: i.repo, env: i.env, name: i.name, dest: dest(i) }, ctx.env); } catch { /* la bitácora no bloquea */ }
      out.write(`aplicada\t${i.env}\t${i.repo}\t${i.name}\t${dest(i)}\t${i.value}\n`);
    }
    if (touched.size) out.write(`Archivos modificados, súbelos por PR: ${[...touched].join(', ')}\n`);
    return 0;
  } catch (e) {
    ctx.stderr.write(`harness env: ${e.message}\n`);
    return e instanceof UsageError ? 2 : 1;
  }
}
