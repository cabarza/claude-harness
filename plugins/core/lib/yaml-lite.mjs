// Parser YAML mínimo para el perfil del cliente: mapas anidados por indentación,
// listas de escalares o de mapas simples, escalares (string, número, booleano, null)
// y comentarios. No soporta anclas, bloques multilínea ni flujo complejo (salvo listas [a, b]).

export function parseYaml(text) {
  const lines = String(text ?? '').split(/\r?\n/)
    .map((raw) => ({ raw, indent: raw.match(/^ */)[0].length, body: stripComment(raw).trimEnd() }))
    .filter((l) => l.body.trim() !== '' && l.body.trim() !== '---');
  const [value] = parseBlock(lines, 0, lines[0]?.indent ?? 0);
  return value ?? {};
}

function parseBlock(lines, start, indent) {
  if (start >= lines.length) return [null, start];
  const first = lines[start].body.trim();
  if (first.startsWith('- ') || first === '-') return parseList(lines, start, indent);
  return parseMap(lines, start, indent);
}

function parseMap(lines, i, indent) {
  const obj = {};
  while (i < lines.length && lines[i].indent === indent) {
    const body = lines[i].body.trim();
    if (body.startsWith('- ')) break;
    const m = body.match(/^("[^"]*"|'[^']*'|[^:]+?)\s*:(?:\s+(.*))?$/);
    if (!m) throw new Error(`YAML no soportado en línea: ${lines[i].raw}`);
    const key = unquote(m[1]);
    const rest = m[2];
    i++;
    if (rest !== undefined && rest !== '') obj[key] = scalar(rest);
    else if (i < lines.length && lines[i].indent > indent) {
      const [v, next] = parseBlock(lines, i, lines[i].indent);
      obj[key] = v; i = next;
    } else if (i < lines.length && lines[i].indent === indent && lines[i].body.trim().startsWith('- ')) {
      const [v, next] = parseList(lines, i, indent);
      obj[key] = v; i = next;
    } else obj[key] = null;
  }
  return [obj, i];
}

function parseList(lines, i, indent) {
  const arr = [];
  while (i < lines.length && lines[i].indent === indent && lines[i].body.trim().startsWith('-')) {
    const item = lines[i].body.trim().replace(/^-\s?/, '');
    i++;
    const kv = item.match(/^("[^"]*"|'[^']*'|[A-Za-z0-9_.\-]+)\s*:(?:\s+(.*))?$/);
    if (kv) {
      // lista de mapas: "- key: value" seguido de claves con más indentación
      const obj = { [unquote(kv[1])]: kv[2] !== undefined ? scalar(kv[2]) : null };
      if (i < lines.length && lines[i].indent > indent) {
        const [more, next] = parseMap(lines, i, lines[i].indent);
        Object.assign(obj, more); i = next;
      }
      arr.push(obj);
    } else arr.push(scalar(item));
  }
  return [arr, i];
}

function stripComment(line) {
  let inS = false; let inD = false;
  for (let k = 0; k < line.length; k++) {
    const c = line[k];
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    else if (c === '#' && !inS && !inD && (k === 0 || /\s/.test(line[k - 1]))) return line.slice(0, k);
  }
  return line;
}

function unquote(s) {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1);
  return t;
}

function scalar(s) {
  const t = s.trim();
  if (t.startsWith('[') && t.endsWith(']')) {
    const inner = t.slice(1, -1).trim();
    return inner ? inner.split(',').map((x) => scalar(x)) : [];
  }
  if (t.startsWith('"') || t.startsWith("'")) return unquote(t);
  if (/^(true|yes)$/i.test(t)) return true;
  if (/^(false|no)$/i.test(t)) return false;
  if (/^(null|~)$/i.test(t)) return null;
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return t;
}
