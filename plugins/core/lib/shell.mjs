// Parser de comandos shell "suficientemente bueno" para guardrails.
// NO es un parser POSIX completo: los hooks son una capa de feedback temprano,
// la garantía real está en la CI, en IAM y en los permisos del token (ver acuerdo §11 y §28).

const SEPARATORS = new Set(['&&', '||', ';', '|', '&', '\n', '|&']);
const WRAPPERS = new Set(['sudo', 'doas', 'env', 'command', 'builtin', 'nohup', 'time', 'nice', 'ionice', 'exec', 'stdbuf', 'timeout', 'xargs']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);

/**
 * Tokeniza respetando comillas simples/dobles y escapes. Devuelve tokens y operadores.
 * Los $(...) y `...` se extraen como subcomandos aparte.
 */
export function tokenize(input) {
  const tokens = [];
  const subcommands = [];
  let cur = '';
  let hasCur = false;
  let i = 0;
  const push = () => { if (hasCur) { tokens.push({ type: 'word', value: cur }); cur = ''; hasCur = false; } };
  const pendingHeredocs = [];
  while (i < input.length) {
    const c = input[i];
    if (c === '<' && input[i + 1] === '<' && input[i + 2] !== '<') {
      // heredoc: <<[-]DELIM, <<'DELIM', <<"DELIM". El cuerpo se lee al llegar al fin de línea.
      push();
      let j = i + 2;
      const strip = input[j] === '-';
      if (strip) j++;
      while (input[j] === ' ' || input[j] === '\t') j++;
      let delim = ''; let quoted = false;
      if (input[j] === "'" || input[j] === '"') {
        const q = input[j]; const end = input.indexOf(q, j + 1);
        delim = input.slice(j + 1, end === -1 ? input.length : end); quoted = true; j = end === -1 ? input.length : end + 1;
      } else {
        while (j < input.length && !/[\s;&|<>()]/.test(input[j])) { if (input[j] !== '\\') delim += input[j]; else quoted = true; j++; }
      }
      const tok = { type: 'heredoc', value: '', quoted };
      tokens.push(tok);
      pendingHeredocs.push({ tok, delim, strip });
      i = j; continue;
    }
    if (c === '<' && input[i + 1] === '<' && input[i + 2] === '<') { push(); tokens.push({ type: 'redir', value: '<' }); i += 3; continue; }
    if (c === '\n' && pendingHeredocs.length) {
      push(); tokens.push({ type: 'op', value: ';' }); i++;
      while (pendingHeredocs.length) {
        const h = pendingHeredocs.shift();
        const body = [];
        while (i < input.length) {
          const nl = input.indexOf('\n', i);
          const line = input.slice(i, nl === -1 ? input.length : nl);
          i = nl === -1 ? input.length : nl + 1;
          if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) break;
          body.push(line);
        }
        h.tok.value = body.join('\n');
        if (!h.tok.quoted) {
          // Heredoc sin comillas: $(...) y `...` se ejecutan al expandirse.
          for (const m of h.tok.value.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)) subcommands.push(m[1] ?? m[2]);
        }
      }
      continue;
    }
    if (c === '\\' && i + 1 < input.length) {
      if (input[i + 1] === '\n') { i += 2; continue; }
      cur += input[i + 1]; hasCur = true; i += 2; continue;
    }
    if (c === "'") {
      const end = input.indexOf("'", i + 1);
      const stop = end === -1 ? input.length : end;
      cur += input.slice(i + 1, stop); hasCur = true; i = stop + 1; continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < input.length && input[j] !== '"') {
        if (input[j] === '\\' && j + 1 < input.length) { cur += input[j + 1]; j += 2; continue; }
        if (input[j] === '$' && input[j + 1] === '(') {
          const [inner, next] = readBalanced(input, j + 2);
          subcommands.push(inner); cur += '$(…)'; j = next; continue;
        }
        if (input[j] === '`') {
          const end = input.indexOf('`', j + 1);
          const stop = end === -1 ? input.length : end;
          subcommands.push(input.slice(j + 1, stop)); cur += '`…`'; j = stop + 1; continue;
        }
        cur += input[j]; j++;
      }
      hasCur = true; i = j + 1; continue;
    }
    if (c === '$' && input[i + 1] === '(') {
      const [inner, next] = readBalanced(input, i + 2);
      subcommands.push(inner); cur += '$(…)'; hasCur = true; i = next; continue;
    }
    if (c === '`') {
      const end = input.indexOf('`', i + 1);
      const stop = end === -1 ? input.length : end;
      subcommands.push(input.slice(i + 1, stop)); cur += '`…`'; hasCur = true; i = stop + 1; continue;
    }
    if (c === '(' || c === ')' || c === '{' || c === '}') {
      // subshells y grupos: se tratan como separadores
      if (c === '{' || c === '}') { if (hasCur) { cur += c; i++; continue; } }
      push(); tokens.push({ type: 'op', value: ';' }); i++; continue;
    }
    if (c === '\n' || c === ';') { push(); tokens.push({ type: 'op', value: ';' }); i++; continue; }
    if (c === '&' || c === '|') {
      const two = input.slice(i, i + 2);
      if (two === '&&' || two === '||' || two === '|&') { push(); tokens.push({ type: 'op', value: two }); i += 2; continue; }
      if (c === '&' && (input[i + 1] === '>' )) { push(); i += 2; tokens.push({ type: 'redir', value: '>' }); continue; }
      push(); tokens.push({ type: 'op', value: c }); i++; continue;
    }
    if (c === '>' || c === '<') {
      // redirecciones: n>, >>, >|, <, <<, 2>&1
      let op = c;
      if (input[i + 1] === '>' || input[i + 1] === '|' ) { op += input[i + 1]; i++; }
      if (hasCur && /^\d+$/.test(cur)) { cur = ''; hasCur = false; } else push();
      i++;
      if (input[i] === '&') { // 2>&1
        i++; while (i < input.length && /\d|-/.test(input[i])) i++;
        continue;
      }
      tokens.push({ type: 'redir', value: op.startsWith('>') ? '>' : '<' });
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') { push(); i++; continue; }
    if (c === '#' && !hasCur) { // comentario
      while (i < input.length && input[i] !== '\n') i++;
      continue;
    }
    cur += c; hasCur = true; i++;
  }
  push();
  return { tokens, subcommands };
}

