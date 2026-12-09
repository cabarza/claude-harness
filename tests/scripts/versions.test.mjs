import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// El número de versión de los plugins decide si `claude plugin update` ve cambios: debe subir con cada tag.
const root = join(import.meta.dirname, '..', '..');
const read = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));

test('marketplace, plugins y package.json comparten la misma versión', () => {
  const market = read('.claude-plugin/marketplace.json');
  const version = market.metadata.version;
  assert.match(version, /^\d+\.\d+\.\d+$/);
  for (const p of market.plugins) {
    assert.equal(p.version, version, `marketplace: ${p.name}`);
    assert.equal(read(join(p.source, '.claude-plugin', 'plugin.json')).version, version, `plugin.json: ${p.name}`);
  }
  if (existsSync(join(root, 'package.json'))) {
    const pkg = read('package.json');
    if (pkg.version) assert.equal(pkg.version, version, 'package.json');
  }
});
