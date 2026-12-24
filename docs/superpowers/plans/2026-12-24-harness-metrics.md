# `harness metrics` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Comando `harness metrics` que reporta por cambio tokens, duraciones, esperas por la persona, datos de GitHub y el estado de las 8 métricas.

**Architecture:** Cuatro módulos en `plugins/core/lib/metrics/` (sesiones, registro, GitHub, reporte) y un subcomando que los une. Las sesiones y GitHub se leen al pedirlo; lo de las sesiones se acumula en un registro local.

**Tech Stack:** Node ≥ 22.23.4, ESM sin dependencias, `node --test`, `gh` CLI.

**Spec:** `docs/superpowers/specs/2026-12-24-harness-metrics-design.md`

## Global Constraints

- Sin dependencias externas. Código, mensajes y ayuda en español, como el resto de `plugins/core`.
- El registro vive en `<config>/harness/metrics/<cliente>/` (`<config>` = `$CLAUDE_CONFIG_DIR` o `~/.claude`), directorio 0700 y archivos 0600.
- El registro nunca guarda texto de mensajes, comandos ni rutas de archivos. La única excepción es la nota que la persona escribe en `escape add`.
- Nunca mostrar un dato incompleto como exacto: lo que falta dice `sin datos` o `incompleto` con el motivo.
- Ausencia: esperas de más de 4 h (`14_400_000` ms), informadas aparte.
- El repo es público: fixtures sintéticos, clave `PROJ`, sin datos del piloto.
- No cambiar la versión ni publicar tags.
- Pruebas: `npm test`. Commits Conventional Commits con las líneas de atribución de la sesión.

## Review Focus

1. Sesiones reanudadas que copian historial: el mismo id de mensaje en dos archivos se cuenta una vez (tarea 2).
2. Sesiones antiguas sin `origin`: no hay esperas y el reporte lo dice; no se muestra 0 (tareas 1 y 4).
3. Sesión en curso con la última línea a medio escribir: se cuenta como ilegible y el resto se lee (tarea 1).
4. GitHub responde a medias o llega al límite de 1000: las métricas que dependen de eso son `sin datos` (tareas 3 y 4).
5. Sin perfil, con un solo repo: no se leen las sesiones de la carpeta padre, donde puede haber otro cliente (tarea 4).

---

### Task 1: Lectura y atribución de sesiones

**Files:** Create `plugins/core/lib/metrics/sessions.mjs`; Test `tests/scripts/metrics-sessions.test.mjs`

**Interfaces — Produces:**
- `parseSession(text: string, {key, session, subagent}) → {usage: Usage[], waits: Wait[], bad: number, lines: number, noOrigin: boolean}`
- `Usage = {id, session, ts, model, subagent, change: string|null, input, output, cacheRead, cacheWrite}`
- `Wait = {id, session, ts, ms, kind: 'turno'|'pregunta', change: string|null}`
- `projectSlug(path) → string` (`path.replace(/[^a-zA-Z0-9]/g, '-')`)
- `readSessions(configDir, roots: string[], key) → {usage, waits, bad, lines, noOrigin: number}`: lee `<configDir>/projects/<slug>/**/*.jsonl` solo de esas raíces; `subagent` = la ruta contiene `subagents/`; `session` = nombre del archivo.

Reglas:
- Señales de cambio: texto de mensaje con `origin.kind === 'human'`, `input` de `tool_use` y `gitBranch`. Solo vale si hay exactamente una clave distinta `\b<KEY>-\d+\b`. Lo anterior a la primera señal se asigna a ella.
- Líneas con el mismo `message.id`: un solo `Usage` con el máximo de cada contador.
- Espera `turno`: solo fuera de subagentes; desde la última línea `assistant` hasta un mensaje humano cuyo `promptSource` no sea `queued`. `id` = `uuid` del mensaje humano.
- Espera `pregunta`: del `tool_use` `AskUserQuestion` a su `tool_result`. `id` = id del `tool_use`.
- `noOrigin`: hay líneas `user` de texto y ninguna trae `origin`.

- [ ] **Step 1: Escribir las pruebas que fallan**

