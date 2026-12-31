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
    if (c === '/' && text[i + 1] !== '>' && (prev === '' || /(?:[(,=:[!&|?{};+*%~^]|=>|\b(?:return|typeof|case|in|of|void))$/.test(prev))) {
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
const MODIFIERS = new Set(['skip', 'only', 'concurrent', 'sequential', 'serial', 'parallel', 'failing', 'fails', 'fixme', 'todo', 'each', 'describe']);
const CALL_RE = /(?<![\w$.])(x?(?:it|test|describe|context)|suite|fit|fdescribe|fcontext)((?:\s*\.\s*\w+)*)/g;
const unescape = (s) => s.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\(["'`\\])/g, '$1');

/**
 * Lee un archivo de pruebas JS/TS. `calls` son sus it/test/describe:
 *   { keyword, mods, start, end, line, group, name, path, disabled, conditional }
 * `name` es null si el nombre no es un texto literal; `path`, los describe que la contienen; `conditional`, un skip de
 * Playwright con condición (`test.skip(cond, 'motivo')` o `if (cond) test.skip()`), que no declara una prueba.
 */
export function readSource(text) {
  const kind = classify(text);
  const skipSpace = (i) => { while (i < text.length && (kind[i] === COMMENT || (kind[i] === CODE && /\s/.test(text[i])))) i++; return i; };
  /** Fin de lo que se abre en `i`; anota en `commas` las comas de primer nivel. */
  const close = (i, commas = []) => {
    const [a, b] = [text[i], OPEN[text[i]]];
    let depth = 0;
    let inner = 0;
    for (; i < text.length; i++) {
      if (kind[i] === TEMPLATE) { continue; }
      if (kind[i] !== CODE) continue;
      const c = text[i];
      if (c === '[' || c === '{') inner++;
      else if (c === ']' || c === '}') inner--;
      if (c === a) depth++;
      else if (c === b && !(b === '>' && text[i - 1] === '=') && --depth === 0) return i + 1;
      else if (c === ',' && depth === 1 && inner === 0) commas.push(i);
    }
    return -1;
  };
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  const lineOf = (index) => { let [lo, hi] = [0, starts.length]; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (starts[mid] <= index) lo = mid; else hi = mid; } return lo + 1; };
  const calls = [];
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
    const commas = [];
    const end = close(i, commas);
    if (end === -1) continue;
    const first = skipSpace(i + 1);
    const lit = /^(["'`])((?:\\[\s\S]|(?!\1)[^\\])*)\1/.exec(text.slice(first, first + 2000));
    const literal = kind[first] === TEXT || kind[first] === TEMPLATE;
    const disabled = m[1].startsWith('x') || mods.includes('skip') || mods.includes('fixme');
    const second = commas.length ? skipSpace(commas[0] + 1) : end - 1;
    let before = m.index - 1;
    while (before >= 0 && /[ \t]/.test(text[before])) before--;
    const guarded = first === end - 1 && text[before] === ')';
    const conditional = disabled && m[1] === 'test' && !mods.includes('each') && (guarded || (first < end - 1 && !literal && !/^true\b/.test(text.slice(first, first + 5))
      && (second >= end - 1 || kind[second] === TEXT || kind[second] === TEMPLATE)));
    calls.push({
      keyword: m[1], mods, start: m.index, end, line: lineOf(m.index), endLine: lineOf(end - 1), disabled, conditional,
      group: /describe|context|suite/.test(m[1]) || mods.includes('describe'), name: literal && lit ? unescape(lit[2]) : null,
    });
  }
  const groups = calls.filter((c) => c.group);
  for (const c of calls) c.path = groups.filter((g) => g.start < c.start && c.end <= g.end).map((g) => g.name ?? '');
  return {
    calls, tests: calls.filter((c) => !c.group && !c.conditional),
    isComment: (index) => kind[index] === COMMENT,
    inside: (index) => index < text.length && kind[index] !== CODE && kind[index] !== COMMENT,
  };
}

export const findTests = (text) => readSource(text).tests;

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
