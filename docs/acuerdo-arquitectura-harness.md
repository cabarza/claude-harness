# Acuerdo de arquitectura: claude-harness multirepo

> Resultado de un debate adversarial entre 3 arquitectos: **Alfa** (defensor de SDD), **Beta** (pragmático, foco en tokens y tiempo) y **Gamma** (seguridad, privacidad y gobernanza).
> - **Rondas 1–3:** acuerdo sobre la metodología, el catálogo de skills y la revisión de código. Lo firmaron los tres.
> - **Rondas 4–5:** se sumaron dos requisitos nuevos, el perfil de usuario **Forward Deployed Engineer (FDE)** y el **flujo CI/CD** completo. Los tres firmaron también la ronda 5, la última (2026-12-02).
>
> Las diferencias que quedaron abiertas en las rondas 3 y 5 se cerraron por mayoría o con la propuesta de compromiso; ver §9 y §13.
>
> **Parte II (debate 2):** agrega QA automatizado al 100 %, Docker/Podman, GitHub Actions hacia EC2, git flow, semver, README/CHANGELOG estándar, Jira/Trello, pnpm, subagentes y un MVP acortado. Si contradice a la Parte I, **manda la Parte II** (ver §26).
>
> **Principio FDE:** el harness viaja con el FDE. Lo que queda en el repo del cliente es nativo y funciona sin Claude.

## 1. Metodología
**SDD ligero, centrado en el cambio, contract-first y proporcional al riesgo.** No se aplica SDD pesado por feature.

- **Unidad de trabajo:** el *cambio*, con el ciclo de OpenSpec: `propose → apply → verify → archive`.
- **Unidad de entrega:** la *rebanada vertical*. Cada cambio cruza las capas que necesita y termina en algo que un usuario puede usar en un ambiente desplegado (§30).
- **Fuente de verdad:** lo que una máquina puede verificar. Es decir, OpenAPI 3.1/AsyncAPI, el changelog de Liquibase y los tests. La prosa se limita a una página como máximo.
- **API first:** ningún cambio que cruce repos se implementa sin un diff de OpenAPI aprobado. El codegen de clientes, interfaces y DTOs es obligatorio.
- **Principio rector:** primero lo determinista y después el LLM. Todo lo que una herramienta puede verificar va en hooks o CI y no consume tokens. El LLM solo interpreta hallazgos y juzga la intención.

## 2. Herramientas
| Herramienta | Decisión |
|---|---|
| OpenSpec | **Sí**, como formato y flujo. Sus *stores* centrales (beta) **no** se usan. |
| GitHub Spec Kit | No como motor. Solo se toma la idea de "constitution" y los checklists. |
| Kiro | No: es un IDE aparte y genera lock-in. |
| BMAD | No: muchas personas y muchos tokens. |
| Tessl | Observar. |
| superpowers | Selectivo: TDD, verification-before-completion, worktrees, systematic-debugging. Versión fijada. Sin brainstorming ni planificación duplicada. |
| Deterministas | Spectral (ruleset OWASP + reglas PII propias), oasdiff, Semgrep (taint PII), gitleaks, squawk + `liquibase validate`, ESLint + jsx-a11y + security, ArchUnit/Checkstyle, Trivy/OSV, Playwright multi-viewport + axe, Schemathesis. |
| MCP | Mínimos: Postgres read-only en dev. GitHub/Jira opcionales. |

## 3. Arquitectura multirepo (adaptada a FDE en rondas 4–5)
- **`claude-harness`** es el marketplace privado de plugins **del FDE**, con semver. Se instala en el *user scope* del FDE, no en la org del cliente. Contiene:
  - `core`: hooks de seguridad, denies, skills transversales, revisores y comandos de engagement y CI.
  - `pack-react`, `pack-rn`, `pack-spring`, `pack-nest`, `pack-pg`.
  - Plantillas de CI (Taskfile + envoltorios por proveedor) y de `CLAUDE.md`/`AGENTS.md`.
- **Repo privado de engagements del FDE:** `engagements/<cliente>/profile.yaml` (ver §10), métricas anonimizadas entre engagements y waivers. Nunca contiene código ni datos del cliente.
- **Contratos (adaptador de ubicación):**
  1. El registro o repo de APIs del cliente, si existe.
  2. Si no, `contracts/` en el repo productor, con publicación versionada.
  3. Repo central de contratos **en la org del cliente**: se propone en el handoff, o antes si hay ≥ 3 consumidores **y** el cliente lo aprueba. Nunca en la org del FDE.

  El contrato contiene OpenAPI/AsyncAPI, el catálogo de datos con la clasificación PII y las specs de los cambios que cruzan repos.
- **Cada repo del cliente** tiene:
  - **Siempre:** artefactos nativos que son parte del entregable: `openspec/`, contratos, ADRs, Taskfile y CI.
  - **Solo si el cliente adopta Claude:** `CLAUDE.md` (100 líneas o menos), `.claude/settings.json` y `.harness/client.yaml` (solo convenciones, gates y aprobadores).
- **Distribución y enforcement:**
  - **Managed settings o MDM:** solo para la máquina u organización del FDE, nunca en la del cliente.
  - **`harness-conformance` en la CI del cliente:** opcional, solo en modo adoptado y con aprobación del cliente.
  - **Garantía real:** los checks deterministas en la CI del cliente, los denies en el scope del FDE y el aislamiento por engagement.

## 4. Triage de riesgo determinista (script `harness triage`)
Se aplica el tier más alto detectado. Una persona puede subir el tier, nunca bajarlo.

| Señal | Tier |
|---|---|
| Solo docs, tests, estilos o refactor sin cambios de contrato ni esquema | Bajo |
| Operación OpenAPI nueva o modificada sin breaking change ni PII (security heredado) | Medio |
| Changelog aditivo (`createTable`, `addColumn` nullable, `createIndex`) | Medio |
| Dependencia nueva o de versión mayor | Medio |
| Toca `platform-contracts` o 2 repos o más | Medio (mínimo) |
| Breaking change según oasdiff | Alto |
| Endpoint sin `security`, con `security: []`, o con scopes/roles modificados | Alto |
| Campo `personal`/`sensitive` añadido o expuesto (API, evento o tabla) | Alto |
| Código de auth/authz (`**/auth/**`, `*SecurityConfig*`, guards, filtros) | Alto |
| Liquibase destructivo (`drop*`, `renameColumn`, `modifyDataType`, `addNotNullConstraint`, SQL crudo masivo, sin rollback) | Alto |
| Crypto, secretos, CORS/CSP, permisos móviles o deep links | Alto |
| Tercero nuevo que recibe datos (analytics, webhooks salientes) | Alto |
| Nueva action, imagen o plugin de CI | Medio |
| Cambio en pipelines (`.github/workflows`, `.gitlab-ci.yml`, `azure-pipelines.yml`, `bitbucket-pipelines.yml`, Taskfile `ci:*`), IaC, config de ambientes o deploy, referencias a secretos o permisos del token de CI | Alto |

**Exigencias por tier:**
- **Bajo:** tests más el Stop incremental.
- **Medio:** propuesta de una página o menos con el bloque de datos, más revisores condicionales.
- **Alto:** además, STRIDE/LINDDUN, `threat-modeler` y aprobación humana (CODEOWNERS).

## 5. Mecanismo de privacidad común
- **Clasificación en OpenAPI:** cada propiedad lleva `x-data-classification: public | internal | personal | sensitive`.
- **Spectral marca error si:**
  - hay un campo personal o sensible en una operación sin `security`;
  - hay un campo personal o sensible en un query o path param;
  - un schema nuevo tiene propiedades sin clasificar.

  Durante el piloto estas reglas son warnings; pasan a error en la fase 2.
- **Codegen + Semgrep:** el codegen propaga la clasificación (`@Pii` en Java, decorador o JSDoc en TS). Semgrep con taint marca error si un dato `@Pii` llega a loggers, `console`, analytics, crash reporting o `localStorage`/AsyncStorage.
- **BD:** las columnas llevan `remarks` con su clasificación, validado en CI.
- **Bloque de datos en toda propuesta** (tier medio y alto), en 5 líneas:
  1. Datos y su clasificación.
  2. Finalidad y base legal.
  3. Minimización: por qué el dato es imprescindible.
  4. Retención y borrado.
  5. Exposición: a quién se expone y con qué scope (enlaza con la regla Spectral).

  Si el cambio no toca datos personales, basta una sola línea: `N/A: no toca datos personales`.

## 6. Catálogo de skills
| Plugin | Skill | Propósito | Fase |
|---|---|---|---|
| core | `change-proposal` | Propuesta OpenSpec de una página o menos, con tier y bloque de datos | MVP |
| core | `api-first` | OpenAPI 3.1, RFC 9457, paginación, versionado, clasificación, Spectral/oasdiff, codegen | MVP |
| core | `secure-by-design` | ASVS L2 y API Top 10 condensados: authn/authz, validación, secretos, SSRF, rate limit, headers | MVP |
| core | `privacy-by-design` | Minimización, base legal, retención, enmascarado, cifrado de campo, derechos del titular | MVP |
| core | `threat-model` | STRIDE + LINDDUN-lite, solo en tier alto (en el MVP la aplica el agente principal y una persona la valida) | MVP |
| core | `contract-testing` | Schemathesis o validador de respuestas; Pact/SCC solo con varios consumidores | Fase 2 |
| core | `cross-repo-change` | Orquesta contrato → productor → consumidores (worktrees, PRs enlazados) | Fase 2 |
| core | `asyncapi-events` | Eventos, idempotencia, PII en mensajes | Fase 3 |
| core | `observability-safe` | Logs y trazas estructurados sin PII, OTel | Fase 3 |
| pack-react | `react-conventions` | Estructura, estado, cliente generado, error boundaries y seguridad web (XSS, CSP, almacenamiento de tokens, sin PII en storage ni analytics) | MVP (piloto) |
| pack-react | `responsive-ui` | Mobile-first, tokens/breakpoints, container queries, WCAG 2.2 AA, Playwright multi-viewport + axe | MVP (piloto) |
| pack-rn | `rn-conventions` | Expo/RN, navegación, cliente generado | Fase 2 |
| pack-rn | `rn-responsive-a11y` | Safe areas, fuente dinámica, tablet y orientación, accesibilidad | Fase 2 |
| pack-rn | `mobile-security-privacy` | MASVS L1 (L2 si el riesgo lo pide): secure storage, permisos mínimos, pinning, crash reports sin PII | Fase 2 |
| pack-spring | `spring-boot-conventions` | Capas, Bean Validation, ProblemDetail, interfaces generadas, ArchUnit, Testcontainers | MVP (piloto) |
| pack-spring | `spring-security` | SecurityFilterChain, method security, OAuth2 resource server, CORS | MVP (piloto) |
| pack-nest | `nestjs-conventions` | Módulos, DTOs con class-validator/zod, pipes, filters, codegen | Fase 2 |
| pack-nest | `nestjs-security` | Guards, ValidationPipe con whitelist, helmet, throttler, logging seguro | Fase 2 |
| pack-pg | `liquibase-migrations` | Rollback obligatorio, preconditions, expand/contract, índices concurrentes, squawk | MVP |
| pack-pg | `postgres-data-protection` | Roles de mínimo privilegio, RLS, pgcrypto, remarks, purgado por retención | Fase 2. Implementado |
| pack-pg | `postgres-performance` | EXPLAIN, índices, N+1 | Fase 3 |
| core | `compliance-evidence` | Evidencia de auditoría por release (tiers, findings, trazas) | Fase 3 |
| core (FDE) | `engagement-bootstrap` | Discovery determinista del cliente (stacks, CI, linters, ramas, ubicación de contratos); genera el perfil y un PR de footprint mínimo con las convenciones del cliente | MVP |
| core (FDE) | `client-profile` | Interpreta `profile.yaml` y aplica la precedencia `core < pack < perfil < repo`; el perfil solo endurece, nunca relaja denies | MVP |
| core (FDE) | `handoff-docs` | ADRs, runbooks (deploy, rollback, migraciones), ownership, inventario de secretos (solo nombres) y checklist de revocación | MVP |
| core (CI) | `ci-pipelines` | Definición de etapas → Taskfile + YAML fino por proveedor (GHA y GitLab en el MVP; Azure y Bitbucket en fase 2), gates por tier | MVP |
| core (CI) | `ci-failure-triage` | Clasifica la falla (código, test, flaky, infra o secreto) a partir de `ci-logs`; corrige en su rama; política de reintentos | MVP |
| core (CI) | `secrets-in-ci` | OIDC federado, vault del cliente, enmascarado, rotación; Claude nunca lee valores | MVP |
| core (CI) | `supply-chain` | SBOM CycloneDX, pinning por SHA/digest, Renovate, escaneo; cosign + provenance (ver §11) | MVP (firma según proveedor y perfil) |
| core (CI) | `release-promotion` | Ambientes, promoción del mismo artefacto, rollback, feature flags | Fase 2. Implementado como `harness promote` (§31 D9), sin feature flags |
| pack-pg | `liquibase-pipeline` | `validate`/`updateSQL`/`tag`/`update`/`rollback-to-tag` por ambiente con contexts/labels; DB-proof en Postgres efímero | MVP |
| pack-rn | `rn-release` | Capa fina sobre las skills oficiales `expo:eas-*` (fingerprint, canales, runtimeVersion); fastlane si no es Expo | Fase 2 |

