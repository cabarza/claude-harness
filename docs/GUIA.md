# Guía de uso de claude-harness

> Esta guía describe cómo se usa el harness acordado en [`acuerdo-arquitectura-harness.md`](acuerdo-arquitectura-harness.md).
> Los comandos, skills y scripts que nombra son **los del diseño acordado**: se irán implementando según las fases de §23.
> No es un comando ni una skill: no consume tokens.

---

## 1. Ideas clave en 1 minuto
- **Todo empieza en un ticket** de Jira o Trello. El ticket da nombre al cambio, a la rama, a los commits y al PR.
- **Entregas verticales.** Cada ticket es una rebanada que cruza las capas que necesita y llega al usuario en un ambiente desplegado. Primero va el esqueleto andante; los cimientos entran con la primera historia que los usa (§30 del acuerdo).
- **SDD ligero:** propuesta de 1 página o menos, escenarios `SC-*` y contrato OpenAPI. Después vienen los tests en rojo, la implementación y la verificación.
- **El riesgo lo calcula un script** (`harness triage`):
  - **Bajo:** solo TDD.
  - **Medio:** propuesta, revisores condicionales y mutation testing.
  - **Alto:** threat model, suite completa y mutation testing.
- **Primero lo determinista, después la IA.** Linters, Semgrep, Spectral y tests corren sin gastar tokens; los revisores IA solo actúan si hay hallazgos.
- **QA 100 % automatizado.** Nadie prueba a mano: si alguien tiene una duda, se convierte en un escenario nuevo.
- **Toda integración entre ramas es por PR aprobado a mano**, incluido hijo → padre.
- **Las personas deciden; el agente propone.** El agente nunca:
  - hace merge a `develop`/`main`;
  - despliega a staging o prod;
  - toca secretos;
  - ejecuta `tofu apply`.

## 2. Roles
| Quién | Hace |
|---|---|
| **Persona (FDE / tech lead)** | Prioriza los tickets, aprueba el intent (propuesta) de todo change, con `intent-approved`; los PRs a `develop` los mergea el merge bot sin importar el tier y a `main` los mergeas tú; mergea el release y el PR de promoción a prod, ejecuta `tofu apply` y relanza jobs con falla de infra |
| **Agente orquestador** (sesión principal) | Propone, planifica, lanza los subagentes, hace push de ramas feature, abre los PRs (hijo → padre y padre → develop) y corrige la CI. Nunca mergea |
| **Subagentes** | `Explore`, `contract-author`, `test-writer`, `implementer` y los revisores (ver §8) |
| **CI (GitHub Actions)** | Verifica todo, despliega a dev y staging, abre el PR de promoción a prod y despliega a prod después del merge humano |

## 3. Prerrequisitos (una vez por máquina)
1. Instalar Claude Code y agregar el marketplace del harness en el **scope de usuario**:
   ```bash
   claude plugin marketplace add <org-fde>/claude-harness
   claude plugin install core@claude-harness
   ```
2. Herramientas locales:
   - `git`, `gh`;
   - `task` (go-task);
   - **Podman** (rootless) o Docker Engine CE;
   - `pnpm` vía Corepack;
   - Node LTS (todo el piloto es TypeScript); JDK 21 + Maven/Gradle solo si se usa Spring (fase 2);
   - `opentofu`, `aws` CLI;
   - lefthook.
3. Para Testcontainers sobre Podman:
   ```bash
   export DOCKER_HOST=unix://$XDG_RUNTIME_DIR/podman/podman.sock
   export TESTCONTAINERS_RYUK_DISABLED=true
   ```

## 4. Catálogo de skills: qué hace cada una y cuándo se activa
Las skills se cargan solas cuando la tarea coincide con su descripción. No hace falta invocarlas a mano.

| Skill | Se activa cuando… | Aporta |
|---|---|---|
| `engagement-bootstrap` | empiezas con un cliente o proyecto (`/engagement-init`) | discovery, perfil del cliente, scaffold `--greenfield` |
| `repo-standards` | creas o tocas README, CHANGELOG, commits, ramas, versiones o el front con pnpm | README estándar, Conventional Commits, flujo git, release-please, pnpm |
| `change-proposal` | `/propose <TICKET>` | propuesta de 1 página o menos, bloque de datos, tier, escenarios `SC-*`, plan de hijos |
| `api-first` | se crea o cambia un endpoint o evento | OpenAPI 3.1, `x-data-classification`, Spectral/oasdiff, codegen |
| `secure-by-design` · `privacy-by-design` · `threat-model` | hay auth, PII o tier alto | ASVS/API Top 10, minimización y retención, STRIDE/LINDDUN |
| `test-strategy` | se planifican o escriben pruebas | qué tipo de test, gates por tier, mutation, flaky, datos de prueba, contract-lite |
| `e2e-from-spec` | hay escenarios `SC-*` que necesitan E2E | Playwright (web) y Maestro (móvil) desde Given/When/Then; self-healing de selectores |
| `liquibase-migrations` | cambia `db/changelog/**` | expand/contract, rollback, contexts, seeds E2E aparte, migraciones remotas |
| `postgres-data-protection` | una tabla guarda datos personales o financieros, o cambian roles y permisos | mínimo privilegio, RLS, cifrado de campo, purgado por retención |
| `react-conventions` · `responsive-ui` | front React y RN | estructura, cliente generado, seguridad web, responsive web y RN (safe areas, fuente dinámica) + WCAG |
| `nestjs-conventions` · `nestjs-security` | back NestJS | módulos, DTOs validados, guards, ValidationPipe, helmet, throttler, codegen |
| `rn-conventions` · `mobile-security-privacy` | app React Native | Expo/RN, cliente generado, secure storage, permisos mínimos, MASVS |
| `container-deploy` | Dockerfile, compose, infraestructura o deploy | contenedores rootless, OpenTofu, target EC2-SSM, portabilidad |
| `ci-pipelines` · `ci-failure-triage` · `supply-chain` | workflows, fallas de CI, dependencias | GHA + Taskfile, secretos OIDC, SBOM y firma, diagnóstico de fallas |
| `handoff-docs` | `/handoff` | ADRs, runbooks, ownership, revocación |

*Fase 2: Spring Boot, iOS, Trello/GitHub Issues. `release-promotion` ya está: §20.*

