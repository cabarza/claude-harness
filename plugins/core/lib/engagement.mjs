// Perfil del engagement activo (acuerdo §10): aislamiento por cliente y validación de remote.
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { parseYaml } from './yaml-lite.mjs';
import { DEFAULT_PROTECTED_BRANCHES } from './policy.mjs';

/** Ruta del perfil activo: HARNESS_PROFILE > $CLAUDE_CONFIG_DIR/harness/profile.yaml. Sin perfil = sin engagement. */
export function locateProfile(env = process.env) {
  if (env.HARNESS_PROFILE) return resolve(expandHome(env.HARNESS_PROFILE));
  if (env.CLAUDE_CONFIG_DIR) {
    const p = join(expandHome(env.CLAUDE_CONFIG_DIR), 'harness', 'profile.yaml');
    if (existsSync(p)) return p;
  }
  return null;
}

export function loadProfile(env = process.env) {
  const path = locateProfile(env);
  if (!path) return { active: false, protectedBranches: DEFAULT_PROTECTED_BRANCHES };
  if (!existsSync(path)) {
    return { active: true, path, error: `El perfil ${path} no existe.`, protectedBranches: DEFAULT_PROTECTED_BRANCHES };
  }
  let data;
  try { data = parseYaml(readFileSync(path, 'utf8')); } catch (err) {
    return { active: true, path, error: `Perfil ilegible: ${err.message}`, protectedBranches: DEFAULT_PROTECTED_BRANCHES };
  }
  const git = data.git ?? {};
  return {
    active: true,
    path,
    client: data.client ?? null,
    root: data.root ? resolve(expandHome(String(data.root))) : null,
    regulated: data.regulated === true,
    remotes: toArray(git.remotes),
    protectedBranches: toArray(git.protected_branches).length ? toArray(git.protected_branches) : DEFAULT_PROTECTED_BRANCHES,
    allowPaths: toArray(data.isolation?.allow_paths).map((p) => resolve(expandHome(String(p)))),
    raw: data,
  };
}

function toArray(v) { return v == null ? [] : Array.isArray(v) ? v.map(String) : [String(v)]; }

export function expandHome(p) {
  return String(p).replace(/^~(?=$|\/)/, homedir());
}

/** Normaliza https://github.com/o/r.git, git@github.com:o/r.git, ssh://git@github.com/o/r → github.com/o/r */
export function normalizeRemote(url) {
  let u = String(url).trim();
  u = u.replace(/^[a-z+]+:\/\//i, '');
  u = u.replace(/^[^@/]+@/, '');
  u = u.replace(/^([^/:]+):(?!\d)/, '$1/');
  u = u.replace(/^([^/:]+):\d+\//, '$1/');
  u = u.replace(/\.git$/, '').replace(/\/+$/, '');
  return u.toLowerCase();
}

function globToRegex(glob) {
  const esc = normalizeRemote(glob).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '.');
  return new RegExp(`^${esc}$`);
}

/** true si todos los remotes del repo coinciden con algún patrón del perfil. Sin remotes = true. */
export function remotesAllowed(urls, patterns) {
  if (!patterns?.length) return { ok: true, offending: [] };
  const res = patterns.map(globToRegex);
  const offending = urls.filter((u) => !res.some((re) => re.test(normalizeRemote(u))));
  return { ok: offending.length === 0, offending };
}

/** Nombre de carpeta que Claude Code usa en <config>/projects/ para una ruta: todo lo no alfanumérico pasa a '-'. */
export function projectSlug(p) {
  return resolve(String(p)).replace(/[^a-zA-Z0-9]/g, '-');
}

/**
 * ¿Hay en el disco otra carpeta, fuera de la raíz, con el mismo nombre en <config>/projects/? `acme/beta` y `acme-beta`
 * comparten la suya, y ahí puede estar la memoria de otro cliente.
 */
function sharedOutside(dir, inRoot) {
  const slug = projectSlug(dir);
  const search = (parent, rest) => {
    let entries;
    try { entries = readdirSync(parent, { withFileTypes: true }); } catch { return false; }
    return entries.some((e) => {
      if (!e.isDirectory() && !e.isSymbolicLink()) return false;
      const name = e.name.replace(/[^a-zA-Z0-9]/g, '-');
      const path = join(parent, e.name);
      if (rest !== name) return rest.startsWith(`${name}-`) && search(path, rest.slice(name.length + 1));
      if (inRoot(path)) return false;
      try { return !inRoot(realpathSync(path)); } catch { return false; }
    });
  };
  return search(sep, slug.slice(1));
}

/**
 * Rutas permitidas: raíz del engagement, plugin del harness, scratch de Claude (tmp/claude-*), config dir del cliente,
 * allow_paths y la memoria de Claude Code de la raíz, del cwd (si está dentro de la raíz) y de las carpetas entre ambos:
 * la sesión pudo abrirse en cualquiera de ellas, y sus agentes trabajan dentro de un repo.
 * La memoria de otras carpetas (otro cliente) sigue bloqueada, también si comparte nombre interno con una propia.
 * `read`: la herramienta solo lee; habilita además los resultados que Claude Code guarda de las sesiones del proyecto.
 */
export function pathAllowed(target, profile, env = process.env, cwd = process.cwd(), { read = false } = {}) {
  if (!profile?.active || !profile.root) return true;
  const abs = resolve(expandHome(String(target)));
  const allowed = [profile.root, ...profile.allowPaths];
  const configDir = resolve(expandHome(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')));
  const inRoot = (x) => x === profile.root || x.startsWith(profile.root + sep);
  const dirs = [profile.root];
  if (cwd && inRoot(resolve(cwd))) for (let d = resolve(cwd); d !== profile.root; d = dirname(d)) dirs.push(d);
  for (const dir of dirs) {
    const project = join(configDir, 'projects', projectSlug(dir));
    if (!abs.startsWith(project + sep) || sharedOutside(dir, inRoot)) continue;
    allowed.push(join(project, 'memory'));
    if (read && abs.slice(project.length + 1).split(sep)[1] === 'tool-results') return true;
  }
  const tmpScratch = [tmpdir(), '/tmp'].map((t) => resolve(t));
  if (tmpScratch.some((t) => abs.startsWith(t + sep) && /^claude-/.test(abs.slice(t.length + 1)))) return true;
  if (env.CLAUDE_PLUGIN_ROOT) allowed.push(resolve(env.CLAUDE_PLUGIN_ROOT));
  if (env.CLAUDE_CONFIG_DIR) allowed.push(resolve(expandHome(env.CLAUDE_CONFIG_DIR)));
  return allowed.some((root) => abs === root || abs.startsWith(root.endsWith(sep) ? root : root + sep));
}
