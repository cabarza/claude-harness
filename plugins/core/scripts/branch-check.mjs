// harness branch-check: valida el nombre de la rama y su base (§16).
import { currentBranch } from '../lib/git.mjs';
import { parseCli, UsageError, writeJson } from './_util.mjs';

const HELP = `Uso: harness branch-check [--branch <nombre>] [--base <rama>] [--json]

Valida el nombre de la rama y, si se conoce, su rama base (--base o GITHUB_BASE_REF).
  feature/<TICKET>-<slug>            padre, base develop
  feature/<TICKET>-<slug>--<parte>   hijo, base = su padre
  fix/<TICKET>-<slug>                fix urgente, base main
  develop                            PR de promoción, base main
  release-please--branches--<rama>   PR de release, base <rama> (main)
TICKET: PROJ-123 o GH-45. slug y parte en kebab-case.
`;

const TICKET = '(?:[A-Z][A-Z0-9]+-\\d+|GH-\\d+)';
const SLUG = '[a-z0-9]+(?:-[a-z0-9]+)*';
const PARENT_RE = new RegExp(`^feature/(${TICKET})-(${SLUG})$`);
const CHILD_RE = new RegExp(`^(feature/${TICKET}-${SLUG})--(${SLUG})$`);
const FIX_RE = new RegExp(`^fix/(${TICKET})-(${SLUG})$`);
const RELEASE_RE = /^release-please--branches--([^\s]+?)(?:--components--.+)?$/;

/** Quita prefijos `refs/heads/` y `origin/`. */
export const normalizeRef = (ref) => (ref ?? '').trim().replace(/^refs\/heads\//, '').replace(/^refs\/remotes\//, '').replace(/^origin\//, '');

/**
 * Valida rama y base. Devuelve { ok, kind, expectedBase, errors[], warnings[] }.
 * kind: main | develop | padre | hijo | fix | release | desconocido.
 */
export function checkBranch({ branch, base } = {}) {
  const errors = [];
  const warnings = [];
  const b = normalizeRef(branch);
  const target = base ? normalizeRef(base) : null;
  let kind = 'desconocido';
  let expectedBase = null;
  let m;

  if (!b || b === 'HEAD') {
    errors.push('No se pudo determinar la rama (HEAD desacoplado). Usa --branch.');
  } else if (b === 'main') {
    kind = 'main';
    if (target) errors.push('main no se integra en otra rama.');
    else warnings.push('Estás trabajando directamente en main: crea una rama feature/ o fix/.');
  } else if (b === 'develop') {
    kind = 'develop';
    expectedBase = 'main';
    if (!target) warnings.push('Estás trabajando directamente en develop: crea una rama feature/<TICKET>-<slug>.');
  } else if ((m = b.match(CHILD_RE))) {
    kind = 'hijo';
    expectedBase = m[1];
  } else if (PARENT_RE.test(b)) {
    kind = 'padre';
    expectedBase = 'develop';
  } else if (FIX_RE.test(b)) {
    kind = 'fix';
    expectedBase = 'main';
  } else if ((m = b.match(RELEASE_RE))) {
    kind = 'release';
    expectedBase = m[1];
  } else {
    errors.push(`Nombre de rama inválido: "${b}". ${hint(b)}`);
  }

  if (target && expectedBase && target !== expectedBase) {
    errors.push(`Base incorrecta para rama ${kind}: es "${target}" y debe ser "${expectedBase}".`);
  }
  return { ok: errors.length === 0, kind, branch: b, base: target, expectedBase, errors, warnings };
}

function hint(b) {
  if (/^(feature|fix)\//.test(b)) {
    const rest = b.split('/').slice(1).join('/');
    if (!new RegExp(`^${TICKET}-`).test(rest)) return 'Falta el ticket al inicio (p. ej. PROJ-123- o GH-45-).';
    if (/[A-Z_ ]/.test(rest.replace(new RegExp(`^${TICKET}`), ''))) return 'El slug debe ir en kebab-case minúsculas.';
    if (rest.includes('/')) return 'Usa "--" para ramas hijo, no "/".';
    if (b.startsWith('fix/') && rest.includes('--')) return 'Las ramas fix/ no tienen hijos.';
  }
  return 'Formatos válidos: feature/<TICKET>-<slug>, feature/<TICKET>-<slug>--<parte>, fix/<TICKET>-<slug>.';
}

export async function run(argv, ctx) {
  const { cwd, stdout, stderr, env } = ctx;
  let opts;
  try {
    opts = parseCli(argv, { branch: { type: 'string' }, base: { type: 'string' }, json: { type: 'boolean' } });
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    stderr.write(`branch-check: ${err.message}\n\n${HELP}`);
    return 2;
  }
  if (opts.help) { stdout.write(HELP); return 0; }

  const branch = opts.branch ?? (env.GITHUB_HEAD_REF || currentBranch(cwd));
  const base = opts.base ?? (env.GITHUB_BASE_REF || undefined);
  const result = checkBranch({ branch, base });

  if (opts.json) writeJson(stdout, result);
  else {
    const where = result.base ? ` → ${result.base}` : '';
    stdout.write(`${result.ok ? 'OK' : 'ERROR'}: ${result.branch || '(sin rama)'}${where} [${result.kind}]\n`);
    for (const e of result.errors) stdout.write(`  ✗ ${e}\n`);
    for (const w of result.warnings) stdout.write(`  ! ${w}\n`);
  }
  return result.ok ? 0 : 1;
}