## 5. Comandos
| Comando | Uso |
|---|---|
| `/engagement-init [--greenfield] --tracker jira:<KEY>\|trello:<board>` | Prepara un cliente o proyecto nuevo |
| `/propose <TICKET>` | Lee el ticket y crea el triage, la propuesta, los escenarios `SC-*`, la rama padre y el plan de hijos |
| `/apply [--parallel]` | Ejecuta las oleadas: contrato → tests en rojo → implementación |
| `/verify [--e2e]` | Verificación local completa; `--e2e` corre `harness e2e run` |
| `/review` | Corre lo determinista, después los revisores condicionales y `/code-review`, y abre el PR a `develop` |
| `/ci-fix` | Lee el paso que falló, lo diagnostica, lo corrige y hace push (máximo 2 intentos) |
| `/triage` | Recalcula el tier del diff actual |
| `/archive` | Archiva el cambio de OpenSpec después del merge |
| `/handoff` · `/engagement-close` | Traspaso al cliente · limpieza local |

---

## 6. Flujo A: proyecto desde cero (greenfield)

| # | Persona | Agente |
|---|---|---|
| 1 | Crea el repo en GitHub (plan Free), el tablero de Jira/Trello y el token fine-grained del agente (§17 y §28 del acuerdo) | — |
| 2 | — | `/engagement-init --greenfield --tracker jira:<KEY>` |
| 3 | — | Genera el scaffold y abre el **PR de footprint** (ver lista abajo) |
| 4 | Revisa y mergea el PR de footprint | — |
| 5 | Configura **a mano** el repo: merge solo por PR (disciplina), squash/merge commit, borrado automático de ramas, `.github/prod-approvers`. Sin rulesets (plan Free, §28) | Te entrega el checklist exacto; `guard-direct-push.yml` alerta de pushes directos |
| 6 | Ejecuta `task infra:bootstrap` (`tofu apply`: VPC, EC2, ECR, SSM, roles OIDC por ambiente) | Prepara el plan (`infra-plan.yml` lo deja en el resumen del job) |
| 7 | Verifica la fase 0: pruebas de abuso de hooks e IAM en verde | Las ejecuta y reporta |
| 8 | Sigue con el **Flujo B** para el primer feature | — |

**Qué incluye el scaffold del paso 3:**
- `README.md` y `CHANGELOG.md` estándar;
- `Taskfile.yml`;
- `Dockerfile`, `compose.yaml` y `compose.e2e.yaml`;
- los workflows de GHA (§18 del acuerdo);
- lefthook y commitlint;
- `release-please-config.json`;
- `CODEOWNERS`;
- `openspec/`;
- `infra/tofu/` y `deploy/`;
- la rama `develop`.

## 7. Flujo B: nuevo feature

```
develop ──► feature/PROJ-123-login-otp            (padre, efímera)
              ├──► feature/PROJ-123-login-otp--back   (hijo: back + BD)
              ├──► feature/PROJ-123-login-otp--web    (hijo: front)
              └──► feature/PROJ-123-login-otp--mobile (hijo, si aplica)
```

| # | Persona | Agente | Qué pasa por debajo |
|---|---|---|---|
| 1 | Prioriza `PROJ-123` en el tablero | — | — |
| 2 | — | `/propose PROJ-123` | `harness tracker get` (PII redactada) → si el ticket es de una sola capa, pregunta si seguir así o juntarlo con sus tickets relacionados → triage → propuesta de 1 página o menos con bloque de datos → escenarios `SC-PROJ-123-n` → rama padre desde `develop` → ticket a *In Progress* |
| 3 | **Aprueba el intent**: validas la propuesta y pones el label `intent-approved` en su PR (cualquier tier), o se lo pides al agente: lo pone solo tras tu confirmación y el hook pide otra. Revisa escenarios, tier, liberación e infraestructura y configuración; en tier alto, también el threat model | La CI valida la propuesta y commitea `approval.json` con el hash del intent (acuerdo §32 S1) | `/apply` exige `harness intent verify` |
| 4 | — | `/apply --parallel` | **Oleada 1:** `contract-author` (OpenAPI + codegen). **Oleada 2:** hasta 3 `test-writer` hacen commit de los tests en rojo, que quedan bloqueados. **Oleada 3:** hasta 3 `implementer` trabajan en worktrees hasta dejarlos en verde. Un hook verifica cada subagente al terminar (`SubagentStop`) |
| 5 | Solo si el bot comenta `requiere una persona` (fuera del plan, intent sin aprobar, PR no automatizable; el tier no bloquea): revisas y mergeas tú | Abre un PR por hijo hacia la rama padre. El **merge bot** (`merge-bot.yml`) los mergea cuando `harness merge-gate` da `merge` | La CI de GitHub corre solo en el PR hacia `develop` o `main`; los hijos se verifican en local |
| 6 | — | `/verify --e2e` | unit, integración, E2E en compose efímero, DB-proof, spec-coverage, mutation según tier |
| 7 | — | `/review` | gitleaks, Semgrep, Spectral, oasdiff, squawk → revisores IA solo si hay hallazgos → PR padre → `develop` con título Conventional Commit; el ticket pasa a *In Review* |
| 8 | — | Si la CI falla: `/ci-fix` | Máximo 2 intentos; después te avisa. Un job con falla de infra **lo relanzas tú** |
| 9 | **Revisa y mergea** (squash) | — | Deploy automático a **dev** |
| 10 | — | `/archive` | La spec delta se archiva en `openspec/specs`. Al mergear el PR de archivo, `tracker-sync.yml` pasa el ticket al estado de la variable `TRACKER_DONE_STATE` |

**Atajos por tier:**
- **Tier bajo** (docs, refactor o fix sin contrato ni esquema): un solo agente con TDD, sin propuesta formal ni subagentes. Los pasos 3–4 se reducen a "test en rojo → código → verde".
- **Tier alto:** sin paralelismo, con el threat model primero. En el PR corre la suite E2E completa. El gate de mutation ≥ 60 % rige en tier medio y alto.

**Reglas de paralelismo:**
- Nunca dos subagentes tocan a la vez el contrato, el changelog de Liquibase, los lockfiles ni los workflows.
- Las dependencias nuevas las agrega el orquestador antes del fan-out.

## 8. Mapa de subagentes
| Subagente | Cuándo | Ve | No puede |
|---|---|---|---|
| `Explore` (Haiku) | discovery | el repo (solo lectura) | escribir |
| `contract-author` (Sonnet) | oleada 1 | propuesta y OpenAPI | tocar código de app |
| `test-writer` (Sonnet) | oleada 2 | **solo** la spec, los SC y el contrato | ver la implementación |
| `implementer` (Sonnet) | oleada 3 | propuesta, contrato, sus rutas y sus SC | editar tests bloqueados, lockfiles ni workflows |
| `security-privacy-reviewer` · `db-migration-reviewer` · `pipeline-security-reviewer` | si hay hallazgos o cambia la capa | el diff y los hallazgos | modificar código |
| `flaky-investigator` (Sonnet) | `/ci-fix` sospecha de una prueba inestable | la prueba, el código y el error de la CI; corre `harness flaky check` | modificar archivos ni poner cuarentenas |

