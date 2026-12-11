// harness scaffold: copia las plantillas del harness a un repo (acuerdo §22, /engagement-init --greenfield).
// Determinista: no sobrescribe archivos existentes (salvo fusionar package.json) y reporta lo omitido.
import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync, chmodSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { walk, toPosix } from './_util.mjs';
import { loadProfile } from '../lib/engagement.mjs';
import { resolveProject, repoForPath, reposByRole } from '../lib/project.mjs';

const TEMPLATES = join(dirname(fileURLToPath(import.meta.url)), '..', 'templates');
const PLUGIN_VERSION = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '.claude-plugin', 'plugin.json'), 'utf8')).version;
export const TYPES = ['nest', 'expo', 'liquibase', 'astro', 'docs', 'tofu'];
// Capas por tipo, en orden: las posteriores pisan a las anteriores. Despliegue (§18, §31): los repos de
// contenedores (API, migraciones) despliegan a EC2 por SSM; los estáticos (web, sitio) a S3 + CloudFront.
export const LAYERS = {
  nest: ['common', 'deploy-common', 'deploy-container', 'nest'],
  liquibase: ['common', 'deploy-common', 'deploy-container', 'liquibase'],
  expo: ['common', 'deploy-common', 'deploy-static', 'expo'],
  astro: ['common', 'deploy-common', 'deploy-static', 'astro'],
  docs: ['common', 'docs'],
  tofu: ['common', 'tofu'],
};
export const DEFAULTS = {
  NODE_VERSION: '24',
  PNPM_VERSION: '10.34.9', // exacta: corepack rechaza "pnpm@10"
  LICENSE: 'Propietaria. Todos los derechos reservados.',
  HUB_REPO: 'el repo de documentación',
  LIQUIBASE_BASE: 'docker.io/liquibase/liquibase:5.0',
  LIQUIBASE_IMAGE: 'localhost/liquibase:local',
  HARNESS_VERSION: PLUGIN_VERSION, // tag del CLI `harness` que usa la CI (test-integrity)
  SCHEMA_REPO: '', // repo con rol schema: el back corre su E2E de release con la imagen de migraciones desplegada
};
const REQUIRED = ['PROJECT', 'REPO', 'DESCRIPTION', 'TICKET_KEY'];

const HELP = `Uso: harness scaffold [<${TYPES.join('|')}>] --dest <dir> [--var CLAVE=valor ...] [--dry-run] [--json]

Copia las capas del tipo (templates/common, deploy-container o deploy-static según el tipo, y templates/<tipo>)
en <dir>, reemplazando @@CLAVE@@.
Variables requeridas: ${REQUIRED.join(', ')}.
Con un perfil activo (project en profile.yaml) se completan solas: PROJECT (project.name),
TICKET_KEY (project.key), REPO y el tipo (repo cuyo path contiene <dir>: name y stack) y
HUB_REPO (repo con rol specs). --var siempre gana.
Opcionales (con valor por defecto): ${Object.keys(DEFAULTS).join(', ')}, PROJECT_SLUG (PROJECT en minúsculas y con guiones).
Nunca sobrescribe: los archivos existentes se omiten, salvo package.json, que se fusiona
(agrega scripts y devDependencies que falten, sin cambiar los existentes ni la versión).
`;

export function slugify(text) {
  return String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export function render(text, vars) {
  return text.replace(/@@([A-Z_]+)@@/g, (m, k) => (k in vars ? vars[k] : m));
}

/** Fusiona package.json: solo agrega claves ausentes en scripts/devDependencies y campos de primer nivel. */
export function mergePackageJson(existing, incoming) {
  const a = JSON.parse(existing);
  const b = JSON.parse(incoming);
  const added = [];
  for (const [k, v] of Object.entries(b)) {
    if (k === 'version' || k === 'name') continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      a[k] ??= {};
      for (const [k2, v2] of Object.entries(v)) if (!(k2 in a[k])) { a[k][k2] = v2; added.push(`${k}.${k2}`); }
    } else if (!(k in a)) { a[k] = v; added.push(k); }
  }
  return { text: `${JSON.stringify(a, null, 2)}\n`, added };
}

