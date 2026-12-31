// harness spec-coverage: todo escenario SC-* de la spec debe tener al menos un test en verde (§19).
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { parseCli, UsageError, writeJson, walk, toPosix, globToRegExp } from './_util.mjs';
import { loadProfile } from '../lib/engagement.mjs';
import { resolveProject, specsRoot } from '../lib/project.mjs';
import { freshE2eCases } from '../lib/evidence.mjs';

const HELP = `Uso: harness spec-coverage [--specs <dir|glob>] [--reports <dir|glob>] [--change <id>] [--json]

Cruza los escenarios SC-* de las specs con los reportes JUnit XML (Jest, Vitest, Playwright, Maestro).
  --specs <dir|glob>    specs a leer (*.md, excluye archive/; default: openspec/changes). Repetible.
  --reports <dir|glob>  reportes JUnit (*.xml). Repetible. Default: **/junit*.xml, **/*-junit.xml,
                        test-results/**/*.xml, reports/**/*.xml (sin node_modules)
  --change <id>         limita a <specs>/changes/<id> (o openspec/changes/<id> local)
  --json                salida JSON
Exit 1 si algún escenario no tiene test o solo tiene tests fallidos/omitidos.
`;

export const SC_RE = /(?<![A-Za-z0-9-])SC-[A-Z0-9-]+-\d+(?![0-9])/g;

/** IDs SC-* únicos (en orden de aparición). */
export function extractScenarios(text) {
  return [...new Set(String(text).match(SC_RE) ?? [])];
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export const decodeXml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  return ENTITIES[e] ?? all;
});

function attrs(src) {
  const out = {};
  for (const m of src.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]] = decodeXml(m[2] ?? m[3] ?? '');
  return out;
}

/** Texto de la primera falla de un caso, sin colores de terminal. */
function failureText(body) {
  const [, open, inner = ''] = /<(?:failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:failure|error)\s*>)/.exec(body) ?? [];
  return (decodeXml(inner).trim() || attrs(open ?? '').message || '').replace(/\x1b\[[0-9;]*m/g, '').trim();
}

/** Parser JUnit mínimo: [{name, classname, status: passed|failed|skipped}]; con `time`, también `seconds`; con `detail`, `error`. */
export function parseJUnit(xml, { time = false, detail = false } = {}) {
  const escape = (_, text) => (detail ? text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : '');
  const clean = String(xml).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, escape).replace(/<!--[\s\S]*?-->/g, '');
  const cases = [];
  for (const m of clean.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase\s*>)/g)) {
    const a = attrs(m[1]);
    const body = m[2] ?? '';
    const status = /<(failure|error)\b/.test(body) ? 'failed' : /<skipped\b/.test(body) ? 'skipped' : 'passed';
    cases.push({ name: a.name ?? '', classname: a.classname ?? '', status, ...(time ? { seconds: Number(a.time) || 0 } : {}), ...(detail && status === 'failed' ? { error: failureText(body) } : {}) });
  }
  return cases;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** ¿El texto menciona exactamente el ID (SC-X-1 no coincide con SC-X-12 ni SC-X-1-2)? */
export const mentions = (text, id) => new RegExp(`(?<![A-Za-z0-9-])${escapeRe(id)}(?![0-9]|-\\d)`).test(text);

/** { covered[], missing[], failing[] } (listas de IDs). */
export function computeCoverage({ scenarios = [], testcases = [] } = {}) {
  const covered = [];
  const missing = [];
  const failing = [];
  for (const id of scenarios) {
    const hits = testcases.filter((t) => mentions(t.name, id) || mentions(t.classname, id));
    if (hits.some((t) => t.status === 'passed')) covered.push(id);
    else if (hits.length) failing.push(id);
    else missing.push(id);
  }
  return { covered, missing, failing };
}

const SKIP_DIRS = new Set(['node_modules', '.git', '.pnpm-store', '.turbo', '.next', 'dist', 'build', 'coverage']);
const DEFAULT_REPORT_GLOBS = ['**/junit*.xml', '**/*-junit.xml', 'test-results/**/*.xml', '**/test-results/**/*.xml', 'reports/**/*.xml', '**/reports/**/*.xml'];

