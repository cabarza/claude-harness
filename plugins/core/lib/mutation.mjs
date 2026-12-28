// Mutation testing (§19): qué líneas de lógica cambió el PR y qué puntaje dan los mutantes de esas líneas.
// Lee el reporte JSON estándar (mutation-testing-report-schema): no depende de la herramienta que lo produjo.
import { git } from './git.mjs';
import { EVIDENCE_DIR, parseMutationEvidence } from './evidence.mjs';
import { isTest } from '../scripts/triage.mjs';

/** Puntaje mínimo en tier medio y alto. */
export const MIN_SCORE = 60;
/** Evidencias que deben haber llegado a la base antes de que el puntaje bloquee. */
export const CALIBRATION = 5;
/** Con menos mutantes, el puntaje solo se informa: uno solo lo movería más de 10 puntos. */
export const MIN_MUTANTS = 10;
/** Límite de seguridad para una corrida colgada; nunca recorta la medición. */
export const MAX_MINUTES = 30;

/** ¿El archivo tiene lógica que se deba mutar? */
export const isLogic = (path) => /^src\/.+\.[cm]?[jt]sx?$/.test(path)
  && !isTest(path) && !/\.int-spec\.[cm]?[jt]sx?$/.test(path)
  && !/\.d\.[cm]?ts$/.test(path) && !/(^|\/)(generated|__mocks__)\//.test(path)
  && !/\.module\.ts$/.test(path) && !/(^|\/)main\.ts$/.test(path);

/** Rangos `ruta:desde-hasta` de las líneas de lógica agregadas o modificadas en HEAD desde que salió de `base`. */
export function changedRanges({ cwd, base }) {
  // Opciones explícitas: la configuración de git de cada máquina no puede cambiar el resultado.
  const diff = git(['-c', 'core.quotePath=false', '-c', 'diff.interHunkContext=0', 'diff', '-U0', '-M50%', '-l20000', '--text', '--indent-heuristic', '--no-color', '--no-ext-diff', '--no-textconv',
    '--src-prefix=a/', '--dst-prefix=b/', '--diff-algorithm=myers', '--merge-base', base, 'HEAD', '--', 'src/'], { cwd });
  const ranges = [];
  let path = null;
  let pending = 0; // líneas del hunk por saltar: su contenido puede parecer un encabezado
  for (const line of diff.split('\n')) {
    if (pending > 0) { if (/^[+-]/.test(line)) pending -= 1; continue; }
    if (line.startsWith('+++ ')) {
      const raw = line.slice(4).replace(/\t$/, '');
      if (raw.startsWith('"')) throw new Error(`no puedo medir ${raw}: la ruta tiene caracteres especiales.`);
      path = raw === '/dev/null' ? null : raw.slice(2);
      continue;
    }
    const h = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!h) continue;
    const added = Number(h[3] ?? 1);
    pending = Number(h[1] ?? 1) + added;
    if (!path || !added || !isLogic(path)) continue;
    if (/[,*?{}[\]!:]/.test(path)) throw new Error(`no puedo medir ${path}: la ruta tiene caracteres que la herramienta interpreta como patrón.`);
    ranges.push({ path, from: Number(h[2]), to: Number(h[2]) + added - 1 });
  }
  return ranges.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.from - b.from)).map((r) => `${r.path}:${r.from}-${r.to}`);
}

/** Código que cambió fuera de src/ (monorepos) o en otro lenguaje: esta medición no lo ve y hay que decirlo. */
export function codeOutsideSrc({ cwd, base }) {
  const files = git(['diff', '--name-only', '-z', '--no-renames', '--diff-filter=d', '--merge-base', base, 'HEAD'], { cwd }).split('\0');
  return files.filter((f) => /\.([cm]?[jt]sx?|java|kt)$/.test(f) && !/\.d\.[cm]?ts$/.test(f) && !/\.config\.[^/]+$/.test(f) && !isTest(f)
    && !(f.startsWith('src/') && !/\.(java|kt)$/.test(f)));
}

