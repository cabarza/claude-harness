---
name: ci-pipelines
description: Usar cuando se crea o modifica .github/workflows/*.yml, Taskfile.yml, permisos de jobs, OIDC hacia AWS, secretos o variables de CI, o gates por tier. Disparadores - GitHub Actions, workflow, ci.yml, cd-prod.yml, Taskfile, task verify, permissions, id-token, OIDC, trust policy, job_workflow_ref, secrets, actions pinning, GITHUB_TOKEN, actionlint, zizmor.
---

# Pipelines de CI/CD (GitHub Actions sobre Taskfile)

## Principio
La CI es el gate; el agente nunca lo es. Toda la lógica vive en el Taskfile y el YAML de Actions es un envoltorio fino, seguro por defecto (OIDC, SHA, permisos mínimos) y que el cliente puede mantener sin el harness.

## Cuándo
- Crear o editar un workflow o el `Taskfile.yml`.
- Definir etapas, gates por tier, OIDC, roles por ambiente o el uso de secretos en CI.
- Revisar un diff en `.github/workflows/**` (tier alto; el hook pide confirmación y entra `pipeline-security-reviewer`).

## Cuándo no
- Diagnosticar un job en rojo: `ci-failure-triage`. SBOM, firma y escaneo: `supply-chain`.
- Qué hace el deploy en el host: `container-deploy`. Qué tests corren: `test-strategy`.

## Reglas
1. **Lógica en el Taskfile:** cada job llama a `task lint|test|verify|e2e|build` (más `task sbom`, `task db:plan`, `task deploy`). Nada de lógica de negocio en el YAML; `task verify` en local reproduce el PR.
2. **CI una vez por cambio** (`ci.yml` solo con `pull_request: branches: [develop, main]`; los minutos de Actions son limitados). Los PR hijo → padre se verifican en local con `harness evidence run`. Gate de tier con `harness triage --label`: bajo → lint, unit, build, gitleaks, Semgrep, Trivy/OSV; medio → + contrato/E2E/DB-proof según cambie; alto → + `threat.md` y revisión de CODEOWNERS.
3. **Sin required checks (Free, §28 U3):** el PR lleva un checklist y la persona verifica que todo esté en verde antes de mergear. Nada de `continue-on-error`, `|| true` ni `if: always()` para ocultar fallas. Gate: actionlint + zizmor + `pipeline-security-reviewer`.
4. **Acciones fijadas por SHA completo** con comentario de versión (`uses: org/action@<sha40> # vX.Y.Z`); imágenes por digest. Renovate las actualiza (`supply-chain`).
5. **Permisos mínimos:** `permissions: {}` a nivel workflow y por job solo lo necesario (`contents: read`; `id-token: write` solo en jobs que asumen rol; `pull-requests`/`issues: write` solo donde se comenta o abre algo).
6. **OIDC federado a AWS, cero llaves estáticas** y ningún secreto a nivel de repo para la nube. Un rol por ambiente; ninguna rama `feature/**` asume rol.
7. **Trust policy de prod (§28):** `aud = sts.amazonaws.com`, `sub = repo:<org>/<repo>:ref:refs/heads/main` **y** `job_workflow_ref = <org>/<repo>/.github/workflows/cd-prod.yml@refs/heads/main`, más el check en el job de que el autor del merge está en `.github/prod-approvers`. Ver `references/oidc-aws.md`.
8. **Secretos (absorbe `secrets-in-ci`):** el agente solo conoce **nombres** (`gh secret list`, `secrets.NOMBRE` en YAML). Nunca lee, crea, rota ni imprime valores (hook deny para `gh secret|variable` salvo `list`, `.env*`, `get-secret-value`). Los valores viven en el vault del cliente o en Actions; se pasan como `env:` al paso que los usa, nunca en `run:` interpolado.
9. **Sin `pull_request_target`** con checkout del código del PR, ni `${{ github.event.* }}` interpolado en `run:` (inyección). Gate: zizmor.
10. **Tokens que disparan workflows:** lo creado con `GITHUB_TOKEN` no dispara otros workflows. `release-please.yml` y el PR de promoción usan el token de una GitHub App del cliente para que `ci.yml` y `cd-staging.yml` corran.
11. **El agente no lanza ni relanza workflows** (`gh workflow run`, `gh run rerun` en deny; token sin `actions:write`). Editar workflows exige `workflows: write`, que solo existe durante el scaffold.
12. **Un workflow se valida con `actionlint`** (expresiones y funciones, no solo YAML) antes de abrir el PR; las plantillas del harness lo tienen en CI. Un cambio de plantilla se propaga con `harness sync` (ver GUIA §14), nunca editando repo por repo.
13. **Bitácora de cambios de pipeline:** todo cambio en `.github/**`, `infra/**` o `deploy/**` es tier alto y va con CODEOWNERS como reviewers sugeridos.

## Patrón
Job de `ci.yml` fino, con permisos y pinning:

```yaml
name: ci
on:
  push: { branches: ['**'] }
  pull_request:
permissions: {}                                   # nada por defecto
concurrency: { group: ci-${{ github.ref }}, cancel-in-progress: true }
jobs:
  verify:
    runs-on: ubuntu-latest
    permissions: { contents: read }
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@<sha40> # vX.Y.Z
        with: { persist-credentials: false }
      - uses: arduino/setup-task@<sha40> # vX.Y.Z
      - run: corepack enable && pnpm install --frozen-lockfile
      - run: task verify                          # lint, unit, build, gitleaks, semgrep, readme/branch-check
        env:
          HARNESS_BASE: ${{ github.base_ref || 'develop' }}
```

## Checklist de revisión
- [ ] Cada job llama a `task …`; el YAML no tiene lógica propia relevante.
- [ ] `permissions: {}` arriba y mínimos por job; `id-token: write` solo donde se asume rol.
- [ ] Todas las `uses:` por SHA de 40 caracteres; imágenes por digest.
- [ ] Sin `continue-on-error`, `|| true`, `pull_request_target` inseguro ni `${{ github.event.* }}` en `run:`.
- [ ] Secretos solo por nombre y vía `env:`; sin llaves AWS estáticas.
- [ ] Trust policies por ambiente con `sub` + `job_workflow_ref`; nada para `feature/**`.
- [ ] actionlint y zizmor en verde.

## Errores comunes
| Error | Corrección |
|---|---|
| `uses: actions/checkout@v4` | Fijar por SHA con comentario de versión |
| `AWS_ACCESS_KEY_ID` en secrets | Rol OIDC por ambiente |
| `permissions: write-all` o sin bloque | `permissions: {}` + mínimos por job |
| `run: echo "${{ github.event.pull_request.title }}"` | Pasarlo por `env:` y usar `"$TITLE"` |
| Tag de release-please no dispara staging | Token de GitHub App en `release-please.yml` |
| Lógica de 80 líneas de bash en el YAML | Moverla a una tarea del Taskfile |

## Referencias
- `references/workflows.md`: lista de workflows, triggers, permisos y quién actúa.
- `references/oidc-aws.md`: trust policies por ambiente y claim `sub` personalizado.
- `references/taskfile.md`: Taskfile base y etapas por tier.
- Skills relacionadas: `ci-failure-triage`, `supply-chain`, `container-deploy`, `repo-standards`.
