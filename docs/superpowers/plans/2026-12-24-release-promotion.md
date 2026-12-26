# release-promotion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Un PR por release del producto, aprobado por una persona, que despliega a producción esquema → API → web con los artefactos probados en staging.

**Architecture:** `harness promote <candidate|verify|deploy>` contiene la lógica; dos workflows del repo de infra (`release-candidate.yml`, `release-deploy.yml`) y el `cd-prod.yml` de cada repo la llaman. El lock aprobado vive en `releases/<ambiente>.lock` del repo de infra y cada repo lo verifica por su cuenta antes de pedir credenciales.

**Tech Stack:** Node ≥ 22.23.4, ESM sin dependencias, `node --test`, `gh` CLI, GitHub Actions, OpenTofu.

**Spec:** `docs/superpowers/specs/2026-12-24-release-promotion-design.md`

## Global Constraints

- Sin dependencias externas. Código, mensajes y ayuda en español.
- El repo es público: fixtures con `acme-*`, clave `PROJ`, sin datos del piloto.
- Todo dato que venga de un lock, un artefacto o un input se valida antes de usarlo: `version` `/^[A-Za-z0-9._-]{1,100}$/`, `commit` `/^[a-f0-9]{40}$/`, `digest` `/^(sha256:)?[a-f0-9]{64}$/`, repo y workflow `/^[A-Za-z0-9._-]+$/`. En los workflows, los inputs pasan por `env`, nunca interpolados en `run`.
- `sha256:<hex>` es una imagen (`IMAGE_DIGEST`); `<hex>` sin prefijo es un bundle (`ARTIFACT_SHA256`).
- Ambientes: `prod` y `staging`. Producción es el valor por defecto; staging solo es para ensayos.
- Sin la variable `RELEASE_REPO`, los workflows de despliegue se comportan como hoy.
- Acciones fijadas por SHA, las mismas que ya usan las plantillas. Nunca un rol de AWS en los workflows del coordinador.
- No cambiar la versión ni publicar tags. Commits Conventional Commits con las líneas de atribución de la sesión.
- Verificación: `npm test` y `npm run validate`.

## Review Focus

1. `cd-prod.yml` lanzado a mano con un release viejo o con un lock subido por push directo: rechaza antes de pedir credenciales (tarea 2).
2. Un PR de release mergeado por un bot, o por una persona que no está en `prod-approvers`: rechaza (tarea 2).
3. La última corrida de staging es de un PR o se omitió: no cuenta como despliegue (tarea 3).
4. Se agota el tiempo con el despliegue de un repo aún en curso: no se abre el PR de corrección (tarea 4).
5. Primer release, sin lock anterior: el PR se arma y una falla no intenta volver a una versión inexistente (tareas 3 y 4).

---

### Task 1: Formato del release

**Files:** Create `plugins/core/lib/promote/lock.mjs`; Test `tests/scripts/promote-lock.test.mjs`

**Interfaces — Produces:**
- `parseRelease(text) → {name, repo, staging, prod}[]`: lee `deploy/release.yaml` con `yaml-lite`. Lanza `Error` si está vacío, falta un campo, hay nombres o repos repetidos o un valor no cumple su formato.
- `parseLock(text) → {version: 1, components: {[name]: Entry}}`, `Entry = {version, commit, digest, run: number}`. Lanza `Error` ante cualquier valor inválido.
- `renderLock(lock) → string`: JSON con sangría de 2, claves de componentes en orden de inserción y salto final.
- `parseStagingLock(text) → {version, commit, digest}`: lee `RELEASE_TAG`, `COMMIT` e `IMAGE_DIGEST` o `ARTIFACT_SHA256` (exactamente uno de los dos).
- `toEnvLock(entry) → string`: `RELEASE_TAG=…\nIMAGE_DIGEST=…\n` o `…ARTIFACT_SHA256=…\n`.

- [ ] **Step 1: Escribir las pruebas que fallan**

