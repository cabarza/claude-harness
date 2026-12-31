// Corre una tarea del repo en su propio grupo de procesos, para poder cortarla sin dejar nada vivo.
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

/** Tiempo para que la tarea destruya su ambiente después de interrumpirla. */
const GRACE_MS = 30_000;
/** SIGHUP: cerrar la terminal. La tarea vive en otro grupo de procesos y seguiría sola. */
export const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

/** `task <name>` hasta `deadline` (ms, como Date.now()). Devuelve {code, stopped: null|'tiempo'|'señal', error}. */
export async function runTask(name, { root, env, deadline, stdio = 'inherit' }) {
  const grace = Number(env.HARNESS_KILL_GRACE_MS) || GRACE_MS;
  const child = spawn('task', [name], { cwd: root, env, stdio, detached: true });
  const signal = (s) => { try { process.kill(-child.pid, s); return true; } catch { return false; } };
  // Si se cierra la terminal, escribir falla: no puede cortar la espera a que la tarea limpie.
  const ignore = () => {};
  for (const out of [process.stdout, process.stderr]) out.on('error', ignore);
  let stopped = null;
  let killer;
  const stop = (why) => {
    if (stopped || !child.pid) return;
    stopped = why;
    signal('SIGINT');
    killer = setTimeout(() => signal('SIGKILL'), grace);
  };
  const onSignal = () => stop('señal');
  for (const s of SIGNALS) process.on(s, onSignal);
  const timer = setTimeout(() => stop('tiempo'), Math.max(0, deadline - Date.now()));
  try {
    const result = await new Promise((ok) => {
      child.on('error', (error) => ok({ error }));
      child.on('exit', (code) => ok({ code }));
    });
    // La tarea puede terminar antes que el proceso que está destruyendo el ambiente.
    for (const end = Date.now() + grace + 2000; stopped && signal(0) && Date.now() < end;) await sleep(100);
    return { ...result, stopped };
  } finally {
    clearTimeout(timer); clearTimeout(killer);
    for (const s of SIGNALS) process.off(s, onSignal);
    for (const out of [process.stdout, process.stderr]) out.off('error', ignore);
  }
}