```js
const at = (m) => `2026-01-01T10:${String(m).padStart(2, '0')}:00.000Z`;
const human = (m, text, extra = {}) => ({ type: 'user', uuid: `u${m}`, timestamp: at(m), origin: { kind: 'human' }, message: { content: text }, ...extra });
const bot = (m, id, out, content = []) => ({ type: 'assistant', timestamp: at(m), message: { id, model: 'x', usage: { input_tokens: 1, output_tokens: out }, content } });
const parse = (rows, extra = '') => parseSession(rows.map((r) => JSON.stringify(r)).join('\n') + extra, { key: 'PROJ', session: 's', subagent: false });

test('asigna lo anterior a la primera clave y no cambia con dos claves a la vez', () => {
  const r = parse([bot(0, 'a', 5), human(1, 'sigue PROJ-1'), bot(2, 'b', 5),
    bot(3, 'c', 5, [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls PROJ-2 PROJ-3' } }])]);
  assert.deepEqual(r.usage.map((u) => u.change), ['PROJ-1', 'PROJ-1', 'PROJ-1']);
});
test('sin claves queda sin atribuir', () => assert.equal(parse([bot(0, 'a', 5)]).usage[0].change, null));
test('un id repetido cuenta una vez con el máximo', () => {
  const r = parse([bot(0, 'a', 2), bot(0, 'a', 9)]);
  assert.deepEqual([r.usage.length, r.usage[0].output], [1, 9]);
});
test('espera de turno sí; mensaje en cola no', () => {
  const r = parse([bot(0, 'a', 1), human(5, 'ok'), bot(6, 'b', 1), human(7, 'además', { promptSource: 'queued' })]);
  assert.deepEqual(r.waits.map((w) => [w.kind, w.ms]), [['turno', 300000]]);
});
test('espera de AskUserQuestion', () => {
  const r = parse([bot(0, 'a', 1, [{ type: 'tool_use', id: 'q', name: 'AskUserQuestion', input: {} }]),
    { type: 'user', uuid: 'r', timestamp: at(2), toolUseResult: {}, message: { content: [{ type: 'tool_result', tool_use_id: 'q' }] } }]);
  assert.deepEqual(r.waits.map((w) => [w.kind, w.ms]), [['pregunta', 120000]]);
});
test('última línea cortada', () => {
  const r = parse([bot(0, 'a', 1)], '\n{"type":"assist');
  assert.deepEqual([r.usage.length, r.bad], [1, 1]);
});
test('sin origin se marca', () => assert.equal(parse([{ type: 'user', uuid: 'u', timestamp: at(0), message: { content: 'hola' } }]).noOrigin, true));
```

- [ ] **Step 2:** `node --test tests/scripts/metrics-sessions.test.mjs` → FAIL, módulo inexistente.
- [ ] **Step 3:** Implementar la interfaz.
- [ ] **Step 4:** Misma orden → PASS.
- [ ] **Step 5:** Commit `feat(core): lee sesiones para harness metrics`.

### Task 2: Registro acumulado y escapes

**Files:** Create `plugins/core/lib/metrics/ledger.mjs`; Test `tests/scripts/metrics-ledger.test.mjs`

**Interfaces:**
- Consumes: `Usage`, `Wait` (tarea 1).
- Produces: `ledgerDir(env, client) → string`; `mergeLedger(dir, {usage, waits}) → {usage, waits}` (todo lo acumulado); `addEscape(dir, {kind, note, change}) → Escape`; `readEscapes(dir) → Escape[]`; `Escape = {ts, kind, note, change: string|null}`; `KINDS = ['secreto','pii','contrato','migracion','defecto']`.

Archivos `usage.jsonl`, `waits.jsonl`, `escapes.jsonl`. Fusión por `id`: máximo de cada contador; `change` no nulo reemplaza. Escritura a temporal y `rename`.

- [ ] **Step 1: Pruebas que fallan**

```js
const u = (id, output, change = null) => ({ id, session: 's', ts: '2026-01-01T00:00:00Z', model: 'x', subagent: false, change, input: 0, output, cacheRead: 0, cacheWrite: 0 });
test('acumula sin duplicar y conserva lo que ya no está en las sesiones', () => {
  mergeLedger(dir, { usage: [u('a', 3, 'PROJ-1'), u('b', 1)], waits: [] });
  const all = mergeLedger(dir, { usage: [u('a', 7)], waits: [] });
  assert.deepEqual(all.usage.map((x) => [x.id, x.output, x.change]), [['a', 7, 'PROJ-1'], ['b', 1, null]]);
});
test('permisos 0600', () => assert.equal(statSync(join(dir, 'usage.jsonl')).mode & 0o777, 0o600));
test('escapes', () => {
  addEscape(dir, { kind: 'pii', note: 'n', change: 'PROJ-1' });
  assert.equal(readEscapes(dir)[0].kind, 'pii');
  assert.throws(() => addEscape(dir, { kind: 'otro', note: 'n' }), /secreto\|pii/);
});
```