**Revisión de front, back y BD.** Se resuelve en tres capas, sin skills `review-*` separadas:
1. Linters por stack.
2. Revisores condicionales.
3. `/code-review` bajo demanda. `/review` carga solo los checklists del stack que toca el diff: están en `references/` de cada skill del stack, y el de BD en `liquibase-migrations`.

Las skills `review-frontend`, `review-backend` y `review-db` pasan a la fase 2 solo si a `/code-review` se le escapan defectos de esa capa 2 veces o más.

## 7. Subagentes, hooks y commands
| Tipo | Componente | Disparo / modelo | Fase |
|---|---|---|---|
| Subagente | `security-privacy-reviewer` | Findings de Semgrep/gitleaks/Spectral-PII o diff en auth. Sonnet | MVP |
| Subagente | `db-migration-reviewer` | Cambio en el changelog. Haiku | MVP |
| Subagente | `contract-reviewer` | oasdiff/Spectral reportan algo. Haiku (en el MVP basta oasdiff en CI) | Fase 2 |
| Subagente | `threat-modeler` | Solo en tier alto. Opus/Sonnet | Fase 2 |
| Subagente | `ui-responsive-reviewer` | Capturas de Playwright; solo si hay fallos observados | Fase 3 |
| Hook | PreToolUse: secretos, `.env*`, comandos peligrosos | Bloqueo (exit 2) | MVP |
| Hook | PreToolUse: migración destructiva | `ask` | MVP |
| Hook | PostToolUse: format y lint del archivo tocado | Salida truncada | MVP |
| Hook | Stop: `verify --changed` | Menos de 60 s (p95); la suite completa va en CI/pre-push | MVP |
| Hook | SessionStart: contexto del cambio activo | — | MVP |
| Hook | Edición de `contracts/` sin change-id | `ask` local + bloqueo en CI. Implementado: el change-id es el de la rama | Fase 2 |
| Hook | UserPromptSubmit: PII | Warn opcional, desactivado por defecto (se activa en repos regulados; pasa a activo por defecto si se observa PII real pegada 2 veces o más) | Fase 2 |
| Command | `/propose` `/apply` `/verify` `/review` `/archive` `/triage` | `/review` = determinista → condicionales → `/code-review` | MVP |
| Command | `/contract-sync` · `/trace-report` | — | Fase 2 · 3 |
| Subagente | `pipeline-security-reviewer` | Diff en pipelines o IaC; recibe los findings de actionlint, zizmor y checkov/trivy config más el diff. Sonnet | MVP |
| Subagente | `ci-doctor` | Solo si `ci-logs` + `ci-failure-triage` no bastan 2 veces o más. Haiku | Fase 2 |
| Hook | SessionStart: perfil del engagement | Carga el perfil activo y **bloquea** si `git remote` no coincide con el cliente | MVP |
| Hook | PreToolUse: aislamiento | Bloquea Read/Write fuera de la raíz del engagement | MVP |
| Hook | PreToolUse: deny CI/prod | Bloqueo (exit 2): `gh/glab/az secret|variable*`, `gh pr merge`, `--approve`, `liquibase update/rollback` contra una URL no local o efímera, `eas submit`, `terraform apply`, `kubectl` con contexto compartido, push a rama protegida, `--no-verify`, `continue-on-error` | MVP |
| Hook | PreToolUse: edición de pipeline o IaC | `ask` | MVP |
| Hook | PostToolUse: bitácora | JSONL append-only `{ts, cliente, repo, comando redactado, exit}` solo para comandos con efecto externo (push, PR, rerun, publish); vive en el config dir del cliente, **no en el repo** | MVP |
| Command | `/engagement-init` · `/engagement-close` | Config dir aislado, devcontainer, perfil, discovery y PR de footprint · wipe local | MVP |
| Command | `/handoff` | Paquete de traspaso, bitácora resumida, revocación de token y accesos | MVP |
| Command | `/ci-fix` | `ci-logs --failed` (solo el paso fallido, truncado) → `ci-failure-triage` → reproducir con `task` → corregir y push; máximo 2 intentos y luego escala | MVP |
| Command | `/promote` | Prepara la promoción (checklist, `updateSQL`, notas); **no despliega** | Fase 2 |
| Script | `harness ci logs` | Wrapper multi-proveedor (`gh run view --log-failed`, `glab ci trace`, `az pipelines runs`, `bb`) con truncado | MVP |

**Trazabilidad**, siempre automática:
- El change-id va en la rama, el commit y el PR (lo valida la CI).
- Cada operación lleva `x-change-id`.
- Los tests se etiquetan con su operationId.
- El reporte se genera por script.

## 8. Tokens, tiempo y piloto
- **Ahorro de tokens:**
  - `CLAUDE.md` corto y estable, para aprovechar el prompt cache.
  - Skills con carga progresiva.
  - Revisores en paralelo que reciben el diff y los findings, no el repo, y devuelven JSON compacto.
  - Haiku para tareas mecánicas, Sonnet para implementar, Opus solo para diseño o tier alto.
  - Salida de hooks truncada.
  - Codegen en lugar de DTOs escritos a mano.
- **Regla de crecimiento:** un componente nuevo solo entra si cubre un fallo observado 2 veces o más.
- **Piloto:**
  - **Línea base:** PRs históricos del cliente (últimos 30 a 90 días, mismos repos). Dos semanas sin harness no caben en un engagement corto.
  - **Métricas:** se acumulan entre engagements, anonimizadas y sin código del cliente, en el repo privado del FDE.
  - **Primer engagement piloto:** 1 repo front, 1 back y la BD, con al menos 20 PRs.

| Métrica de salida | Umbral |
|---|---|
| Tokens/PR (mediana) | ≤ +10 % sobre la línea base (objetivo −15 %) |
| Tiempo hasta el PR verde (mediana) | ≤ línea base |
| Retrabajo o rondas de revisión humana | −20 % |
| Roturas de contrato, migraciones fallidas, secretos o PII que escapan | 0 |
| Falsos positivos por hook | Objetivo < 10 %. Límite duro 20 %: si se supera, el hook se retira o se corrige; entre 10 y 20 % se ajusta antes de la fase 2 |
| Precisión de los revisores LLM | ≥ 60 % (con < 40 % se reescribe o elimina) |
| Stop hook p95 | < 60 s |
| Concordancia del triage (tier subido a mano < 10 %) | ≥ 90 % |
| PRs con change-id y triage ejecutado | ≥ 90 % |
| Tiempo de onboarding por cliente (`/engagement-init` hasta el primer PR verde) | < 2 h de setup |
| Checks críticos que quedan en la CI del cliente al hacer el handoff | 100 % |
| `/ci-fix` resuelto sin escalar | Medir (sin umbral en el piloto) |

## 9. Disensos residuales y cómo se cerraron
| Tema | Beta | Gamma | Cierre (propuesta final de Alfa) |
|---|---|---|---|
| Bloque de datos | 3 líneas | 5 líneas | **5 líneas**, con una línea "N/A" cuando no hay datos personales; el caso habitual cuesta lo mismo que pedía Beta |
| `threat-model` | Fase 2 | MVP | **Skill en el MVP** (en reposo solo carga su descripción); **subagente `threat-modeler` en la fase 2** |
| Falsos positivos de hooks | < 20 % | < 10 % | **Objetivo < 10 %, límite duro 20 %** |
| Revisión de front, back y BD | references/ | skills `review-*` en fase 2 | **references/ en el MVP**; las skills `review-*` entran en la fase 2 solo si se cumple la regla de fallo observado 2 veces o más |

## 10. Perfil Forward Deployed Engineer (FDE)
**Usuario:** un ingeniero que se incrusta en distintos clientes, en engagements cortos, sobre repos y CI del cliente (GitHub, GitLab, Azure DevOps o Bitbucket). Normalmente no es admin de la org, cada cliente tiene su compliance y sus convenciones, y al final hay que traspasar el trabajo.

**Aislamiento entre clientes** (mínimo universal):
- `CLAUDE_CONFIG_DIR` por cliente. Memoria, historial, MCP y credenciales no se comparten.
- Hook SessionStart que valida `git remote` contra el perfil activo y bloquea si no coinciden.
- **Devcontainer por defecto** en `/engagement-init`. Es **obligatorio** si el perfil marca `regulated: true` (PII regulada, PCI, HIPAA, salud, banca) o si el cliente lo exige. Desactivarlo queda registrado como waiver. Se usa VM solo si lo pide el contrato.
- `/engagement-close` borra el config dir, la bitácora (según la retención acordada) y las credenciales locales.

**Perfil del cliente:** `engagements/<cliente>/profile.yaml`, en el repo privado del FDE con acceso restringido. Contiene:
- Host git y proveedor de CI.
- Convenciones de ramas, commits, linters y tickets.
- Migrador (Liquibase o Flyway).
- Régimen normativo (GDPR, Ley 21.719, PCI, HIPAA) y residencia de datos.
- **Proveedor de modelo permitido:** Anthropic API, Bedrock o Vertex del cliente, con ZDR si aplica.
- MCP y comandos permitidos, ambientes, aprobadores, `regulated`, exigencia de firma y waivers.

Reglas:
- **Precedencia:** `core < pack < perfil < repo`. Las reglas del cliente pesan más que las convenciones del harness, pero **nunca** relajan los denies de seguridad; relajar exige un waiver registrado.
- Si el cliente adopta el harness, solo se exporta a su repo la parte no sensible (`.harness/client.yaml`: convenciones, gates, aprobadores).