## 9. Flujo C: release y despliegue

| # | Persona | Automático |
|---|---|---|
| 1 | Mergea el **PR de promoción `develop → main`** (lo abre `promote-main.yml`) | — |
| 2 | — | release-please abre el **PR de release** (versión semver + `CHANGELOG.md`) |
| 3 | Mergea el PR de release | Se crea el tag `vX.Y.Z` |
| 4 | — | `cd-staging.yml` de cada repo: **build único** → escaneo y SBOM → `task release:verify` **sobre ese digest** (DB-proof en el repo de esquema, E2E en la API, Playwright en la web) → tag de release en el registry (la evidencia) → deploy a **staging** → smoke → abre el **PR de promoción a prod** (`deploy/envs/prod.lock`) |
| 5 | Revisa staging y **mergea el PR de promoción** (debes estar en `.github/prod-approvers`). Primero el repo de esquema, después la API y al final la web | `cd-prod.yml` comprueba el tag de release del digest y despliega **el mismo digest** a prod → smoke |
| 6 | — | Si el healthcheck falla: el host vuelve al digest anterior y la CI abre un PR que revierte el lock |
| 7 | Mergea el PR `main → develop` | `sync-develop.yml` lo abre tras cada cambio en `main` |

Si el producto tiene varios repos, un solo PR puede aprobar y desplegar todos en orden: ver §20.

Antes del primer despliegue (una vez por proyecto, lo hace una persona): aplicar el OpenTofu del repo de infraestructura (`harness scaffold tofu`), personalizar el `sub` OIDC de cada repo (acuerdo §31 D5), copiar los outputs (`AWS_ROLE`, `REGISTRY`) a `deploy/` de cada repo por PR, cargar los secretos en SSM (`harness secrets`, acuerdo §32) y crear `.github/prod-approvers`.

**Fix urgente:**
- Si `develop` es liberable, el fix es un Flujo B prioritario seguido del Flujo C.
- Si no lo es, se crea `fix/<KEY>-<n>-<slug>` desde `main` → PR a `main` (suite completa + DB-proof) → release patch → sync a `develop`.

## 10. Flujo D: cliente con repos existentes (brownfield, FDE)
1. `/engagement-init --tracker jira:<KEY>`. Sin `--greenfield`: hace discovery y **adopta las convenciones del cliente**.
2. Revisa el perfil generado (`engagements/<cliente>/profile.yaml`, en tu repo privado) y el PR de footprint mínimo.
3. Sigue el Flujo B. Si el cliente no usa git flow, el perfil lo indica y los nombres de rama se adaptan. Los guardrails de seguridad no se adaptan.
4. Al cerrar: `/handoff`. Genera la documentación, la bitácora y el checklist de revocación del token y del acceso.

## 11. Cuando algo falla
| Situación | Qué hacer |
|---|---|
| La CI falla en el PR | `/ci-fix`. Si es infra, relanza el job tú |
| Prueba inestable (flaky) | `/ci-fix` la mide y propone el arreglo. Si no se puede todavía, el agente propone una cuarentena de 14 días y tú la apruebas en el PR (ver §22) |
| `test-integrity` falla con `contrato-sin-change` | El PR cambia `contracts/` desde una rama sin ticket. Pasa el cambio a una rama `feature/<TICKET>-<slug>` (`/propose`). En local, el guard pide confirmación al editarlo |
| `test-integrity` falla por una cuarentena vencida | Bloquea todos los PR del repo: arréglala y reactívala, o renuévala (ver §22) |
| E2E rota por un selector | El agente solo puede arreglar el localizador (commit `test(e2e): heal selector`); si cambia una aserción, es un cambio de spec |
| Un hook bloquea algo legítimo | No lo desactives: regístralo como falso positivo. Si un hook pasa del 20 % de falsos positivos, se ajusta |
| Mutation bajo el umbral | Faltan aserciones: el `test-writer` las refuerza desde la lista de `harness mutation report`; el mínimo es del harness y no se baja (ver §21) |

## 12. Checklist rápido de reglas
- [ ] Commits en Conventional Commits con `Refs: <TICKET>`.
- [ ] Ramas `feature/<TICKET>-<slug>` y, para los hijos, `--<parte>`.
- [ ] Front solo con **pnpm**: sin `package-lock.json` ni `yarn.lock`.
- [ ] Nunca editar `CHANGELOG.md` ni versiones a mano: lo hace release-please.
- [ ] Liquibase 5.x Community; seeds solo en `changelog-e2e.xml`; siempre `--contexts`.
- [ ] Toda integración entre ramas por PR mergeado a mano. Nunca push directo a `main`/`develop`.
- [ ] Sin datos reales en el entorno del agente; las fixtures son sintéticas.
- [ ] README con las secciones estándar (`harness readme-check`).
- [ ] Cada criterio de aceptación tiene su `SC-*` y su test en verde.

## 13. Ejemplo: proyecto multirepo con hub de specs
Decisiones de referencia: §29 del acuerdo. Los nombres de los repos y la clave del tracker **los defines tú en el perfil**: los de abajo (`acme-*`, `ACME`) son solo un ejemplo.

**Una vez:**
1. Instala el marketplace y los plugins:
   ```bash
   claude plugin marketplace add <ruta>/claude-harness
   claude plugin install core@claude-harness
   claude plugin install pack-nest@claude-harness
   claude plugin install pack-rn@claude-harness
   claude plugin install pack-react@claude-harness
   claude plugin install pack-pg@claude-harness
   ```
2. Crea el perfil `~/engagements/<cliente>/profile.yaml` con tu clave y tus repos:
   ```yaml
   client: acme
   root: ~/work/acme
   git:
     remotes: [github.com/<owner>/*]
   project:
     name: Acme
     key: ACME                     # la clave real de tu proyecto en Jira
     repos:
       - { name: acme-specs, role: specs,  stack: docs }
       - { name: acme-api,   role: api,    stack: nest }
       - { name: acme-db,    role: schema, stack: liquibase }
       - { name: acme-app,   role: app,    stack: expo }
   tracker:
     type: jira
     url: https://<sitio>.atlassian.net
   ```
   Crea también un alias, por ejemplo `alias claude-acme='HARNESS_PROFILE=~/engagements/acme/profile.yaml claude'`.
