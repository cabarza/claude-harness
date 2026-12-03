// Entrada/salida de hooks de Claude Code.
export async function readInput(stream = process.stdin) {
  let data = '';
  for await (const chunk of stream) data += chunk;
  if (process.env.HARNESS_HOOK_DUMP) {
    // Diagnóstico opt-in: guarda la entrada cruda del hook (no usar con datos reales).
    const { appendFileSync } = await import('node:fs');
    try { appendFileSync(process.env.HARNESS_HOOK_DUMP, `${data.replace(/\n/g, ' ')}\n`); } catch { /* ignore */ }
  }
  try { return JSON.parse(data || '{}'); } catch { return {}; }
}

export function preToolUseOutput(decision, reasons) {
  if (!decision) return null;
  const reason = `[harness] ${reasons.join(' | ')}`;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason } };
}

export function emit(obj) {
  if (obj) process.stdout.write(JSON.stringify(obj));
}

/** Un subagente se identifica por agent_id/agent_type en la entrada del hook. */
export function isSubagent(input) {
  return Boolean(input?.agent_id || input?.agent_type);
}