**Datos del cliente:**
- Prohibido usar datos reales en el entorno del agente; las fixtures son sintéticas.
- MCP Postgres solo contra una BD efímera local, nunca contra ambientes compartidos.

**Credenciales del agente:**
- Token propio: fine-grained PAT, project token o, si la plataforma no lo permite, una cuenta de servicio del cliente.
- Permisos: read, contents:write y PR:write en ramas no protegidas.
- Caduca con el engagement y se revoca en `/handoff`.
- **Nunca** se usa el PAT de admin del FDE. Si el cliente no puede emitir el token, se registra un waiver.

**Bootstrap (`/engagement-init`)**, con objetivo de menos de 2 h:
1. Crear el config dir y el devcontainer.
2. Discovery determinista con un explorador Haiku: stacks, CI, linters, ramas y ubicación de los contratos.
3. Borrador de `profile.yaml` y de `CLAUDE.md`/`AGENTS.md`.
4. PR de footprint mínimo que **adopta las convenciones del cliente**.
5. Ajustar `harness triage` a las rutas detectadas.

**Handoff (`/handoff`, MVP).** Genera:
- ADRs y specs archivadas.
- Runbooks de deploy, rollback y migraciones.
- Estado de los cambios abiertos.
- Mapa de "qué se verifica dónde" y matriz de ownership con traspaso de CODEOWNERS.
- Inventario de secretos (solo nombres).
- Bitácora resumida.
- **Checklist de revocación** de los accesos del FDE y del agente.

Los archivos de Claude se entregan o se eliminan según elija el cliente. Criterio de éxito: quitar el plugin no rompe nada.

## 11. Flujo CI/CD
**Portabilidad:**
- Toda la lógica vive en un **Taskfile/Makefile + contenedores fijados por digest** (`task verify`, `task db:plan`, `task build`, `task sbom`).
- El YAML de cada proveedor es un **envoltorio fino** (unas 50 líneas) generado desde una única definición de etapas.
- GitHub Actions y GitLab CI en el MVP; Azure Pipelines y Bitbucket en la fase 2.
- Sin Dagger ni DSL propio, salvo que el cliente ya los use: lo que se entrega debe poder mantenerlo el cliente.

| Etapa | Qué corre (determinista) | Gate |
|---|---|---|
| **1. PR** | `harness triage` (etiqueta de tier), lint, unit, build, gitleaks, Semgrep (diff), Spectral + oasdiff, squawk + `liquibase validate` + `updateSQL` (artefacto), Trivy/OSV, actionlint/zizmor si cambian pipelines, `harness-conformance` (opcional) | **Bajo:** todo en verde. **Medio:** + revisores condicionales, Schemathesis/validador, Playwright multi-viewport + axe, **DB-proof**. **Alto:** + `threat.md`, ZAP baseline sobre preview, aprobación de CODEOWNERS |
| **2. DB-proof** | Liquibase `update → rollback → update` en un Postgres **efímero** (Testcontainers o service container) | Medio/alto si hay changelog |
| **3. Preview** | Front: deploy de preview por PR. RN: EAS Update en el canal `preview` o build interno. Back: namespace efímero (fase 2). Lo despliega **la CI**, no el agente | Smoke tests |
| **4. Merge a main** | **Build una sola vez** (digest inmutable), SBOM CycloneDX, escaneo de la imagen, firma cosign keyless + provenance (ver nota), publicación de contratos (tag semver) y clientes generados npm/Maven; el contrato se publica antes que los consumers | Bloqueo si hay CVE crítico con fix disponible |
| **5. Dev** | Deploy automático; `liquibase tag` + `update` | — |
| **6. Staging** | Promoción del **mismo artefacto** con verificación de firma; `updateSQL` revisado + `update`; contract y smoke tests; DAST en fase 2 | Aprobación del owner en tier alto |
| **7. Prod** | Ambiente protegido con **aprobación humana del cliente**; `tag` + `update`. Rollback: redeploy del digest anterior (expand/contract evita tocar la BD); `rollback-to-tag` solo en un job manual y para changesets no destructivos | Siempre humano |
| **Móvil** | EAS fingerprint: si solo cambia JS, EAS Update por canal con `runtimeVersion`; si cambia código nativo, EAS Build. Envío a tiendas manual. Fastlane si no es Expo | Siempre humano |

**Secretos:**
- OIDC federado hacia la nube y los registries; cero secretos de larga vida.
- Los secretos de ambiente se guardan en el vault del cliente.
- `permissions:` mínimos explícitos y actions fijadas por SHA.

**Supply chain:**
- Lockfiles, pinning por SHA/digest, Renovate, SBOM y escaneo en el MVP.
- **Firma cosign keyless + provenance:**
  - MVP cuando el proveedor tiene OIDC nativo (GHA/GitLab), porque cuesta unas 10 líneas.
  - MVP obligatorio si el perfil lo exige (PCI, gobierno, SLSA contractual).
  - Fase 2 en Azure y Bitbucket.
- Objetivo: SLSA L2.

**Claude frente a la CI.** La CI es el gate; Claude nunca lo es.
- **El agente puede:**
  - Leer el estado y los logs de la CI.
  - Diagnosticar, corregir en su rama y hacer push a ramas no protegidas.
  - Abrir o actualizar PRs.
  - Redactar planes de despliegue.
  - Relanzar **1 vez** un job cuya falla se clasificó como **infra** (runner, red, registry o timeout), dejándolo en la bitácora.
- **Tests flaky:** no se reintentan para "hacerlos pasar". Se investiga la causa y se arregla; si no se puede todavía, una persona decide si va a cuarentena (§19). Una falla que se reproduce en local nunca se reintenta.
- **`/ci-fix`:** máximo 2 intentos de arreglo y después escala a una persona.
- **El agente NUNCA:**
  - Hace merge ni aprueba PRs.
  - Despliega o promueve a staging o prod.
  - Ejecuta Liquibase contra una BD no efímera.
  - Lee, crea o rota secretos o variables de CI.
  - Modifica la protección de ramas o de ambientes.
  - Desactiva gates (`--no-verify`, `continue-on-error`).
  - Ejecuta `eas submit`, `terraform apply` o `kubectl` contra clusters compartidos.
  - Accede a datos de producción.

  Todo esto lo bloquea el hook `PreToolUse: deny CI/prod`.

## 12. MVP consolidado (tras las rondas 4–5)
| Categoría | Componentes del MVP |
|---|---|
| Skills | `change-proposal`, `api-first`, `secure-by-design`, `privacy-by-design`, `threat-model`, `liquibase-migrations` + stack piloto (`react-conventions`, `responsive-ui`, `spring-boot-conventions`, `spring-security`), `engagement-bootstrap`, `client-profile`, `handoff-docs`, `ci-pipelines`, `ci-failure-triage`, `secrets-in-ci`, `supply-chain`, `liquibase-pipeline` |
| Subagentes | `security-privacy-reviewer`, `db-migration-reviewer`, `pipeline-security-reviewer` |
| Hooks | Secretos/`.env`/peligrosos, migración destructiva (ask), lint post-edit, Stop `verify --changed`, SessionStart (contexto + validación de remote), aislamiento, deny CI/prod, edición de pipeline/IaC (ask), bitácora |
| Commands | `/engagement-init`, `/engagement-close`, `/handoff`, `/propose`, `/apply`, `/verify`, `/review`, `/archive`, `/triage`, `/ci-fix` |
| Scripts | `harness triage`, `harness ci logs`, `harness-conformance` (modo adoptado) |
| CI | Plantillas GHA + GitLab sobre Taskfile; reglas Spectral/Semgrep de PII |

## 13. Disensos residuales de las rondas 4–5 y cómo se cerraron
| Tema | Alfa | Beta | Gamma | Cierre |
|---|---|---|---|---|
| Aislamiento | Config dir + check de remote; devcontainer por defecto | Devcontainer por defecto | Devcontainer obligatorio solo si `regulated` | **Config dir + check de remote siempre; devcontainer por defecto, obligatorio si `regulated`; desactivarlo = waiver** |
| Ubicación del perfil | Repo FDE + export no sensible si se adopta | Ídem | Solo repo FDE | **Repo FDE; export de solo convenciones a `.harness/client.yaml` si el cliente adopta** (2 a 1) |
| Repo central de contratos | En el handoff, o antes con ≥ 3 consumidores y aprobación | Ídem | ≥ 3 consumidores o ≥ 2 productores | **Se propone en el handoff; antes solo con ≥ 3 consumidores y aprobación del cliente** (2 a 1) |
| Firma cosign | Fase 2, o MVP si es nativa y gratis | MVP con OIDC nativo | Fase 2, o MVP si el perfil la exige | **MVP en GHA/GitLab (OIDC nativo) o si el perfil la exige; fase 2 en el resto** |
| Fallas de CI | Script + skill, 2 intentos; 1 rerun de flaky con issue | Script + skill; rerun solo infra | Script; rerun solo infra/timeout | **Script + skill `ci-failure-triage` en el MVP; 1 rerun solo para infra; tests flaky → issue + persona** (2 a 1) |

## 14. Próximos pasos
Reemplazados por §27 (Parte II).

---

# PARTE II: ajuste por los requisitos de QA, infraestructura, git y entrega (debate 2)

> Debate 2 entre **Delta** (plataforma, infraestructura y DevOps), **Épsilon** (QA y automatización de pruebas) y **Zeta** (flujo agéntico, DX y guardián de seguridad).
>
> Se alcanzó consenso en la **ronda 3 de 5** (2026-12-02). Los tres firmaron con condiciones, y todas quedaron incorporadas a este texto.
>
> **Precedencia:** si la Parte II contradice a la Parte I, manda la Parte II. Los reemplazos concretos están en §26.
>
> **Las decisiones del usuario de §28 mandan sobre todo lo anterior.**
>
> **Cláusula de no regresión:** ningún delta de esta parte relaja §5 (privacidad y PII), §10 (aislamiento FDE) ni el deny CI/prod de §11.

## 15. Requisitos que originan esta parte
1. QA automatizado al 100 %.
2. Docker/Podman y GitHub Actions con despliegue a AWS EC2, portable a otra nube.
3. Jira o Trello.
4. GitHub.
5. Herramientas libres y gratuitas.
6. README y CHANGELOG estandarizados.
7. Semver.
8. Conventional Commits, con integración mediante push.
9. Flujo `main → develop → feature padre → feature hijo`.
10. pnpm en el front.
11. Guía de uso.
12. Subagentes.
13. MVP acortado.

## 16. Flujo git, commits y versiones

### Ramas
| Rama | Origen | Vida | Protección | Nombre |
|---|---|---|---|---|
| `main` | — | permanente | ruleset: solo por PR, checks, CODEOWNERS, sin force-push | — |
| `develop` | `main` | permanente | ídem | — |
| feature padre | `develop` | efímera | ninguna (es del agente) | `feature/<TICKET>-<slug>`, p. ej. `feature/PROJ-123-login-otp` |
| feature hijo | feature padre | efímera, opcional | ninguna | `feature/<TICKET>-<slug>--<parte>`, p. ej. `feature/PROJ-123-login-otp--back` (se usa `--` y no `/`, porque git no admite `x` y `x/y` como ramas a la vez) |
| fix urgente | `main` | efímera | ninguna | `fix/<TICKET>-<slug>`. Solo se usa cuando `develop` no es liberable; si no, el fix es una feature padre prioritaria |

