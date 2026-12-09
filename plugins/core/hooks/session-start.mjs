#!/usr/bin/env node
// Hook SessionStart: carga el perfil del engagement, valida el remote e inyecta contexto mínimo.
import { readInput, emit } from '../lib/hook-io.mjs';
import { loadProfile, remotesAllowed } from '../lib/engagement.mjs';
import { remoteUrls, currentBranch } from '../lib/git.mjs';

const input = await readInput();
const cwd = input.cwd || process.cwd();
const lines = [];
try {
  const profile = loadProfile();
  const branch = currentBranch(cwd);
  if (!profile.active) {
    lines.push('[harness] Sin perfil de engagement activo (HARNESS_PROFILE o $CLAUDE_CONFIG_DIR/harness/profile.yaml): aislamiento por cliente desactivado.');
  } else if (profile.error) {
    lines.push(`[harness] PERFIL INVÁLIDO: ${profile.error}. Todas las herramientas quedarán bloqueadas hasta corregirlo.`);
  } else {
    const check = remotesAllowed(remoteUrls(cwd), profile.remotes);
    lines.push(`[harness] Engagement: ${profile.client ?? 'sin nombre'}${profile.regulated ? ' (REGULADO)' : ''}. Raíz: ${profile.root ?? 'sin definir'}.`);
    if (!check.ok) lines.push(`[harness] ALERTA: remotes ajenos al cliente (${check.offending.join(', ')}). Las herramientas se bloquearán en este repo.`);
  }
  lines.push('[harness] CLI `harness` en el PATH (bin del plugin core): úsalo directo (`harness scaffold|project|triage|tracker|branch-check …`), no desde la copia del marketplace. Bootstrap de un repo: skill `engagement-bootstrap` (/engagement-init).');
  lines.push(`[harness] Rama actual: ${branch || 'n/a'}. Ramas protegidas: ${profile.protectedBranches.join(', ')}. Toda integración entre ramas es por PR aprobado por una persona; el agente nunca hace merge ni push a ramas protegidas.`);
} catch (err) {
  lines.push(`[harness] Error al cargar el contexto: ${err.message}`);
}
emit({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: lines.join('\n') } });