export const rangeFile = (range) => range.slice(0, range.lastIndexOf(':'));

/** Puntaje entero hacia abajo (59,9 no es 60); null si no hay nada que medir. */
export const scoreOf = ({ detected, total }) => (total ? Math.floor((detected * 100) / total) : null);

/**
 * ¿El motivo está escrito en un comentario del código? El reporte no distingue ese caso de una exclusión por
 * configuración (`ignoreStatic`, plugins), que no debe mejorar el puntaje.
 */
const writtenReason = (source, reason) => String(source ?? '').split('\n').some((l) => {
  const why = /Stryker disable(?: next-line)? [a-zA-Z, ]+:(.+)$/.exec(l)?.[1];
  return why !== undefined && why.replace(/\*\/.*$/, '').trim() === reason;
});

/** Resume el reporte. Excluir mutantes no mejora el puntaje, salvo los textos y los que traen un motivo escrito. */
export function summarize(report, ranges) {
  if (!report?.files || typeof report.files !== 'object') throw new Error('el reporte de mutation no trae `files`.');
  const s = { total: 0, detected: 0, timeout: 0, survived: 0, noCoverage: 0, invalid: 0 };
  const undetected = [];
  const excused = [];
  const measured = new Set();
  const lines = new Map();
  for (const r of ranges) {
    const [from, to] = r.slice(r.lastIndexOf(':') + 1).split('-').map(Number);
    lines.set(rangeFile(r), [...(lines.get(rangeFile(r)) ?? []), [from, to]]);
  }
  for (const [file, { mutants, source } = {}] of Object.entries(report.files)) {
    if (!Array.isArray(mutants)) throw new Error(`el reporte de mutation no trae los mutantes de ${file}.`);
    if (mutants.length) measured.add(file);
    for (const m of mutants) {
      const at = { file, line: m.location?.start?.line ?? null, mutator: m.mutatorName };
      if (!lines.get(file)?.some(([from, to]) => at.line >= from && at.line <= to)) throw new Error(`el reporte de mutation trae mutantes que no se pidieron (${file}:${at.line}): \`task mutation\` debe medir solo HARNESS_MUTATE.`);
      const reason = (m.statusReason ?? '').trim();
      const miss = (why) => { s.total += 1; undetected.push(why ? { ...at, reason: why } : at); };
      if (m.status === 'Killed') { s.total += 1; s.detected += 1; }
      else if (m.status === 'Timeout') { s.total += 1; s.detected += 1; s.timeout += 1; }
      else if (m.status === 'Survived') { s.survived += 1; miss(); }
      else if (m.status === 'NoCoverage') { s.noCoverage += 1; miss('sin cobertura'); }
      else if (m.status === 'CompileError' || m.status === 'RuntimeError') s.invalid += 1;
      else if (m.status === 'Ignored') {
        if (m.mutatorName === 'StringLiteral') continue;
        if (writtenReason(source, reason)) excused.push({ ...at, reason });
        else if (!reason || reason === 'Ignored using a comment') miss('excluido sin motivo');
        else miss('excluido por configuración');
      } else throw new Error(`el reporte de mutation está incompleto: mutante en estado ${m.status} en ${file}.`);
    }
  }
  return { ...s, score: scoreOf(s), undetected, excused, withoutMutants: [...new Set(ranges.map(rangeFile))].filter((f) => !measured.has(f)) };
}

/** Evidencias de mutation que ya están en `base` y tienen mutantes suficientes. */
export function calibrationCount(cwd, base) {
  const files = (git(['ls-tree', '--name-only', '--full-tree', base, EVIDENCE_DIR], { cwd, allowFail: true }) ?? '').split('\n').filter((f) => /\/mutation-[^/]+\.json$/.test(f));
  return files.filter((f) => (parseMutationEvidence(git(['show', `${base}:${f}`], { cwd, allowFail: true }))?.total ?? 0) >= MIN_MUTANTS).length;
}
