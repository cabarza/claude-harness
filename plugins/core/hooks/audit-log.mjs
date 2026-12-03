#!/usr/bin/env node
// Hook PostToolUse (Bash): registra comandos con efecto externo en la bitácora del engagement.
import { readInput } from '../lib/hook-io.mjs';
import { isExternalEffect, redact, appendAudit } from '../lib/audit.mjs';
import { loadProfile } from '../lib/engagement.mjs';
import { remoteUrls } from '../lib/git.mjs';

const input = await readInput();
try {
  const command = input.tool_input?.command ?? '';
  if (isExternalEffect(command)) {
    const profile = loadProfile();
    const resp = input.tool_response ?? {};
    appendAudit({
      ts: new Date().toISOString(),
      client: profile.client ?? 'default',
      session: input.session_id ?? null,
      agent: input.agent_type ?? (input.agent_id ? 'subagent' : 'main'),
      repo: remoteUrls(input.cwd || process.cwd()).map(redact)[0] ?? null,
      cwd: input.cwd ?? null,
      command: redact(command),
      exit: resp.exit_code ?? resp.exitCode ?? (resp.interrupted ? 'interrupted' : null),
    });
  }
} catch (err) {
  process.stderr.write(`[harness] bitácora: ${err.message}\n`);
}
