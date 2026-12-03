// Contexto falso para invocar run(argv, ctx) y capturar la salida.
export function fakeCtx(cwd, env = {}) {
  const out = [];
  const err = [];
  return {
    ctx: { cwd, env, stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) } },
    get stdout() { return out.join(''); },
    get stderr() { return err.join(''); },
  };
}
