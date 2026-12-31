// Lector mínimo de archivos de prueba JS/TS: ubica las llamadas it(…)/test(…) sin confundirse con textos,
// comentarios, plantillas ni expresiones regulares. También lee la marca de cuarentena (acuerdo §19).

const CODE = 0;
const TEXT = 1;
const COMMENT = 2;
const TEMPLATE = 3;

/** Tipo de cada carácter: código, texto (o regex), comentario o plantilla. */
function classify(text) {
  const n = text.length;
  const kind = new Uint8Array(n);
  const braces = []; // llaves abiertas dentro de cada `${`
  let i = 0;
  let prev = ''; // código anterior, sin espacios: decide si `/` empieza una regex
  const paint = (to, k) => { kind.fill(k, i, to); i = to; };
  const template = (from) => {
    let j = from;
    while (j < n && text[j] !== '`' && !(text[j] === '$' && text[j + 1] === '{')) j += text[j] === '\\' ? 2 : 1;
    if (text[j] === '$') { braces.push(0); paint(j + 2, TEMPLATE); prev = '{'; } else { paint(Math.min(j + 1, n), TEMPLATE); prev = '`'; }
  };
  const until = (re) => { re.lastIndex = i; const m = re.exec(text); return m && m.index === i ? i + m[0].length : -1; };
  while (i < n) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') { const e = text.indexOf('\n', i); paint(e === -1 ? n : e, COMMENT); continue; }
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); paint(e === -1 ? n : e + 2, COMMENT); continue; }
    if (c === '`') { template(i + 1); continue; }
    if ((c === '"' || c === "'") && !/\w/.test(text[i - 1] ?? '')) {
      // Pegado a una letra, o sin cierre en la línea, es un apóstrofo de texto JSX.
      const e = until(c === '"' ? /"(?:[^"\\\n]|\\[\s\S])*"/y : /'(?:[^'\\\n]|\\[\s\S])*'/y);
      if (e !== -1) { paint(e, TEXT); prev = c; continue; }
    }
    if (c === '/' && (prev === '' || /(?:[(,=:[!&|?{};+*%~^]|=>|\b(?:return|typeof|case|in|of|void))$/.test(prev))) {
      const e = until(/\/(?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/\w*/y);
      if (e !== -1) { paint(e, TEXT); prev = '/x/'; continue; }
    }
    if (braces.length && c === '{') braces[braces.length - 1]++;
    else if (braces.length && c === '}' && braces[braces.length - 1]-- === 0) { braces.pop(); template(i + 1); continue; }
    if (!/\s/.test(c)) prev = (prev + c).slice(-8);
    else if (/\w$/.test(prev)) prev += ' ';
    i++;
  }
  return kind;
}

const OPEN = { '(': ')', '<': '>' };
const MODIFIERS = new Set(['skip', 'only', 'concurrent', 'sequential', 'failing', 'fails', 'fixme', 'todo', 'each']);
const CALL_RE = /(?<![\w$.])(x?(?:it|test)|fit)((?:\s*\.\s*\w+)*)/g;

/**
 * Pruebas del texto: [{ keyword, mods, start, line, name }]. `start` es la posición de la palabra clave y `name`
 * es null si el nombre no es un texto literal.
 */
export function findTests(text) {
  const kind = classify(text);
  const skipSpace = (i) => { while (i < text.length && (kind[i] === COMMENT || (kind[i] === CODE && /\s/.test(text[i])))) i++; return i; };
  const close = (i) => {
    const [a, b] = [text[i], OPEN[text[i]]];
    let depth = 0;
    for (; i < text.length; i++) {
      if (kind[i] !== CODE) continue;
      if (text[i] === a) depth++;
      else if (text[i] === b && !(b === '>' && text[i - 1] === '=') && --depth === 0) return i + 1;
    }
    return -1;
  };
  const out = [];
  for (const m of text.matchAll(CALL_RE)) {
    if (kind[m.index] !== CODE) continue;
    const mods = m[2].split('.').map((s) => s.trim()).filter(Boolean);
    if (!mods.every((x) => MODIFIERS.has(x))) continue;
    let i = skipSpace(m.index + m[0].length);
    if (text[i] === '<') { i = close(i); if (i === -1) continue; i = skipSpace(i); }
    if (mods.at(-1) === 'each') {
      if (text[i] === '(') i = close(i);
      else if (text[i] === '`') { do i++; while (i < text.length && kind[i] === TEMPLATE); } else continue;
      if (i === -1) continue;
      i = skipSpace(i);
    }
    if (text[i] !== '(' || kind[i] !== CODE) continue;
    i = skipSpace(i + 1);
    const lit = /^(["'`])((?:\\[\s\S]|(?!\1)[^\\])*)\1/.exec(text.slice(i, i + 2000));
    out.push({
      keyword: m[1], mods, start: m.index, line: text.slice(0, m.index).split('\n').length,
      name: kind[i] !== CODE && lit ? lit[2].replace(/\\(["'`])/g, '$1') : null,
    });
  }
  return out;
}

/** `isComment(i)`: ¿es un comentario? `inside(i)`: ¿cae dentro de un texto o una plantilla? */
export function reader(text) {
  const kind = classify(text);
  return { isComment: (index) => kind[index] === COMMENT, inside: (index) => index < text.length && kind[index] !== CODE && kind[index] !== COMMENT };
}

const MARK_RE = /\/\/\s*@quarantine\b([^\r\n]*)/;
export const ISSUE_RE = /^(?:[A-Z][A-Z0-9]+-\d+|#\d+)$/;

const isDate = (s) => /^\d{4}-\d\d-\d\d$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);

/** { issue, until } de `// @quarantine <ticket> <AAAA-MM-DD>`; null si la línea no tiene marca. */
export function parseMark(line) {
  const m = MARK_RE.exec(line);
  if (!m) return null;
  const words = m[1].trim().split(/\s+/);
  return { issue: words.find((w) => ISSUE_RE.test(w)) ?? null, until: words.find(isDate) ?? null };
}

export const markIndex = (line) => MARK_RE.exec(line)?.index ?? -1;
export const dropMark = (line) => line.replace(/ ?\/\/\s*@quarantine\b[^\r\n]*/, '');

/** La línea sin la marca y sin el `.skip` de la prueba. */
export function stripMark(line) {
  return dropMark(line).replace(/(?<![\w$.])((?:it|test)(?:\.concurrent)?)\.skip\b/, '$1');
}