3. Valida el perfil con `harness project check` y revisa cómo quedó con `harness project`.
4. Crea `~/.claude/harness/secrets/jira.json` con `{"email": "...", "token": "<API token de Atlassian>"}`. Lo creas tú; el agente no puede leerlo.
5. Comprueba la conexión con Jira: `harness tracker get <KEY>-1`.
6. Crea la GitHub App de release (§29 P8). release-please (y, cuando exista, el PR de promoción) usa su token de corta duración, para que el tag `v*` dispare el despliegue a staging. La creas tú: el agente no maneja secretos.
   1. Ve a **Settings → Developer settings → GitHub Apps → New GitHub App**, en tu cuenta o en la de la organización dueña de los repos. No uses *OAuth Apps*: esas no tienen llave privada.
   2. **Nombre:** debe ser único en todo GitHub y no puede coincidir con un usuario u organización existente ("name is reserved for the account @…"). Usa un prefijo propio, por ejemplo `<owner>-release-bot` (hasta 34 caracteres). El nombre solo se ve en los commits como `<slug>[bot]`; los workflows usan el Client ID.
   3. **Homepage URL:** la URL del repo hub o la de tu cuenta.
   4. **Webhook:** desmarca *Active*.
   5. **Repository permissions:** *Contents* → Read and write y *Pull requests* → Read and write. Nada más.
   6. **Where can this GitHub App be installed:** *Only on this account*. Pulsa **Create GitHub App**.
   7. En la página de la app, anota el **Client ID** (sección *About*, empieza con `Iv`). Es lo que usa el workflow; el App ID ya no hace falta.
   8. Genera la llave privada: en la barra lateral izquierda, **Credentials → Key pairs → New key**. Se descarga un `.pem`. GitHub solo guarda la parte pública: si lo pierdes, generas otra llave y borras la anterior.
   9. Instala la app: **Install App** en la barra lateral → tu cuenta → *Only select repositories* → los repos de `project.repos`.
   10. Guarda la llave como secreto y el Client ID como variable en cada repo, desde tu terminal (no dentro de la sesión del agente, para que la llave no quede en la conversación):
       ```bash
       gh variable set RELEASE_APP_CLIENT_ID --repo <owner>/<repo> --body "<Client ID>"
       gh secret set RELEASE_APP_PRIVATE_KEY --repo <owner>/<repo> < ~/Descargas/<archivo>.pem
       ```
       En una organización, una sola vez con `--org <org> --repos <repo1>,<repo2>` en lugar de `--repo`. El workflow `release-please.yml` de la plantilla ya los usa.
   11. Borra el `.pem` de Descargas o muévelo a tu gestor de contraseñas. Nunca lo dejes dentro de un repo.

**Scaffold de cada repo.** Desde la sesión con el perfil activo, en una rama `feature/<KEY>-<n>-harness-bootstrap`, ejecuta dentro de cada repo:

```bash
harness scaffold --dest . --var DESCRIPTION="..."
```

El tipo de plantilla, el nombre del repo, la clave y el hub se toman del perfil (`stack`, `name`, `project.key` y el repo con rol `specs`). Cualquier `--var` los sobrescribe. El scaffold no pisa archivos existentes: solo fusiona `package.json`. Revisa el diff y abre el PR hacia `develop`.

**Cada feature:**
1. `/propose <KEY>-<n>`: crea la propuesta en el repo `specs` y las ramas padre en los repos afectados.
2. Apruebas la propuesta.
3. `/apply <KEY>-<n>`: corre las oleadas en orden `schema` → `api` → `app`. Cada hijo abre su PR al padre y tú los mergeas.
4. `/review`: abre el PR padre → `develop` y mueve el ticket a In Review.
5. Lo mergeas.
6. `/archive <KEY>-<n>`: archiva la propuesta.

## 14. Operar el merge bot y propagar cambios del harness
Todo lo de esta sección salió de errores reales del piloto: cada requisito se descubría por prueba y error y cada corrección costaba una ronda de PRs en todos los repos.

### Poner en marcha el bot en un repo (una vez)
1. El workflow `merge-bot.yml` debe estar en la **rama por defecto** del repo: GitHub solo dispara `workflow_run` y `workflow_dispatch` desde ahí. Si el flujo integra en `develop` y la rama por defecto es `main`, el bot no reacciona hasta el primer release (o cambia la rama por defecto).
2. La GitHub App de merge, instalada en este repo y en el hub, con estos permisos y con la instalación habiendo aceptado los cambios (Settings → Applications → Configure → Review request):

   | Permiso | Nivel |
   |---|---|
   | Contents | Read and write |
   | Pull requests | Read and write |
   | Checks | Read-only |
   | Commit statuses | Read-only |
   | Actions | Read-only |
3. Variables y secret (los pone una persona; el agente no puede):
   ```bash
   gh variable set MERGE_APP_CLIENT_ID -R <owner>/<repo> --body <Client ID>
   gh variable set HUB_REPO -R <owner>/<repo> --body <owner>/<repo-de-specs>
   gh secret set MERGE_APP_PRIVATE_KEY -R <owner>/<repo> < clave.pem
   gh variable set MERGE_BOT_ENABLED -R <owner>/<repo> --body true
   ```
4. Verifica con `harness doctor merge-bot --repo <owner>/<repo>`: dice qué falta y el comando que lo arregla. Los permisos de la App no se pueden consultar desde el CLI; si la última corrida falló por eso, el diagnóstico lo reconoce.
5. Prueba con un PR real: `gh workflow run merge-bot.yml -R <owner>/<repo> --ref <rama por defecto> -f pr=<n>`. Con el bot apagado la corrida manual falla con el motivo; con el bot encendido el veredicto queda en el comentario del PR y en el resumen de la corrida.

El bot evalúa cuando termina `ci`, `image`, `web` o `infra-plan`. Si un repo tiene otro workflow de PR que termine después, el PR queda en «esperando checks»: lánzalo con el comando del paso 5. Una falla antigua no bloquea si el mismo check pasó después en otra corrida del mismo commit.

