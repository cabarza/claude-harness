// Configuración del proyecto desde el perfil del engagement (acuerdo §29): clave del tracker y repos por rol.
// Nada está fijo en el harness: cada proyecto define su clave y el nombre, ruta y rol de cada repo.
import { join, resolve, basename, isAbsolute } from 'node:path';
import { expandHome } from './engagement.mjs';

/** Roles de repo reconocidos. Un proyecto puede tener 0..n repos por rol. */
export const ROLES = {
  specs: 'hub de specs (OpenSpec, ADRs, runbooks)',
  api: 'API y dueño del contrato OpenAPI',
  schema: 'esquema de BD (migraciones Liquibase)',
  app: 'aplicación cliente (web y/o móvil)',
  site: 'sitio público / landing',
  infra: 'infraestructura como código',
  other: 'otro',
};
export const STACKS = ['nest', 'expo', 'liquibase', 'astro', 'docs', 'tofu', 'other'];
export const KEY_RE = /^[A-Z][A-Z0-9]{1,9}$/;

/**
 * Resuelve `project` del perfil. Devuelve {name, key, repos[], errors[]}.
 * Cada repo: {name, role, stack, path (absoluta), remote}. La ruta por defecto es <root>/<name>.
 * Compatibilidad: si falta project.key se usa tracker.project.
 */
export function resolveProject(profile) {
  const raw = profile?.raw ?? {};
  const p = raw.project ?? {};
  const errors = [];
  const key = p.key ?? raw.tracker?.project ?? null;
  if (!key) errors.push('Falta project.key: la clave del proyecto en el tracker (p. ej. la de Jira).');
  else if (!KEY_RE.test(String(key))) errors.push(`project.key inválida: "${key}" (mayúsculas y dígitos, 2–10 caracteres, empieza con letra).`);
  const root = profile?.root ?? null;
  const list = Array.isArray(p.repos) ? p.repos : [];
  const repos = list.map((r, i) => {
    const name = r?.name ? String(r.name) : null;
    const role = r?.role ? String(r.role) : 'other';
    if (!name) errors.push(`project.repos[${i}] sin name.`);
    if (!(role in ROLES)) errors.push(`project.repos[${i}] (${name}): rol desconocido "${role}". Válidos: ${Object.keys(ROLES).join(', ')}.`);
    const stack = r?.stack ? String(r.stack) : null;
    if (stack && !STACKS.includes(stack)) errors.push(`project.repos[${i}] (${name}): stack desconocido "${stack}". Válidos: ${STACKS.join(', ')}.`);
    // path relativo ⇒ relativo a root (nunca al directorio actual); sin path ⇒ <root>/<name>.
    const given = r?.path ? expandHome(String(r.path)) : null;
    const path = given
      ? (isAbsolute(given) ? resolve(given) : (root ? resolve(root, given) : null))
      : (root && name ? join(root, name) : null);
    if (given && !isAbsolute(given) && !root) errors.push(`project.repos[${i}] (${name}): path relativo sin root.`);
    return { name, role, stack, path, remote: r?.remote ? String(r.remote) : null };
  });
  const names = repos.map((r) => r.name).filter(Boolean);
  const dup = names.filter((n, i) => names.indexOf(n) !== i);
  if (dup.length) errors.push(`Repos duplicados: ${[...new Set(dup)].join(', ')}.`);
  return { name: p.name ? String(p.name) : (profile?.client ?? null), key: key ? String(key) : null, repos, errors };
}

export const reposByRole = (project, role) => project.repos.filter((r) => r.role === role);

/** Repo del proyecto que contiene `dir` (por ruta), o null. */
export function repoForPath(project, dir) {
  const abs = resolve(dir);
  return project.repos
    .filter((r) => r.path && (abs === r.path || abs.startsWith(`${r.path}/`)))
    .sort((a, b) => b.path.length - a.path.length)[0] ?? null;
}

/** Ruta del directorio openspec del hub de specs, si el proyecto tiene uno. */
export function specsRoot(project) {
  const hub = reposByRole(project, 'specs')[0];
  return hub?.path ? join(hub.path, 'openspec') : null;
}

export const defaultRepoName = (dir) => basename(resolve(dir));