function readBalanced(s, start) {
  let depth = 1; let j = start;
  while (j < s.length && depth > 0) {
    if (s[j] === '(') depth++;
    else if (s[j] === ')') depth--;
    if (depth === 0) break;
    j++;
  }
  return [s.slice(start, j), j + 1];
}

/**
 * Devuelve la lista de comandos simples: [{argv:[], env:{}, redirects:[{dir, target}]}].
 * Expande `bash -c '...'`, `eval '...'`, subcomandos $(...) y quita wrappers (sudo, env, ...).
 */
export function parseCommands(input, depth = 0) {
  if (depth > 4 || typeof input !== 'string') return [];
  const { tokens, subcommands } = tokenize(input);
  const commands = [];
  let current = { argv: [], env: {}, redirects: [], heredocs: [] };
  const flush = () => { if (current.argv.length || current.redirects.length) commands.push(current); current = { argv: [], env: {}, redirects: [], heredocs: [] }; };
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.type === 'op' && SEPARATORS.has(t.value)) { flush(); continue; }
    if (t.type === 'heredoc') { current.heredocs.push(t); continue; }
    if (t.type === 'redir') {
      const next = tokens[k + 1];
      if (next && next.type === 'word') { current.redirects.push({ dir: t.value, target: next.value }); k++; }
      continue;
    }
    if (t.type === 'word') {
      if (current.argv.length === 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(t.value)) {
        const eq = t.value.indexOf('=');
        current.env[t.value.slice(0, eq)] = t.value.slice(eq + 1);
        continue;
      }
      current.argv.push(t.value);
    }
  }
  flush();

  const out = [];
  for (const cmd of commands) {
    const unwrapped = unwrap(cmd);
    out.push(unwrapped);
    const [bin, ...rest] = unwrapped.argv;
    const base = basename(bin ?? '');
    if (SHELLS.has(base)) {
      const ci = rest.findIndex((a) => a === '-c' || /^-[a-z]*c$/.test(a));
      if (ci !== -1 && rest[ci + 1]) out.push(...parseCommands(rest[ci + 1], depth + 1));
      // `bash <<EOF … EOF`: el cuerpo del heredoc se ejecuta como script.
      else for (const h of cmd.heredocs ?? []) out.push(...parseCommands(h.value, depth + 1));
    }
    if (base === 'eval' && rest.length) out.push(...parseCommands(rest.join(' '), depth + 1));
  }
  for (const sub of subcommands) out.push(...parseCommands(sub, depth + 1));
  return out;
}

function unwrap(cmd) {
  let argv = [...cmd.argv];
  const env = { ...cmd.env };
  let changed = true;
  while (changed && argv.length) {
    changed = false;
    const b = basename(argv[0]);
    if (WRAPPERS.has(b)) {
      argv.shift(); changed = true;
      // saltar opciones del wrapper y asignaciones (env FOO=bar, timeout 10, sudo -u x)
      while (argv.length && (argv[0].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[0]) || (b === 'timeout' && /^\d/.test(argv[0])))) {
        const a = argv.shift();
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(a)) { const eq = a.indexOf('='); env[a.slice(0, eq)] = a.slice(eq + 1); }
        if (b === 'sudo' && (a === '-u' || a === '-g')) argv.shift();
      }
    }
  }
  return { argv, env, redirects: cmd.redirects, heredocs: cmd.heredocs ?? [] };
}

export function basename(p) {
  const s = String(p);
  const idx = s.lastIndexOf('/');
  return idx === -1 ? s : s.slice(idx + 1);
}