**Escenarios de un repo de infra.** El bot lee los resultados del artefacto `junit` de `ci`. La plantilla `tofu` ya lo publica; en un repo anterior, agrega:
- `.harness/client.yaml` con `repo.name` y `repo.role: infra`. Sin el nombre, el bot exige los escenarios de todos los repos del plan y lo dice en su comentario.
- En `Taskfile.yml`, `harness tofu-test --tofu "{{.TOFU}}"` en lugar de un `tofu test` por módulo. Nombra cada `run` con su escenario (`SC-<KEY>-<n>-<m>-…`).
- Si hay pruebas de Node: `node --test --test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination=reports/junit-node.xml "scripts/**/*.test.mjs"` (crea antes `reports/`).
- En `ci.yml`, el checkout del CLI y la subida del artefacto `junit`, como en la plantilla.

Un PR hijo que solo cambia el contrato (`contracts/**`, YAML o JSON) todavía no tiene código que probar: sus escenarios quedan diferidos al PR padre, que los exige con test en verde. Si el PR también toca código, rige la regla normal.

### Cambiar el harness y propagarlo (orden fijo)
1. Cambia la plantilla o el CLI **y agrupa** lo que tengas pendiente: un release por tanda, no uno por hallazgo.
2. `npm test` (incluye `actionlint` sobre todas las plantillas renderizadas y los casos reales del gate). La CI del harness lo repite.
3. Mergea a `develop` el cambio con la versión nueva; **después**, el PR `develop → main` (la CI lo rechaza si esa versión ya tiene tag); y publica el tag `v<versión>` sobre `main`. Lo hace una persona. Un tag publicado no se mueve: si quedó mal, sube la versión.
4. `harness sync <repos…> --apply`: abre un PR por repo con los workflows y el pin nuevos. Si el tag no existe o contiene otra versión, aborta, para no dejar PRs en rojo.
5. Mergea esos PRs. `harness sync <repos…> --check` en cualquier momento dice qué repo quedó atrás.

### Antes de dar por bueno un workflow o una regla del gate
- Un workflow se valida con `actionlint`, no solo como YAML: el YAML válido no implica expresiones válidas.
- Una regla del gate se prueba con `harness merge-gate` en local contra un PR real (o su molde en `tests/fixtures`), no solo contra el hub de prueba.
- Un worktree nace sin `node_modules`: los hooks locales no corren y la verificación real es la CI. `harness sync` lo avisa; en el resto de casos agrega los archivos por nombre y no uses `git add -A` ni `git worktree remove --force` (el guard pide confirmación).

## 15. Variables de entorno (`harness env`)
Las variables no secretas de cada ambiente se declaran una vez en `deploy/vars.yaml`, en el repo de infra, y las carga el agente. No se escriben scripts sueltos ni se usa `gh variable set`. Los secretos siguen en `harness secrets`.

```yaml
tofu_dir: infra/tofu/providers/aws
backend: { bucket: mi-bucket-de-estado, region: us-east-1 }
vars:
  - name: DEPLOY_INSTANCE_ID
    repos: [mi-api, mi-esquema]
    env: staging
    output: app_instances.staging.instance_id
    description: Instancia donde se despliega
  - name: APP_BASE_URL
    repos: [mi-api]
    env: staging
    file: deploy/envs/staging.env
    output: web_sites.staging.site_url
  - name: AWS_REGION
    repos: [mi-api]
    env: all
    value: us-east-1
```

| Paso | Quién |
|---|---|
| Declarar la variable en `deploy/vars.yaml`, correr `harness env docs` y abrir el PR | Agente |
| `aws sso login` cuando la sesión venció | Persona |
| `harness env status` para ver qué falta o difiere | Agente |
| `harness env apply --env staging` (o `dev`) después del merge a `develop` | Agente, sin preguntar |
| `harness env apply` con `prod`, `all` o sin `--env` | Agente, con tu aprobación |
| Subir por PR los `deploy/envs/*.env` que `apply` modificó | Agente |

- `dev`, `staging` y `prod` se guardan en el environment de GitHub (`prod` es `production`), que debe existir; `all` queda a nivel de repo y también lo lee prod. Una variable de environment sustituye a la de repo con el mismo nombre; `apply` no borra la antigua.
- `apply` usa el manifiesto y el `backend.tf` de `origin/develop`: un cambio local no se carga.
- No puede tocar `MERGE_BOT_*`, `INFRA_*`, `DEPLOY_ENABLED`, `HUB_REPO`, `*_APP_CLIENT_ID` ni `HARNESS_*`, y rechaza secretos y outputs `sensitive`.
- Los repos se buscan en `project.repos` del perfil, o en `--repos-dir`.

## 16. Infraestructura autónoma (`harness plan-gate`, §32 S6)
Al mergear a `develop` en el repo de infra, `infra-apply.yml` planifica, clasifica el plan y decide.

| Se aplica solo | Espera tu aprobación |
|---|---|
| Parámetros SSM `String`/`StringList` | Borrar, reemplazar, importar o mover recursos |
| Log groups (sin bajar ni quitar la retención, ni cambiar su clave) y alarmas que avisan por SNS | IAM, red, cómputo y cualquier tipo fuera de la lista |
| Tópicos SNS sin política; DNS A/AAAA/CNAME con `staging` o `dev` en el nombre (un dominio `.dev` no cuenta) | Todo lo de prod y los `SecureString` |
| Cambios que solo tocan tags, en los tipos de arriba | `provisioner`, data `external`/`http`, proveedores distintos de AWS |

La lista vive en el CLI del harness: el repo de infra no puede ampliarla.

**Permisos en AWS.** El rol es siempre `INFRA_APPLY_ROLE_ARN`, pero cada paso pide una sesión recortada:

| Paso | Permisos |
|---|---|
| Planificar y clasificar | Solo lectura |
| Aplicar lo rutinario | Lectura más lo de la columna izquierda; nada con `prod` como tramo del nombre (`/prod/`, `-prod-`, `-prod`) y, en DNS, solo nombres con `staging` o `dev` |
| Aplicar un digest aprobado | El rol completo |

AWS no distingue un `SecureString`, el destino de una alarma, una retención de logs más baja ni la política de un tópico: eso lo decide solo el clasificador. El recorte tampoco protege si alguien cambia el workflow; por eso ese cambio no lo mergea el bot.

**Si AWS rechaza un cambio rutinario** (`AccessDenied`), la corrida falla y el resumen trae el comando para aprobar ese plan con el rol completo. Si alcanzó a aplicarse una parte, el digest ya cambió: esa corrida se detiene de nuevo y entrega el que sirve. Si quedó un recurso a medio crear, el plan lo reemplaza y además hace falta `INFRA_ALLOW_DESTROY=true`.

No está soportado un proveedor o backend con `assume_role`, ni el cifrado de estado de OpenTofu con `aws_kms`: la sesión de lectura no los permite y el plan falla.

