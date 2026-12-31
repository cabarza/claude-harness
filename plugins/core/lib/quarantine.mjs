// Cuarentena de pruebas inestables (acuerdo §19): `it.skip('…') // @quarantine PROJ-77 2027-01-11`.
// La marca vive en la línea de la prueba, vence y siempre la aprueba una persona.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './git.mjs';
import { isTestFile } from './policy.mjs';
import { findTests, markIndex, parseMark, readSource } from './test-source.mjs';

export { parseMark } from './test-source.mjs';

export const MAX_DAYS = 14;
export const MAX_TESTS = 5;
export const MAX_SHARE = 0.02;

/** Pruebas que pueden estar en cuarentena a la vez: el menor entre 5 y el 2 % del total, y al menos 1. */
export const limitFor = (total) => Math.max(1, Math.min(MAX_TESTS, Math.floor(total * MAX_SHARE)));

/** Fecha AAAA-MM-DD en UTC: la misma en cualquier máquina y en la CI. */
export const dayOf = (date) => date.toISOString().slice(0, 10);
export const addDays = (day, n) => dayOf(new Date(Date.parse(day) + n * 86_400_000));
export const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

const isJs = (file) => /\.[cm]?[jt]sx?$/.test(file);

/** Pruebas con ese nombre exacto; si no hay, las que lo contienen. */
export function matchTests(text, name) {
  const tests = findTests(text);
  const exact = tests.filter((t) => t.name === name);
  return exact.length ? exact : tests.filter((t) => t.name?.includes(name));
}

function findOne(text, name) {
  const hits = matchTests(text, name);
  if (!hits.length) throw new Error(`no hay ninguna prueba con el nombre «${name}».`);
  if (hits.length > 1) throw new Error(`«${name}» calza con ${hits.length} pruebas (líneas ${hits.map((t) => t.line).join(', ')}): usa el nombre completo o haz que sea único.`);
  return hits[0];
}

/**
 * Marcas de un archivo JS/TS con su prueba. La marca va en la línea de la prueba o sola en la siguiente, donde la deja
 * Prettier. `test` es null si no está en una sola prueba desactivada.
 */
function marked(text) {
  if (!text.includes('@quarantine')) return [];
  const { calls, isComment } = readSource(text);
  const out = [];
  let offset = 0;
  for (const [i, line] of text.split('\n').entries()) {
    const at = markIndex(line);
    if (at !== -1 && isComment(offset + at)) {
      const alone = !line.slice(0, at).trim();
      const here = calls.filter((t) => t.line === (alone ? i : i + 1) && (alone || t.start < offset + at) && !t.conditional);
      const test = here.length === 1 && here[0].disabled && !here[0].group && here[0].name !== null ? here[0] : null;
      out.push({ test, alone, line: i + 1, from: offset, at: offset + at, end: offset + line.replace(/\r$/, '').length, ...parseMark(line) });
    }
    offset += line.length + 1;
  }
  return out;
}

/** El texto sin esa marca y, si la prueba usa `.skip`, sin él. */
function unmark(text, { test, alone, from, at, end }) {
  const next = text.indexOf('\n', end);
  const cut = alone ? [from, next === -1 ? text.length : next + 1] : [text[at - 1] === ' ' ? at - 1 : at, end];
  const head = text.slice(0, cut[0]);
  const word = /^((?:it|test)(?:\.concurrent)?)\.skip\b/.exec(text.slice(test.start));
  const clean = word ? `${head.slice(0, test.start)}${word[1]}${head.slice(test.start + word[0].length)}` : head;
  return `${clean}${text.slice(cut[1])}`;
}

