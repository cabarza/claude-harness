// Reglas para comandos Bash (acuerdo §11, §16, §17, §18, §22, §28).
// Cada regla recibe un comando simple {argv, env, redirects} y devuelve
// {decision: 'deny'|'ask', reason} o null.
import { parseCommands, basename } from './shell.mjs';
import { isSecretPath, protectedFileReason } from './policy.mjs';

const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|::1|\[::1\]|host\.docker\.internal|host\.containers\.internal|postgres|db|database|testcontainers.*)$/i;

/** Evalúa un comando Bash completo. ctx: {currentBranch, protectedBranches, isSubagent, isPnpmRepo} */
export function evaluateBash(command, ctx = {}) {
  const commands = parseCommands(command);
  const findings = [];
  if (pipeToShell(command)) findings.push(ask('Descargar y ejecutar un script remoto (curl | sh) requiere confirmación.'));
  for (const c of commands) {
    for (const rule of RULES) {
      const r = rule(c, ctx);
      if (r) findings.push(r);
    }
  }
  return combine(findings);
}

export function combine(findings) {
  const deny = findings.filter((f) => f.decision === 'deny');
  if (deny.length) return { decision: 'deny', reasons: unique(deny.map((f) => f.reason)) };
  const ask = findings.filter((f) => f.decision === 'ask');
  if (ask.length) return { decision: 'ask', reasons: unique(ask.map((f) => f.reason)) };
  return { decision: null, reasons: [] };
}

const unique = (a) => [...new Set(a)];
const deny = (reason) => ({ decision: 'deny', reason });
const ask = (reason) => ({ decision: 'ask', reason });

function subcommandIndex(argv, globalOptsWithValue = []) {
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (globalOptsWithValue.includes(a)) { i++; continue; }
    if (a.startsWith('-')) continue;
    return i;
  }
  return -1;
}

