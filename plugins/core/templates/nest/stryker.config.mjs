// Mutation testing local (§19). Lo corre `harness mutation run`, que decide qué líneas medir y juzga el puntaje.
import { availableParallelism } from 'node:os';
import process from 'node:process';

export default {
  packageManager: 'pnpm',
  plugins: ['@stryker-mutator/jest-runner'],
  testRunner: 'jest',
  jest: { configFile: 'jest.mutation.cjs', enableFindRelatedTests: !process.env.MUTATION_ALL_TESTS },
  coverageAnalysis: 'perTest',
  // Excluir otros tipos no mejora el puntaje: el harness los cuenta como no detectados.
  mutator: { excludedMutations: ['StringLiteral'] },
  // La mitad de los núcleos: con la máquina saturada, los tiempos agotados inflan el puntaje.
  concurrency: Math.max(1, Math.floor(availableParallelism() / 2)),
  timeoutMS: 15_000,
  allowEmpty: true,
  tempDirName: '.stryker-tmp',
  cleanTempDir: 'always',
  // Ancladas a la raíz: una carpeta src/reports también tiene que medirse.
  ignorePatterns: ['/reports', '/dist', '/coverage'],
  reporters: ['clear-text', 'json'],
  clearTextReporter: { allowColor: false, logTests: false, reportTests: false },
  jsonReporter: { fileName: process.env.HARNESS_MUTATION_REPORT ?? 'reports/mutation.json' },
  // El mínimo lo aplica `harness merge-gate`, no Stryker.
  thresholds: { high: 80, low: 60, break: null },
};