const hasGlob = (s) => /[*?{]/.test(s);
/** Resuelve un dir, archivo o glob (relativo a cwd) a rutas absolutas filtradas por `accept(relPosix)`. */
function collect(cwd, spec, accept, { skipArchive = false } = {}) {
  const skipDir = (name) => SKIP_DIRS.has(name) || (skipArchive && name === 'archive');
  if (!hasGlob(spec)) {
    const root = resolve(cwd, spec);
    return walk(root, { skipDir }).filter((f) => accept(toPosix(relative(root, f)) || f));
  }
  const parts = spec.split('/');
  const idx = parts.findIndex(hasGlob);
  const root = resolve(cwd, parts.slice(0, idx).join('/') || '.');
  const re = globToRegExp(parts.slice(idx).join('/'));
  return walk(root, { skipDir }).filter((f) => { const rel = toPosix(relative(root, f)); return re.test(rel) && accept(rel); });
}

export function findSpecs(cwd, specs) {
  const isMd = (rel) => /\.md$/i.test(rel) && !/(^|\/)archive\//.test(rel);
  return [...new Set(specs.flatMap((s) => collect(cwd, s, isMd, { skipArchive: true })))].sort();
}

export function findReports(cwd, reports) {
  const isXml = (rel) => /\.xml$/i.test(rel);
  if (reports?.length) return [...new Set(reports.flatMap((r) => collect(cwd, r, isXml)))].sort();
  const res = DEFAULT_REPORT_GLOBS.map(globToRegExp);
  return walk(cwd, { skipDir: (name) => SKIP_DIRS.has(name) })
    .filter((f) => { const rel = toPosix(relative(cwd, f)); return res.some((re) => re.test(rel)); });
}

export async function run(argv, ctx) {
  const { cwd, stdout, stderr } = ctx;
  let opts;
  try {
    opts = parseCli(argv, {
      specs: { type: 'string', multiple: true }, reports: { type: 'string', multiple: true },
      change: { type: 'string' }, json: { type: 'boolean' },
    });
    if (opts.change && !/^[\w.-]+$/.test(opts.change)) throw new UsageError(`--change inválido: ${opts.change}`);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    stderr.write(`spec-coverage: ${err.message}\n\n${HELP}`);
    return 2;
  }
  if (opts.help) { stdout.write(HELP); return 0; }
  // Sin --specs: si el perfil define un repo con rol specs (§29), se usa su openspec/.
  if (!opts.specs) {
    const profile = loadProfile(ctx.env ?? {});
    const hub = profile.active && !profile.error ? specsRoot(resolveProject(profile)) : null;
    if (hub) opts.specs = [hub];
  }

  let specRoots = opts.specs ?? ['openspec/changes'];
  if (opts.change) {
    // --change se resuelve dentro de cada raíz de --specs (repo hub, §29 P1) o en openspec/changes local.
    const bases = opts.specs ?? ['openspec'];
    const candidates = bases.flatMap((b) => [join(b, 'changes', opts.change), join(b, opts.change), join(b, 'openspec', 'changes', opts.change)]);
    const found = candidates.find((c) => existsSync(resolve(cwd, c)));
    if (!found) {
      stderr.write(`spec-coverage: no se encontró el change ${opts.change} en ${bases.join(', ')}\n`);
      return 2;
    }
    specRoots = [found];
  }
  const specFiles = findSpecs(cwd, specRoots);
  const scenarios = [...new Set(specFiles.flatMap((f) => extractScenarios(readFileSync(f, 'utf8'))))].sort();

  const reportFiles = findReports(cwd, opts.reports);
  const testcases = reportFiles.flatMap((f) => {
    try { return parseJUnit(readFileSync(f, 'utf8')); } catch { return []; }
  });
  // El JUnit del E2E local no queda en el repo: sus casos salen de la evidencia commiteada.
  if (opts.change) testcases.push(...freshE2eCases(cwd, opts.change));
  const cov = computeCoverage({ scenarios, testcases });
  const ok = cov.missing.length === 0 && cov.failing.length === 0;
  const pct = scenarios.length ? Math.floor((cov.covered.length / scenarios.length) * 100) : 100;
  const rel = (f) => toPosix(relative(cwd, f));

  if (opts.json) {
    writeJson(stdout, { ok, percent: pct, scenarios: scenarios.length, specs: specFiles.map(rel), reports: reportFiles.map(rel), testcases: testcases.length, ...cov });
  } else if (!scenarios.length) {
    stdout.write(`Sin escenarios SC-* en ${specRoots.join(', ')} (${specFiles.length} spec(s)).\n`);
  } else {
    stdout.write(`spec-coverage: ${cov.covered.length}/${scenarios.length} escenarios cubiertos (${pct} %) — ${reportFiles.length} reporte(s), ${testcases.length} test(s)\n`);
    if (!reportFiles.length) stdout.write('  ! No se encontraron reportes JUnit. Usa --reports.\n');
    for (const id of cov.failing) stdout.write(`  ✗ ${id}: solo tests fallidos u omitidos\n`);
    for (const id of cov.missing) stdout.write(`  ✗ ${id}: sin test\n`);
  }
  if (!scenarios.length) stderr.write('spec-coverage: aviso, no hay escenarios que verificar.\n');
  return ok ? 0 : 1;
}