- [ ] **Step 2:** `node --test tests/scripts/metrics-ledger.test.mjs` → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat(core): registro acumulado de metrics`.

### Task 3: Datos de GitHub

**Files:** Create `plugins/core/lib/metrics/github.mjs`; Test `tests/scripts/metrics-github.test.mjs`

**Interfaces — Produces:**
- `changeOfBranch(branch, key) → {change, part: string|null, archive: boolean}|null`; `part` es el sufijo tras `--`; `archive` si el slug termina en `-archive`.
- `collectRepo(gh, slug, {key, role}) → {prs: Pr[], ci: CiRun[], deploys: Deploy[], errors: string[]}`; `gh(args: string[]) → {status, stdout, stderr}`.
- `Pr = {repo, role, number, change, part, archive, base, state, createdAt, mergedAt, byBot: boolean|null, firstCommitAt, intentApprovedAt, scenarios: boolean|null}`
- `CiRun = {repo, branch, event, conclusion, attempt, updatedAt}`; `Deploy = {repo, ok: boolean, at}`

Llamadas: `pr list -R <slug> --state all --limit 1000 --json number,headRefName,baseRefName,state,createdAt,mergedAt,mergedBy`; por cada PR de un cambio `pr view <n> -R <slug> --json commits,comments`; en PRs padre del rol `specs` (todos los padres si el proyecto no tiene hub), `api repos/<slug>/issues/<n>/timeline --paginate` para el primer `labeled` `intent-approved`; `run list -R <slug> --limit 1000 --json databaseId,workflowName,conclusion,event,headBranch,attempt,createdAt,updatedAt`; `run view <id> -R <slug> --json jobs` para workflows que calcen `/deploy|^cd-|web/i` y no estén `skipped`.

Reglas: `byBot` = `mergedBy.is_bot` o login `app/…`. `scenarios` = marca `✔`/`✘` de la línea `**escenarios:**` del comentario `<!-- merge-bot -->`. Staging = job con `/staging/i` en su nombre, o workflow con `/staging/i` (sin el job `promote`); `skipped` y `cancelled` no cuentan. Una llamada fallida o una lista de 1000 elementos agrega a `errors` y sigue.

- [ ] **Step 1: Pruebas que fallan** (con un `gh` falso que responde según los argumentos)

```js
test('rama a cambio', () => {
  assert.deepEqual(changeOfBranch('feature/PROJ-1-x--api', 'PROJ'), { change: 'PROJ-1', part: 'api', archive: false });
  assert.equal(changeOfBranch('feature/PROJ-1-archive', 'PROJ').archive, true);
  assert.equal(changeOfBranch('chore/x', 'PROJ'), null);
});
test('PR: bot, primer commit, escenarios', () => {
  const [pr] = collectRepo(fakeGh, 'o/api', { key: 'PROJ', role: 'api' }).prs;
  assert.deepEqual([pr.byBot, pr.firstCommitAt, pr.scenarios], [true, '2026-01-01T09:00:00Z', true]);
});
test('solo jobs de staging, sin saltados', () => {
  // fakeGh: deploy con jobs staging=success + production=failure; otro con staging=failure; otro con staging=cancelled
  assert.deepEqual(collectRepo(fakeGh, 'o/api', { key: 'PROJ', role: 'api' }).deploys.map((d) => d.ok), [true, false]);
});
test('una llamada fallida queda en errors', () => {
  const r = collectRepo(() => ({ status: 1, stdout: '', stderr: 'boom' }), 'o/api', { key: 'PROJ', role: 'api' });
  assert.match(r.errors[0], /boom/);
});
```

- [ ] **Step 2:** `node --test tests/scripts/metrics-github.test.mjs` → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat(core): datos de GitHub para metrics`.

### Task 4: Reporte y comando

**Files:** Create `plugins/core/lib/metrics/report.mjs`, `plugins/core/scripts/metrics.mjs`; Modify `plugins/core/bin/harness.mjs` (`COMMANDS`: `metrics: 'metrics.mjs'`); Test `tests/scripts/metrics.test.mjs`

**Interfaces:**
- Consumes: tareas 1 a 3; `resolveProject`, `loadProfile`, `parseCli`, `UsageError`, `writeJson`; `originSlug(cwd)` de `scripts/sync.mjs`.
- Produces: `buildReport({usage, waits, escapes, repos, sessionStats, since, change}) → Report`; `renderText(report) → string`; `run(argv, ctx) → 0|2`.
- `Report = {changes: Change[], unattributedPct, metrics: Metric[], warnings: string[]}`
- `Change = {id, start, end|null, durationMs|null, tasks: [{part, ms|null}], intentWaitMs|null, turnWait: {medianMs, totalMs, count, absences}, merges: {bot, person}, greenMs|null, tokens: {main: T, subagent: T, byModel}}`, `T = {input, output, cacheRead, cacheWrite}`
- `Metric = {id, value: string, state: 'verde'|'rojo'|'sin-datos', detail}`

