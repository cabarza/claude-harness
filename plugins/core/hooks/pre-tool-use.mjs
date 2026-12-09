#!/usr/bin/env node
// Hook PreToolUse: guardrails deterministas (deny/ask). Ver docs/acuerdo-arquitectura-harness.md.
import { readInput, emit, preToolUseOutput } from '../lib/hook-io.mjs';
import { decide } from '../lib/pre-tool-use.mjs';

const input = await readInput();
try {
  const { decision, reasons } = decide(input);
  emit(preToolUseOutput(decision, reasons));
} catch (err) {
  // Ante un error interno no se bloquea en silencio ni se permite sin más: se pide confirmación.
  emit(preToolUseOutput('ask', [`Error interno del guard (${err.message}); revisa la acción manualmente.`]));
}
