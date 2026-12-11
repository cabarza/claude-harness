// harness test-integrity: verifica en el diff que no se debilitaron los tests (acuerdo §19).
// Se usa como check obligatorio en la CI del PR y desde el hook SubagentStop.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, resolveBase, diffAgainst, changedFiles, parseDiff } from '../lib/git.mjs';
import { isTestFile, isThresholdConfig, focusViolations, skipViolations, loweredThresholds } from '../lib/policy.mjs';

const HELP = `Uso: harness test-integrity [--base <ref>] [--labels a,b] [--strict] [--json]

Falla (exit 1) si el diff contra la base:
  - añade tests enfocados (.only, fit, fdescribe)
  - desactiva tests (.skip, xit, @Disabled, test.fixme) sin un issue en la misma línea
  - baja umbrales de cobertura o mutation
  - modifica tests bloqueados en .harness/locked-tests (salvo desbloqueo con cambio de spec:
    openspec/ en el diff o label "spec-changed" si la spec vive en otro repo)
  - actualiza snapshots sin el label "snapshots-approved" (--labels o HARNESS_LABELS)

Los labels los pone una persona en el PR y la CI del PR los pasa en HARNESS_LABELS, con
HARNESS_PR=1. Solo ahí (CI y HARNESS_PR) se leen los labels y se exigen las reglas que un
label puede aprobar (test bloqueado, desbloqueo, snapshots). En local o en una corrida de CI
por push se informan como pendientes y no fallan: el gate es la CI del PR.
--strict (hook SubagentStop) las trata como violaciones: un subagente nunca toca tests bloqueados.
`;

/** Reglas que puede aprobar una persona con un label del PR. */
export const LABEL_GATED = new Set(['test-bloqueado', 'desbloqueo-sin-spec', 'snapshot-sin-aprobacion']);

const SNAPSHOT_RE = /(^|\/)__snapshots__\/|\.snap$|-snapshots\//;

export function parseLockList(text) {
  return String(text ?? '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

export function analyze({ files, diff, readBase, readHead, labels = [] }) {
  const violations = [];
  const paths = new Set(files.map((f) => f.path));
  const lockedBase = parseLockList(readBase('.harness/locked-tests'));
  const lockedHead = parseLockList(readHead('.harness/locked-tests'));
  // La spec puede vivir en el repo hub (§29 P1): entonces una persona marca el PR con el label `spec-changed`.
  const specChanged = [...paths].some((p) => /^openspec\//.test(p)) || labels.includes('spec-changed');

  for (const f of files) {
    const d = diff[f.path] ?? { added: [], removed: [] };
    if (isTestFile(f.path)) {
      for (const l of focusViolations(d.added)) violations.push({ rule: 'focus', path: f.path, detail: l.trim() });
      for (const l of skipViolations(d.added)) violations.push({ rule: 'skip-sin-issue', path: f.path, detail: l.trim() });
    }
    if (isThresholdConfig(f.path) && f.status !== 'A') {
      const before = readBase(f.path);
      const after = f.status === 'D' ? '' : readHead(f.path);
      if (before !== null) for (const x of loweredThresholds(before, after ?? '')) violations.push({ rule: 'umbral-rebajado', path: f.path, detail: x });
    }
    // Con la spec cambiada, un test bloqueado puede modificarse y seguir bloqueado.
    if (lockedBase.includes(f.path)) {
      if (!specChanged) violations.push({ rule: 'test-bloqueado', path: f.path, detail: 'modificado sin desbloqueo por cambio de spec' });
    }
    if (SNAPSHOT_RE.test(f.path) && f.status !== 'A' && !labels.includes('snapshots-approved')) {
      violations.push({ rule: 'snapshot-sin-aprobacion', path: f.path, detail: 'requiere label snapshots-approved' });
    }
  }
  if (lockedBase.some((p) => !lockedHead.includes(p)) && !specChanged) {
    violations.push({ rule: 'desbloqueo-sin-spec', path: '.harness/locked-tests', detail: 'se quitaron tests bloqueados sin cambiar la spec (openspec/ o label spec-changed)' });
  }
  return { ok: violations.length === 0, violations };
}

export async function run(argv, ctx) {
  if (argv.includes('--help')) { ctx.stdout.write(HELP); return 0; }
  const opt = (name) => { const i = argv.indexOf(name); return i !== -1 ? argv[i + 1] : undefined; };
  const cwd = ctx.cwd;
  const top = (git(['rev-parse', '--show-toplevel'], { cwd, allowFail: true }) ?? '').trim();
  if (!top) { ctx.stderr.write('harness test-integrity: no es un repositorio git.\n'); return 2; }
  const base = resolveBase({ cwd: top, base: opt('--base'), env: ctx.env });
  const mergeBase = base === 'HEAD' ? 'HEAD' : (git(['merge-base', base, 'HEAD'], { cwd: top, allowFail: true }) ?? '').trim() || base;
  const inCi = Boolean(ctx.env.CI) && Boolean(ctx.env.HARNESS_PR);
  const labels = inCi ? (opt('--labels') ?? ctx.env.HARNESS_LABELS ?? '').split(',').map((s) => s.trim()).filter(Boolean) : [];
  const result = analyze({
    files: changedFiles({ cwd: top, base }),
    diff: parseDiff(diffAgainst({ cwd: top, base })),
    readBase: (p) => git(['show', `${mergeBase}:${p}`], { cwd: top, allowFail: true }),
    readHead: (p) => (existsSync(join(top, p)) ? readFileSync(join(top, p), 'utf8') : null),
    labels,
  });
  // Fuera de la CI, lo que aprueba un label queda pendiente: lo exige la CI del PR.
  const pending = inCi || argv.includes('--strict') ? [] : result.violations.filter((v) => LABEL_GATED.has(v.rule));
  const violations = result.violations.filter((v) => !pending.includes(v));
  const ok = violations.length === 0;
  if (argv.includes('--json')) ctx.stdout.write(`${JSON.stringify({ base, ok, violations, pending }, null, 2)}\n`);
  else {
    if (ok) ctx.stdout.write(`test-integrity: OK (base ${base})\n`);
    else {
      ctx.stdout.write(`test-integrity: ${violations.length} violación(es) (base ${base})\n`);
      for (const v of violations) ctx.stdout.write(`  - [${v.rule}] ${v.path}: ${v.detail}\n`);
    }
    if (pending.length) {
      ctx.stdout.write(`test-integrity: ${pending.length} pendiente(s) de aprobación en el PR (la CI falla hasta que una persona ponga el label):\n`);
      for (const v of pending) ctx.stdout.write(`  - [${v.rule}] ${v.path}: ${v.detail}\n`);
    }
  }
  return ok ? 0 : 1;
}
