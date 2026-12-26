// Qué cambios de un repo de infra puede mergear el bot (acuerdo §32 S6). El `plan` corre con credenciales antes de
// `harness plan-gate`, así que la regla es una lista de lo permitido: recursos y data de AWS, variables, locals,
// outputs y llamadas a módulos locales. Proveedores, backend, bloques nuevos y archivos que no sean .tf esperan.
import { posix } from 'node:path';

const fail = () => { throw new Error('HCL que no sé leer'); };
const SPACE = /\s/;
const IDENT = /[\p{L}_][\p{L}\p{N}_-]*/uy;

/** Salta `${…}` o `%{…}` dentro de un string o heredoc; devuelve el índice tras la llave que cierra. */
function template(src, i) {
  let depth = 1;
  while (depth) {
    const [token, next] = lex(src, i);
    if (token === null) fail();
    if (token === '{') depth += 1;
    else if (token === '}') depth -= 1;
    i = next;
  }
  return i;
}

/** Avanza un carácter de texto de un string o heredoc, entrando en las interpolaciones. */
function textStep(src, i) {
  if (src.startsWith('$${', i) || src.startsWith('%%{', i)) return i + 3;
  if (src.startsWith('${', i) || src.startsWith('%{', i)) return template(src, i + 2);
  return i + 1;
}

/** Siguiente token a partir de `i`: [texto | null al final, índice siguiente]. Ignora espacios y comentarios. */
function lex(src, i) {
  for (;;) {
    while (i < src.length && SPACE.test(src[i])) i += 1;
    if (src[i] === '#' || src.startsWith('//', i)) { const end = src.indexOf('\n', i); i = end < 0 ? src.length : end; } else if (src.startsWith('/*', i)) { const end = src.indexOf('*/', i + 2); if (end < 0) fail(); i = end + 2; } else break;
  }
  if (i >= src.length) return [null, i];
  const start = i;
  if (src[i] === '"') {
    i += 1;
    while (src[i] !== '"') {
      if (i >= src.length || src[i] === '\n') fail();
      i = src[i] === '\\' ? i + 2 : textStep(src, i);
    }
    return [src.slice(start, i + 1), i + 1];
  }
  const heredoc = /<<-?([\p{L}_][\p{L}\p{N}_-]*)\r?\n/uy;
  heredoc.lastIndex = i;
  const m = heredoc.exec(src);
  if (m) {
    i = heredoc.lastIndex;
    for (;;) {
      const eol = src.indexOf('\n', i);
      const line = src.slice(i, eol < 0 ? src.length : eol);
      if (line.trim() === m[1]) return [src.slice(start, i + line.length), i + line.length];
      if (eol < 0) fail();
      const next = src.indexOf('\n', i);
      while (i <= next) i = textStep(src, i);
    }
  }
  IDENT.lastIndex = i;
  const id = IDENT.exec(src);
  return id ? [id[0], IDENT.lastIndex] : [src[i], i + 1];
}

/** Bloques de primer nivel: [{ type, labels, tokens, text }]. Lanza si algo no es un bloque bien cerrado. */
export function blocks(source) {
  const src = source.replace(/^\uFEFF/, '');
  const out = [];
  let [token, i] = lex(src, 0);
  while (token !== null) {
    const head = [];
    while (token !== '{') {
      if (token === null || !(/^"/.test(token) || /^[\p{L}_]/u.test(token))) fail();
      head.push(token);
      [token, i] = lex(src, i);
    }
    if (!head.length || head[0].startsWith('"')) fail();
    const tokens = [...head, '{'];
    let depth = 1;
    while (depth) {
      [token, i] = lex(src, i);
      if (token === null) fail();
      if (token === '{') depth += 1;
      else if (token === '}') depth -= 1;
      tokens.push(token);
    }
    out.push({ type: head[0], labels: head.slice(1), tokens, text: tokens.join(' ') });
    [token, i] = lex(src, i);
  }
  return out;
}

const AWS_LABEL = /^"?aws_[a-z0-9_]+"?$/;

/** ¿Un bloque nuevo, cambiado o quitado en `dir` puede entrar sin una persona? */
function allowed({ type, labels, tokens }, dir) {
  if (['variable', 'locals', 'output'].includes(type)) return true;
  if (type === 'data') return AWS_LABEL.test(labels[0] ?? '') && !labels[0].includes('aws_lambda_invocation');
  if (type === 'resource') return AWS_LABEL.test(labels[0] ?? '') && !tokens.some((t) => t === 'provisioner' || t === 'connection');
  if (type !== 'module') return false;
  const sources = tokens.flatMap((t, i) => (t === 'source' && tokens[i + 1] === '=' ? [tokens[i + 2]] : []));
  return sources.length === 1 && /^"\.\.?\/[A-Za-z0-9_./-]*"$/.test(sources[0])
    && posix.join(dir, sources[0].slice(1, -1)).startsWith('infra/tofu/');
}

/**
 * Archivos de `files` que solo puede mergear una persona. `read(path, side)` devuelve el contenido
 * en `'base'` o `'head'`, o null si no existe.
 */
export function infraRisks(files, read) {
  const risks = new Set();
  const byDir = new Map();
  for (const f of files) {
    if (f.startsWith('.github/') || f.startsWith('releases/') || f === 'deploy/release.yaml' || /\.(tofu|tf\.json|tofu\.json)$/.test(f)) risks.add(f);
    else if (!f.startsWith('infra/')) continue;
    else if (f.includes('/.terraform/')) risks.add(f);
    else if (f.endsWith('.tf')) byDir.set(posix.dirname(f), [...(byDir.get(posix.dirname(f)) ?? []), f]);
    else if (!/\.(tfvars|md|tftest\.hcl)$/.test(f)) risks.add(f);
  }
  // Se compara por directorio (un módulo): mover un bloque entre archivos del mismo no es un cambio.
  for (const [dir, group] of byDir) {
    const sides = { base: [], head: [] };
    for (const f of group) {
      for (const side of ['base', 'head']) {
        try { sides[side].push(...blocks(read(f, side) ?? '').map((b) => ({ ...b, file: f }))); } catch { risks.add(f); }
      }
    }
    for (const [mine, other] of [[sides.head, sides.base], [sides.base, sides.head]]) {
      const count = new Map();
      for (const b of other) count.set(b.text, (count.get(b.text) ?? 0) + 1);
      for (const b of mine) {
        if (count.get(b.text)) count.set(b.text, count.get(b.text) - 1);
        else if (!allowed(b, dir)) risks.add(b.file);
      }
    }
  }
  return [...risks];
}