```js
const HEX = 'a'.repeat(64); const SHA = 'b'.repeat(40);
const entry = (o = {}) => ({ version: 'v1.0.0', commit: SHA, digest: `sha256:${HEX}`, run: 7, ...o });

test('parseRelease conserva el orden y rechaza repetidos', () => {
  const y = 'components:\n  - { name: esquema, repo: acme-db, staging: cd-staging.yml, prod: cd-prod.yml }\n  - { name: api, repo: acme-api, staging: cd-staging.yml, prod: cd-prod.yml }\n';
  assert.deepEqual(parseRelease(y).map((c) => c.name), ['esquema', 'api']);
  assert.throws(() => parseRelease(y.replace('name: api', 'name: esquema')), /repetido/);
  assert.throws(() => parseRelease('components: []\n'), /componentes/);
});
test('parseLock rechaza valores que podrían inyectar texto', () => {
  const ok = { version: 1, components: { api: entry() } };
  assert.deepEqual(parseLock(renderLock(ok)), ok);
  for (const bad of [{ version: 'v1\nX=1' }, { version: '$(id)' }, { digest: 'latest' }, { commit: 'main' }])
    assert.throws(() => parseLock(JSON.stringify({ version: 1, components: { api: entry(bad) } })));
});
test('parseStagingLock y toEnvLock distinguen imagen y bundle', () => {
  assert.equal(parseStagingLock(`RELEASE_TAG=v1\nCOMMIT=${SHA}\nIMAGE_DIGEST=sha256:${HEX}\n`).digest, `sha256:${HEX}`);
  assert.equal(toEnvLock(entry({ digest: HEX })), `RELEASE_TAG=v1.0.0\nARTIFACT_SHA256=${HEX}\n`);
  assert.throws(() => parseStagingLock(`RELEASE_TAG=v1\nCOMMIT=${SHA}\n`), /IMAGE_DIGEST o ARTIFACT_SHA256/);
});
```

- [ ] **Step 2:** `node --test tests/scripts/promote-lock.test.mjs` → FAIL, módulo inexistente.
- [ ] **Step 3:** Implementar las cinco funciones con esas firmas.
- [ ] **Step 4:** Misma orden → PASS.
- [ ] **Step 5:** Commit `feat(core): formato del release del producto`.

### Task 2: `harness promote verify`

**Files:** Create `plugins/core/lib/promote/verify.mjs`, `plugins/core/scripts/promote.mjs`; Modify `plugins/core/bin/harness.mjs` (registrar `promote`); Test `tests/scripts/promote-verify.test.mjs`

**Interfaces:**
- Consumes: tarea 1.
- Produces: `verify({ api, releaseRepo, release, env, repo, approvers: string[] }) → {name, entry}`; lanza `Error` con el motivo. `api(path) → objeto JSON` lanza si GitHub falla.
- CLI: `harness promote verify --release-repo <owner/repo> --release <sha> --env <prod|staging> --repo <nombre> --approvers <archivo> --out <lock>`; escribe `toEnvLock` en `--out`. Exit 0 aprobado, 1 rechazado, 2 uso.
- `promote.mjs` ejecuta `gh` con `ctx.env.HARNESS_GH_BIN || 'gh'`.

Reglas, en este orden y todas obligatorias:
1. `contents/releases/<env>.lock?ref=<release>` y `?ref=main` tienen el mismo `sha` de blob.
2. `commits?sha=main&path=releases/<env>.lock&per_page=1` da el último commit que lo cambió (el merge commit no aparece: GitHub simplifica el historial, por eso no se compara con `release`).
3. `commits/<ese sha>/pulls` tiene un PR con `merged_at`, `base.ref === 'main'` y base en `releaseRepo`; su detalle (`pulls/<n>`) trae `merged_by.type === 'User'` y `merged_by.login` en `approvers` (sin distinguir mayúsculas; el archivo ignora líneas vacías y `#`).
4. `deploy/release.yaml` en `main` tiene un componente con ese `repo`, y el lock tiene su entrada.

- [ ] **Step 1: Escribir las pruebas que fallan.** `fakeApi(overrides)` responde un release válido (merged_by `ana`, tipo `User`). Casos:

```js
test('release vigente mergeado por una persona autorizada', …)      // devuelve { name: 'api', entry }
test('un release viejo se rechaza', …)                              // blobs distintos → /no es el release vigente/
test('un push directo al lock se rechaza', …)                       // pulls: [] → /no viene de un PR mergeado/
test('un PR abierto que contiene el commit no basta', …)            // merged_at: null → /no viene de un PR mergeado/
test('mergeado por un bot se rechaza aunque esté en la lista', …)   // type 'Bot' → /lo mergeó un bot/
test('mergeado por alguien sin autorización se rechaza', …)         // → /no está en prod-approvers/
test('lista de aprobadores vacía rechaza', …)
test('repo que no está en el release se rechaza', …)                // → /no tiene entrada/
test('GitHub no responde: rechaza', …)                              // api lanza → exit 1, sin escribir --out
```

