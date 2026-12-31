#!/usr/bin/env node
// Dispatcher del CLI `harness`. Cada subcomando vive en ../scripts/<nombre>.mjs
// y exporta `async function run(argv, ctx) -> exitCode`.
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const COMMANDS = {
  triage: 'triage.mjs',
  'branch-check': 'branch-check.mjs',
  'readme-check': 'readme-check.mjs',
  'spec-coverage': 'spec-coverage.mjs',
  'test-integrity': 'test-integrity.mjs',
  'lock-tests': 'lock-tests.mjs',
  tracker: 'tracker.mjs',
  'ci-logs': 'ci-logs.mjs',
  scaffold: 'scaffold.mjs',
  project: 'project.mjs',
  secrets: 'secrets.mjs',
  intent: 'intent.mjs',
  'merge-gate': 'merge-gate.mjs',
  sync: 'sync.mjs',
  doctor: 'doctor.mjs',
  env: 'env.mjs',
  'plan-gate': 'plan-gate.mjs',
  evidence: 'evidence.mjs',
  e2e: 'e2e.mjs',
  mutation: 'mutation.mjs',
  flaky: 'flaky.mjs',
  quarantine: 'quarantine.mjs',
  metrics: 'metrics.mjs',
  promote: 'promote.mjs',
  'tofu-test': 'tofu-test.mjs',
};

function usage() {
  return `Uso: harness <comando> [opciones]\n\nComandos:\n${Object.keys(COMMANDS).map((c) => `  ${c}`).join('\n')}\n\nAyuda de un comando: harness <comando> --help\n`;
}

const [cmd, ...argv] = process.argv.slice(2);
if (!cmd || cmd === '--help' || cmd === '-h') {
  process.stdout.write(usage());
  process.exit(cmd ? 0 : 2);
}
const file = COMMANDS[cmd];
if (!file || !existsSync(join(here, '..', 'scripts', file))) {
  process.stderr.write(`harness: comando desconocido o no implementado: ${cmd}\n\n${usage()}`);
  process.exit(2);
}
const mod = await import(pathToFileURL(join(here, '..', 'scripts', file)).href);
const code = await mod.run(argv, { cwd: process.cwd(), stdout: process.stdout, stderr: process.stderr, env: process.env });
process.exit(code ?? 0);