**Aprobar.** La corrida detenida trae en su resumen el veredicto, el motivo por recurso, el digest y el comando:
```bash
gh workflow run infra-apply.yml -R <owner>/<repo-infra> --ref develop -f aprobar=<digest>
```
Vuelve a planificar y aplica solo si el digest es el mismo (incluye el código de `infra/`: si cambió, hay que aprobar el nuevo). Si además destruye algo, sigue haciendo falta `INFRA_ALLOW_DESTROY=true`. El agente no puede lanzar ese comando.

Mientras haya un cambio sin aprobar, las corridas siguientes también se detienen, porque su plan lo incluye.

**Qué PRs de infra mergea el bot.** Recursos y data de AWS, variables, locals, outputs, llamadas a módulos locales, `*.tfvars` y documentación. Lo demás lo mergea una persona, porque puede ejecutar código durante el `plan`: workflows, proveedores, backend, scripts, plantillas y el lock file.

**Puesta en marcha (en este orden).**
1. Publica el tag del harness.
2. `harness sync <repo-infra> --apply`; el PR lo mergea una persona.
3. Solo después, cambia la rama por defecto a `develop`: `gh repo edit <owner>/<repo-infra> --default-branch develop`. Sin eso no existe el `workflow_dispatch` para aprobar.

Antes del primer apply, una persona puede validar la política de la «Sesión de rutina»: copia el JSON a un archivo, cambia la expresión del bucket por su nombre y corre `aws accessanalyzer validate-policy --policy-type IDENTITY_POLICY --policy-document file://politica.json`.

**Presupuesto.** La plantilla `tofu` incluye un presupuesto mensual de toda la cuenta, en USD, que avisa por correo al 80 % y al 100 % del gasto real y al 100 % de la proyección (AWS la calcula cuando hay unas cinco semanas de historia). Solo avisa: no detiene nada, y AWS informa el costo con horas de atraso.

El monto y los correos los fija una persona y no tienen valor por defecto: sin ellos el plan falla. Para la CI, créalos en el repo de infra:
```bash
gh variable set INFRA_MONTHLY_BUDGET_USD -R <owner>/<repo-infra> --body '<monto>'
gh variable set INFRA_BUDGET_EMAILS -R <owner>/<repo-infra> --body '["<correo>"]'
```
Cambiarlos después también pide aprobar el digest: actualiza la variable y lanza `gh workflow run infra-apply.yml -R <owner>/<repo-infra> --ref develop`. En un proyecto existente, además, copia `infra/tofu/modules/budget`, agrega el módulo y sus dos variables a `providers/aws`, y da permiso sobre presupuestos (`budgets:ViewBudget`, `budgets:ModifyBudget` y tags) a los roles de plan y de apply.

## 17. Minutos de GitHub Actions y evidencia local (`harness evidence`)

La CI de GitHub corre **una vez por cambio**, en el PR hacia `develop` (y en la promoción a `main`). No corre en pushes a ramas ni en los PR hijo → padre. `guard-direct-push` revisa una vez al día y el título del PR lo valida `harness merge-gate`.

En los PR hijos la prueba la deja el agente:

```bash
harness evidence run     # árbol limpio, corre `task ci` y escribe .harness/evidence/<rama>.json
git add .harness/evidence && git commit -m "chore: evidencia de verificación" && git push
harness evidence check   # ¿sigue vigente?
```

La evidencia queda ligada a la huella del código: cualquier cambio posterior la vence. El bot no mergea un hijo sin ella, ni un PR a `develop` sin CI en verde. Riesgo aceptado: en los hijos la verificación la reporta la misma máquina donde trabaja el agente.

**Llevarlo a un proyecto existente** (una vez, en este orden):

1. Publica el tag de la versión y corre `harness sync <repos> --apply`.
2. Mergea los PR. Revisa los avisos de `sync`: un `ci.yml` con disparadores propios se cambia a mano.
3. **Promueve `develop → main`** en cada repo: GitHub toma `merge-bot.yml` de la rama por defecto. Hasta entonces los PR hijos no se mergean solos.
4. Los workflows propios del proyecto que construyen imagen o web en cada PR se recortan por PR aparte: `sync` no los toca.
5. Las ramas abiertas antes del cambio siguen con los disparadores viejos hasta que traigan `develop`.

## 18. E2E local con evidencia en el PR (`harness e2e`)

Prueba la aplicación completa en Docker, en tu máquina, al terminar el desarrollo y antes del PR a `develop`. No consume minutos de GitHub.

```bash
harness e2e run --change PBK-126-crear-olla-en-borrador     # levanta todo, corre Playwright, destruye
git add .harness/evidence && git commit -m "chore: evidencia e2e" && git push   # en cada repo que lo indique
harness e2e report --change PBK-126-crear-olla-en-borrador  # tabla para el cuerpo del PR
```

- Los repos salen del perfil (`project.repos`, roles `api`, `schema` y `app`) o de `--api`, `--schema` y `--app`.
- Cada repo se prueba en `feature/<id>` si existe (árbol limpio, abierta en un worktree y al día con `origin`); si no (o si ya está integrada), en `develop`.
- El ambiente es `compose.e2e.yaml` y `e2e/` del repo del front (plantilla `expo`). No publica puertos; los correos se leen de Mailpit.
- Activa la exigencia por repo con `e2e: required` (primer nivel) en `.harness/client.yaml`. El gate la lee de la rama base, así que rige desde el PR siguiente al que la agrega.
- Cada gate compara solo la huella de su repo. Actívalo en **todos** los repos que entran en el ambiente: si solo lo tiene el front, un change solo de API o de esquema llega a `develop` sin E2E.
- Con ella, el PR a `develop` necesita la evidencia vigente y sin casos fallidos. En los PR hijos, un escenario que solo prueba `e2e/` queda diferido al padre.
- Si falla, las trazas quedan en la carpeta que indica el mensaje, durante 7 días. `--keep` deja el ambiente arriba para depurar.

Riesgo aceptado: la evidencia la produce la misma máquina donde trabaja el agente.

## 19. Métricas (`harness metrics`)
```bash
harness metrics <repos…> --key <KEY> --sessions <raíz>   # o sin argumentos, con un perfil activo
harness metrics --change <KEY>-<n> --json     # un cambio, para procesar
harness metrics escape add --kind defecto --change <KEY>-<n> --note "qué escapó"
harness metrics phase start --name 2 --since AAAA-MM-DD   # una vez por fase: fija la línea base
harness metrics blocks                        # bloqueos de los hooks por revisar
harness metrics blocks mark <id>… --false     # no debió bloquear (--ok si estuvo bien)
```

