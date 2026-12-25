// Despliegue de un release aprobado: un repo a la vez, en orden. El coordinador no tiene credenciales de AWS; lanza
// el workflow de producción de cada repo, que comprueba la aprobación por su cuenta.
const POLL_MS = 15_000;

/** Título que cd-prod.yml pone con run-name: así se reconoce la corrida lanzada. */
export const runTitle = (env, release, request) => `cd-prod ${env} ${release} ${request}`;

/** status: ok, failed (se sabe que falló) o uncertain (podría haber terminado o seguir en curso: no se corrige el lock). */
export async function deployAll({ components, lock, release, env, request, dispatch, findRun, sleep, now, limitMs, log }) {
  const end = now() + limitMs;
  const title = runTitle(env, release, request);
  const done = [];
  for (const c of components) {
    const entry = lock.components[c.name];
    if (!entry) { log(`${c.name}: no está en este release, se omite.`); continue; }
    log(`${c.name} ${entry.version}: desplegando…`);
    let run = null;
    try { dispatch(c, { release, env, request }); } catch (e) {
      // GitHub pudo aceptarlo y fallar al responder: se decide por si la corrida existe.
      log(`${c.name}: error al lanzar (${e.message}); busco la corrida.`);
      await sleep(POLL_MS);
      try { run = findRun(c, title); } catch { return { status: 'uncertain', done, failed: c.name }; }
      if (!run) return { status: 'failed', done, failed: c.name };
    }
    while (run?.status !== 'completed') {
      if (now() >= end) return { status: 'uncertain', done, failed: c.name };
      await sleep(POLL_MS);
      try { run = findRun(c, title); } catch (e) { log(`${c.name}: ${e.message}; reintento.`); }
    }
    log(`${c.name}: ${run.conclusion} (${run.html_url})`);
    if (run.conclusion !== 'success') return { status: ['cancelled', 'timed_out'].includes(run.conclusion) ? 'uncertain' : 'failed', done, failed: c.name };
    done.push(c.name);
  }
  return { status: 'ok', done, failed: null };
}

/** Lock que describe lo que quedó corriendo: lo nuevo en los `deployed`; en el resto, lo anterior. */
export function correctionLock(lock, previous, components, deployed) {
  const out = {};
  for (const c of components) {
    const e = (deployed.includes(c.name) ? lock : previous)?.components[c.name];
    if (e) out[c.name] = e;
  }
  return { ...lock, components: out };
}
