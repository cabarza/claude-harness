// harness tofu-test: corre `tofu test` por módulo y escribe el JUnit que lee el merge bot (§32 S2).
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseCli, toPosix, UsageError, walk } from './_util.mjs';

const HELP = `Uso: harness tofu-test [--modules <dir>] [--out <dir>] [--tofu <comando>]

Corre init y test en cada módulo con pruebas (*.tftest.hcl, *.tofutest.hcl) y escribe <out>/junit-tofu.xml con un caso por \`run\`.
Nombra cada \`run\` con el escenario que prueba (SC-<KEY>-<n>-<m>-…) para que el merge bot lo encuentre.

  --modules  carpeta de los módulos (default: infra/tofu/modules)
  --out      carpeta del reporte (default: reports)
  --tofu     comando de OpenTofu, con sus argumentos si es un contenedor (default: tofu)
Sale 1 si algo falla o si no hay ninguna prueba.
`;

const STATUS = { pass: 'passed', skip: 'skipped' };

/** Salida de `tofu test -json`: un caso por `run`. Un estado desconocido es falla. */
export function parseTofuTest(stdout) {
  const cases = [];
  const messages = [];
  let finished = false;
  for (const line of String(stdout).split('\n')) {
    if (!line.trim()) continue;
    let row = null;
    try { row = JSON.parse(line); } catch { /* texto suelto */ }
    if (!row || typeof row !== 'object') { messages.push(line); continue; }
    if (row['@message']) messages.push([row['@message'], row.diagnostic?.detail].filter(Boolean).join(': '));
    if (row.type === 'test_summary') finished = true;
    const t = row.type === 'test_run' ? row.test_run : null;
    if (t) cases.push({ file: t.path ?? '', name: t.run ?? '', status: STATUS[t.status] ?? 'failed' });
  }
  return { cases, messages, finished };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const INNER = { failed: '<failure/>', skipped: '<skipped/>', passed: '' };

export function toJUnit(cases) {
  const rows = cases.map((c) => `  <testcase classname="${esc(c.file)}" name="${esc(c.name)}">${INNER[c.status]}</testcase>`);
  return `<?xml version="1.0" encoding="utf-8"?>\n<testsuite name="tofu" tests="${cases.length}" failures="${cases.filter((c) => c.status === 'failed').length}">\n${rows.join('\n')}\n</testsuite>\n`;
}

function testModule(ctx, tofu, dir, name) {
  // El comando puede ser un contenedor con argumentos; la ruta va como $1, nunca dentro del script.
  const exec = (args) => spawnSync('sh', ['-c', `${tofu} -chdir="$1" ${args}`, 'sh', dir], { cwd: ctx.cwd, env: ctx.env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  ctx.stdout.write(`\n${name}\n`);
  const init = exec('init -backend=false -input=false');
  if (init.status !== 0) {
    ctx.stderr.write(`${init.stdout ?? ''}${init.stderr ?? ''}`);
    return [{ file: name, name: 'init', status: 'failed' }];
  }
  const r = exec('test -json');
  const { cases, messages, finished } = parseTofuTest(r.stdout ?? '');
  if (messages.length) ctx.stdout.write(`${messages.join('\n')}\n`);
  if (r.stderr) ctx.stderr.write(r.stderr);
  const out = cases.map((c) => ({ ...c, file: `${name}/${c.file}` }));
  const failed = cases.some((c) => c.status === 'failed');
  const proven = r.status === 0 && finished && cases.some((c) => c.status === 'passed');
  if (!failed && !proven) out.push({ file: name, name: 'test', status: 'failed' });
  return out;
}

export async function run(argv, ctx) {
  try {
    const o = parseCli(argv, { modules: { type: 'string' }, out: { type: 'string' }, tofu: { type: 'string' } });
    if (o.help) { ctx.stdout.write(HELP); return 0; }
    const base = resolve(ctx.cwd, o.modules ?? 'infra/tofu/modules');
    const report = resolve(ctx.cwd, o.out ?? 'reports', 'junit-tofu.xml');
    rmSync(report, { force: true });

    // Un módulo es la carpeta que tiene pruebas, o la que contiene su tests/; puede haber módulos anidados.
    const files = walk(base, { skipDir: (n) => n === '.terraform' }).filter((f) => /\.(tftest|tofutest)\.(hcl|json)$/.test(f));
    const modules = [...new Set(files.map((f) => (basename(dirname(f)) === 'tests' ? dirname(dirname(f)) : dirname(f))))].sort();
    if (!modules.length) {
      ctx.stderr.write(`harness tofu-test: no encontré pruebas (*.tftest.hcl) en ${toPosix(relative(ctx.cwd, base)) || '.'}.\n`);
      return 1;
    }
    const cases = modules.flatMap((m) => testModule(ctx, o.tofu ?? 'tofu', toPosix(relative(ctx.cwd, m)) || '.', toPosix(relative(base, m)) || '.'));
    mkdirSync(dirname(report), { recursive: true });
    writeFileSync(report, toJUnit(cases));
    const failed = cases.filter((c) => c.status === 'failed');
    ctx.stdout.write(`\n${cases.length} caso(s), ${failed.length} fallido(s): ${toPosix(relative(ctx.cwd, report))}\n`);
    return failed.length ? 1 : 0;
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    ctx.stderr.write(`harness tofu-test: ${e.message}\n\n${HELP}`);
    return 2;
  }
}
