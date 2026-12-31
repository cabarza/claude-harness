// Cuarentena de pruebas inestables (acuerdo §19): `it.skip('…') // @quarantine PROJ-77 2027-01-11`.
// La marca vive en la línea de la prueba, vence y siempre la aprueba una persona.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './git.mjs';
import { isTestFile, needsQuarantine } from './policy.mjs';
import { dropMark, findTests, markIndex, parseMark, reader, stripMark } from './test-source.mjs';

export { parseMark, stripMark } from './test-source.mjs';

export const MAX_DAYS = 14;
export const MAX_TESTS = 5;
export const MAX_SHARE = 0.02;

/** Pruebas que pueden estar en cuarentena a la vez: el menor entre 5 y el 2 % del total, y al menos 1. */
export const limitFor = (total) => Math.max(1, Math.min(MAX_TESTS, Math.floor(total * MAX_SHARE)));

/** Fecha AAAA-MM-DD en UTC: la misma en cualquier máquina y en la CI. */
export const dayOf = (date) => date.toISOString().slice(0, 10);
export const addDays = (day, n) => dayOf(new Date(Date.parse(day) + n * 86_400_000));
export const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

const isDisabled = (t) => t.keyword.startsWith('x') || t.mods.includes('skip') || t.mods.includes('fixme');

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
  const at = text.lastIndexOf('\n', hits[0].start - 1) + 1;
  const eol = text.indexOf('\n', at);
  const end = eol === -1 ? text.length : text[eol - 1] === '\r' ? eol - 1 : eol;
  return { test: hits[0], at, end, line: text.slice(at, end) };
}

/** Desactiva la prueba y pone la marca en su línea. */
export function addMark(text, { name, issue, until }) {
  const { test, end, line } = findOne(text, name);
  if (parseMark(line)) throw new Error('la prueba ya está en cuarentena. Para renovarla: `harness quarantine remove` y después `add`.');
  if (isDisabled(test)) throw new Error('la prueba ya está desactivada.');
  const odd = test.keyword === 'fit' ? 'fit' : test.mods.find((m) => !['each', 'concurrent'].includes(m));
  if (odd) throw new Error(`la prueba usa «${odd}»: quítalo antes de ponerla en cuarentena.`);
  if (reader(text).inside(end)) throw new Error('la línea termina dentro de un texto: pon `.skip` y la marca a mano, en una línea aparte.');
  const cut = test.start + (/^(?:it|test)(?:\.concurrent)?/.exec(text.slice(test.start))[0].length);
  return `${text.slice(0, cut)}.skip${text.slice(cut, end)} // @quarantine ${issue} ${until}${text.slice(end)}`;
}

/** Reactiva la prueba: quita la marca y el `.skip`. */
export function removeMark(text, { name }) {
  const { test, at, end, line } = findOne(text, name);
  if (!parseMark(line)) throw new Error('la prueba no está en cuarentena.');
  const from = test.start - at;
  const clean = dropMark(line.slice(from).replace(/^((?:it|test)(?:\.concurrent)?)\.skip\b/, '$1'));
  return `${text.slice(0, at)}${line.slice(0, from)}${clean}${text.slice(end)}`;
}

/** Marcas de un archivo. `name` es null si la marca no está en una sola prueba desactivada. */
export function marksOf(file, text) {
  if (!text.includes('@quarantine')) return [];
  const js = /\.[cm]?[jt]sx?$/.test(file);
  const tests = js ? findTests(text) : [];
  const { isComment } = js ? reader(text) : { isComment: () => true };
  const out = [];
  let offset = 0;
  for (const [i, line] of text.split('\n').entries()) {
    const at = markIndex(line);
    if (at !== -1 && isComment(offset + at)) {
      const here = tests.filter((t) => t.line === i + 1);
      const name = js ? (here.length === 1 && isDisabled(here[0]) ? here[0].name : null) : /@(Disabled|Ignore)\b/.test(line) ? line.trim() : null;
      out.push({ file, line: i + 1, name, ...parseMark(line) });
    }
    offset += line.length + 1;
  }
  return out;
}

/** ¿El único cambio entre los dos textos es poner, renovar o quitar cuarentenas? */
export function onlyQuarantine(file, before, after) {
  const [a, b] = [before.split('\n'), after.split('\n')];
  const [marksA, marksB] = [before, after].map((t) => new Set(marksOf(file, t).filter((m) => m.name !== null).map((m) => m.line)));
  const changed = b.map((_, i) => i).filter((i) => a[i] !== b[i]);
  return a.length === b.length && changed.length > 0 && changed.every((i) => {
    const marked = marksB.has(i + 1);
    return stripMark(a[i]) === stripMark(b[i]) && (marked || (marksA.has(i + 1) && !parseMark(b[i]) && !needsQuarantine(b[i])));
  });
}

/** Archivos de prueba versionados, con su texto actual. */
export function testFiles(root) {
  return (git(['ls-files', '-z'], { cwd: root, allowFail: true }) ?? '').split('\0')
    .filter((f) => isTestFile(f) && /\.([cm]?[jt]sx?|java|kt)$/.test(f) && existsSync(join(root, f)) && statSync(join(root, f)).isFile())
    .map((file) => ({ file, text: readFileSync(join(root, file), 'utf8') }));
}

const countTests = (file, text) => (/\.[cm]?[jt]sx?$/.test(file) ? findTests(text).filter((t) => t.name !== null).length : (text.match(/@(?:Parameterized)?Test\b/g) ?? []).length);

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
