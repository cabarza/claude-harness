// Una sola configuración con las pruebas unitarias y de integración: Stryker no combina bien los `projects` de Jest.
// Las que no ejercitan lógica (p. ej. comparar el esquema) se excluyen en testPathIgnorePatterns.
const { existsSync } = require('node:fs');
const { join } = require('node:path');

const config = require('./jest.config.cjs');

const projects = (config.projects ?? [config]).filter((p) => typeof p === 'object');
// Lo que depende de cada proyecto se arma abajo; el resto (transform, moduleNameMapper…) es común.
const OWN = ['rootDir', 'roots', 'displayName', 'testRegex', 'testMatch', 'testPathIgnorePatterns', 'setupFiles', 'setupFilesAfterEnv', 'reporters', 'projects'];
const shared = Object.fromEntries(Object.entries(projects[0]).filter(([key]) => !OWN.includes(key)));
/** Rutas de cada proyecto, relativas a la raíz del repo. */
const fromRoot = (project, file) => {
  const dir = project.rootDir ? `<rootDir>/${project.rootDir}` : '<rootDir>';
  return file.startsWith('<rootDir>') ? file.replace('<rootDir>', dir) : file.replace(/^\.\//, `${dir}/`);
};
const setup = (key) => projects.flatMap((p) => (p[key] ?? []).map((f) => fromRoot(p, f)));
/** Corrige `<rootDir>` en las opciones comunes (p. ej. moduleNameMapper), que apuntaban a la raíz del primer proyecto. */
const rebase = (value) => {
  if (typeof value === 'string') return value.startsWith('<rootDir>') ? fromRoot(projects[0], value) : value;
  if (Array.isArray(value)) return value.map(rebase);
  if (value && Object.getPrototypeOf(value) === Object.prototype) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rebase(v)]));
  return value;
};

module.exports = {
  ...rebase(shared),
  // Jest falla si una raíz no existe.
  roots: ['src', 'test'].filter((d) => existsSync(join(__dirname, d))).map((d) => `<rootDir>/${d}`),
  testRegex: ['/src/.*\\.spec\\.ts$', '/test/.*\\.int-spec\\.ts$'],
  testPathIgnorePatterns: ['/node_modules/'],
  setupFiles: setup('setupFiles'),
  setupFilesAfterEnv: setup('setupFilesAfterEnv'),
  testTimeout: 30_000,
};
