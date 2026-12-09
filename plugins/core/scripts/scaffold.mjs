// harness scaffold: copia las plantillas del harness a un repo (acuerdo §22, /engagement-init --greenfield).
// Determinista: no sobrescribe archivos existentes (salvo fusionar package.json) y reporta lo omitido.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { walk, toPosix } from './_util.mjs';

const TEMPLATES = join(dirname(fileURLToPath(import.meta.url)), '..', 'templates');
export const TYPES = ['nest', 'expo', 'liquibase', 'astro', 'docs'];
export const DEFAULTS = {
  NODE_VERSION: '24',
  PNPM_VERSION: '10',
  LICENSE: 'Propietaria. Todos los derechos reservados.',
  HUB_REPO: 'el repo de documentación',
  LIQUIBASE_BASE: 'docker.io/liquibase/liquibase:5.0',
  LIQUIBASE_IMAGE: 'localhost/liquibase:local',
};
const REQUIRED = ['PROJECT', 'REPO', 'DESCRIPTION', 'TICKET_KEY'];

const HELP = `Uso: harness scaffold <${TYPES.join('|')}> --dest <dir> --var CLAVE=valor ... [--dry-run] [--json]

Copia templates/common + templates/<tipo> en <dir>, reemplazando @@CLAVE@@.
Variables requeridas: ${REQUIRED.join(', ')}.
Opcionales (con valor por defecto): ${Object.keys(DEFAULTS).join(', ')}.
Nunca sobrescribe: los archivos existentes se omiten, salvo package.json, que se fusiona
(agrega scripts y devDependencies que falten, sin cambiar los existentes ni la versión).
`;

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
  for (const layer of ['common', type]) {
    const dir = join(TEMPLATES, layer);
    for (const abs of walk(dir)) {
      const rel = toPosix(relative(dir, abs));
      const target = join(dest, rel);
      const content = render(readFileSync(abs, 'utf8'), vars);
      const idx = out.findIndex((o) => o.rel === rel);
      const entry = { rel, target, content };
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
  const [type, ...rest] = argv;
  if (!type || type === '--help' || type === '-h') { ctx.stdout.write(HELP); return type ? 0 : 2; }
  if (!TYPES.includes(type)) { ctx.stderr.write(`Tipo desconocido: ${type}. Válidos: ${TYPES.join(', ')}\n`); return 2; }
  const vars = { ...DEFAULTS };
  let dest = null;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--dest') dest = rest[++i];
    else if (rest[i] === '--var') {
      const kv = rest[++i] ?? '';
      const eq = kv.indexOf('=');
      if (eq < 1) { ctx.stderr.write(`--var inválido: ${kv}\n`); return 2; }
      vars[kv.slice(0, eq)] = kv.slice(eq + 1);
    }
  }
  if (!dest) { ctx.stderr.write('Falta --dest.\n'); return 2; }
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
