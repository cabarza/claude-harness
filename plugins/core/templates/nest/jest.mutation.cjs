// Una sola configuración con las pruebas unitarias y de integración: Stryker no combina bien los `projects` de Jest.
// Las que no ejercitan lógica (p. ej. comparar el esquema) se excluyen en testPathIgnorePatterns.
const config = require('./jest.config.cjs');

const projects = (config.projects ?? [config]).filter((p) => typeof p === 'object');
// Lo que depende de cada proyecto se arma abajo; el resto (transform, moduleNameMapper…) es común.
const OWN = ['rootDir', 'roots', 'displayName', 'testRegex', 'testMatch', 'testPathIgnorePatterns', 'setupFiles', 'reporters', 'projects'];
const shared = Object.fromEntries(Object.entries(projects[0]).filter(([key]) => !OWN.includes(key)));
/** Rutas de cada proyecto, relativas a la raíz del repo. */
const fromRoot = (project, file) => {
  const dir = project.rootDir ? `<rootDir>/${project.rootDir}` : '<rootDir>';
  return file.startsWith('<rootDir>') ? file.replace('<rootDir>', dir) : file.replace(/^\.\//, `${dir}/`);
};

module.exports = {
  ...shared,
  roots: ['<rootDir>/src', '<rootDir>/test'],
  testRegex: ['/src/.*\\.spec\\.ts$', '/test/.*\\.int-spec\\.ts$'],
  testPathIgnorePatterns: ['/node_modules/'],
  setupFiles: projects.flatMap((p) => (p.setupFiles ?? []).map((f) => fromRoot(p, f))),
  testTimeout: 30_000,
};
