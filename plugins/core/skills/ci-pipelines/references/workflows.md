# Workflows de GitHub Actions del harness

Nombres del MVP. El §18 del acuerdo usa `cd-develop.yml` y `cd-release.yml` para lo que aquí se llama `cd-dev.yml` y `cd-staging.yml`; usa un solo par de nombres por repo.

## Núcleo
| Workflow | Trigger | Qué hace (vía `task`) | Permisos | Quién actúa |
|---|---|---|---|---|
| `ci.yml` | push a cualquier rama + PR | `harness triage`, lint, unit, build, gitleaks, Semgrep (diff), Spectral + oasdiff, squawk + `liquibase validate`/`updateSQL` (artefacto), Trivy/OSV, actionlint/zizmor si cambia `.github/**`, `harness branch-check`, `readme-check`, `test-integrity`, `spec-coverage` | `contents: read` (+ `pull-requests: write` solo para etiquetar el tier) | CI; la persona revisa que esté verde |
| `pr-title.yml` | `pull_request` (opened, edited, synchronize) | Título Conventional Commit con ticket | `pull-requests: read` | CI |
| `release-please.yml` | push a `main` | PR de release (versión + CHANGELOG) y, al mergearlo, tag `v*` | `contents: write`, `pull-requests: write`; token de GitHub App para que el tag dispare `cd-staging.yml` | CI; la persona mergea el PR de release |
| `cd-dev.yml` | push a `develop` | Build una vez (`sha-*`), SBOM, firma, deploy a dev (Liquibase → back) | `contents: read`, `id-token: write` | CI, automático |
| `cd-staging.yml` | tag `v*` | Verifica que el commit del tag está en `main` y viene del PR de release-please; build único por digest; E2E completa sobre ese digest; attestation; deploy a staging; abre el PR de promoción que cambia `deploy/envs/prod.lock` | `contents: write`, `pull-requests: write`, `id-token: write` | CI, automático |
| `cd-prod.yml` | push a `main` con cambio en `deploy/envs/prod.lock` | Verifica actor en `.github/prod-approvers` y la attestation de E2E del digest; despliega el **mismo** digest | `contents: read`, `id-token: write` | Persona mergea el PR de promoción |
| `guard-direct-push.yml` | push a `main`/`develop` | Busca el PR asociado a cada commit (`GET /repos/{o}/{r}/commits/{sha}/pulls`); si no hay, falla y abre un issue de alerta. Solo detectivo (§28 U3) | `contents: read`, `pull-requests: read`, `issues: write` | CI |
| `tracker-sync.yml` | PR abierto o mergeado | Transiciona el ticket Jira (In Review / Done) con un secreto del vault | `pull-requests: read` | CI; el agente nunca ve el token |

## Complementarios (§18)
| Workflow | Trigger | Propósito |
|---|---|---|
| `e2e.yml` | PR según tier, `develop`, nightly condicionado | E2E en `compose.e2e.yaml` |
| `_build-image.yml` · `_deploy.yml` | `workflow_call` | Build + SBOM + firma; deploy por target |
| `promote-main.yml` | manual o programado | Abre el PR `develop → main` |
| `sync-develop.yml` | tras el release | Back-merge `main → develop` por PR (un push directo dispararía `guard-direct-push.yml`) |
| `infra-plan.yml` · `infra-apply.yml` | PR en `infra/**` · manual, solo persona | `tofu plan` comentado · `tofu apply` |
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