Cálculos:
- `start` = mínimo entre primer `Usage` y primer PR; `end` = último merge a `develop` de un PR padre no `archive`, `null` si queda alguno abierto o no hay.
- Tarea: PR hijo, `firstCommitAt` → `mergedAt`. `intentWaitMs`: `createdAt` → `intentApprovedAt`. `greenMs`: `createdAt` del primer padre de código → primera corrida `ci` de su rama en `pull_request` con `success`.
- Las 8, en orden: `escapes` (rojo si hay; si no, verde con «0 registrados»), `spec-coverage` (PRs padre con escenarios ✔ sobre los que tienen la línea; verde con 100 %), `tokens-pr` (mediana de salida por cambio cerrado; `sin-datos`: «sin línea base»), `pr-verde` (mediana; `sin-datos`: «sin línea base ni p95 de E2E»), `flaky` (`ci` en `success` con `attempt > 1` sobre corridas `success`+`failure`; verde < 2 %), `falsos-positivos` y `fan-out` (`sin-datos`), `deploys` (jobs de staging `ok`; verde ≥ 90 %; detalle «proxy: job correcto»).
- Con `errors` en algún repo, `spec-coverage`, `flaky` y `deploys` son `sin-datos` y `warnings` nombra el repo. `noOrigin > 0` y líneas ilegibles generan aviso. Si todas las líneas son ilegibles: «el formato de las sesiones pudo cambiar». Siempre: «los merges hechos con tu cuenta por el agente se cuentan como persona».

CLI: opciones `--change`, `--since`, `--key`, `--sessions` (repetible, raíces), `--json`, y `escape add --kind --note [--change]`. Repos: argumentos o perfil. Cliente = `profile.client` o la clave en minúsculas. Raíces: `--sessions`; si no, `profile.root` y las rutas de los repos; sin perfil, las rutas y además su carpeta padre **solo** si hay 2 o más repos y todos la comparten. Sin perfil, el rol sale de `.harness/client.yaml` (`repo.role`). `gh` = `ctx.env.HARNESS_GH_BIN || 'gh'`.

- [ ] **Step 1: Pruebas que fallan**

```js
test('duración, tareas, espera del intent y ausencia', () => {
  const r = buildReport(fixture); // PROJ-1: hijo api de 1 h, padre mergeado 3 h tras el inicio, intent aprobado a los 10 min, esperas de 1 min y 5 h
  const c = r.changes[0];
  assert.deepEqual([c.durationMs, c.tasks, c.intentWaitMs], [10_800_000, [{ part: 'api', ms: 3_600_000 }], 600_000]);
  assert.deepEqual([c.turnWait.totalMs, c.turnWait.absences], [60_000, 1]);
});
test('GitHub incompleto no da verde ni 0', () => {
  const r = buildReport({ ...fixture, repos: [{ name: 'api', prs: [], ci: [], deploys: [], errors: ['boom'] }] });
  for (const id of ['spec-coverage', 'flaky', 'deploys']) assert.equal(r.metrics.find((m) => m.id === id).state, 'sin-datos');
});
test('el texto muestra sin atribuir, escapes registrados y avisos', () => {
  const t = renderText(buildReport({ ...fixture, sessionStats: { bad: 0, lines: 10, noOrigin: 1 } }));
  assert.match(t, /Sin atribuir/); assert.match(t, /0 registrados/); assert.match(t, /sin datos de espera/);
});
test('sin perfil y un repo: no lee la carpeta padre', async () => {
  // <config>/projects/<slug del padre>/x.jsonl con PROJ-9; run([repo, '--key', 'PROJ', '--json'])
  assert.equal(JSON.parse(ctx.stdout).changes.some((c) => c.id === 'PROJ-9'), false);
});
test('escape add y uso incorrecto', async () => {
  assert.equal(await run(['escape', 'add', '--kind', 'pii', '--note', 'n', '--key', 'PROJ'], ctx), 0);
  assert.equal(await run(['escape', 'add', '--kind', 'otro', '--note', 'n', '--key', 'PROJ'], ctx), 2);
});
```

- [ ] **Step 2:** `node --test tests/scripts/metrics.test.mjs` → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** `npm test` → 0 fallas.
- [ ] **Step 5:** Commit `feat(core): harness metrics`.

### Task 5: Documentación y prueba real

**Files:** Modify `docs/GUIA.md` (sección nueva al final: «Métricas (`harness metrics`)»), `docs/superpowers/specs/2026-12-24-harness-metrics-design.md`

- [ ] **Step 1:** Documentar uso, qué significa cada espera, el registro, `cleanupPeriodDays` y los límites.
- [ ] **Step 2:** En el diseño, precisar «PR verde» como la primera corrida `ci` correcta del PR padre.
- [ ] **Step 3:** Correr contra el piloto desde su raíz: `node <harness>/plugins/core/bin/harness.mjs metrics piggy-bank-{docs,back,front,liquibase,infra} --key PBK`. Esperado: exit 0, PBK-126 con tokens y tareas, porcentaje sin atribuir visible. Contrastar una cifra de PBK-126 con `gh pr view`. No copiar salidas al repo.
- [ ] **Step 4:** Commit `docs(core): uso de harness metrics`.