/** Desactiva la prueba y pone la marca en su línea. */
export function addMark(text, { name, issue, until }) {
  const test = findOne(text, name);
  if (marked(text).some((m) => m.test?.start === test.start)) throw new Error('la prueba ya está en cuarentena. Para renovarla: `harness quarantine remove` y después `add`.');
  if (test.disabled) throw new Error('la prueba ya está desactivada.');
  const odd = test.keyword === 'fit' ? 'fit' : test.mods.find((m) => !['each', 'concurrent'].includes(m));
  if (odd) throw new Error(`la prueba usa «${odd}»: quítalo antes de ponerla en cuarentena.`);
  const eol = text.indexOf('\n', test.start);
  const end = eol === -1 ? text.length : text[eol - 1] === '\r' ? eol - 1 : eol;
  const cut = test.start + (/^(?:it|test)(?:\.concurrent)?/.exec(text.slice(test.start))[0].length);
  const out = `${text.slice(0, cut)}.skip${text.slice(cut, end)} // @quarantine ${issue} ${until}${text.slice(end)}`;
  // Se comprueba leyendo el resultado: una marca que nadie ve dejaría la prueba desactivada para siempre.
  if (!marked(out).some((m) => m.test?.start === test.start && m.test.name === test.name && m.issue === issue && m.until === until)) {
    throw new Error('no puedo dejar la marca en esa línea (hay otra prueba, o termina dentro de un texto): deja la prueba en una línea aparte y repite, o pon `.skip` y la marca a mano.');
  }
  return out;
}

/** Reactiva la prueba: quita la marca y el `.skip`. */
export function removeMark(text, { name }) {
  const test = findOne(text, name);
  const mark = marked(text).find((m) => m.test?.start === test.start);
  if (!mark) throw new Error('la prueba no está en cuarentena.');
  return unmark(text, mark);
}

/** Marcas de un archivo. `name` es null si la marca no está en una sola prueba desactivada. */
export function marksOf(file, text) {
  if (isJs(file)) return marked(text).map(({ test, line, issue, until }) => ({ file, line: test?.line ?? line, name: test?.name ?? null, issue, until }));
  return text.split('\n').flatMap((line, i) => {
    const mark = parseMark(line);
    return mark ? [{ file, line: i + 1, name: /@(Disabled|Ignore)\b/.test(line) ? line.slice(0, markIndex(line)).trim() : null, ...mark }] : [];
  });
}

/**
 * Identidad de cada cuarentena, para comparar dos versiones de un archivo: la prueba con sus describe y su orden entre
 * las que se llaman igual, el ticket y la fecha. Devuelve [{ mark, key }].
 */
export function quarantineKeys(file, text) {
  const marks = marksOf(file, text);
  if (!marks.length) return [];
  const tests = isJs(file) ? findTests(text) : [];
  const same = (a, b) => a.name === b.name && a.path.join('\0') === b.path.join('\0');
  const lines = text.split('\n');
  return marks.map((mark) => {
    const test = tests.find((t) => t.line === mark.line && t.name === mark.name);
    // En Java la prueba está en las líneas siguientes a la anotación.
    const id = test ? [...test.path, test.name, tests.filter((t) => t.start < test.start && same(t, test)).length] : [mark.name, isJs(file) ? mark.line : lines.slice(mark.line, mark.line + 4).join('\n')];
    return { mark, key: JSON.stringify([file, id, mark.issue, mark.until]) };
  });
}

/** ¿El único cambio entre los dos textos es poner, renovar o quitar cuarentenas? */
export function onlyQuarantine(file, before, after) {
  if (!isJs(file) || before === after) return false;
  const active = (text) => marked(text).filter((m) => m.test && m.issue && m.until).sort((a, b) => b.at - a.at).reduce(unmark, text);
  return active(before) === active(after);
}