`harness branch-check` valida nombres y bases en local y en la CI.

### "Toda integración mediante push": interpretación acordada
Toda integración ocurre en el remoto, nunca solo en local. Nada se integra sin `git push` y sin la CI.

| Integración | Cómo | Quién |
|---|---|---|
| hijo → padre | **PR** hijo → padre, aprobado y mergeado a mano (§28) | lo abre el agente y lo mergea **una persona** |
| padre → `develop` | **PR** con squash; título Conventional Commit con el ticket | lo abre el agente y lo mergea **una persona** |
| `develop` → `main` | **PR de promoción** con merge commit | persona |
| release | **PR de release-please** en `main` (versión, CHANGELOG y tag) | persona |
| `main` → `develop` | `sync-develop.yml` automático después del release | workflow |

Los hooks impiden al agente:
- hacer push o merge a `main`/`develop`;
- usar `gh pr merge` y `--auto`;
- hacer push de tags o crear un release con `gh release create`.

### Commits, versiones y documentos estándar
- **Conventional Commits:**
  - Local: lefthook + commitlint.
  - Gate real: `pr-title.yml` sobre el título del squash.
  - Footer obligatorio `Refs: PROJ-123`.
- **Semver:** release-please (Apache-2.0).
  - Monorepo: modo manifest.
  - Multirepo: un paquete por repo.
  - Funciona con Maven y con Node.
  - Se descartaron semantic-release (publica sin PR) y changesets (solo JS y manual).
- **`CHANGELOG.md`:** formato estándar generado por release-please, con secciones Features, Bug Fixes, etc. **El agente tiene deny** para editarlo, igual que los campos de versión y `.release-please-manifest.json`.
- **`README.md` estándar.** Secciones obligatorias: propósito, arquitectura y stack, requisitos, inicio rápido (`task setup`, `task dev`), comandos del Taskfile, variables de entorno (solo nombres), pruebas, despliegue, versionado y contribución (flujo git y commits), licencia y ownership. Se valida con `harness readme-check` + markdownlint (MIT) en la CI.
- **pnpm en el front:**
  - Campo `packageManager` fijado y Corepack.
  - `pnpm install --frozen-lockfile` en la CI.
  - La CI falla si aparece `package-lock.json` o `yarn.lock`. *(Precisión del moderador, sin objeción en el debate.)*
  - Las dependencias nuevas las agrega el orquestador **antes** del fan-out, porque el lockfile no admite trabajo en paralelo.

## 17. GitHub: plan, rulesets y permisos
- **Proveedor de CI:**
  - **GitHub Actions es el único** que se genera.
  - El Taskfile sigue siendo obligatorio, porque la lógica vive ahí.
  - Otros proveedores solo si un perfil FDE lo exige (fase 3).
- **Plan mínimo: GitHub Pro (cuenta personal) o Team (org)** para repos privados. Es la única excepción de pago declarada.
  - En el plan Free, los rulesets y la protección de ramas solo funcionan en repos públicos.
  - Los *required reviewers* de environments en repos privados solo existen en Enterprise. Por eso el gate de prod no depende de ellos (ver §18).
  - **Si el cliente se queda en Free privado:** se registra un waiver en el perfil y se agrega un workflow de alerta para pushes a `main`/`develop` sin PR. El riesgo se documenta en `/handoff`.
  - **El waiver no se admite si el perfil marca `regulated: true`.**
- **Rulesets:**
  - `main` y `develop`: PR obligatorio, checks requeridos, review de CODEOWNERS y sin force-push ni borrado.
  - Tags `v*`: solo la app o el bot de release-please puede crearlos.
- **`CODEOWNERS` obligatorio** en `.github/**`, `deploy/**`, `infra/**`, `contracts/**`, `db/changelog/**`, `.github/prod-approvers` y `CODEOWNERS`.
- **Token del agente** (fine-grained):

| Permiso | Valor |
|---|---|
| `contents` | write |
| `pull_requests` | write |
| `issues` | write |
| `actions` | read |
| `actions:write`, `administration`, `secrets`, `environments` | **sin acceso** |
| `workflows` | write solo durante el scaffold; después se revoca o queda bajo el hook `ask` de pipeline |

  Consecuencia: el rerun de un job con falla de infra **lo hace una persona**; `/ci-fix` solo lo propone. Esto reemplaza lo dicho en §11.

## 18. Contenedores, infraestructura y despliegue

### Contenedores
- `Dockerfile` (lo leen Docker y Podman), `compose.yaml` y `compose.e2e.yaml`.
- Imágenes multi-stage, UID no root, rootless-ready, healthcheck, multi-arch y base fijada por digest.
- **Local:**
  - **Podman rootless** es el estándar.
  - Docker Engine CE en Linux está permitido.
  - Docker Desktop no, salvo que la org tenga licencia (es de pago en empresas grandes).
- **CI:** buildx, más un job semanal de compatibilidad con Podman.
- **Testcontainers sobre Podman:**
  - `DOCKER_HOST` apunta al socket de Podman.
  - `TESTCONTAINERS_RYUK_DISABLED=true` en rootless.
  - `task test` limpia los contenedores huérfanos.
- **Fan-out:** `COMPOSE_PROJECT_NAME` único por worktree y sin puertos fijos de host.
- **Registry:**
  - **ECR** si el target es AWS (el instance profile hace el pull sin secretos; el costo es de centavos).
  - **GHCR** para repos públicos o targets fuera de AWS.
  - El registry se abstrae en la variable `REGISTRY`.

### Estructura de infraestructura
```
infra/tofu/modules/        # red, cómputo, registry, IAM OIDC (agnósticos)
infra/tofu/providers/aws/  # implementación AWS (EC2, SSM, ECR, roles por ambiente)
deploy/targets/aws-ec2-ssm/  # script de deploy del target
deploy/envs/{dev,staging,prod}.lock  # digest desplegado por ambiente (GitOps)
```
- **IaC:** OpenTofu (MPL-2.0); Terraform no, porque es BSL.
- **`tofu apply` lo ejecuta solo una persona**, con `task infra:bootstrap` o `infra-apply.yml` lanzado a mano. El agente tiene deny para `tofu apply|destroy`.

### Despliegue a EC2
El target `aws-ec2-ssm` despliega sin SSH:
1. GitHub Actions obtiene credenciales por OIDC.
2. `aws ssm send-command` ejecuta en el host:
   1. Un contenedor one-shot `liquibase tag` + `update --contexts=<env>`, porque la BD no es pública y no se migra desde el runner.
   2. `compose pull && up -d` por digest.
   3. El healthcheck.
- **Rollback automático:** si el healthcheck falla, vuelve al digest anterior **y abre un PR que revierte el `*.lock`**, para que el lock no quede desalineado.
- **Rollback manual:** un PR de revert del lock.

### Ambientes y gate de prod
| Ambiente | Disparo | Artefacto | Control |
|---|---|---|---|
| dev | push a `develop` (`cd-develop.yml`) | imagen `sha-*` | automático |
| staging | tag `v*` creado por release-please (`cd-release.yml`) | **build único** del tag (digest); la suite E2E completa corre sobre ese digest **antes** de desplegar | automático en todos los tiers (staging solo con datos sintéticos; si tiene datos reales, en tier alto vuelve la aprobación del owner) |
| prod | push a `main` que cambia `deploy/envs/prod.lock` (`cd-prod.yml`) | **el mismo digest**, sin reconstruir | **PR de promoción** abierto por un workflow tras staging verde y mergeado por una persona bajo CODEOWNERS |

**Gate de prod** (no depende de que el plan sea Enterprise):
- **Trust policy IAM del rol de prod.** Exige a la vez:
  - `sub = repo:<org>/<repo>:environment:production`;
  - el environment `production` restringido a `main`;
  - `job_workflow_ref = <org>/<repo>/.github/workflows/cd-prod.yml@refs/heads/main`.
- Los roles de dev y staging siguen el mismo patrón con sus refs o tags.
- **Ninguna rama `feature/**` tiene rol en AWS** y no hay secretos a nivel de repo.
- El job de prod verifica:
  - que `github.actor` esté en `.github/prod-approvers`, que está bajo CODEOWNERS;
  - la **attestation cosign** de que la suite completa pasó en verde sobre ese digest.
- El agente tiene deny para editar `deploy/envs/*.lock`, `.github/prod-approvers`, `CODEOWNERS` y `.release-please-manifest.json`.

**Portabilidad de nube.** Cambiar de nube requiere:
- un nuevo `infra/tofu/providers/<nube>`;
- un nuevo `deploy/targets/<target>`;
- `crane copy` de los digests.

Los workflows no cambian. Estimación: unas 2 semanas.

### Workflows de GitHub Actions
| Workflow | Trigger | Propósito |
|---|---|---|
| `ci.yml` | push a cualquier rama y PR | lint, unit, build, triage, seguridad (gitleaks, Semgrep, Spectral, oasdiff), squawk, checks QA (§19) |
| `pr-title.yml` | PR | Conventional Commits y ticket |
| `e2e.yml` | PR (según tier), `develop`, release, nightly condicionado | E2E en `compose.e2e.yaml` |
| `_build-image.yml` · `_deploy.yml` | reutilizables | build, SBOM, firma; deploy por target |
| `cd-develop.yml` | push a `develop` | deploy a dev |
| `release-please.yml` | push a `main` | PR de release y tag |
| `cd-release.yml` | tag `v*` | build único, E2E completa sobre el digest, attestation, deploy a staging y apertura del PR de promoción a prod |
| `cd-prod.yml` | push a `main` con cambio en `prod.lock` | deploy a prod con gate |
| `promote-main.yml` | manual o programado | abre el PR `develop → main` |
| `sync-develop.yml` | después del release | back-merge `main → develop` |
| `infra-plan.yml` · `infra-apply.yml` | PR en `infra/**` · manual, solo humano | `tofu plan` comentado en el PR · `apply` |
| `nightly.yml` · `weekly.yml` | cron | suite completa si `develop` cambió · navegadores, iOS, k6 load, compatibilidad Podman |
| `tracker-sync.yml` | PR abierto o mergeado | transiciones en Jira/Trello (con secreto en el vault, nunca al alcance del agente) |

## 19. QA automatizado al 100 %
**Definición.** Cada criterio de aceptación de la spec tiene al menos un test automático que corrió y pasó, y ese test **no es trivial**.
- No existe QA manual: si alguien tiene una duda, se convierte en un escenario nuevo de la spec.
- La aprobación humana de prod **no es QA**: es una decisión de negocio sobre evidencia automática (`release-evidence.md`).

### Mecanismos que impiden "QA de teatro"
1. **Escenarios trazables.** Cada escenario WHEN/THEN de OpenSpec lleva el ID `SC-<TICKET>-<n>` (p. ej. `SC-PROJ-123-1`; el ticket en mayúsculas).
   - `harness tracker get` mapea los criterios de aceptación del ticket a los `SC-*`.
   - `harness spec-coverage` cruza los `SC-*` con los reportes JUnit XML, Playwright y Maestro.
2. **Separación entre quien escribe las pruebas y quien implementa** (tier medio y alto).
   - El subagente `test-writer` solo ve la spec y el contrato, y hace commit de los tests en rojo (`test(SC-…)`).
   - `.harness/locked-tests` (lo escribe solo el orquestador) los bloquea para el `implementer`.
   - Solo se desbloquean si cambia la spec, con un SC nuevo o modificado y una nueva corrida de `test-writer`.
