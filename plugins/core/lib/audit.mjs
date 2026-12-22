// Bitácora de comandos con efecto externo (acuerdo §10, §11): JSONL append-only, fuera del repo.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { expandHome } from './engagement.mjs';

const EXTERNAL = [
  /\bgit\s+(?:-C\s+\S+\s+)?push\b/,
  /\bgh\s+(pr\s+(create|edit|comment|close|reopen|ready)|issue\s+(create|edit|comment|close)|run\s+(rerun|cancel)|api\b[^\n]*(-X|--method)\s*(POST|PUT|PATCH|DELETE)|release\b|workflow\s+run)/,
  /\b(npm|pnpm|yarn)\s+publish\b/,
  /\b(docker|podman)\s+(push|login)\b/,
  /\bcurl\b[^\n]*(-X|--request)\s*(POST|PUT|PATCH|DELETE)/,
  /\bharness(?:\.mjs)?\s+tracker\s+(transition|comment|link)\b/,
  /\bharness(?:\.mjs)?\s+secrets\s+(generate|set)\b/,
  /\bharness(?:\.mjs)?\s+sync\b[^\n]*--apply\b/,
  /\beas\s+(build|update|submit)\b/,
];

export function isExternalEffect(command) {
  return EXTERNAL.some((re) => re.test(String(command ?? '')));
}

const REDACTIONS = [
  [/gh[pousr]_[A-Za-z0-9]{20,}/g, 'gh*_***'],
  [/github_pat_[A-Za-z0-9_]{20,}/g, 'github_pat_***'],
  [/AKIA[0-9A-Z]{16}/g, 'AKIA***'],
  [/(Bearer|token|Basic)\s+[A-Za-z0-9._\-+/=]{8,}/gi, '$1 ***'],
  [/(--?(?:password|passwd|token|secret|api-key|apikey)[= ])\S+/gi, '$1***'],
  [/((?:PASSWORD|TOKEN|SECRET|API_KEY)[A-Z_]*=)\S+/g, '$1***'],
  [/(:\/\/[^:/@\s]+:)[^@\s]+@/g, '$1***@'],
];

export function redact(text) {
  let out = String(text ?? '');
  for (const [re, rep] of REDACTIONS) out = out.replace(re, rep);
  return out;
}

export function auditDir(env = process.env) {
  const base = env.CLAUDE_CONFIG_DIR ? expandHome(env.CLAUDE_CONFIG_DIR) : join(homedir(), '.claude');
  return join(base, 'harness', 'audit');
}

export function appendAudit(entry, env = process.env) {
  const dir = auditDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${entry.client ?? 'default'}.jsonl`);
  appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  return file;
}
