// Despliegue de un release aprobado: un repo a la vez, en orden. El coordinador no tiene credenciales de AWS; lanza
// el workflow de producción de cada repo, que comprueba la aprobación por su cuenta.
const POLL_MS = 15_000;

/** Título que cd-prod.yml pone con run-name: así se reconoce la corrida lanzada. */
export const runTitle = (env, release, request) => `cd-prod ${env} ${release} ${request}`;

/** status: ok, failed (se sabe que falló) o timeout (podría seguir en curso: no hay que corregir el lock). */
export async function deployAll({ components, lock, release, env, request, dispatch, findRun, sleep, now, limitMs, log }) {
  const end = now() + limitMs;
  const title = runTitle(env, release, request);
  const done = [];
  for (const c of components) {
    const entry = lock.components[c.name];
    if (!entry) { log(`${c.name}: no está en este release, se omite.`); continue; }
    log(`${c.name} ${entry.version}: desplegando…`);
    try { dispatch(c, { release, env, request }); } catch (e) {
      log(`${c.name}: no se pudo lanzar. ${e.message}`);
      return { status: 'failed', done, failed: c.name };
    }
    let run = null;
    while (run?.status !== 'completed') {
      if (now() >= end) return { status: 'timeout', done, failed: c.name };
      await sleep(POLL_MS);
      try { run = findRun(c, title); } catch (e) { log(`${c.name}: ${e.message}; reintento.`); }
    }
    log(`${c.name}: ${run.conclusion} (${run.html_url})`);
    if (run.conclusion !== 'success') return { status: 'failed', done, failed: c.name };
    done.push(c.name);
  }
  return { status: 'ok', done, failed: null };
}

/** Lock que describe lo que quedó corriendo: nuevo hasta antes de `failed`; desde ahí, lo anterior. */
export function correctionLock(lock, previous, components, failed) {
  const cut = components.findIndex((c) => c.name === failed);
  const out = {};
  components.forEach((c, i) => {
    const e = (i < cut ? lock : previous)?.components[c.name];
    if (e) out[c.name] = e;
  });
  return { version: 1, components: out };
}
