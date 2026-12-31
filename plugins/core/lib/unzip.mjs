// Lector mínimo de zip (sin zip64 ni cifrado), para los artefactos de GitHub.
import { inflateRawSync } from 'node:zlib';

const MAX_BYTES = 64 * 1024 * 1024;

/** [{ name, text }] de los archivos cuyo nombre acepta `accept`. Lanza Error si no es un zip legible. */
export function unzip(buffer, accept = () => true) {
  const end = buffer.lastIndexOf(Buffer.from('PK\x05\x06'));
  if (end < 0) throw new Error('no es un zip');
  const out = [];
  let at = buffer.readUInt32LE(end + 16);
  for (let i = buffer.readUInt16LE(end + 10); i > 0; i--) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) throw new Error('zip dañado');
    const method = buffer.readUInt16LE(at + 10);
    const size = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString('utf8', at + 46, at + 46 + nameLength);
    if (accept(name)) {
      if (method !== 0 && method !== 8) throw new Error(`compresión ${method} no soportada`);
      const from = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const data = buffer.subarray(from, from + size);
      out.push({ name, text: (method === 8 ? inflateRawSync(data, { maxOutputLength: MAX_BYTES }) : data).toString('utf8') });
    }
    at += 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
  }
  return out;
}
