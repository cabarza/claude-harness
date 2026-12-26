// Formatos del release del producto: deploy/release.yaml (componentes en orden de despliegue), releases/<env>.lock
// (lo aprobado) y release.lock (lo que publica cada repo tras desplegar a staging). Todo se valida al leer: estos
// valores terminan en scripts y en $GITHUB_ENV.
import { parseYaml } from '../yaml-lite.mjs';

export const VERSION_RE = /^[A-Za-z0-9._-]{1,100}$/;
export const COMMIT_RE = /^[a-f0-9]{40}$/;
export const DIGEST_RE = /^(sha256:)?[a-f0-9]{64}$/;
export const NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;
const COMPONENT_RE = /^[a-z][a-z0-9-]{0,39}$/;
export const ENVS = ['prod', 'staging'];

/** Componentes del release, en orden de despliegue. */
export function parseRelease(text) {
  const list = parseYaml(text)?.components;
  if (!Array.isArray(list) || !list.length) throw new Error('deploy/release.yaml no tiene componentes.');
  const seen = new Set();
  return list.map((raw, i) => {
    const c = {};
    for (const field of ['name', 'repo', 'staging', 'prod']) {
      const v = typeof raw?.[field] === 'string' ? raw[field] : '';
      if (!(field === 'name' ? COMPONENT_RE : NAME_RE).test(v) || v === '.' || v === '..') throw new Error(`deploy/release.yaml: componente ${i + 1}, «${field}» falta o no es válido.`);
      c[field] = v;
    }
    for (const key of [`name:${c.name}`, `repo:${c.repo}`]) {
      if (seen.has(key)) throw new Error(`deploy/release.yaml: ${key.replace(':', ' ')} repetido.`);
      seen.add(key);
    }
    return c;
  });
}

function checkEntry(e, where) {
  const ok = (re, v) => typeof v === 'string' && re.test(v);
  if (!ok(VERSION_RE, e?.version)) throw new Error(`${where}: version inválida.`);
  if (!ok(COMMIT_RE, e.commit)) throw new Error(`${where}: commit inválido.`);
  if (!ok(DIGEST_RE, e.digest)) throw new Error(`${where}: digest inválido.`);
  if (!Number.isSafeInteger(e.run) || e.run <= 0) throw new Error(`${where}: run inválido.`);
  return { version: e.version, commit: e.commit, digest: e.digest, run: e.run };
}

/** {version: 1, rehearsal?, components}. `rehearsal` cambia en cada ensayo: repetirlo con las mismas versiones es otro release. */
export function parseLock(text) {
  let raw;
  try { raw = JSON.parse(text); } catch { throw new Error('El lock del release no es JSON válido.'); }
  if (raw?.version !== 1 || !raw.components || typeof raw.components !== 'object' || Array.isArray(raw.components)) throw new Error('El lock del release tiene un formato desconocido.');
  const components = {};
  for (const [name, e] of Object.entries(raw.components)) {
    if (!COMPONENT_RE.test(name)) throw new Error('El lock del release tiene un componente con nombre inválido.');
    components[name] = checkEntry(e, `Lock del release, ${name}`);
  }
  if (raw.rehearsal === undefined) return { version: 1, components };
  if (!Number.isSafeInteger(raw.rehearsal) || raw.rehearsal <= 0) throw new Error('El lock del release tiene un rehearsal inválido.');
  return { version: 1, rehearsal: raw.rehearsal, components };
}

export const renderLock = (lock) => `${JSON.stringify({ version: 1, ...(lock.rehearsal ? { rehearsal: lock.rehearsal } : {}), components: lock.components }, null, 2)}\n`;

/** release.lock de un despliegue a staging → {version, commit, digest}. */
export function parseStagingLock(text) {
  const kv = Object.fromEntries(text.split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  if (Boolean(kv.IMAGE_DIGEST) === Boolean(kv.ARTIFACT_SHA256)) throw new Error('release.lock debe traer IMAGE_DIGEST o ARTIFACT_SHA256, y solo uno.');
  if (kv.IMAGE_DIGEST ? !kv.IMAGE_DIGEST.startsWith('sha256:') : kv.ARTIFACT_SHA256.startsWith('sha256:')) throw new Error('release.lock: digest inválido.');
  const { version, commit, digest } = checkEntry({ version: kv.RELEASE_TAG, commit: kv.COMMIT, digest: kv.IMAGE_DIGEST || kv.ARTIFACT_SHA256, run: 1 }, 'release.lock');
  return { version, commit, digest };
}

/** Lock en el formato que leen los targets de despliegue. */
export function toEnvLock({ version, digest }) {
  return `RELEASE_TAG=${version}\n${digest.startsWith('sha256:') ? 'IMAGE_DIGEST' : 'ARTIFACT_SHA256'}=${digest}\n`;
}
