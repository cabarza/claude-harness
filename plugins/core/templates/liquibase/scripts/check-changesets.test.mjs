import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { checkTree } from './check-changesets.mjs';

const OK = `--liquibase formatted sql

--changeset equipo:@@TICKET_KEY@@-1-01-create-demo labels:@@TICKET_KEY@@-1
CREATE TABLE demo (id bigint PRIMARY KEY);
COMMENT ON COLUMN demo.id IS 'internal: identificador';
--rollback DROP TABLE demo;
`;

function repo(files) {
  const root = mkdtempSync(join(tmpdir(), 'lb-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}
const check = (files) => checkTree(repo(files)).join('\n');

test('un changeset SQL válido pasa', () => {
  assert.equal(check({ 'changelog/changes/0001-demo.sql': OK }), '');
});
test('sin cabecera formatted sql', () => {
  assert.match(check({ 'changelog/changes/0001-demo.sql': OK.replace('--liquibase formatted sql', '-- hola') }), /primera línea/);
});
test('sin rollback', () => {
  assert.match(check({ 'changelog/changes/0001-demo.sql': OK.replace(/--rollback.*\n/, '') }), /sin "--rollback"/);
});
test('XML y YAML no se admiten en changes/', () => {
  assert.match(check({ 'changelog/changes/0001-demo.xml': '<x/>' }), /solo se admiten archivos \.sql/);
  assert.match(check({ 'changelog/changes/0001-demo.yaml': 'a: b' }), /solo se admiten archivos \.sql/);
});
test('INSERT sin context', () => {
  const sql = OK + `\n--changeset equipo:@@TICKET_KEY@@-1-02-seed-demo\nINSERT INTO demo (id) VALUES (1);\n--rollback DELETE FROM demo;\n`;
  assert.match(check({ 'changelog/changes/0001-demo.sql': sql }), /INSERT\/COPY lleva context/);
});
test('seeds de E2E exigen context:e2e', () => {
  const seed = `--liquibase formatted sql\n\n--changeset equipo:@@TICKET_KEY@@-1-03-seed-e2e context:prod\nSELECT 1;\n--rollback SELECT 1;\n`;
  assert.match(check({ 'changelog/seeds/e2e/0001-seed.sql': seed }), /context:e2e/);
});
test('CONCURRENTLY exige runInTransaction:false', () => {
  const sql = `--liquibase formatted sql\n\n--changeset equipo:@@TICKET_KEY@@-1-04-idx-demo\nCREATE INDEX CONCURRENTLY IF NOT EXISTS i ON demo (id);\n--rollback DROP INDEX CONCURRENTLY IF EXISTS i;\n`;
  assert.match(check({ 'changelog/changes/0002-idx.sql': sql }), /runInTransaction:false/);
});
test('columnas nuevas exigen clasificación', () => {
  assert.match(check({ 'changelog/changes/0001-demo.sql': OK.replace(/COMMENT ON.*\n/, '') }), /sin COMMENT ON COLUMN/);
  assert.match(check({ 'changelog/changes/0001-demo.sql': OK.replace('internal: identificador', 'identificador') }), /public\|internal\|personal\|sensitive/);
});
test('id repetido y formato de id', () => {
  const dup = { 'changelog/changes/0001-a.sql': OK, 'changelog/changes/0002-b.sql': OK };
  assert.match(check(dup), /repetido/);
  assert.match(check({ 'changelog/changes/0001-a.sql': OK.replace('@@TICKET_KEY@@-1-01-create-demo', 'crear-demo') }), /@@TICKET_KEY@@-<n>-<nn>/);
});