- [ ] **Step 2:** `node --test tests/scripts/promote-verify.test.mjs` → FAIL.
- [ ] **Step 3:** Implementar `verify` y el subcomando.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat(core): harness promote verify`.

### Task 3: `harness promote candidate`

**Files:** Create `plugins/core/lib/promote/candidate.mjs`; Modify `plugins/core/scripts/promote.mjs`; Test `tests/scripts/promote-candidate.test.mjs`

**Interfaces:**
- Consumes: tarea 1.
- Produces: `buildCandidate({ components, previous: lock|null, staging(component) → {run, lock}|{error}, commits(repo, from, to) → {messages: string[], truncated: boolean}, key }) → {lock, body, changed: string[], problems: string[]}`; `pickRun(runs) → run|null`.
- CLI: `harness promote candidate --owner <org> --env <env> --out <lock> --body <md>`; exit 0 listo, 3 sin cambios, 1 con problemas. Usa `HARNESS_ACTIONS_TOKEN` para leer corridas y artefactos, y `GH_TOKEN` para comparar commits.

Reglas:
- `pickRun`: la corrida más reciente cuyo `event` no sea `pull_request` y cuya conclusión no sea `skipped`. Si no terminó o no es `success`, es un problema.
- El artefacto se llama `release-lock` y contiene `release.lock`. Expirado con el mismo `head_sha` que la entrada anterior: conserva la entrada. Expirado con otro commit, o sin entrada anterior: problema.
- Corrida de `release-deploy.yml` más reciente en `main` para ese ambiente con conclusión distinta de `success`: problema «relanza el despliegue o mergea su PR de corrección».
- Tickets: `Refs:` de los mensajes, solo claves `\b[A-Z][A-Z0-9]+-\d+\b`, sin repetir y ordenados. Si la comparación viene truncada, el cuerpo lo dice.
- En `staging` (ensayo) `changed` son todos los componentes.
- El cuerpo tiene la tabla `Componente | Versión | Antes | Tickets | Staging`, el orden de despliegue y, si cambia un componente cuyo nombre o repo es el primero de la lista, el aviso de que el esquema no retrocede.

- [ ] **Step 1: Escribir las pruebas que fallan**

```js
test('pickRun ignora corridas de PR y omitidas', () => {
  const run = (o) => ({ id: 1, event: 'push', status: 'completed', conclusion: 'success', ...o });
  assert.equal(pickRun([run({ id: 3, event: 'pull_request' }), run({ id: 2, conclusion: 'skipped' }), run({ id: 1 })]).id, 1);
});
test('arma lock y tabla con anterior, nuevo y tickets', …)
test('primer release: Antes muestra «—» y no hay problemas', …)
test('staging fallido o en curso es un problema y no hay lock', …)
test('artefacto expirado con el mismo commit conserva la versión', …)
test('artefacto expirado con otro commit es un problema', …)
test('último despliegue fallido bloquea el candidato', …)
test('sin cambios sale con 3', …)
test('ensayo: siempre hay candidato aunque nada cambie', …)
```

- [ ] **Step 2:** → FAIL. **Step 3:** Implementar. **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat(core): harness promote candidate`.

### Task 4: `harness promote deploy`

**Files:** Create `plugins/core/lib/promote/deploy.mjs`; Modify `plugins/core/scripts/promote.mjs`; Test `tests/scripts/promote-deploy.test.mjs`

**Interfaces:**
- Consumes: tarea 1.
- Produces: `deployAll({ components, lock, release, env, request, dispatch(component, inputs), findRun(component, title) → run|null, sleep, now, limitMs }) → {status: 'ok'|'failed'|'timeout', done: string[], failed: string|null}`; `correctionLock(lock, previous, components, failed) → lock`.
- CLI: `harness promote deploy --owner <org> --env <env> --release <sha> --request <id> --previous <archivo> --correction <archivo>`; exit 0 ok, 1 falló (escribe `--correction` si hay lock anterior), 3 tiempo agotado.
- El título de la corrida es `cd-prod <env> <release> <request>`; `cd-prod.yml` lo pone con `run-name` (tarea 6).

Reglas:
- `limitMs` = 3 000 000 (50 min) para todo el release; consulta cada 15 s; los errores de consulta se reintentan hasta el límite.
- Lanza en el `main` de cada repo con `inputs = {release, env, request}`. Un componente del yaml que falta en el lock se omite.
- `correctionLock`: los componentes anteriores al que falló conservan la entrada nueva; el que falló y los siguientes vuelven a la anterior, o se quitan si no había.

- [ ] **Step 1: Escribir las pruebas que fallan**

