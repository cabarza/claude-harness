// Corre pruebas para `harness flaky check` (acuerdo §19): una sola, o todas en orden aleatorio, con su JUnit aparte.
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const { HARNESS_TEST_FILE: file, HARNESS_TEST_NAME: name, HARNESS_TEST_RANDOM: random, HARNESS_TEST_REPORTS: reports } = process.env;
if (!reports) {
  process.stderr.write('Lo corre `harness flaky check`: falta HARNESS_TEST_REPORTS.\n');
  process.exit(2);
}
const args = ['exec', 'jest', '--ci', '--reporters=default', '--reporters=jest-junit'];
// --testNamePattern es una expresión regular: el nombre se busca tal cual.
if (name) args.push(`--testNamePattern=${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
if (random) args.push('--randomize');
if (file) args.push('--runTestsByPath', file);
const { status, error } = spawnSync('pnpm', args, { stdio: 'inherit', env: { ...process.env, JEST_JUNIT_OUTPUT_DIR: reports } });
if (error) process.stderr.write(`${error.message}\n`);
process.exit(status ?? 1);