// `it.skip(`, `it.skip.each(`, `it.concurrent.skip(`…
const SKIP_RE = /(?<![\w$.])(?:it|test|describe|context|suite)(?:\.(?:concurrent|sequential|serial|parallel|failing|fails|only|describe))*\.(?:skip|fixme)(?:\.\w+)*\s*[(`<]|\b(?:xit|xdescribe|xcontext|xtest)(?:\.\w+)*\s*[(`<]|@Disabled\b|@Ignore\b/;
const TODO_RE = /\b(?:it|test)(?:\.\w+)*\.todo\b/;
const ISSUE_RE = /(#\d+|\b[A-Z][A-Z0-9]+-\d+\b|\bGH-\d+\b|issues\/\d+)/;

const hasIssue = (s) => ISSUE_RE.test(s.replace(/\bSC-[A-Z0-9-]+-\d+\b/g, ''));

/**
 * Líneas agregadas a `file` que desactivan pruebas sin una cuarentena válida (`quarantine: true`), o que las omiten
 * (condicional, todo) sin ticket. `text` es el archivo completo después del cambio. Ante la duda, se informa: una línea
 * solo se acepta si el lector de código encuentra ahí la marca o el skip condicional.
 */
export function skipViolations(file, text, addedLines) {
  const added = new Set(addedLines);
  const lines = String(text ?? '').split('\n');
  const hits = lines.map((line, i) => ({ line, i })).filter(({ line }) => added.has(line) && (SKIP_RE.test(line) || TODO_RE.test(line)));
  if (!hits.length) return [];
  const calls = isJs(file) ? readSource(text).calls : [];
  const marks = marksOf(file, text).filter((m) => m.name !== null && m.issue && m.until);
  return hits.flatMap(({ line, i }) => {
    const bad = (quarantine) => [{ line, quarantine }];
    const here = calls.filter((c) => c.line === i + 1);
    if (!SKIP_RE.test(line)) {
      const end = Math.max(i + 1, ...here.map((c) => c.endLine));
      return hasIssue(lines.slice(i, end).join('\n')) ? [] : bad(false);
    }
    if (marks.some((m) => m.line === i + 1)) return [];
    const off = here.filter((c) => c.disabled);
    if (!off.length || !off.every((c) => c.conditional)) return bad(true);
    return off.every((c) => hasIssue(lines.slice(i, c.endLine).join('\n'))) ? [] : bad(false);
  });
}

/** Archivos de prueba versionados, con su texto actual. */
export function testFiles(root) {
  return (git(['ls-files', '-z'], { cwd: root, allowFail: true }) ?? '').split('\0')
    .filter((f) => isTestFile(f) && /\.([cm]?[jt]sx?|java|kt)$/.test(f) && existsSync(join(root, f)) && statSync(join(root, f)).isFile())
    .map((file) => ({ file, text: readFileSync(join(root, file), 'utf8') }));
}

const countTests = (file, text) => (isJs(file) ? findTests(text).filter((t) => t.name !== null).length : (text.match(/@(?:Parameterized)?Test\b/g) ?? []).length);

/** Cuarentenas del repo y total de pruebas (0 si no hay ninguna marca: no hace falta contarlas). */
export function scan(root) {
  const files = testFiles(root);
  const marks = files.flatMap(({ file, text }) => marksOf(file, text));
  return { marks, total: marks.length ? files.reduce((n, { file, text }) => n + countTests(file, text), 0) : 0 };
}

/** Reglas que incumplen las cuarentenas del repo. */
export function problems({ marks, total, today }) {
  const out = [];
  const add = (rule, m, detail) => out.push({ rule, path: m.file, detail: `línea ${m.line}: ${detail}` });
  for (const m of marks) {
    if (m.name === null) add('cuarentena-invalida', m, 'la marca tiene que ir en la línea de una sola prueba desactivada (no en un describe ni en una prueba activa)');
    else if (!m.issue || !m.until) add('cuarentena-invalida', m, 'faltan el ticket o la fecha: `// @quarantine PROJ-77 AAAA-MM-DD`');
    else if (m.until > addDays(today, MAX_DAYS)) add('cuarentena-invalida', m, `vence el ${m.until}, a más de ${MAX_DAYS} días`);
    else if (m.until < today) add('cuarentena-vencida', m, `«${m.name}» (${m.issue}) venció el ${m.until}: arréglala y reactívala, o renuévala con \`harness quarantine\``);
  }
  const limit = limitFor(total);
  if (marks.length > limit) out.push({ rule: 'cuarentena-excedida', path: marks.at(-1).file, detail: `${marks.length} pruebas en cuarentena; el máximo es ${limit} (de ${total} pruebas)` });
  return out;
}
