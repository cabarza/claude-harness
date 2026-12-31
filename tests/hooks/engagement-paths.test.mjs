import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { decide } from '../../plugins/core/lib/pre-tool-use.mjs';
import { pathAllowed, projectSlug } from '../../plugins/core/lib/engagement.mjs';

// Aislamiento por engagement (§10). Con CLAUDE_CONFIG_DIR propio del cliente todo ese dir ya está permitido;
// sin él, ~/.claude es compartido: solo se permite la memoria de Claude Code del propio engagement.
const root = '/work/acme';
const profile = { active: true, root, allowPaths: [] };
const env = {};
const mem = (dir) => join(process.env.HOME, '.claude', 'projects', projectSlug(dir), 'memory', 'nota.md');

describe('pathAllowed: memoria de Claude Code', () => {
  test('slug igual al que usa Claude Code', () => {
    assert.equal(projectSlug('/home/x/Datos/claude-harness'), '-home-x-Datos-claude-harness');
  });

  test('permite la memoria de la raíz y del cwd dentro de la raíz', () => {
    assert.ok(pathAllowed(mem(root), profile, env, root));
    assert.ok(pathAllowed(mem('/work/acme/repo'), profile, env, '/work/acme/repo'));
  });

  test('bloquea la memoria de otro engagement y el resto del config dir del proyecto', () => {
    assert.ok(!pathAllowed(mem('/work/otro'), profile, env, '/work/acme/repo'));
    assert.ok(!pathAllowed(mem('/work/otro'), profile, env, '/work/otro'), 'un cwd fuera de la raíz no habilita su memoria');
    assert.ok(!pathAllowed(join(process.env.HOME, '.claude', 'projects', projectSlug(root), 'sesion.jsonl'), profile, env, root));
  });

  test('con CLAUDE_CONFIG_DIR la memoria vive bajo ese dir', () => {
    assert.ok(pathAllowed(join('/cfg', 'projects', projectSlug(root), 'memory', 'MEMORY.md'), profile, { CLAUDE_CONFIG_DIR: '/cfg' }, root));
  });
});

describe('pathAllowed: resultados que Claude Code guarda de la propia sesión', () => {
  const project = (dir, ...rest) => join(process.env.HOME, '.claude', 'projects', projectSlug(dir), ...rest);
  const read = { read: true };
  const result = project(root, 'sesion-1', 'tool-results', 'x.txt');

  test('se leen los del proyecto activo', () => {
    assert.ok(pathAllowed(result, profile, env, root, read));
    assert.ok(pathAllowed(project('/work/acme/repo', 's', 'tool-results'), profile, env, '/work/acme/repo', read));
  });
  test('sesión abierta en una carpeta entre la raíz y el repo: un agente que trabaja en el repo lee sus resultados', () => {
    const cwd = '/work/acme/repos/api/.claude/worktrees/x';
    assert.ok(pathAllowed(project('/work/acme/repos', 's', 'tool-results', 'x.txt'), profile, env, cwd, read));
    assert.ok(pathAllowed(mem('/work/acme/repos'), profile, env, cwd));
    assert.ok(!pathAllowed(project('/work/acme/repos', 's', 'tool-results', 'x.txt'), profile, env, cwd), 'solo lectura');
    for (const dir of ['/work', '/work/acme/repos/web', '/work/acme-otro']) {
      assert.ok(!pathAllowed(project(dir, 's', 'tool-results', 'x.txt'), profile, env, cwd, read), dir);
    }
  });
  test('no se escriben, y lo demás sigue bloqueado', () => {
    assert.ok(!pathAllowed(result, profile, env, root));
    for (const p of [
      project('/work/otro', 's', 'tool-results', 'x.txt'), project(root, 's.jsonl'), project(root, 's', 'subagents', 'a.jsonl'),
      project(root, 'tool-results', 'x.txt'), `${project(root, 's', 'tool-results')}/../../otra.jsonl`,
      `${project(root, 's', 'tool-results')}/../../../${projectSlug('/work/otro')}/s/tool-results/x.txt`,
    ]) assert.ok(!pathAllowed(p, profile, env, root, read), p);
  });
  test('el hook distingue leer de escribir', () => {
    const dir = mkdtempSync(join(tmpdir(), 'perfil-'));
    try {
      const file = join(dir, 'profile.yaml');
      writeFileSync(file, `client: acme\nroot: ${root}\n`);
      const ask = (tool, input) => decide({ tool_name: tool, tool_input: input, cwd: root }, { HARNESS_PROFILE: file }).decision;
      assert.notEqual(ask('Read', { file_path: result }), 'deny');
      assert.notEqual(ask('Grep', { path: result, pattern: 'x' }), 'deny');
      assert.notEqual(ask('Glob', { path: project(root, 's', 'tool-results'), pattern: '*' }), 'deny');
      assert.equal(ask('Write', { file_path: result, content: 'x' }), 'deny');
      assert.equal(ask('Edit', { file_path: result, old_string: 'a', new_string: 'b' }), 'deny');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('pathAllowed: carpetas de dos clientes con el mismo nombre interno', () => {
  /** Carpetas reales bajo un directorio temporal; `check(dir, cwd)` prueba la memoria y los resultados de `dir`. */
  const withDirs = (dirs, fn) => {
    const base = mkdtempSync(join(tmpdir(), 'cruce-'));
    try {
      for (const d of dirs) mkdirSync(join(base, d), { recursive: true });
      const p = { active: true, root: join(base, 'acme'), allowPaths: [] };
      const check = (dir, cwd) => {
        const file = (...rest) => join(process.env.HOME, '.claude', 'projects', projectSlug(join(base, dir)), ...rest);
        return [pathAllowed(file('memory', 'MEMORY.md'), p, env, join(base, cwd)), pathAllowed(file('s', 'tool-results', 'x.txt'), p, env, join(base, cwd), { read: true })];
      };
      fn(check, base);
    } finally { rmSync(base, { recursive: true, force: true }); }
  };
  test('acme/beta y acme-beta: se bloquea, tanto en la carpeta de trabajo como en una intermedia', () => {
    withDirs(['acme/beta/repo', 'acme-beta'], (check) => {
      assert.deepEqual(check('acme/beta', 'acme/beta'), [false, false]);
      assert.deepEqual(check('acme/beta', 'acme/beta/repo'), [false, false]);
      assert.deepEqual(check('acme/beta/repo', 'acme/beta/repo'), [true, true], 'acme-beta/repo no existe');
      assert.deepEqual(check('acme', 'acme/beta/repo'), [true, true]);
    });
  });
  test('también con otros separadores o más niveles', () => {
    withDirs(['acme/beta/repo', 'acme_beta/repo'], (check) => assert.deepEqual(check('acme/beta/repo', 'acme/beta/repo'), [false, false]));
    withDirs(['acme/a-b', 'acme.a/b'], (check) => assert.deepEqual(check('acme/a-b', 'acme/a-b'), [false, false]));
  });
  test('dos carpetas del mismo cliente, o un enlace a una de ellas, no son un cruce', () => {
    withDirs(['acme/a/b', 'acme/a-b'], (check, base) => {
      symlinkSync(join(base, 'acme', 'a-b'), join(base, 'acme-a-b'));
      assert.deepEqual(check('acme/a/b', 'acme/a/b'), [true, true]);
    });
  });
});