export function plan(type, dest, vars) {
  const out = [];
  for (const layer of LAYERS[type]) {
    const dir = join(TEMPLATES, layer);
    for (const abs of walk(dir)) {
      const rel = toPosix(relative(dir, abs));
      const target = join(dest, rel);
      const content = render(readFileSync(abs, 'utf8'), vars);
      const idx = out.findIndex((o) => o.rel === rel);
      const entry = { rel, target, content, executable: (statSync(abs).mode & 0o111) !== 0 };
      if (idx !== -1) out[idx] = entry; else out.push(entry); // el tipo pisa a common
    }
  }
  return out.map((e) => {
    if (!existsSync(e.target)) return { ...e, action: 'create' };
    if (e.rel === 'package.json') {
      const m = mergePackageJson(readFileSync(e.target, 'utf8'), e.content);
      return m.added.length ? { ...e, content: m.text, action: 'merge', added: m.added } : { ...e, action: 'skip' };
    }
    return { ...e, action: 'skip' };
  });
}

export async function run(argv, ctx) {
  if (!argv.length || argv[0] === '--help' || argv[0] === '-h') { ctx.stdout.write(HELP); return argv.length ? 0 : 2; }
  let type = argv[0].startsWith('-') ? null : argv[0];
  const rest = type ? argv.slice(1) : argv;
  if (type && !TYPES.includes(type)) { ctx.stderr.write(`Tipo desconocido: ${type}. Válidos: ${TYPES.join(', ')}\n`); return 2; }
  const vars = { ...DEFAULTS };
  const explicit = new Set();
  let dest = null;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--dest') dest = rest[++i];
    else if (rest[i] === '--var') {
      const kv = rest[++i] ?? '';
      const eq = kv.indexOf('=');
      if (eq < 1) { ctx.stderr.write(`--var inválido: ${kv}\n`); return 2; }
      vars[kv.slice(0, eq)] = kv.slice(eq + 1);
      explicit.add(kv.slice(0, eq));
    }
  }
  if (!dest) { ctx.stderr.write('Falta --dest.\n'); return 2; }
  // Valores del proyecto (perfil): nunca se suponen nombres ni claves; --var tiene prioridad.
  const profile = loadProfile(ctx.env ?? {});
  if (profile.active && !profile.error) {
    const project = resolveProject(profile);
    const repo = repoForPath(project, resolve(ctx.cwd, dest));
    const hub = reposByRole(project, 'specs')[0];
    const schema = reposByRole(project, 'schema')[0];
    const fromProfile = { PROJECT: project.name, TICKET_KEY: project.key, REPO: repo?.name, HUB_REPO: hub?.name, SCHEMA_REPO: schema?.name };
    for (const [k, v] of Object.entries(fromProfile)) if (v && !explicit.has(k)) vars[k] = v;
    if (!type && repo?.stack && TYPES.includes(repo.stack)) type = repo.stack;
  }
  // Slug del proyecto (etiqueta Project de las instancias, prefijo de roles y de /<proyecto>/ en SSM).
  if (!vars.PROJECT_SLUG && vars.PROJECT) vars.PROJECT_SLUG = slugify(vars.PROJECT);
  if (!type) { ctx.stderr.write(`Indica el tipo (${TYPES.join(', ')}) o define stack del repo en el perfil.\n`); return 2; }
  const missing = REQUIRED.filter((k) => !vars[k]);
  if (missing.length) { ctx.stderr.write(`Faltan variables: ${missing.join(', ')}\n`); return 2; }
  const destAbs = resolve(ctx.cwd, dest);
  const items = plan(type, destAbs, vars);
  const dry = rest.includes('--dry-run');
  if (!dry) {
    for (const it of items) {
      if (it.action === 'skip') continue;
      mkdirSync(dirname(it.target), { recursive: true });
      writeFileSync(it.target, it.content);
      if (it.executable) chmodSync(it.target, 0o755); // scripts de deploy (deploy/**/*.sh)
    }
  }
  const unresolved = [...new Set(items.filter((i) => i.action !== 'skip').flatMap((i) => [...i.content.matchAll(/@@([A-Z_]+)@@/g)].map((m) => m[1])))];
  const summary = { type, dest: destAbs, dryRun: dry, created: [], merged: [], skipped: [], unresolved };
  for (const it of items) summary[{ create: 'created', merge: 'merged', skip: 'skipped' }[it.action]].push(it.rel);
  if (rest.includes('--json')) ctx.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  else {
    ctx.stdout.write(`scaffold ${type} → ${destAbs}${dry ? ' (dry-run)' : ''}\n`);
    ctx.stdout.write(`  creados: ${summary.created.length}  fusionados: ${summary.merged.length}  omitidos (ya existían): ${summary.skipped.length}\n`);
    for (const s of summary.skipped) ctx.stdout.write(`  - omitido: ${s}\n`);
    if (unresolved.length) ctx.stdout.write(`  ⚠ variables sin valor: ${unresolved.join(', ')}\n`);
  }
  return unresolved.length ? 1 : 0;
}