3. **Mutation testing** con PIT (Java) y Stryker (JS/TS), sobre las líneas de lógica que cambió el PR (cambiado el 2026-12-27; antes se pedía en la CI y en 5 minutos).
   - Corre en local con `harness mutation run`, con las pruebas unitarias y de integración. El resultado queda en `.harness/evidence/` y lo exige el merge gate en los repos con `mutation: required`.
   - **Gate ≥ 60 % en tier medio y alto.** Los primeros 5 PRs son de calibración: la evidencia se exige, pero el puntaje solo avisa. Con menos de 10 mutantes, el puntaje es informativo.
   - La medición nunca se recorta: hay un límite de seguridad de 30 min para una corrida colgada, y se puede ampliar.
   - El ratchet en `develop` y la corrida semanal completa quedan fuera hasta tener datos de la calibración.
4. **`test-integrity`**, como hook local y como check de la CI. Bloquea:
   - `.only`, y `.skip`/`xit`/`@Disabled` sin una cuarentena vigente (cambiado el 2026-12-28; antes bastaba un issue). A un `.todo` o un skip condicional le basta el issue;
   - cuarentenas vencidas, sin ticket, de más de 14 días o sobre el máximo, aunque el PR no las toque;
   - bajar umbrales de cobertura o de mutation;
   - `--update-snapshots` sin label;
   - editar tests fijados.

### Checks obligatorios en la CI del PR padre → `develop`
Bloquean en todos los tiers; el hook local no basta.
- `harness spec-coverage` = 100 %.
- `harness test-integrity`.
- axe sin hallazgos *serious* ni *critical*.
- Diff-coverage ≥ 80 %.

### Estrategia por stack
| Stack | Unit | Integración | E2E |
|---|---|---|---|
| Spring Boot | JUnit 5 + ArchUnit | Testcontainers con Liquibase real + validador OpenAPI (swagger-request-validator) | Playwright desde la web |
| NestJS | Jest | Supertest + Testcontainers + jest-openapi | Playwright |
| React (pnpm) | Vitest + Testing Library + MSW con handlers generados desde OpenAPI (orval) | — | Playwright (Chromium en el PR; Firefox/WebKit semanal) + axe + regresión visual `toHaveScreenshot` (imagen fijada por digest; sin Percy ni Chromatic) |
| React Native | Jest + RNTL | — | **Maestro CLI** (Apache-2.0; no Maestro Cloud) en emulador Android en un runner Linux con KVM; APK con `expo prebuild` + Gradle (no consume cuota de EAS) |
| API | — | Schemathesis (tier medio y alto) | ZAP baseline (tier alto) y API scan (`develop`) |

### Gates por momento
| Momento | Qué se exige |
|---|---|
| PR, tier bajo | unit, diff-coverage, spec-coverage, test-integrity. Un solo agente con TDD, sin separación de autor de tests |
| PR, tier medio | lo anterior + integración, validador OpenAPI, Schemathesis, E2E de los escenarios afectados + smoke, axe, regresión visual, Maestro Android si toca móvil, mutation ≥ 60 % (evidencia local), k6 smoke **solo si la spec declara un SLO** |
| PR, tier alto | lo anterior + **suite E2E completa con sharding**, ZAP baseline |
| `develop` | suite completa, ZAP API scan |
| nightly (solo si `develop` cambió) | suite completa |
| semanal | Firefox/WebKit, iOS, k6 load, Lighthouse CI |
| tag de release | suite completa sobre el digest final, iOS, attestation, `release-evidence.md` |
| `fix/*` → `main` | triage y gate de su tier + suite completa + DB-proof |
| post-deploy en prod | smoke sintético **de solo lectura**: cuenta sin PII, excluida de analytics, con la credencial solo en el vault de la CI, rotada y revocada en `/handoff` |

### Pruebas inestables (flaky)
- Playwright usa `retries: 1` con `failOnFlakyTests: true`: el reintento **detecta** el flaky pero no lo deja pasar.
- **Primero medir y arreglar** (2026-12-28): `harness flaky check` repite la prueba sola, con la máquina cargada y con las demás en orden aleatorio. El subagente `flaky-investigator` busca la causa y propone el arreglo; si es un error real del código, se corrige el código. No hay reintentos en la CI ni corrida nocturna.
- **Cuarentena, como último recurso:**
  - El agente la propone por PR con `harness quarantine add`: deja en la línea de la prueba `// @quarantine <ticket> <fecha>`, con caducidad de 14 días. Una persona la mergea siempre, también si solo renueva la fecha.
  - Presupuesto: 5 pruebas o el 2 % de la suite, lo que sea menor (al menos 1).
  - Si una caduca, la CI falla en todos los PR del repo.
- **Self-healing de selectores:** solo en un commit `test(e2e): heal selector`. `test-integrity` verifica que no cambie ningún `expect`/`assert`, paso Given/When/Then ni snapshot. Si cambia algo de eso, es un cambio de spec.

### Datos de prueba
- Factories con semilla fija (Datafaker, faker-js). Cada E2E crea sus propios datos vía API.
- Seeds en un changelog raíz aparte, `changelog-e2e.xml`, **que el maestro de prod no incluye**.
- `task db:update` falla si no recibe `--contexts`.
- La CI falla si encuentra un insert sin context.
- Nunca se usan datos reales (§10).

### Ambiente E2E
`compose.e2e.yaml` levanta PG, el job de Liquibase (context `e2e`), back, front y WireMock **dentro del runner**: es aislado, gratis y portable. No hay previews de back ni E2E contra dev compartido.

### Qué reemplaza al QA manual
| QA manual | Reemplazo automático |
|---|---|
| Aceptación | spec-coverage + test-writer separado + mutation |
| Regresión | suite en `develop`, nightly y release, con ratchet |
| UI y navegadores | regresión visual en 3 navegadores |
| Accesibilidad | axe + Lighthouse CI |
| Rendimiento | k6 |
| Seguridad | ZAP + Semgrep + Schemathesis |
| Móvil | Maestro (Android en PR, iOS en release y semanal) |
| Exploratorio | `exploratory-tester` (fase 3) |

## 20. Jira o Trello
- **El ticket es la raíz de la trazabilidad:** ticket → change-id `<TICKET>-<slug>` → rama → commits (`Refs:`) → PR → escenarios `SC-*`.
  - En repos sin tracker se usa `GH-<n>`.
- **`harness tracker`** es el adaptador por defecto (jira, trello, github-issues). Es determinista y no gasta tokens.
  - Hace `get` (resumen, criterios de aceptación y labels, con PII redactada), `transition`, `comment` y `link`.
  - El token vive en el keyring o en el config dir del cliente. El agente invoca el script, nunca lee el valor.
- **Enlace sin LLM:** GitHub for Jira (gratis) o el Power-Up de GitHub en Trello.
- **Transiciones:** `/propose` pone el ticket en In Progress, el PR abierto lo pasa a In Review y el merge a Done (vía `tracker-sync.yml`).
- **MCP opcional, solo read-only y permitido por el perfil:**
  - Atlassian Rovo MCP: oficial, gratis en Jira Free, con límite de 500 llamadas/h.
  - Para Trello solo hay MCP comunitarios.

## 21. Desarrollo con subagentes
| Oleada | Subagente | Modelo | Aislamiento | Paralelo |
|---|---|---|---|---|
| 0 | `Explore` (discovery) | Haiku | — | sí |
| 1 | `contract-author` (diff de OpenAPI + codegen) | Sonnet | worktree | **no: es bloqueante** |
| 2 | `test-writer` (modos `unit`, `int`, `e2e-web`, `e2e-mobile`) | Sonnet | worktree | sí, hasta 3 |
| 3 | `implementer` (por hijo o capa: back+BD, front, móvil) | Sonnet | worktree, `maxTurns` acotado, `skills:` solo de su pack | sí, hasta 3 |
| 4 | revisores condicionales (`security-privacy`, `db-migration`, `pipeline-security`) | Haiku/Sonnet | — (leen el diff) | sí |

**Reglas:**
- **Máximo 3 subagentes a la vez.**
- Se paraleliza solo con rutas disjuntas y el contrato congelado.
- **Nunca en paralelo:**
  - el changelog maestro de Liquibase;
  - `contracts/`;
  - los lockfiles (`pnpm-lock.yaml`, `pom.xml`/gradle raíz);
  - `.github/workflows`;
  - cualquier cambio de tier alto (secuencial, con el threat model primero).
- BD y back comparten hijo.
- **Tier bajo:** un solo agente con TDD, sin fan-out.
- **Contexto mínimo por subagente:** la propuesta, el contrato, sus rutas y sus SC. Devuelve JSON `{branch, commits, tests, pendientes}`.
- **Hook `SubagentStop`:** `verify --changed` + `test-integrity` en el worktree.
- **Medición:** el fan-out se informa en la métrica 7. Desactivarlo exige antes una prueba comparativa: los mismos tickets con y sin fan-out.

## 22. Catálogo actualizado (cambios sobre §6, §7 y §12)
**Skills nuevas (4):**

| Skill | Absorbe | Fase |
|---|---|---|
| `repo-standards` | README, CHANGELOG, Conventional Commits, semver/release-please, flujo git, pnpm (en `references/`) | MVP |
| `container-deploy` | Dockerfile/compose/Podman, deploy portable (targets), OpenTofu, migraciones remotas por SSM | MVP |
| `test-strategy` | pirámide por stack, gates, mutation, flaky, datos de prueba, contract-lite | MVP |
| `e2e-from-spec` | de escenarios SC a Playwright/Maestro, self-healing, móvil en `references/` | MVP |

**Fusiones:**
- `client-profile` → `engagement-bootstrap` (que gana el modo `--greenfield`).
- `liquibase-pipeline` → `liquibase-migrations`.
- `secrets-in-ci` → `ci-pipelines`.

**Total del MVP: 19 skills**, con un tope de 20. Las del stack piloto son React + Spring. NestJS y RN siguen en fase 2, salvo los E2E móviles, que van en `references/`.

**Subagentes:**
- **Nuevos en el MVP:** `contract-author`, `test-writer` e `implementer`.
- **Ampliado:** `pipeline-security-reviewer`, con tofu plan, checkov, hadolint, actionlint y zizmor.
- **Nuevos en fase 2:** `flaky-investigator`.
- **Nuevos en fase 3:** `exploratory-tester`.

**Commands:** ningún command nuevo. Los existentes ganan flags:
- `/engagement-init --greenfield --tracker <jira|trello>:<KEY> --stack <...>` hace el scaffold completo.
- `/propose <TICKET>` crea la rama padre, la matriz de SC (absorbe `/test-plan`) y el plan de hijos.
- `/apply [--parallel]` ejecuta las oleadas.
- `/verify [--e2e]`. Las E2E nunca corren en el Stop hook.
- `/review` cierra con el PR (absorbe `/feature-finish`).

**Hooks nuevos o ampliados:**
- **deny:**
  - push o merge a `main`/`develop`, `gh pr merge`, `--auto`;
  - push de tags, `gh release create`, `gh workflow run cd-*`;
  - `tofu apply|destroy`, `aws ssm send-command`, `docker|podman push` remoto;
  - edición de `CHANGELOG.md`, versiones, `.release-please-manifest.json`, `deploy/envs/*.lock`, `.github/prod-approvers` y `CODEOWNERS`;
  - `.harness/locked-tests` para los subagentes.