```js
test('despliega en orden y espera a cada uno', …)              // el segundo dispatch ocurre después del success del primero
test('si falla la API, no lanza la web', …)                    // status failed, failed 'api', done ['esquema']
test('tiempo agotado no es falla: exit 3 y sin corrección', …)
test('un error al consultar se reintenta', …)
test('un dispatch rechazado cuenta como falla', …)
test('correctionLock conserva lo ya desplegado', () => {
  const c = correctionLock(next, prev, components, 'api');
  assert.deepEqual(Object.fromEntries(Object.entries(c.components).map(([k, v]) => [k, v.version])), { esquema: 'v2', api: 'v1', web: 'v1' });
});
test('correctionLock en el primer release quita lo que no llegó', …)
```

- [ ] **Step 2:** → FAIL. **Step 3:** Implementar. **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat(core): harness promote deploy`.

### Task 5: Coordinador en el repo de infra

**Files:**
- Create `plugins/core/templates/tofu/.github/workflows/release-candidate.yml`, `…/release-deploy.yml`, `plugins/core/templates/tofu/deploy/release.yaml`
- Modify `plugins/core/scripts/sync.mjs` (`MANAGED` y ayuda), `plugins/core/lib/policy.mjs` (`protectedFileReason`), `plugins/core/lib/infra-merge.mjs`, `plugins/core/lib/bash-guard.mjs`
- Test `tests/scripts/release-workflows.test.mjs`, `tests/scripts/sync.test.mjs`, `tests/hooks/file-guard.test.mjs`, `tests/hooks/bash-guard.test.mjs`, `tests/scripts/merge-gate.test.mjs`

**Interfaces — Consumes:** los tres subcomandos.

- `release-candidate.yml`: `workflow_dispatch` con `env` (`prod` por defecto, `staging`). Rama `release/<env>`, reescrita en cada corrida; un solo PR hacia `main` con título `chore(release): <env> <AAAA-MM-DD>`. Token de la App de release limitado al repo de infra y los componentes; token de la App de despliegue (`DEPLOY_APP_CLIENT_ID`, `DEPLOY_APP_PRIVATE_KEY`) con `permission-actions: read`.
- `release-deploy.yml`: `push` a `main` con `paths: ['releases/*.lock']`; falla si el push cambia los dos locks. `concurrency: release-deploy` sin cancelar; `timeout-minutes: 58`. Token de despliegue con `permission-actions: write`. Si sale 1 y hay corrección, abre `release/correccion-<env>`; si sale 0, cierra el PR de corrección abierto.
- `deploy/release.yaml` de plantilla: solo comentarios y un ejemplo; sin componentes, los workflows terminan con un aviso.
- `releases/*.lock` pasa a `protectedFileReason`. Un PR de infra que toque `releases/**` o `deploy/release.yaml` es `human` en el merge gate. El guard niega al agente `harness promote deploy`.

- [ ] **Step 1: Escribir las pruebas que fallan.** Sobre los workflows, con el patrón de `infra-workflows.test.mjs`:

```js
test('el coordinador nunca pide credenciales de AWS', …)       // sin id-token ni configure-aws-credentials en ninguno
test('ningún input se interpola en un run', …)
test('el token de la App de despliegue solo pide actions', …)
test('release-deploy solo corre en main y no se cancela', …)
test('sync actualiza los dos workflows y no los crea donde no existen', …)
test('el agente no puede editar releases/prod.lock ni correr promote deploy', …)
test('un PR de infra que toca releases/ o deploy/release.yaml es human', …)
```

- [ ] **Step 2:** → FAIL. **Step 3:** Implementar.
- [ ] **Step 4:** `npm test` → PASS (incluye `workflows-lint` si hay `actionlint`; la CI lo corre siempre).
- [ ] **Step 5:** Commit `feat(core): workflows del coordinador de releases`.

### Task 6: Despliegue de cada repo

**Files:**
- Modify `cd-staging.yml` y `cd-prod.yml` en `plugins/core/templates/deploy-container/.github/workflows/` y `…/deploy-static/.github/workflows/`; `plugins/core/templates/deploy-static/deploy/targets/aws-s3-cloudfront/run.sh`; `plugins/core/templates/tofu/infra/tofu/modules/github-oidc/{main,variables}.tf` y `providers/aws/{main,variables}.tf`
- Test `tests/scripts/deploy-workflows.test.mjs`

Cambios:
- `cd-staging.yml`: tras el smoke publica el artefacto `release-lock` con `release.lock` (`RELEASE_TAG`, `COMMIT`, digest) y retención de 90 días. El job `promote` agrega `vars.RELEASE_REPO == ''`.
- `cd-prod.yml`: agrega `workflow_dispatch` (`release`, `env`, `request`) y `run-name`. Primer paso: con `RELEASE_REPO` y evento `push`, error; sin `RELEASE_REPO` y `workflow_dispatch`, error. En modo coordinado instala el CLI fijado por tag y corre `harness promote verify` **antes** de `configure-aws-credentials`, con un token de la App de release limitado a `RELEASE_REPO` y solo lectura. El resto usa el lock verificado y el ambiente del input.
- Contenedor coordinado en `prod`: si `/<proyecto>/prod/deploy/<repo>` ya tiene ese digest, omite el despliegue y corre el smoke. En `staging` siempre despliega.
- Estático: `run.sh` publica `release.lock` en el bucket, sin caché. En modo coordinado, el job lee el `release.lock` publicado antes de desplegar y, si algo falla, borra `deploy/out/site.tar.gz` y vuelve a publicar ese.
- El job `revert` solo corre en el modo por repo (`github.event_name == 'push'`).
- `github-oidc`: variable `rehearsal` (bool, `false`). Con `true`, la confianza del rol de staging suma `ref:refs/heads/main` con `cd-prod.yml@refs/heads/main`. El rol de prod no cambia.

- [ ] **Step 1: Escribir las pruebas que fallan**

```js
for (const layer of ['deploy-container', 'deploy-static']) {
  test(`${layer}: verify va antes de pedir credenciales`, …)      // índice del paso verify < índice de configure-aws-credentials
  test(`${layer}: los dos modos se excluyen`, …)                  // ejecuta el primer paso con bash para las 4 combinaciones
  test(`${layer}: staging publica release-lock después del smoke`, …)
  test(`${layer}: con RELEASE_REPO no se abre el PR por repo`, …)
}
test('run.sh publica release.lock sin caché', …)                  // con un aws falso en el PATH
test('rehearsal apagado: staging solo confía en cd-staging.yml', …)
```

- [ ] **Step 2:** → FAIL. **Step 3:** Implementar. **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Commit `feat(core): cd-prod acepta releases coordinados`.

### Task 7: Configuración de la web al abrirla

**Files:** Create `plugins/core/templates/expo/src/config/runtime-config.ts`; Modify `plugins/core/templates/expo/Taskfile.yml` (`release:build`), `plugins/core/templates/expo/e2e/web.Dockerfile`, `plugins/pack-rn/skills/rn-conventions/SKILL.md`; Test `tests/scripts/runtime-config.test.mjs`

**Interfaces — Produces:** `apiUrl(scope = globalThis, fallback = process.env.EXPO_PUBLIC_API_URL): string`: usa `scope.__APP_CONFIG__?.apiUrl`; si está vacío, `fallback`; si también falta, lanza `Error('Falta la URL de la API')`.

- `release:build` falla si `dist/index.html` no carga `/config.js` antes del bundle, con un mensaje que explica cómo agregarlo.
- La imagen web del E2E sirve su propio `config.js`, para probar el mismo camino que producción.

- [ ] **Step 1: Escribir las pruebas que fallan** (Node ejecuta el `.ts` sin compilar):

```js
test('en web usa config.js y en móvil la variable', () => {
  assert.equal(apiUrl({ __APP_CONFIG__: { apiUrl: 'https://a' } }, 'https://b'), 'https://a');
  assert.equal(apiUrl({}, 'https://b'), 'https://b');
  assert.throws(() => apiUrl({}, ''), /Falta la URL/);
});
test('release:build exige config.js en index.html', …)
```

- [ ] **Step 2:** → FAIL. **Step 3:** Implementar. **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Commit `feat(core): la web lee la URL de la API al abrirse`.

### Task 8: Documentación y catálogo

**Files:** Modify `docs/GUIA.md` (§ de release y de operación), `docs/acuerdo-arquitectura-harness.md` (§31 y §32 S7), `README.md` (tabla del CLI), `plugins/core/skills/ci-pipelines/references/workflows.md`, `plugins/core/skills/container-deploy/SKILL.md`

- [ ] **Step 1:** GUIA: puesta en marcha (crear la App de despliegue con Actions read and write, variables y secreto con sus comandos, `release.yaml`, `RELEASE_REPO` en cada repo), preparar y aprobar un release, qué hacer si falla, volver atrás y ensayar en staging.
- [ ] **Step 2:** Acuerdo: decisión del 2026-12-24 (unidad de aprobación = producto; coordina infra; riesgos aceptados del diseño).
- [ ] **Step 3:** `npm test && npm run validate` → PASS, y `git grep` de nombres del piloto en los archivos nuevos → sin resultados.
- [ ] **Step 4:** Commit `docs(core): operar release-promotion`.

---

Los criterios de aceptación 1, 2 y 4 del diseño se comprueban en el ensayo, al adoptarlo en un proyecto; aquí se cubren con pruebas de la lógica y de las plantillas.
