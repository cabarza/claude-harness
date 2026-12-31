# Workflows de GitHub Actions del harness

Nombres del MVP (acuerdo §31): `cd-dev.yml`, `cd-staging.yml` y `cd-prod.yml`, uno de cada uno por repo desplegable. Los genera `harness scaffold`.

## Núcleo
| Workflow | Trigger | Qué hace (vía `task`) | Permisos | Quién actúa |
|---|---|---|---|---|
| `ci.yml` | PR hacia `develop` o `main` (una vez por cambio) | `harness triage`, lint, unit, build, gitleaks, Semgrep (diff), Spectral + oasdiff, squawk + `liquibase validate`/`updateSQL` (artefacto), Trivy/OSV, actionlint/zizmor si cambia `.github/**`, `harness branch-check`, `readme-check`, `test-integrity`, `spec-coverage` | `contents: read` (+ `pull-requests: write` solo para etiquetar el tier) | CI; la persona revisa que esté verde |
| `release-please.yml` | push a `main` (`target-branch: main`) | PR de release (versión + CHANGELOG) y, al mergearlo, tag `v*` | `contents: write`, `pull-requests: write`; token de GitHub App para que el tag dispare `cd-staging.yml` | CI; la persona mergea el PR de release |
| `cd-dev.yml` | push a `develop` | Opcional (sin `AWS_ROLE` en `deploy/envs/dev.env` no hace nada). Build `sha-*` y deploy a dev | `contents: read`, `id-token: write` | CI, automático |
| `cd-staging.yml` | tag `v*` | Verifica que el commit del tag está en `main`; build único; Trivy + SBOM; `task release:verify` sobre el digest; tag de release en el registry (o asset del release en web); deploy a staging; smoke; PR de promoción que cambia `deploy/envs/prod.lock` (token de la GitHub App) | `contents: read` (`write` en web, para el asset), `id-token: write` | CI, automático |
| `cd-prod.yml` | push a `main` con cambio en `deploy/envs/prod.lock` | Verifica actor en `.github/prod-approvers` y que el tag de release apunta al digest (web: SHA-256 del asset); despliega el **mismo** digest; si falla, PR que revierte el lock | `contents: read`, `id-token: write` | Persona mergea el PR de promoción |
| `cd-prod.yml` con `RELEASE_REPO` | lo lanza `release-deploy.yml` del repo de infra | Release del producto (§31 D9): antes de pedir credenciales, `harness promote verify` comprueba que el release sea el vigente y que lo mergeó una persona de `.github/prod-approvers`. El digest sale del lock de infra, nunca de un input | `contents: read`, `id-token: write` | Persona mergea el PR del release |
| `guard-direct-push.yml` | diario (`schedule`) o manual | Busca el PR asociado a cada commit reciente de `main`/`develop`; si no hay, falla y abre un issue de alerta. Solo detectivo (§28 U3) | `contents: read`, `pull-requests: read`, `issues: write` | CI |
| `tracker-sync.yml` | PR mergeado por una persona, o el de archivo | Comenta el ticket Jira (lo que mergea el bot lo comenta el bot) | `contents: read` | CI; el agente nunca ve el token |

## Complementarios (§18)
| Workflow | Trigger | Propósito |
|---|---|---|
| `e2e.yml` | PR según tier, `develop`, nightly condicionado | E2E en `compose.e2e.yaml` |
| `_build-image.yml` · `_deploy.yml` | `workflow_call` | Build + SBOM + firma; deploy por target |
| `promote-main.yml` | manual (cron opcional) | Abre el PR `develop → main` si hay commits nuevos |
| `merge-bot.yml` | `workflow_run` de `ci`, `image`, `web` e `infra-plan` al terminar, de `pr-signal` (PR hijos, con evidencia local) o manual | Evalúa con `harness merge-gate` y mergea hijo → padre y padre → `develop` si se cumplen todas las condiciones (§32 S2). Comenta el resultado en el PR | `contents: write`, `pull-requests: write` con el token de la GitHub App de merge | Apagable con `MERGE_BOT_ENABLED`; `MERGE_BOT_MAX_TIER` (opcional) limita el tier; nunca hacia `main` |
| `pr-signal.yml` | PR sobre `feature/**` | Job siempre saltado (0 minutos): solo dispara el merge bot en los PR hijos. No se usa `pull_request_target` | `contents: read` | CI |
| `sync-develop.yml` | push a `main` | Back-merge `main → develop` por PR si `main` tiene commits que `develop` no (un push directo dispararía `guard-direct-push.yml`) |
| `infra-plan.yml` | PR en `infra/**` (con `INFRA_ENABLED`) | `tofu plan` y veredicto de `harness plan-gate` en el resumen del job |
| `infra-apply.yml` | push a `develop` en `infra/**`, o manual con `aprobar=<digest>` | Aplica solo lo rutinario de staging según `harness plan-gate`; lo demás espera la aprobación de una persona (§32 S6). Planifica con una sesión de lectura, aplica con una de rutina y usa el rol completo solo con el digest aprobado |
| `release-candidate.yml` | manual, en el repo de infra | Arma `releases/<ambiente>.lock` con lo que está en staging y abre el PR del release hacia `main` |
| `release-deploy.yml` | push a `main` que cambia `releases/*.lock` | Lanza `cd-prod.yml` de cada repo en orden; si uno falla se detiene y abre el PR de corrección. Sin credenciales de AWS |
| `nightly.yml` · `weekly.yml` | cron | Suite completa · compatibilidad Podman, k6, navegadores |

## Lo que el agente puede y no puede hacer con estos workflows
- Puede: leer estado y logs (`gh run list`, `gh run view --log-failed`, `gh pr checks`), editar YAML en su rama (con `ask` del hook y token con `workflows: write` solo en el scaffold), abrir PRs.
- No puede: `gh workflow run`, `gh run rerun|cancel`, crear tags o releases, editar `deploy/envs/*.lock` ni `releases/*.lock`, `.github/prod-approvers` ni `CODEOWNERS`, leer secretos.

## Checks que la persona verifica antes de mergear (no hay required checks en Free)
Plantilla para `.github/pull_request_template.md`:
```markdown
- [ ] `ci` en verde en el último commit
- [ ] Título Conventional Commit con ticket
- [ ] Tier: <bajo|medio|alto>; si es medio/alto, E2E y DB-proof en verde
- [ ] Tier alto: `threat.md` y revisión de CODEOWNERS
- [ ] Base correcta (hijo → padre, padre → develop, fix → main)
```