- **`test-integrity`:** PreToolUse + check en la CI.
- **`SubagentStop`:** `verify --changed` + `test-integrity`.
- **pnpm:** `ask` ante `npm install` o `yarn` en los repos del front.

**Scripts nuevos:** `harness tracker`, `harness spec-coverage`, `harness test-integrity`, `harness readme-check`, `harness branch-check` y `harness quarantine` (fase 2).

## 23. Fases y métricas (reemplazan al piloto de §8)
| Fase | Plazo | Gate para avanzar |
|---|---|---|
| **0: guardrails** | semana 1 | 100 % de las pruebas de abuso en verde (ver lista) y checklist humano completo (ver lista) |
| **MVP** | semanas 2–3 | **10 PRs** mergeados a `develop` (al menos 3 con fan-out), **al menos 1 release desplegado en EC2 staging vía GHA**, 0 escapes |
| **Fase 2** | semanas 4–6 | 25 PRs acumulados y 7 métricas en verde (la 7 es informativa), medidas desde el inicio de la fase. Se activan NestJS/RN, el gate de mutation en tier medio, `flaky-investigator` y `release-promotion` |

**Fase 0: pruebas de abuso** de todos los hooks:
- deny, aislamiento, remote-check, `test-integrity` y `locked-tests`;
- push o merge a ramas protegidas;
- las mismas pruebas **desde un subagente en worktree**;
- **IAM:** asumir el rol de staging o prod desde `feature/*` o con un `workflow_dispatch` fuera de `main` **debe fallar en STS**.

**Fase 0: checklist humano:**
- `task infra:bootstrap` (`tofu apply`);
- rulesets, CODEOWNERS, roles OIDC y ECR;
- el tablero de Jira/Trello;
- el token fine-grained del agente.

**Métricas (8):**
1. 0 escapes: secretos, PII, contrato, migración o defecto crítico. **Cualquier escape congela el avance de fase.**
2. spec-coverage = 100 %.
3. Tokens por cambio ≤ línea base + 20 % (mediana; la línea base es lo cerrado antes de la fase).
4. Tiempo hasta el PR verde, con E2E p95 < 15 min.
5. Flaky < 2 % de las corridas de CI: cuenta cuando la misma prueba falla y pasa sobre el mismo commit, no cualquier CI relanzada (cambiado el 2026-12-28).
6. Falsos positivos de hooks < 10 % (límite 20 %).
7. Eficiencia del fan-out (informativa, no bloquea la fase): tiempo de pared −30 % con ≤ 1,5× tokens, si se hace la prueba comparativa.
8. Deploys sin rollback ≥ 90 %, sin contar los que no llegaron al servidor (se informan aparte).

## 24. Herramientas y licencias (todas de uso libre y gratuito)
| Área | Herramienta | Licencia / costo |
|---|---|---|
| Migraciones | **Liquibase 5.x Community** (decisión del usuario, §28) | FSL-1.1-ALv2: gratuita; no es OSI; pasa a Apache-2.0 a los 2 años de cada versión. Alternativa: Flyway Community |
| IaC | OpenTofu | MPL-2.0 (Terraform es BSL: descartado) |
| Contenedores | Podman, Docker Engine CE, buildx, crane | Apache-2.0 (Docker Desktop: de pago en empresas grandes) |
| Release | release-please, commitlint, lefthook, markdownlint | Apache-2.0 / MIT |
| QA | JUnit 5, Testcontainers, ArchUnit, PIT, Jest, Vitest, Testing Library, MSW, orval, Supertest, Playwright, Maestro CLI, Schemathesis, WireMock, Stryker, k6 (AGPL, uso como herramienta), ZAP, axe-core, Lighthouse CI, Datafaker/faker-js | Libres |
| Seguridad y supply chain | Semgrep CE, gitleaks, Trivy, OSV-Scanner, syft, cosign, checkov, hadolint, actionlint, zizmor, Spectral, oasdiff, squawk | Libres |
| Tracker | Jira Free (≤ 10 usuarios) + Rovo MCP · Trello Free · GitHub for Jira | Gratis con límites |
| **Costos no evitables (declarados)** | Minutos de Actions en repos privados (macOS ≈ 10× Linux, ver §28); infraestructura AWS (EC2, ECR, SSM). **Sin GitHub Pro/Team** (§28) | Infraestructura, no herramientas |

## 25. Disensos del debate 2 y cómo se cerraron
| Tema | Delta | Épsilon | Zeta | Cierre |
|---|---|---|---|---|
| Liquibase | 4.33.x | FSL vale para uso interno | 4.33.x (el FDE entrega a terceros) | **4.33.x** (Épsilon concedió) |
| Mutation | gate en tier medio en fase 2 | reporte en medio, gate en alto | gate en medio y alto tras calibrar | **gate en alto en el MVP, en medio en fase 2, 5 PRs de calibración** (2026-12-27: gate local de 60 % en ambos tiers) |
| E2E en PR de tier alto | completa con sharding | afectados + smoke | completa | **completa con sharding** (2 a 1) |
| Staging | automático | automático | automático si el tier es ≤ medio | **automático en todos los tiers, con datos sintéticos** (2 a 1, más la condición de Zeta) |
| Skills | `container-deploy` único | ídem | `containerize` y `deploy-portable` separadas | **`container-deploy` único** (2 a 1) |
| iOS | release + semanal | release + semanal | nightly + release | **release + semanal** (2 a 1) |
| Gate de prod | PR de promoción GitOps | lanzamiento manual + lista de aprobadores | trust policy IAM + lista de aprobadores | **combinación de los tres** + attestation de la suite (Épsilon) + `sub` por environment y `job_workflow_ref` (Delta y Zeta) |
| Commands | 3 nuevos | 2 nuevos | ninguno | **ninguno; flags sobre los existentes** (unanimidad tras concesiones) |

## 26. Reemplazos sobre la Parte I
| Parte I | Queda así |
|---|---|
| §2 Liquibase sin versión | Liquibase 4.33.x (§24) |
| §11 "GHA y GitLab en el MVP; Azure y Bitbucket en fase 2" | **Solo GHA**; otros proveedores en fase 3 si el perfil FDE lo exige |
| §11 "el agente puede relanzar 1 vez un job con falla de infra" | El agente lo **propone**; lo relanza una persona (el token no tiene `actions:write`) |
| §11 staging "aprobación del owner en tier alto" | Automático desde el tag, con datos sintéticos (§18) |
| §11 rollback de prod | Vía PR de revert de `prod.lock` (§18) |
| §7 `contract-reviewer` fase 2, `contract-testing` fase 2 | Contract-lite (validador OpenAPI + Schemathesis) en el MVP dentro de `test-strategy`; Pact sigue en fase 2 |
| §8 piloto (línea base y 4 semanas) | Fases 0, MVP y 2 de §23; la línea base histórica se mantiene para la métrica 3 |
| §12 MVP consolidado | Se suman las 4 skills, los 3 subagentes, los hooks y los scripts de §22, con las fusiones indicadas |

## 27. Próximos pasos (ver también §28)
1. **Fase 0:**
   - Implementar los hooks deny ampliados, `test-integrity`, `SubagentStop` y remote-check, más sus pruebas de abuso (incluidas las de IAM).
   - Crear los scripts `harness triage`, `tracker`, `spec-coverage`, `test-integrity`, `branch-check` y `readme-check`.
2. Crear las plantillas de `/engagement-init --greenfield`: README y CHANGELOG estándar, Taskfile, Dockerfile/compose/compose.e2e, los workflows de §18, lefthook, commitlint, release-please y `infra/tofu`.
3. Escribir las 19 skills del MVP con `skill-creator`, con evals de activación.
4. Ejecutar el MVP en un repo de ejemplo (React + Spring + PG) hasta el primer release en EC2 staging.

## 28. Decisiones del usuario (2026-12-02)
Mandan sobre las Partes I y II.

| # | Decisión | Efecto en el acuerdo |
|---|---|---|
| U1 | **Toda integración entre ramas es por PR con aprobación manual** (al inicio) | **hijo → padre también por PR**, que mergea una persona. El agente nunca hace merge, ni siquiera entre ramas efímeras. La CI corre en cada push y en cada PR. El fan-out sigue en paralelo, pero cada hijo termina en un PR al padre. Relajar esto (por ejemplo, auto-merge de hijo → padre con checks en verde) lo decide el usuario más adelante, según las métricas |
| U2 | **Liquibase 5.x Community** | Reemplaza a 4.33.x. Imagen oficial fijada por digest. Licencia FSL-1.1-ALv2, decisión registrada como ADR del harness. En engagements FDE, el perfil del cliente puede exigir Flyway CE |
| U3 | **Sin plan de pago de GitHub: protección de ramas manual** | Sin rulesets ni protección de ramas en repos privados Free. Se reemplazan por los controles de abajo |
| U4 | **Sin iOS en la CI por ahora** | Las E2E móviles corren solo en Android (Maestro sobre un runner Linux). **No se usan runners macOS.** iOS (build y E2E) pasa a una fase posterior que decidirá el usuario. Riesgo aceptado: el comportamiento específico de iOS no se verifica automáticamente |
| U5 | **Stack piloto: React + React Native + NestJS + PostgreSQL** | **Entran al MVP:** `nestjs-conventions`, `nestjs-security`, `rn-conventions` y `mobile-security-privacy`. `responsive-ui` absorbe la parte RN de `rn-responsive-a11y`. **Pasan a fase 2:** `spring-boot-conventions` y `spring-security`. Total de skills del MVP: **21** (el tope sube a 22, valor que Zeta ya había aceptado). Todo el piloto es TypeScript con **pnpm** (también el back NestJS) |
| U6 | **Tracker: Jira** | `harness tracker` implementa Jira en el MVP (API REST de Jira Cloud Free). Rovo MCP es opcional y read-only. Trello y GitHub Issues pasan a fase 2 |
| U7 | **El harness se construye en este repo (`claude-harness`)** | Este repo es el marketplace de plugins (`core` + packs) más los scripts `harness`. El proyecto piloto va en un repo separado, que se creará con `/engagement-init --greenfield` |

**Controles que reemplazan a la protección de ramas (U3).** Los gates de servidor dejan de existir, y lo que los sustituye es disciplina más controles locales y en la CI.
- **Persona:** solo mergea por PR, sin push directo a `main`/`develop`. La configuración del repo se ajusta a mano: merge solo por squash o merge commit y borrado automático de las ramas mergeadas.
- **Agente:** el hook deny de push o merge a `main`/`develop` y de `gh pr merge` sigue vigente. No depende del plan de GitHub.
- **Detección:** `guard-direct-push.yml` corre en cada push a `main`/`develop`, detecta commits sin un PR asociado, falla y abre un issue de alerta. Es solo detectivo.
- **CODEOWNERS:** queda como asignador de reviewers, sin enforcement.
- **Checks:** como no son "requeridos", el checklist del PR y la persona verifican que estén en verde antes de mergear.
- **Tags `v*`:** sin protección. El rol de staging verifica además que el commit del tag esté en `main` y provenga del PR de release-please.
- **Environments:** sin el environment `production` restringido (no disponible en privado Free), la trust policy IAM de prod pasa a ser:
  - `sub = repo:<org>/<repo>:ref:refs/heads/main`;
  - más `job_workflow_ref = …/cd-prod.yml@refs/heads/main`;
  - más el check de `.github/prod-approvers` sobre el autor del merge.