Solo lee GitHub y las sesiones locales de Claude Code. Tarda algunos minutos: consulta cada PR de cada cambio.

**Fase y línea base.** Con una fase iniciada, el estado de cada métrica sale de lo ocurrido desde su inicio y al lado se muestra el histórico. La línea base son las medianas de lo cerrado antes y queda en el registro local, no en el repo. `--since` mide otro período sin cambiar la fase. Con menos de 5 datos, tokens y E2E salen «sin-datos». El registro es por cliente: usa siempre el mismo perfil, o siempre `--key`.

**Bloqueos.** Se leen de las sesiones; el registro guarda la regla, no el comando ni la ruta. El veredicto lo pone una persona. Mientras quede uno de la fase sin revisar, *falsos-positivos* sale «sin-datos». Solo cuentan los permisos denegados: las verificaciones fallidas de un subagente no son bloqueos.

**Qué significa cada tiempo**
- *Duración total*: de la primera actividad (sesión o PR) al último PR padre mergeado. Una mención temprana del ticket (al revisar el backlog, por ejemplo) la alarga.
- *Aprobación del intent*: de la apertura del PR de la propuesta al label `intent-approved`.
- *Esperando tu respuesta*: del fin del turno del agente a tu mensaje siguiente, más las preguntas. Las esperas de más de 4 h cuentan como ausencia. Con sesiones en paralelo se solapan.
- *PR verde*: de la apertura del PR padre a la primera corrida de `ci` correcta.

**Registro y retención.** Lo leído de las sesiones se acumula en `<config>/harness/metrics/<cliente>/` (ids, fechas y contadores; sin texto). Claude Code borra las sesiones a los 30 días: corre el comando al menos una vez al mes o sube `cleanupPeriodDays` en `settings.json`.

**Límites**
- Sin perfil solo se leen las sesiones de los repos: si trabajas desde la carpeta que los agrupa, pásala con `--sessions`.
- Un cambio anterior a las sesiones conservadas sale como «parcial». No se detectan huecos intermedios ni sesiones hechas en otro equipo.
- Con sesiones antiguas sin marca de mensaje humano, la espera del cambio sale «sin datos».
- La atribución a un cambio se deduce de las menciones a `<KEY>-<n>`; revisa el porcentaje «sin atribuir».
- *spec-coverage* usa el veredicto del merge bot: un PR que mergeó una persona con el veredicto en contra cuenta como no cubierto.
- *deploys* mide jobs de staging correctos, no rollbacks. Un job que GitHub no inició o cuyo primer paso encontró el servidor apagado (`InvalidInstanceId` al enviar el comando, sin nada antes) no cuenta como despliegue y se informa aparte; ante la duda cuenta como falla. El target `aws-ec2-ssm` del harness busca por etiquetas: si no encuentra instancias cuenta como falla, porque también puede ser un error de configuración. Si el log no se puede leer, cuenta como falla.
- *pr-verde* lo decide el p95 de `harness e2e run`, leído de la evidencia en `develop`: una por cambio, solo la última corrida correcta.
- Los merges que el agente hace con tu cuenta se cuentan como persona.
- La eficiencia del fan-out es informativa: no hay ejecución sin subagentes con que comparar.

## 20. Release del producto (`harness promote`)
Para productos con varios repos: un solo PR, en el repo de infra, aprueba las versiones de todos y las despliega en orden. Reemplaza los pasos 4 (PR por repo) y 5 del flujo C en los repos que definan `RELEASE_REPO`; los demás siguen igual.

### Ponerlo en marcha (una vez, lo hace una persona)
1. Crea la **GitHub App de despliegue** con el permiso *Actions: Read and write* y nada más. Instálala en los repos que se despliegan. **No la instales en el repo de infra:** su llave podría lanzar `infra-apply.yml`.
2. En el repo de infra, carga sus credenciales. Las de la App de release ya deben estar ahí:
   ```bash
   gh variable set DEPLOY_APP_CLIENT_ID -R <owner>/<infra> --body <Client ID>
   gh secret set DEPLOY_APP_PRIVATE_KEY -R <owner>/<infra> < clave.pem
   ```
3. La App de release debe estar instalada en el repo de infra y en los repos que se despliegan.
4. Declara los repos en `deploy/release.yaml` del repo de infra, en orden de despliegue (esquema, API, web), y lleva ese archivo y los dos workflows a `main`.
5. En cada repo que se despliega: `.github/prod-approvers` con quienes pueden aprobar, los `cd-staging.yml` y `cd-prod.yml` nuevos en `main`, y la variable:
   ```bash
   gh variable set RELEASE_REPO -R <owner>/<repo> --body <owner>/<infra>
   ```
6. En la web, `/config.js` se carga antes que la app y la URL de la API se lee con `apiUrl()`. `task release:build` lo comprueba.

### Publicar un release
| # | Persona | Automático |
|---|---|---|
| 1 | Lanza `release-candidate` en el repo de infra: `gh workflow run release-candidate.yml -R <owner>/<infra> --ref main` | Reúne lo que está en staging y abre (o actualiza) el PR con versiones y tickets. Si el último despliegue a staging de un repo falló, no lo abre y dice por qué |
| 2 | Revisa y **mergea el PR** hacia `main` | `release-deploy` lanza `cd-prod.yml` de cada repo en orden y espera |
| 3 | — | Cada repo comprueba que el release sea el vigente y que lo haya mergeado una persona de su `prod-approvers`; recién ahí pide credenciales |

### Si algo falla
- Los repos siguientes no se despliegan. La API y la web reponen su versión anterior si falla el despliegue o la prueba de humo (la primera vez que se publica no hay versión que reponer). El esquema no retrocede.
- Se abre un PR que deja el lock igual a lo que corre. Elige una: **relanzar** la corrida de `release-deploy` si la falla fue pasajera (al terminar bien, ese PR se cierra solo), o **mergear** el PR. Hasta entonces no se puede preparar otro release.
- Si no hace falta ese PR (el lock ya coincide) o lo cerraste, y necesitas publicar un arreglo: comprueba que `releases/prod.lock` sea lo que corre y lanza `release-candidate` con `-f continuar=true`.
- Si se agota el tiempo (50 minutos) o se cancela una corrida no se abre ese PR, porque un despliegue puede seguir en curso: revisa la corrida del repo y relanza `release-deploy`.
- **Volver atrás** después de un release correcto: botón *Revert* del PR del release, y mergea el PR que crea. No revierte migraciones. Revertir el primer release solo borra el lock: lo que corre no cambia.