// ---------- git ----------
function gitRule({ argv }, ctx) {
  if (basename(argv[0]) !== 'git') return null;
  const si = subcommandIndex(argv, ['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
  if (si === -1) return null;
  const sub = argv[si];
  const args = argv.slice(si + 1);
  const protectedBranches = ctx.protectedBranches ?? ['main', 'develop'];
  const branch = typeof ctx.currentBranch === 'function' ? ctx.currentBranch() : ctx.currentBranch;
  const onProtected = branch && protectedBranches.includes(branch);

  if (args.includes('--no-verify') || (sub === 'commit' && args.some((a) => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(a) && !a.startsWith('--')))) {
    return deny('`--no-verify` salta los hooks de lefthook/commitlint; no está permitido.');
  }
  if (sub === 'push') return gitPush(args, { protectedBranches, branch, onProtected });
  if (sub === 'commit' && onProtected) return deny(`No se hacen commits directos en \`${branch}\`: crea una rama feature/<TICKET>-<slug> (§16).`);
  if (sub === 'merge') {
    if (args.includes('--abort') || args.includes('--continue')) return null;
    if (onProtected) {
      // Avanzar la rama protegida a su remoto (fast-forward) no integra nada: equivale a `git pull --ff-only`.
      const targets = args.filter((x) => !x.startsWith('-'));
      const upstream = [`origin/${branch}`, '@{u}', '@{upstream}', `${branch}@{u}`, `${branch}@{upstream}`];
      if (args.includes('--ff-only') && targets.length === 1 && upstream.includes(targets[0])) return null;
      return deny(`El agente no integra en \`${branch}\`: la integración es por PR aprobado por una persona (§28 U1). Para actualizarla con el remoto usa \`git pull --ff-only\`.`);
    }
    return ask('Integrar ramas localmente: según §28 U1 toda integración entre ramas va por PR. Confirma que es solo para actualizar tu rama.');
  }
  if (sub === 'pull' && onProtected && !args.includes('--ff-only')) return ask(`\`git pull\` en \`${branch}\` sin --ff-only puede crear un merge local.`);
  if (sub === 'rebase' && onProtected && !args.some((a) => a === '--abort' || a === '--continue')) return deny(`No se reescribe la historia de \`${branch}\`.`);
  if (sub === 'tag') {
    const listing = args.length === 0 || args.some((a) => ['-l', '--list', '-v', '--verify', '--contains', '--points-at'].includes(a) || a.startsWith('--sort') || a.startsWith('-n'));
    if (!listing) return deny('Los tags de versión los crea release-please; el agente no crea ni borra tags (§16).');
  }
  if (sub === 'branch' && args.some((a) => ['-D', '-d', '--delete', '-m', '-M', '--move', '-f', '--force'].includes(a)) && args.some((a) => protectedBranches.includes(a))) {
    return deny('No se borran ni renombran ramas protegidas.');
  }
  if (sub === 'reset' && args.includes('--hard') && onProtected) return deny(`\`git reset --hard\` en \`${branch}\` no está permitido.`);
  if (sub === 'worktree' && args[0] === 'remove' && args.some((a) => a === '--force' || a === '-f' || /^-[a-z]*f/.test(a) && !a.startsWith('--'))) {
    return ask('`git worktree remove --force` descarta los cambios sin commitear del worktree: quítalo sin --force y, si falla, revisa qué tiene (`git -C <ruta> status`).');
  }
  if (sub === 'add' && args.some((a) => a === '-A' || a === '--all' || a === '.')) {
    return ask('`git add -A`/`.` agrega también lo que no es tuyo (un enlace node_modules llegó así a 5 PRs): agrega los archivos por nombre y revisa `git status` antes de commitear.');
  }
  if (sub === 'config' && args.some((a) => /^(core\.hooksPath|alias\.)/.test(a))) return ask('Cambiar core.hooksPath o alias de git puede desactivar los hooks del repo.');
  return null;
}

function gitPush(args, { protectedBranches, branch, onProtected }) {
  const flags = args.filter((a) => a.startsWith('-'));
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (['-o', '--push-option', '--repo', '--receive-pack', '--exec'].includes(a)) { i++; continue; }
    if (!a.startsWith('-')) positional.push(a);
  }
  if (flags.some((f) => ['--all', '--mirror', '--tags', '--follow-tags', '--prune'].includes(f) || f.startsWith('--mirror'))) {
    return deny('`git push --all/--mirror/--tags/--prune` no está permitido: publica solo tu rama de trabajo.');
  }
  if (flags.some((f) => f === '--delete' || f === '-d')) {
    const refs = positional.slice(1);
    if (refs.some((r) => protectedBranches.includes(r.replace(/^refs\/heads\//, '')))) return deny('No se borran ramas protegidas.');
  }
  const force = flags.some((f) => f === '--force' || f === '-f' || /^-[a-zA-Z]*f/.test(f) && !f.startsWith('--'));
  const lease = flags.some((f) => f.startsWith('--force-with-lease') || f.startsWith('--force-if-includes'));
  const refspecs = positional.slice(1);
  const dests = refspecs.length
    ? refspecs.map((r) => (r.startsWith('+') ? r.slice(1) : r)).map((r) => (r.includes(':') ? r.split(':').pop() : r))
    : (branch ? [branch] : []);
  const forcedByPlus = refspecs.some((r) => r.startsWith('+'));
  for (const d of dests) {
    const clean = d.replace(/^refs\/heads\//, '');
    if (/^refs\/tags\//.test(d) || /^v\d+\.\d+\.\d+/.test(clean)) return deny('Los tags los publica release-please; el agente no hace push de tags.');
    if (protectedBranches.includes(clean) || (clean === 'HEAD' && onProtected)) {
      return deny(`Push directo a \`${clean}\` prohibido: toda integración es por PR aprobado por una persona (§28).`);
    }
  }
  if (force || forcedByPlus) return deny('`git push --force` no está permitido; usa --force-with-lease solo en tu rama de trabajo y con confirmación.');
  if (lease) return ask('Push con --force-with-lease reescribe historia remota de la rama.');
  return null;
}

// ---------- GitHub CLI ----------
function ghRule({ argv }) {
  if (basename(argv[0]) !== 'gh') return null;
  const [, group, action, ...rest] = argv;
  const all = argv.slice(1);
  if (group === 'pr' && action === 'merge') return deny('El agente nunca mergea PRs: lo hace una persona (§28 U1).');
  if (group === 'pr' && action === 'review' && all.some((a) => a === '--approve' || a === '-a')) return deny('El agente no aprueba PRs.');
  if (group === 'pr' && all.includes('--auto')) return deny('`--auto` (auto-merge) está prohibido para el agente.');
  if (group === 'release' && !['list', 'view', 'download'].includes(action)) return deny('Los releases los crea release-please (§16).');
  if (group === 'workflow' && ['run', 'enable', 'disable'].includes(action)) return deny('El agente no lanza ni modifica workflows (token sin actions:write, §17).');
  if (group === 'run' && ['rerun', 'cancel', 'delete'].includes(action)) return deny('Relanzar o cancelar jobs lo hace una persona; `/ci-fix` solo lo propone (§26).');
  if (['secret', 'variable'].includes(group) && action !== 'list') return deny('El agente no lee ni modifica secretos o variables de CI (§11). Las variables no secretas se declaran en deploy/vars.yaml y se cargan con `harness env apply`.');
  if (group === 'auth' && ['token', 'refresh', 'login', 'logout', 'setup-git'].includes(action)) return deny('El agente no gestiona ni expone credenciales de GitHub.');
  if (group === 'repo' && ['delete', 'edit', 'rename', 'archive'].includes(action)) return deny('Configuración del repositorio: la ajusta una persona.');
  if (group === 'ruleset' || (group === 'api' && /rulesets|branches\/[^/]+\/protection/.test(all.join(' ')))) {
    if (group === 'ruleset' && ['list', 'view', 'check'].includes(action)) return null;
    return deny('Las reglas de protección las gestiona una persona.');
  }
  if (group === 'api') {
    const joined = all.join(' ');
    const method = all.find((a, i) => (all[i - 1] === '-X' || all[i - 1] === '--method')) ?? (all.some((a) => /^(-f|-F|--field|--raw-field|--input)$/.test(a)) ? 'POST' : 'GET');
    // Secretos y variables: ni siquiera lectura. Merge/releases/tags/dispatch/rerun/environments: solo lectura (GET).
    if (/actions\/(secrets|variables)|\/environments\/[^/\s]+\/(secrets|variables)/.test(joined)) {
      return deny('`gh api` hacia secretos o variables de GitHub está prohibido.');
    }
    if (method.toUpperCase() !== 'GET' && /\/merges?\b|\/pulls\/\d+\/merge|\/releases|\/git\/refs|\/git\/tags|\/dispatches|\/rerun|\/cancel|environments|\/rulesets|\/protection/.test(joined)) {
      return deny('`gh api` que modifica merges, releases, tags, refs, dispatch o environments está prohibido.');
    }
    if (method.toUpperCase() !== 'GET') return ask(`\`gh api\` con método ${method.toUpperCase()} modifica estado en GitHub.`);
  }
  return null;
}

// ---------- otras plataformas de CI ----------
function otherCiRule({ argv }) {
  const b = basename(argv[0]);
  const joined = argv.slice(1).join(' ');
  if (b === 'glab' && /^(mr merge|mr approve|variable|release create|ci run)/.test(joined)) return deny('Acción de GitLab reservada a personas.');
  if (b === 'az' && /pipelines (variable|run)|repos pr (update .*--status completed|set-vote)/.test(joined)) return deny('Acción de Azure DevOps reservada a personas.');
  return null;
}

// ---------- infraestructura y despliegue ----------
const AWS_MUTATING = /^(create|delete|put|update|run|terminate|start|stop|attach|detach|modify|send|reboot|associate|disassociate|authorize|revoke|register|deregister|tag|untag|import|restore|reset|replace|enable|disable|cancel|invoke|publish|batch-delete|batch-put)/;

function infraRule({ argv, env }) {
  const b = basename(argv[0]);
  const rest = argv.slice(1);
  if (['tofu', 'terraform', 'terragrunt'].includes(b)) {
    const sub = rest.find((a) => !a.startsWith('-'));
    if (['apply', 'destroy', 'import', 'taint', 'untaint', 'refresh'].includes(sub) || (sub === 'state' && rest.some((a) => ['rm', 'mv', 'push', 'replace-provider'].includes(a)))) {
      return deny('`tofu apply/destroy/import` lo ejecuta solo una persona (task infra:bootstrap o infra-apply.yml, §18).');
    }
    return null;
  }
  if (b === 'aws') {
    const pos = rest.filter((a) => !a.startsWith('-'));
    const [service, op] = pos;
    if (!service || !op) return null;
    if ((service === 'secretsmanager' && op === 'get-secret-value') || (service === 'ssm' && /^get-parameters?/.test(op) && rest.includes('--with-decryption'))) {
      return deny('El agente no lee secretos (§11).');
    }
    if (service === 'ssm' && ['send-command', 'start-session'].includes(op)) return deny('El despliegue por SSM lo hace la CI, no el agente (§18).');
    if (service === 'sts' && op.startsWith('assume-role')) return ask('Asumir un rol de AWS: confirma que es un rol de solo lectura.');
    if (AWS_MUTATING.test(op)) return deny(`\`aws ${service} ${op}\` modifica infraestructura: lo hace la CI o una persona.`);
    return null;
  }
  if (b === 'kubectl' || b === 'helm') {
    const ctxArg = rest.find((a, i) => rest[i - 1] === '--context' || rest[i - 1] === '--kube-context') ?? rest.find((a) => a.startsWith('--context='))?.split('=')[1];
    const mutating = rest.some((a) => ['apply', 'delete', 'edit', 'patch', 'scale', 'rollout', 'exec', 'replace', 'create', 'install', 'upgrade', 'uninstall', 'rollback', 'drain', 'cordon'].includes(a));
    if (!mutating) return null;
    if (ctxArg && /^(kind-|minikube|docker-desktop|k3d-|rancher-desktop)/.test(ctxArg)) return null;
    return deny('Cambios en clusters compartidos están prohibidos para el agente (§11).');
  }
  if (['docker', 'podman', 'nerdctl'].includes(b)) {
    if (rest[0] === 'push' || (rest[0] === 'image' && rest[1] === 'push') || (rest[0] === 'manifest' && rest[1] === 'push')) return deny('Publicar imágenes lo hace la CI (§18).');
    if (rest[0] === 'buildx' && rest.includes('--push')) return deny('Publicar imágenes lo hace la CI (§18).');
    if (rest[0] === 'login') return ask('Login a un registry: las credenciales no deben pasar por el agente.');
  }
  // Despliegue por plantilla (§31): lo corren cd-*.yml con el rol OIDC del ambiente.
  if (b === 'task' && rest.some((a) => /^(deploy:run|infra:bootstrap)$/.test(a))) {
    return deny('`task deploy:run` lo corre la CI (cd-*.yml) y `task infra:bootstrap` una persona (§18, §31).');
  }
  const script = ['bash', 'sh', 'zsh', 'source', '.'].includes(b) ? rest.find((a) => !a.startsWith('-')) : argv[0];
  if (script && /(^|\/)deploy\/targets\/[^/]+\/(run|host)\.sh$/.test(script)) return deny('Los targets de deploy los ejecuta la CI (§18, §31).');
  if (b === 'crane' && ['copy', 'cp', 'push', 'tag', 'append', 'mutate', 'delete', 'rebase'].includes(rest[0])) return deny('Operaciones de registry las hace la CI.');
  if (b === 'cosign' && ['sign', 'attest', 'sign-blob'].includes(rest[0])) return deny('Firmar y atestar artefactos lo hace la CI.');
  if (b === 'eas') {
    if (rest[0] === 'submit') return deny('`eas submit` (envío a tiendas) lo hace una persona.');
    if (rest[0] === 'update' && (/(^|\s)--(channel|branch)[= ](prod|production|main)\b/.test(rest.join(' ')))) return deny('Publicar un update OTA en producción lo hace una persona.');
    if (['build', 'update'].includes(rest[0])) return ask(`\`eas ${rest[0]}\` consume cuota de EAS y publica artefactos.`);
  }
  if ((b === 'npm' || b === 'pnpm' || b === 'yarn') && rest[0] === 'publish') return deny('Publicar paquetes lo hace la CI tras el release.');
  void env;
  return null;
}

// ---------- base de datos ----------
function dbRule({ argv, env }) {
  // Prisma solo introspecta: el esquema lo gestiona Liquibase (§29 P3).
  const pi = argv.findIndex((a) => /(^|\/)prisma$/.test(a));
  if (pi !== -1) {
    const [p1, p2] = argv.slice(pi + 1).filter((a) => !a.startsWith('-'));
    if (p1 === 'migrate' || (p1 === 'db' && ['push', 'execute', 'seed'].includes(p2))) {
      return deny('El esquema lo gestiona Liquibase: Prisma solo usa `prisma db pull` y `prisma generate` (§29 P3).');
    }
  }
  const idx = argv.findIndex((a) => /(^|\/)liquibase(\.sh|\.bat)?$/.test(a) || /^liquibase\/liquibase(:|@|$)/.test(a));
  if (idx !== -1) {
    const rest = argv.slice(idx + 1);
    const sub = rest.find((a) => !a.startsWith('-'))?.toLowerCase();
    const mutating = sub && /^(update|update-count|update-to-tag|update-one-changeset|rollback.*|drop-all|changelog-sync.*|clear-checksums|tag|release-locks|mark-next-changeset-ran)$/.test(sub);
    if (!mutating) return null;
    const url = urlArg(rest, '--url') ?? env.LIQUIBASE_COMMAND_URL ?? env.LIQUIBASE_URL;
    if (!url) return ask(`\`liquibase ${sub}\` sin --url explícito: confirma que apunta a una BD local o efímera.`);
    if (!isLocalJdbc(url)) return deny(`\`liquibase ${sub}\` contra una BD no local está prohibido: en ambientes remotos lo ejecuta el deploy (§18).`);
    if (sub === 'drop-all') return ask('`liquibase drop-all` borra todo el esquema local.');
    return null;
  }
  const b = basename(argv[0] ?? '');
  if (['psql', 'pg_dump', 'pg_dumpall', 'pg_restore'].includes(b)) {
    const rest = argv.slice(1);
    const host = urlArg(rest, '-h') ?? urlArg(rest, '--host') ?? hostFromUrl(rest.find((a) => /^postgres(ql)?:\/\//.test(a))) ?? env.PGHOST;
    if (host && !LOCAL_HOST_RE.test(host)) return deny(`Acceso a una BD no local (${host}) prohibido: sin datos reales en el entorno del agente (§10).`);
  }
  return null;
}

function urlArg(args, flag) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag) return args[i + 1];
    if (args[i].startsWith(`${flag}=`)) return args[i].slice(flag.length + 1);
  }
  return null;
}
function hostFromUrl(u) {
  if (!u) return null;
  const m = String(u).match(/^[a-z:]+\/\/(?:[^@/]*@)?([^:/?]+)/i);
  return m ? m[1] : null;
}
function isLocalJdbc(url) {
  const h = hostFromUrl(String(url).replace(/^jdbc:/, ''));
  return h ? LOCAL_HOST_RE.test(h) : false;
}

// ---------- secretos y archivos protegidos vía shell ----------
const READERS = new Set(['cat', 'less', 'more', 'head', 'tail', 'bat', 'grep', 'rg', 'awk', 'sed', 'cp', 'scp', 'base64', 'xxd', 'od', 'strings', 'source', '.', 'nl', 'tac', 'jq', 'yq', 'openssl']);
const WRITERS = new Set(['tee', 'cp', 'mv', 'install', 'rsync', 'truncate', 'dd', 'ln']);

function fileRule({ argv, redirects }, ctx) {
  const b = basename(argv[0] ?? '');
  const args = argv.slice(1).filter((a) => !a.startsWith('-'));
  for (const r of redirects) {
    if (isSecretPath(r.target)) return deny(`Acceso a un archivo de secretos (${r.target}) prohibido.`);
    if (r.dir === '>') {
      const why = protectedFileReason(r.target);
      if (why) return deny(why);
    }
  }
  if (READERS.has(b) || WRITERS.has(b) || b === 'vi' || b === 'vim' || b === 'nano') {
    const secret = args.find((a) => isSecretPath(a));
    if (secret) return deny(`Acceso a un archivo de secretos (${secret}) prohibido.`);
  }
  const inPlace = (b === 'sed' && argv.some((a) => /^-i/.test(a) || a === '--in-place')) || (b === 'perl' && argv.some((a) => /^-[a-z]*i/.test(a)));
  if (inPlace || WRITERS.has(b)) {
    const targets = b === 'cp' || b === 'mv' || b === 'install' || b === 'rsync' || b === 'ln' ? args.slice(-1) : args;
    for (const t of targets) {
      const why = protectedFileReason(t);
      if (why) return deny(why);
    }
  }
  if (b === 'rm') {
    const targets = args;
    if (targets.some((t) => protectedFileReason(t))) return deny(protectedFileReason(targets.find((t) => protectedFileReason(t))));
    if (argv.some((a) => /^-[a-zA-Z]*r/.test(a) || a === '--recursive') && targets.some((t) => /^(\/|~|\$HOME|\.\.)(\/|$)|^\*$|^\/\*$/.test(t) || t === '.' )) {
      return deny('`rm -r` sobre la raíz, el home, `..` o el directorio actual no está permitido.');
    }
  }
  if ((b === 'printenv' || (b === 'env' && argv.length === 1)) ) return ask('Listar variables de entorno puede exponer secretos.');
  void ctx;
  return null;
}

// ---------- tests y snapshots ----------
function testRule({ argv }) {
  const joined = argv.join(' ');
  if (/(^|\s)(--update-snapshots|--updateSnapshot|-u)(\s|=|$)/.test(` ${joined} `) && /(jest|vitest|playwright|test|e2e)/.test(joined)) {
    return ask('Actualizar snapshots requiere aprobación (label snapshots-approved en el PR, §19).');
  }
  return null;
}

// ---------- pnpm ----------
function pnpmRule({ argv }, ctx) {
  const b = basename(argv[0] ?? '');
  if (b !== 'npm' && b !== 'yarn') return null;
  const isPnpm = typeof ctx.isPnpmRepo === 'function' ? ctx.isPnpmRepo() : ctx.isPnpmRepo;
  if (!isPnpm) return null;
  const sub = argv[1];
  if (b === 'yarn' || ['install', 'i', 'ci', 'add', 'update', 'uninstall', 'remove', 'rm', 'un', 'up'].includes(sub)) {
    return ask('El gestor estándar es pnpm (§16): usa `pnpm` en lugar de npm/yarn para no generar otro lockfile ni un package.json accidental.');
  }
  return null;
}

// ---------- harness ----------
function harnessRule({ argv }, ctx) {
  const idx = argv.findIndex((a) => /(^|\/)harness(\.mjs)?$/.test(a));
  if (idx === -1) return null;
  if (argv[idx + 1] === 'lock-tests' && ctx.isSubagent && argv.slice(idx + 2).some((a) => ['add', 'remove', 'unlock', 'clear'].includes(a))) {
    return deny('Solo el orquestador gestiona los tests bloqueados; un subagente no puede desbloquearlos (§19).');
  }
  if (argv[idx + 1] === 'quarantine' && ctx.isSubagent && argv.slice(idx + 2).some((a) => ['add', 'remove'].includes(a))) {
    return deny('Solo el orquestador pone o quita cuarentenas; un subagente las propone (§19).');
  }
  if (argv[idx + 1] === 'secrets') return secretsRule(argv.slice(idx + 2));
  if (argv[idx + 1] === 'env') return envRule(argv.slice(idx + 2));
  if (argv[idx + 1] === 'promote' && argv.slice(idx + 2).includes('deploy')) return deny('`harness promote deploy` lo corre release-deploy.yml cuando una persona mergea el PR del release.');
  if (argv[idx + 1] === 'intent' && argv[idx + 2] === 'approve') return deny('`harness intent approve` lo ejecuta la CI cuando una persona pone el label `intent-approved`; el agente no aprueba su propio intent: solo la persona, con el label (§32 S1).');
  return null;
}

// `harness secrets` (§32 S4): el agente solo consulta y genera; el valor de un secreto externo lo ingresa una persona.
function secretsRule(args) {
  const action = args.find((a) => !a.startsWith('-'));
  if (action === 'set') return deny('`harness secrets set` lo ejecuta una persona en su terminal: el valor de un secreto externo no pasa por el agente (§32). Usa `harness secrets request` para decirle qué falta.');
  if (action === 'generate') {
    if (args.includes('--rotate')) return deny('Rotar un secreto puede romper un ambiente en uso: lo hace una persona (§32).');
    const envs = envFlags(args);
    if (!envs.length || envs.some((e) => /^prod(uction)?$/.test(e))) return ask('Generar secretos de producción (o de todos los ambientes) requiere tu aprobación (§32).');
  }
  return null;
}

// Todos los --env: el CLI toma el último, así que mirar solo el primero dejaría pasar `--env staging --env prod`.
const envFlags = (args) => args.flatMap((a, i) => (a === '--env' ? [args[i + 1] ?? ''] : a.startsWith('--env=') ? [a.slice(6)] : []));

// `harness env`: variables no secretas desde el manifiesto ya mergeado. Dev y staging sin preguntar.
function envRule(args) {
  if (args.find((a) => !a.startsWith('-')) !== 'apply') return null;
  const envs = envFlags(args);
  if (!envs.length || envs.some((e) => e !== 'dev' && e !== 'staging')) return ask('Cargar variables de producción o de nivel repo (también las lee prod) requiere tu aprobación.');
  return null;
}

// Sustituir los binarios permitiría cargar valores inventados con `harness env`; solo las pruebas lo hacen.
const BIN_OVERRIDE = /^HARNESS_(GH|TOFU)_BIN$/;
function binOverrideRule({ argv, env }) {
  const exported = ['export', 'declare', 'typeset', 'set'].includes(basename(argv[0] ?? '')) && argv.slice(1).some((a) => BIN_OVERRIDE.test(a.split('=')[0]));
  const inline = Object.keys(env ?? {}).some((k) => BIN_OVERRIDE.test(k)) && argv.some((a) => /(^|\/)harness(\.mjs)?$/.test(a));
  return exported || inline ? deny('`HARNESS_GH_BIN` y `HARNESS_TOFU_BIN` son solo para las pruebas del harness.') : null;
}

// ---------- labels de aprobación (los pone una persona) ----------
// `spec-changed` y `snapshots-approved` aprueban cambios en tests bloqueados o snapshots (§19).
// Si el agente los pone, se aprueba a sí mismo: los pone una persona en el PR.
const APPROVAL_LABELS = /\b(spec-changed|snapshots-approved)\b/;
// `intent-approved` (§32 S1) sí lo puede poner el agente, pero solo con la validación explícita de la persona.
const INTENT_LABEL = /\bintent-approved\b/;
const INTENT_ASK = 'Poner `intent-approved` aprueba el intent del change y habilita `/apply`: confirma que revisaste la propuesta, sus escenarios, el tier, la liberación y la infraestructura y configuración (§32 S1).';
const labelDecision = (text, denyMsg) => (APPROVAL_LABELS.test(text) ? deny(denyMsg) : INTENT_LABEL.test(text) ? ask(INTENT_ASK) : null);
function approvalLabelRule({ argv, env }) {
  if (Object.keys(env ?? {}).some((k) => k === 'HARNESS_LABELS' || k === 'HARNESS_PR')) {
    return deny('`HARNESS_LABELS`/`HARNESS_PR` los fija la CI con los labels del PR; el agente no los define (§19).');
  }
  const b = basename(argv[0] ?? '');
  if (['export', 'declare', 'typeset', 'set'].includes(b) && argv.slice(1).some((a) => /^(HARNESS_LABELS|HARNESS_PR)=/.test(a))) {
    return deny('`HARNESS_LABELS`/`HARNESS_PR` los fija la CI con los labels del PR; el agente no los define (§19).');
  }
  const hi = argv.findIndex((a) => /(^|\/)harness(\.mjs)?$/.test(a));
  if (hi !== -1 && argv[hi + 1] === 'test-integrity' && argv.includes('--labels')) {
    return deny('`test-integrity --labels` simula labels de aprobación; los pone una persona en el PR (§19).');
  }
  if (b !== 'gh') return null;
  const [, group, action] = argv;
  const rest = argv.slice(3).join(' ');
  const labelArgs = argv.slice(3).filter((a, i, arr) => ['--label', '-l', '--add-label'].includes(arr[i - 1]) || /^--(add-)?label=/.test(a));
  if (group === 'label' && ['create', 'edit', 'clone'].includes(action)) {
    const r = labelDecision(rest, 'Los labels de aprobación (`spec-changed`, `snapshots-approved`) los crea y pone una persona (§19).');
    if (r) return r;
  }
  if (['pr', 'issue'].includes(group) && ['create', 'edit'].includes(action)) {
    const r = labelDecision(labelArgs.join(' '), 'Los labels de aprobación (`spec-changed`, `snapshots-approved`) los pone una persona en el PR (§19). Pídeselo con el motivo.');
    if (r) return r;
  }
  if (group === 'api' && /\/labels\b/.test(argv.join(' '))) {
    const r = labelDecision(argv.join(' '), 'Los labels de aprobación (`spec-changed`, `snapshots-approved`) los pone una persona en el PR (§19).');
    if (r) return r;
  }
  return null;
}

// ---------- ejecución remota de scripts ----------
export function pipeToShell(command) {
  return /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/.test(command);
}

const RULES = [gitRule, ghRule, otherCiRule, infraRule, dbRule, fileRule, testRule, pnpmRule, harnessRule, binOverrideRule, approvalLabelRule];