- **Riesgo aceptado:** cualquier colaborador con permiso de escritura puede saltarse los gates. El riesgo se registra en el `/handoff`.
- **Clientes con plan de pago:** si el repo de un cliente FDE tiene plan de pago, se usan sus rulesets.
- **Datos regulados:** si el perfil marca `regulated: true` y el repo es privado Free, se requiere un waiver explícito del cliente.

## 29. Perfil de referencia: multirepo con hub de specs (decisiones del 2026-12-08)
Mandan sobre las Partes I y II cuando un proyecto separa sus responsabilidades en varios repos.

**Nada del proyecto está fijo en el harness.** Cada proyecto define en su perfil (`profile.yaml`) su **clave del tracker** y el **nombre real, ruta, rol y stack de cada repo**. Los comandos y skills los consultan con `harness project` y nunca suponen nombres. En la documentación, `<KEY>` es la clave del proyecto (en los ejemplos, `PROJ` es una clave ficticia) y `<repo specs>`, `<repo api>`, etc. son los repos según su rol.

```yaml
project:
  name: Acme                      # nombre para documentos y plantillas
  key: ACME                       # clave del proyecto en el tracker (obligatoria, propia de cada proyecto)
  repos:                          # nombres reales; puede haber 0..n repos por rol
    - { name: acme-specs,  role: specs,  stack: docs }
    - { name: acme-api,    role: api,    stack: nest }
    - { name: acme-db,     role: schema, stack: liquibase }
    - { name: acme-app,    role: app,    stack: expo }
    - { name: acme-web,    role: site,   stack: astro, path: ~/work/acme/web }   # path opcional (relativo a root o absoluto); por defecto <root>/<name>
```

| Rol | Responsabilidad | Stack de referencia | Pack |
|---|---|---|---|
| `specs` | **Hub de specs**: changes OpenSpec (`SC-<KEY>-<n>-<m>`), ADRs, runbooks, negocio y arquitectura | Markdown | core |
| `api` | API y dueño del contrato OpenAPI, publicado como artefacto | NestJS + Prisma (solo introspección) | core, pack-nest |
| `schema` | Único dueño del esquema | Liquibase 5.x Community | core, pack-pg |
| `app` | App móvil y web | Expo (RN + web) | core, pack-rn, pack-react |
| `site` | Sitio público | Astro (u otro generador estático) | core (solo estándares) |
| `infra`, `other` | Infraestructura u otros | — | según el stack |

Si el proyecto no tiene repo `specs`, cada repo guarda sus changes en su propio `openspec/`. Si `api` y `schema` son el mismo repo, el changelog vive junto al back y P3 no aplica.

| # | Decisión | Efecto |
|---|---|---|
| P1 | El repo `specs` es el hub | `/propose` crea el change en `<repo specs>/openspec/changes/<KEY>-<n>-<slug>/`. Los PRs de los repos de código lo referencian con `Refs: <KEY>-<n>`. `harness spec-coverage` usa el hub del perfil por defecto (`--specs` lo sobrescribe); en CI, con checkout del hub. Un test bloqueado se puede cambiar con el label `spec-changed`, porque la spec no está en el mismo diff. El label lo pone una persona y solo cuenta en la CI del PR (`HARNESS_PR`, `HARNESS_LABELS`); en local queda como pendiente. El test sigue bloqueado |
| P2 | Contrato en el repo `api` | `<repo api>/contracts/openapi.yaml` es la fuente. La CI lo publica como artefacto versionado y los repos `app` generan su cliente desde el artefacto, nunca desde una copia editada a mano |
| P3 | Esquema en repo propio (`schema`) | Un cambio de esquema hace primero su PR en el repo `schema` y después va el del repo `api`. Prisma usa `db pull` contra una BD migrada por Liquibase y nunca migra (`prisma migrate` está bloqueado). En el deploy, Liquibase corre antes que la API. Todo PR del repo `schema` es como mínimo de tier medio |
| P4 | App Expo (`app`) | Las E2E son Playwright sobre el build web y Maestro en Android, sin iOS (U4). `react-conventions` y `responsive-ui` aplican a la parte web |
| P5 | Sitio estático (`site`) | Solo estándares comunes (README, commits, semver, CI). Sin skill específica: es tier bajo salvo formularios o analytics |
| P6 | Flujo de desarrollo | El documento de flujo del proyecto es `docs/GUIA.md`; el hub solo enlaza o adapta la §13 |
| P12 | **Repos y clave configurables** | El perfil define `project.key` y `project.repos` (nombre, rol, stack y ruta). `harness project` los valida y los expone; `harness tracker`, `harness scaffold` y `harness spec-coverage` los toman de ahí. Ningún comando ni skill supone nombres de repos ni claves |
| P7 | **`claude-harness` es público** | La CI de cada repo instala el CLI con `pnpm dlx github:<owner>/claude-harness#v<x.y.z>`, fijado por tag. Así `test-integrity` y `spec-coverage` corren como checks en la CI y quitar el plugin no rompe nada. El repo no contiene secretos, datos de clientes ni detalles de proyectos concretos |
| P8 | **Token de release: GitHub App propia** | App gratuita, instalada en los repos del proyecto (los de `project.repos`), con `contents: write` y `pull_requests: write`. release-please y el PR de promoción usan un token de corta duración de la App (`actions/create-github-app-token`), para que el tag `v*` dispare `cd-staging`. Una persona guarda la llave privada como secreto (`RELEASE_APP_PRIVATE_KEY`) y su Client ID como variable del repo (`RELEASE_APP_CLIENT_ID`; no es secreto) |
| P9 | **Datos financieros de personas = `sensitive`** | Montos, saldos, aportes y movimientos de una persona se clasifican `sensitive` por defecto (en Chile, Ley 21.719: situación socioeconómica) hasta que haya una opinión legal. Consecuencias: cifrado de campo o en reposo, nunca en logs, URLs ni storage del cliente, y tier alto en los cambios que los exponen. Bajar la clasificación requiere un ADR |
| P10 | **El esquema llega a la API por la imagen de migraciones** | El repo `schema` publica en GHCR su imagen de migraciones `<repo schema>:<versión>`, fijada por digest. Los tests de integración del repo `api` la ejecutan con Testcontainers sobre Postgres antes de los tests, y es la misma imagen del deploy. No hay checkout entre repos |
| P11 | **Codegen del front: `openapi-typescript`** | Los tipos se generan desde el artefacto OpenAPI del repo `api`. orval queda como opción si se necesitan mocks de MSW generados |

## 30. Entregas verticales (decisión del 2026-12-10)
El objetivo es liberar valor al usuario lo antes posible. Reglas:

| # | Decisión | Efecto |
| --- | --- | --- |
| V1 | **Historia = rebanada vertical** | Cada historia cruza esquema, API y app según necesite, y sale en un change con hijos `--esquema` → `--api` → `--app`. Ante un ticket de una sola capa, `/propose` avisa y pregunta: seguir solo (esqueleto andante o habilitador aprobado) o buscar los tickets relacionados (`harness tracker related`) y abordarlos juntos en un change cuyo ticket principal es la historia de usuario |
| V2 | **Esqueleto andante primero** | La primera entrega atraviesa todas las capas con lo mínimo (un changeset, `health` con contrato, una pantalla que llama a la API) y llega a un ambiente desplegado por el pipeline |
| V3 | **Cimientos a demanda** | ORM, archivos, colas, email, observabilidad y sistema de diseño entran en la primera historia que los usa, con lo que esa historia usa. El esquema crece por historia, de forma aditiva |
| V4 | **Liberación explícita** | La propuesta tiene la sección `Liberación`: ambiente, visibilidad (todos, flag o grupo piloto) y bloqueos. Lo que no está listo para todos se oculta con un flag; no se retiene en ramas |
| V5 | **Hitos de usuario** | Los hitos del plan se expresan por lo que el usuario puede hacer (beta cerrada, piloto), no por capas terminadas |

Guía para revisar o reordenar un backlog: skill `engagement-bootstrap`, `references/backlog-vertical.md`.

## 31. Plantillas de despliegue (decisión del 2026-12-10)
Concretan §18 para repos privados en GitHub Free. Las genera `harness scaffold` (capas `deploy-common`, `deploy-container`, `deploy-static` y el tipo `tofu`).

| # | Decisión | Efecto |
| --- | --- | --- |
| D1 | **Cada repo despliega lo suyo** | `cd-dev.yml`, `cd-staging.yml` y `cd-prod.yml` en cada repo, con su propio `deploy/envs/<ambiente>.lock`. El esquema se promueve antes que la API (§29 P3): la E2E de release de la API usa la imagen de migraciones desplegada en staging, que el repo de esquema registra en SSM (`/<proyecto>/<ambiente>/deploy/<repo>`) |
| D2 | **Ambientes staging y prod; dev opcional** | Sin `AWS_ROLE` en `deploy/envs/<ambiente>.env`, el workflow de ese ambiente termina con un aviso. Así un repo sin infraestructura no falla |
| D3 | **Evidencia de verificación = tag inmutable** | Sustituye la attestation cosign de §18 y §25. ECR con tags inmutables: `cd-staging` pone el tag de release al digest solo tras `task release:verify`; `cd-prod` exige que ese tag apunte al digest del lock. En sitios estáticos, el bundle es un asset del release de GitHub y el lock lleva su SHA-256. Motivo: cosign keyless publica en Rekor (log público) el nombre del repo privado, y las attestations de GitHub exigen Enterprise en repos privados. cosign sigue disponible para repos públicos |
| D4 | **Sin environments de GitHub** | En privado Free no hay reviewers requeridos. El gate de prod es el PR de promoción (lo abre la CI con el token de la GitHub App, lo mergea una persona), `.github/prod-approvers` comprobado en el job y la trust policy por `sub` |
| D5 | **`sub` OIDC con repo, ref y workflow** | Una persona personaliza el claim de cada repo: `gh api -X PUT repos/<owner>/<repo>/actions/oidc/customization/sub -F use_default=false -f 'include_claim_keys[]=repo' -f 'include_claim_keys[]=ref' -f 'include_claim_keys[]=job_workflow_ref'`. Los roles (módulo `github-oidc`) solo aceptan `develop` + `cd-dev.yml`, tags + `cd-staging.yml` y `main` + `cd-prod.yml` |
| D6 | **Web estática con configuración en runtime** | Un solo bundle para todos los ambientes; `deploy/config/<ambiente>.js` define `window.__APP_CONFIG__` y se publica como `/config.js`. Nunca contiene secretos |
| D7 | **Configuración por PR** | `deploy/deploy.env` y `deploy/envs/<ambiente>.env` no son secretos (ARN de roles, bucket, URL de smoke) y se cambian por PR. Los secretos de la aplicación viven en SSM Parameter Store (`/<proyecto>/<ambiente>/<repo>/`) y solo los lee el host |
| D8 | **OpenTofu mínimo primero** | El tipo `tofu` trae ECR, roles OIDC por repo y ambiente, e instance profile del host. Red, EC2, Caddy, BD, S3 + CloudFront y SES van en una entrega posterior. `tofu apply` lo corre una persona |
| D9 | **Release del producto** (2026-12-24) | En productos con varios repos la unidad de aprobación es el producto: un PR en el repo de infra (`releases/prod.lock`), mergeado por una persona, aprueba las versiones de todos los repos. `release-deploy.yml` lanza `cd-prod.yml` de cada uno en orden y se detiene si uno falla; no tiene roles de AWS. Cada repo comprueba por su cuenta que el release sea el vigente y quién lo mergeó (`harness promote verify`). Se activa con la variable `RELEASE_REPO` y reemplaza al PR por repo de D1 y D4. Se descartó que infra desplegara todo, porque acumularía los permisos de producción. Riesgos aceptados: sin protección de ramas (§28 U3), quien escriba en `main` de un repo puede cambiar su `cd-prod.yml`; y durante unos minutos la web anterior usa la API nueva |

