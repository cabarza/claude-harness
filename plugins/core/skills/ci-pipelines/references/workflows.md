# Workflows de GitHub Actions del harness

Nombres del MVP (acuerdo §31): `cd-dev.yml`, `cd-staging.yml` y `cd-prod.yml`, uno de cada uno por repo desplegable. Los genera `harness scaffold`.

## Núcleo
| Workflow | Trigger | Qué hace (vía `task`) | Permisos | Quién actúa |
|---|---|---|---|---|
| `ci.yml` | push a cualquier rama + PR | `harness triage`, lint, unit, build, gitleaks, Semgrep (diff), Spectral + oasdiff, squawk + `liquibase validate`/`updateSQL` (artefacto), Trivy/OSV, actionlint/zizmor si cambia `.github/**`, `harness branch-check`, `readme-check`, `test-integrity`, `spec-coverage` | `contents: read` (+ `pull-requests: write` solo para etiquetar el tier) | CI; la persona revisa que esté verde |
| `pr-title.yml` | `pull_request` (opened, edited, synchronize) | Título Conventional Commit con ticket | `pull-requests: read` | CI |
| `release-please.yml` | push a `main` | PR de release (versión + CHANGELOG) y, al mergearlo, tag `v*` | `contents: write`, `pull-requests: write`; token de GitHub App para que el tag dispare `cd-staging.yml` | CI; la persona mergea el PR de release |
| `cd-dev.yml` | push a `develop` | Opcional (sin `AWS_ROLE` en `deploy/envs/dev.env` no hace nada). Build `sha-*` y deploy a dev | `contents: read`, `id-token: write` | CI, automático |
| `cd-staging.yml` | tag `v*` | Verifica que el commit del tag está en `main`; build único; Trivy + SBOM; `task release:verify` sobre el digest; tag de release en el registry (o asset del release en web); deploy a staging; smoke; PR de promoción que cambia `deploy/envs/prod.lock` (token de la GitHub App) | `contents: read` (`write` en web, para el asset), `id-token: write` | CI, automático |
| `cd-prod.yml` | push a `main` con cambio en `deploy/envs/prod.lock` | Verifica actor en `.github/prod-approvers` y que el tag de release apunta al digest (web: SHA-256 del asset); despliega el **mismo** digest; si falla, PR que revierte el lock | `contents: read`, `id-token: write` | Persona mergea el PR de promoción |
| `guard-direct-push.yml` | push a `main`/`develop` | Busca el PR asociado a cada commit (`GET /repos/{o}/{r}/commits/{sha}/pulls`); si no hay, falla y abre un issue de alerta. Solo detectivo (§28 U3) | `contents: read`, `pull-requests: read`, `issues: write` | CI |
| `tracker-sync.yml` | PR abierto o mergeado | Transiciona el ticket Jira (In Review / Done) con un secreto del vault | `pull-requests: read` | CI; el agente nunca ve el token |

## Complementarios (§18)
| Workflow | Trigger | Propósito |
|---|---|---|
| `e2e.yml` | PR según tier, `develop`, nightly condicionado | E2E en `compose.e2e.yaml` |
| `_build-image.yml` · `_deploy.yml` | `workflow_call` | Build + SBOM + firma; deploy por target |
| `promote-main.yml` | manual (cron opcional) | Abre el PR `develop → main` si hay commits nuevos |
| `merge-bot.yml` | `workflow_run` de `ci` (o manual con el número del PR) | Evalúa con `harness merge-gate` y mergea hijo → padre y padre → `develop` si se cumplen todas las condiciones (§32 S2). Comenta el resultado en el PR | `contents: write`, `pull-requests: write` con el token de la GitHub App de merge | Apagable con `MERGE_BOT_ENABLED`; `MERGE_BOT_MAX_TIER` (opcional) limita el tier; nunca hacia `main` |
| `sync-develop.yml` | push a `main` | Back-merge `main → develop` por PR si `main` tiene commits que `develop` no (un push directo dispararía `guard-direct-push.yml`) |
| `infra-plan.yml` | PR en `infra/**` (con `INFRA_ENABLED`) | `tofu plan` y veredicto de `harness plan-gate` en el resumen del job |
| `infra-apply.yml` | push a `develop` en `infra/**`, o manual con `aprobar=<digest>` | Aplica solo lo rutinario de staging según `harness plan-gate`; lo demás espera la aprobación de una persona (§32 S6) |
| `nightly.yml` · `weekly.yml` | cron | Suite completa · compatibilidad Podman, mutation, k6, navegadores |

## Lo que el agente puede y no puede hacer con estos workflows
- Puede: leer estado y logs (`gh run list`, `gh run view --log-failed`, `gh pr checks`), editar YAML en su rama (con `ask` del hook y token con `workflows: write` solo en el scaffold), abrir PRs.
- No puede: `gh workflow run`, `gh run rerun|cancel`, crear tags o releases, editar `deploy/envs/*.lock`, `.github/prod-approvers` ni `CODEOWNERS`, leer secretos.

## Checks que la persona verifica antes de mergear (no hay required checks en Free)
Plantilla para `.github/pull_request_template.md`:
```markdown
- [ ] `ci` en verde en el último commit
- [ ] `pr-title` en verde
- [ ] Tier: <bajo|medio|alto>; si es medio/alto, E2E y DB-proof en verde
- [ ] Tier alto: `threat.md` y revisión de CODEOWNERS
- [ ] Base correcta (hijo → padre, padre → develop, fix → main)
```