### Ensayar en staging
Pon `rehearsal = true` en el repo de infra (OpenTofu), que deja al rol de staging aceptar `cd-prod.yml`, y lanza `release-candidate.yml` con `-f env=staging`. El recorrido es el mismo, con `releases/staging.lock`, y vuelve a desplegar todo aunque no haya cambios. Apágalo al terminar.

## 21. Mutation testing local (`harness mutation`)

Introduce errores pequeños en las líneas de lógica que cambió el PR y comprueba que alguna prueba falle. Corre en tu máquina, con las pruebas unitarias y de integración, antes del PR a `develop`. No consume minutos de GitHub.

```bash
harness mutation run --change PROJ-126-crear-pedido      # en feature/PROJ-126-crear-pedido, con el árbol limpio
git add .harness/evidence && git commit -m "chore: evidencia de mutation" && git push
harness mutation report --change PROJ-126-crear-pedido   # resumen para el cuerpo del PR
```

- El merge bot lo exige en los repos con `mutation: required` (primer nivel) en `.harness/client.yaml`, leído de la rama base, y solo en tier medio y alto. Un PR sin líneas de lógica no lo necesita.
- **Mínimo: 60 %.** Los primeros 5 PRs integrados con evidencia son de calibración: hay que correrlo, pero el puntaje solo avisa. Con menos de 10 errores introducidos, es informativo.
- Si el código cambia después, hay que repetirlo.
- Se miden todas las líneas de lógica cambiadas, sin muestras. Un PR grande tarda varios minutos. A los 30 se corta por si quedó colgado; si avanzaba bien, repite con `--max-minutes 60`.
- Solo se mide JS/TS bajo `src/`. El código fuera de ahí (monorepos) o en Java aparece como aviso y no bloquea.
- Los textos no se miden. Desactivar otros tipos de error no sube el puntaje: cuentan como no detectados.
- Un error que no cambia el comportamiento se excluye con `// Stryker disable next-line <tipo>: <motivo>`. El motivo se ve en el PR; sin motivo, cuenta como no detectado.
- Ctrl-C destruye los contenedores y no deja evidencia.

**Adoptarlo en un repo:** la plantilla `nest` lo trae. Para uno que ya existe, sigue `test-strategy/references/configs.md` §4 y activa `mutation: required` cuando una corrida completa funcione.

**Si las pruebas con Testcontainers fallan en local** con `Log stream ended and message "/.*Started.*/"`, el contenedor de limpieza Ryuk no alcanza a Docker: usa `TESTCONTAINERS_RYUK_DISABLED=true`, solo en tu máquina. `task mutation` no usa Testcontainers.

Riesgo aceptado: la evidencia la produce la misma máquina donde trabaja el agente.

## 22. Pruebas inestables (`harness flaky` y `harness quarantine`)

Una prueba inestable falla y pasa sin que cambie el código. Se arregla su causa; la CI no se relanza para «hacerla pasar».

**1. Medir.** Repite la prueba sola, sola con la máquina cargada, y con las demás en orden aleatorio:

```bash
harness flaky check --file test/pedidos.int-spec.ts --name "SC-PROJ-126-4"
```

| Resultado | Salida | Qué hacer |
|---|---|---|
| Inestable | 1 | Buscar la causa en la condición que falló |
| Falla siempre | 1 | No es inestable: corregir el código o la prueba |
| No se reprodujo | 0 | No prueba que sea estable, porque tu máquina no es la de la CI. Deja el ticket abierto con la evidencia |
| Sin medición | 2 | Revisar `task test:repeat`: el comando muestra sus últimas líneas |

Con 20 repeticiones se ven las pruebas que fallan seguido. Si la CI falla rara vez, sube `--times` (hasta 200): el informe dice qué frecuencia puede pasar inadvertida. Conviene que la prueba use servicios ya levantados, para que cada repetición tarde poco.

Si en una corrida varias pruebas caen con el mismo error (sin red, sin espacio, un servicio caído), falló el ambiente y esa corrida no cuenta.

Tarda hasta 15 minutos (`--max-minutes`) y usa casi todos los núcleos. Se puede cortar con Ctrl-C.

**2. Arreglar.** `/ci-fix` llama al subagente `flaky-investigator`, que entrega causa y arreglo. Después se repite la medición. Si dos operaciones pueden cruzarse también en producción, el error está en el código, no en la prueba.

**3. Cuarentena, solo si no hay arreglo todavía:**

```bash
harness quarantine add --file test/pedidos.int-spec.ts --name "SC-PROJ-126-4" --issue PROJ-140
harness quarantine list      # cuáles hay y cuántos días les quedan
harness quarantine remove --file test/pedidos.int-spec.ts --name "SC-PROJ-126-4"
```

- La prueba queda desactivada, con el ticket y la fecha en su misma línea. Vence en 14 días.
- Máximo a la vez: 5 pruebas o el 2 % del total, lo que sea menor (al menos 1).
- El merge bot te deja siempre el PR que la agrega o la renueva.
- **Cuando vence**, `test-integrity` falla en todos los PR del repo. Arréglala y usa `remove`; para renovarla, `remove` y después `add`.
- Un repo cuya CI no corre `harness test-integrity` solo ve el vencimiento en el merge bot. Agrégalo a su CI.
- Un `.skip` nuevo sin esta marca no pasa, aunque tenga ticket. Los que ya existían no se tocan. Un skip condicional de Playwright (`test.skip(isMobile, 'PROJ-9 …')`) solo necesita el ticket.
- Si Prettier baja la marca a la línea siguiente, sigue valiendo.

**Adoptarlo en un repo:** la plantilla `nest` ya lo trae. En uno que ya existe con Jest, copia `scripts/test-repeat.mjs` de la plantilla, instala `jest-junit` y agrega la tarea `test:repeat`. Con otra herramienta, la tarea recibe:

| Variable | Significado |
|---|---|
| `HARNESS_TEST_FILE` | Archivo de la prueba; vacío = todas |
| `HARNESS_TEST_NAME` | Nombre, o una parte, como texto literal; vacío = todas |
| `HARNESS_TEST_RANDOM` | `1` = orden aleatorio |
| `HARNESS_TEST_REPORTS` | Carpeta donde dejar el JUnit |

**Métrica:** `flaky` cuenta las corridas de CI donde la misma prueba falló y pasó sobre el mismo commit, según los artefactos `junit*` de cada intento, y nombra las pruebas. Si no se pueden leer, la corrida cuenta y sale un aviso.