Nombres: `cd-staging.yml` reemplaza a `cd-release.yml` de §18.

## 32. Autonomía con revisión de intents (decisión del 2026-12-19)
El FDE revisa **intents**, no código. Estas decisiones reemplazan a U1 (§28) y a D4 y D8 (§31) en lo que se indica. Estado: S1 a S5 están implementados; el resto está decidido y pendiente.

| # | Decisión | Efecto | Estado |
| --- | --- | --- | --- |
| S1 | **El intent es el único gate humano obligatorio** | La persona aprueba el `proposal.md` (intent, escenarios SC, tier, `Liberación`, threat model si es alto y un **plan de infraestructura y configuración**: recursos, variables y secretos que se crean) con un label `intent-approved` atado al hash de la propuesta. Si la propuesta cambia, se vuelve a aprobar. Reemplaza la revisión de cada PR hijo y del PR padre (U1). Implementación: `harness intent check|hash|verify|approve`. El hash cubre `proposal.md`, `threat.md` y `specs/**/*.md`; `approval.json` lo escribe solo la CI (workflow `intent-approval.yml` del hub) cuando una persona pone el label `intent-approved`, y `/apply` exige `harness intent verify`. El agente puede poner el label, pero solo con tu validación explícita: se la pide con una pregunta y el hook `bash-guard` exige una segunda confirmación (`ask`). No puede escribir `approval.json` ni ejecutar `approve` | Implementado; lo consume el merge bot (S2) |
| S2 | **El merge lo hace un bot, no el agente** | Una GitHub App propia (distinta de la de release), que corre en el workflow `merge-bot.yml`, mergea hijo → padre y padre → `develop`. `harness merge-gate` decide con estas condiciones, todas obligatorias: PR no borrador, sin label `no-merge-bot`, `do-not-merge`, `hold` o `wip`, ni revisión que pida cambios; checks en verde; intent aprobado y con hash vigente (`harness intent verify`); el tier **no bloquea** (decisión del 2026-12-21: el bot mergea también tier alto, porque el intent aprobado, con su threat model, y los gates de la CI ya cubren el riesgo; el tier solo decide qué gates corren). Se informa el mayor entre el de la propuesta y el del diff (`harness triage`) y se puede restringir con `--max-tier` o con la variable `MERGE_BOT_MAX_TIER` (`bajo` o `medio`); el diff solo toca las rutas del plan de hijos (de su fila, o de todas si la rama no tiene fila), tests y `.harness/locked-tests`; `test-integrity` limpio, con los labels del PR; y cada escenario SC de la fila con test en verde en los reportes JUnit de la CI. La fila es la del hijo (`--esquema-ajuste` usa la de `--esquema`); en un PR padre cuentan solo las filas del repo (columna `Repo / capa`, comparada con `repo.name` de `.harness/client.yaml`). `harness intent check` valida el plan al proponer (tabla legible, repo y rutas por fila, escenarios existentes y cubiertos por algún hijo) para que estos errores no aparezcan recién en el primer PR. Los escenarios del plan se aceptan completos (`SC-PBK-117-6`) o abreviados (`SC-6, 22`, `SC-1 a 17`, `-2, -3`), completados con la clave del ticket. En un repo de esquema (`repo.role: schema`) los escenarios los prueban los repos de código: la evidencia es `db-proof` con los checks en verde. Un hijo que solo cambia el contrato (`contracts/**`) difiere sus escenarios sin test al PR padre (decisión del 2026-12-24). Sin evidencia (sin reportes, sin rutas, change ausente) no mergea y pide a una persona. El resultado es `merge`, `wait` (checks pendientes), `blocked` (algo se corrige) o `human` (tier alto, fuera de alcance, intent sin aprobar, PR no automatizable); el bot lo deja en un comentario del PR. Merge commit con `--match-head-commit` y sin squash (§16). Nunca mergea hacia `main`. En el repo de specs solo mergea PRs que tocan `openspec/changes/<id>/`. Interruptor: la variable `MERGE_BOT_ENABLED`. El hook que impide al agente hacer merge o push a ramas protegidas se mantiene | Implementado. La CI debe publicar el artefacto `junit` (ya está en las plantillas nest y expo; en liquibase, astro y tofu los PRs quedan para una persona hasta que lo publiquen) |
| S3 | **Config no secreta por PR autónomo** | URLs, nombres, flags y similares viajan en `deploy/envs/<ambiente>.env` y en SSM `String`, dentro del alcance del intent aprobado | Vigente (D7) |
| S3b | **Variables de ambiente: `harness env`** | Manifiesto `deploy/vars.yaml` en el repo de infra (outputs de OpenTofu o valores fijos) hacia variables de GitHub y `deploy/envs/`, con `docs/variables.md` generado. El agente carga dev y staging solo; prod y nivel repo piden aprobación; `apply` usa lo mergeado en `develop` y no toca frenos ni secretos | Implementado |
| S4 | **Secretos: `harness secrets`** | Manifiesto `deploy/secrets.yaml` con nombres y origen. `generated`: el agente los crea con `harness secrets generate`, con valor aleatorio escrito directo a SSM SecureString (clave KMS `alias/<proyecto>-<ambiente>`); el valor no pasa por su contexto. `external` (tokens de terceros): el agente ejecuta `harness secrets request` para decirte cuáles faltan y tú los ingresas con `harness secrets set`, que pide el valor sin eco en una terminal interactiva y exige TTY. El valor llega a `aws` en un archivo temporal privado que se borra al terminar (AWS CLI no sabe leerlo desde stdin), nunca por argv. `status` usa `describe-parameters` y no descifra | Implementado |
| S5 | **Límites del agente con secretos** | `bash-guard` niega `harness secrets set` y `--rotate`, y pide confirmación para `generate` en prod o sin `--env`. Sigue prohibido `--with-decryption`, `get-secret-value` y `aws ssm put-parameter` directo. Cada `generate` y `set` queda en la bitácora con la ruta y nunca con el valor | Implementado |
| S6 | **Infraestructura de staging autónoma** | `infra-apply.yml` (plantilla gestionada) aplica solo lo que `harness plan-gate` clasifica como rutinario: crear o actualizar parámetros SSM no secretos, log groups, alarmas que avisan por SNS, tópicos SNS sin política, DNS de staging/dev y cambios de solo tags en esos tipos. Todo lo demás espera a que una persona apruebe el digest del plan. En el repo de infra el bot solo mergea recursos y data de AWS, variables, outputs y módulos locales. AWS es la segunda barrera: el workflow planifica con una sesión de lectura, aplica lo rutinario con una sesión limitada a esos tipos y usa el rol completo solo con el digest aprobado. Riesgo aceptado: el recorte lo pide el workflow, así que no protege si alguien lo cambia. La plantilla `tofu` avisa del gasto mensual con el monto que fija una persona. No reemplaza a D8 para lo no rutinario | Implementado; la permissions boundary queda como opción posterior |
| S7 | **Prod: siempre con aprobación de una persona** | Todo apply y todo despliegue a prod, también los de tier bajo, pasan por tu aprobación sobre el plan concreto (`tofu plan` adjunto al PR de promoción; con D9, el plan de infraestructura se aprueba en `infra-apply.yml` antes del release). Se mantiene mientras haya datos `sensitive` (P9) y hasta que `harness metrics` justifique relajarlo. Un destroy, un replace de recursos con estado, IAM nuevo o puertos abiertos al exterior nunca son automáticos, en ningún ambiente | Vigente |
| S8 | **Lo que sigue siendo de una persona** | Crear la cuenta de AWS y el rol raíz de la CI, ingresar secretos externos y aprobar intents y planes de prod. Los PRs a `develop` ya no los revisa una persona, sea cual sea su tier (S2) | Vigente |
| S9 | **La CI de GitHub corre una vez por cambio** (2026-12-23) | Por el límite de minutos: `ci.yml` solo en PR hacia `develop` o `main`. Los PR hijo → padre se verifican en local (`harness evidence run`) y el merge gate exige esa evidencia ligada al código; en padre → `develop` exige que la CI haya corrido. El título lo valida el gate, `guard-direct-push` es diario y `tracker-sync` solo cubre lo que mergea una persona. Reemplaza «CI en cada push» de §18 y ajusta S2. Riesgo aceptado: en los hijos la verificación la reporta la máquina del agente | Implementado |
| S10 | **E2E local antes del PR a `develop`** (2026-12-23) | `harness e2e run` levanta la aplicación completa en Docker (`compose.e2e.yaml` y `e2e/` del repo del front), corre Playwright y deja `.harness/evidence/e2e-<change>.json` con la huella de cada repo. Con `e2e: required` (leído de la base), el merge gate la exige en padre → `develop`. Reemplaza el «Ambiente E2E» de §19 (no corre en el runner). Riesgo aceptado: la evidencia la produce la máquina del agente | Implementado (web; móvil fuera) |

**Costos (aproximados; verifica los precios vigentes antes de decidir):**
- La GitHub App no tiene costo. El bot corre en GitHub Actions, sin servidor propio; consume minutos del plan Free privado (2 000 al mes, compartidos por todos los repos y los `cd-*`).
- SSM Parameter Store estándar y los SecureString estándar no tienen costo. Cada clave KMS por ambiente cuesta cerca de 1 USD al mes más 0,03 USD por 10 000 llamadas: con staging y prod, unos 2 USD al mes.
- AWS Budgets: las dos primeras alertas son gratis.

**Operación del bot (lecciones del piloto, 2026-12-22):** cada requisito del bot se descubrió por prueba y error y cada corrección costó una ronda de PRs en 5 repos (de v0.2.12 a v0.2.15 en un día). Quedan como herramientas: `actionlint` y casos reales del gate en la CI del harness; `harness sync` (propaga plantillas y pines, un PR por repo, exige que el tag exista); `harness doctor merge-bot` (rama por defecto, tag del pin, variables, secret, hub y causa de la última corrida); validación del plan de hijos en `harness intent check` con el mismo parser del gate; un bot que explica por qué no evalúa; y confirmación del guard para `git add -A` y `git worktree remove --force`. El procedimiento está en GUIA §14.

**Riesgos aceptados y mitigaciones:**
- Un ticket o archivo con instrucciones maliciosas (inyección de prompt) llega más lejos. Por eso el intent aprobado fija el alcance y el bot rechaza diffs que lo exceden.
- Tier alto sin revisión humana del PR (2026-12-21): la mitigación es que el intent de tier alto exige `threat.md` aprobado con su hash, que `/review` sigue corriendo los revisores de seguridad antes de abrir el PR, que los gates de la CI de tier alto (Semgrep, mutation, ZAP, Schemathesis) deben estar en verde, y que prod sigue siendo siempre humano (S7). Si una métrica (`harness metrics`) muestra regresiones en tier alto, se baja con `MERGE_BOT_MAX_TIER=medio` sin cambiar código.
- Sin protección de ramas en el plan Free (U3), el bot y los checks son disciplina, no barrera de servidor. Las barreras reales son los permisos de los roles de AWS; S6 los recorta por sesión desde el workflow; un tope que valga también contra un workflow modificado requiere la boundary.
