# Taskfile base y etapas por tier

El Taskfile es el contrato entre local y CI: `task verify` en local debe fallar por lo mismo que `ci.yml`. Las herramientas se invocan por contenedor fijado por digest o por binario fijado en el devcontainer.

```yaml
version: '3'
vars:
  BASE: '{{.HARNESS_BASE | default "develop"}}'
tasks:
  setup:
    cmds: [corepack enable, pnpm install --frozen-lockfile, pnpm exec lefthook install]
  lint:
    cmds:
      - pnpm exec eslint .
      - pnpm exec markdownlint-cli2 "**/*.md" "#node_modules"
  test:
    cmds: [pnpm test -- --reporter=junit]      # reportes JUnit para spec-coverage
  security:
    cmds:
      - gitleaks git --redact                  # secretos en el historial del diff
      - semgrep scan --config auto --baseline-commit "$(git merge-base HEAD origin/{{.BASE}})" --error
      - osv-scanner scan source -r .
  verify:
    deps: [lint, test, security]
    cmds:
      - harness branch-check
      - harness readme-check
      - harness test-integrity --base origin/{{.BASE}}
      - test ! -f package-lock.json && test ! -f yarn.lock   # un solo lockfile (pnpm)
  e2e:
    cmds:
      - podman compose -f compose.e2e.yaml up -d --wait
      - defer: podman compose -f compose.e2e.yaml down -v
      - pnpm exec playwright test
  build:
    cmds: [docker buildx build --load -t app:local .]
  sbom:
    cmds: [syft app:local -o cyclonedx-json=sbom.cdx.json]
```

Notas:
- La sintaxis de algunos CLI cambia entre versiones mayores (p. ej. `gitleaks detect` frente a `gitleaks git`, `osv-scanner -r` frente a `osv-scanner scan source -r`). Ajusta a la versión fijada en el repo.
- Si el repo se entrega sin el harness, los pasos `harness …` se vendorizan o se reemplazan por equivalentes (ver `handoff-docs`).

## Etapas y gates por tier (§11, §4)
| Etapa | Bajo | Medio | Alto |
|---|---|---|---|
| PR: lint, unit, build, gitleaks, Semgrep, Trivy/OSV | sí | sí | sí |
| Contrato (Spectral + oasdiff) | si cambia | sí + validador/Schemathesis | sí |
| DB-proof (`update → rollback → update` en Postgres efímero) | — | si hay changelog | sí |
| E2E (Playwright multi-viewport + axe; Maestro Android) | nightly | sí | sí |
| `threat.md` + revisión CODEOWNERS + ZAP baseline | — | — | sí |
| Merge: build único, SBOM, firma, bloqueo por CVE crítico con fix | sí | sí | sí |

`harness triage --label` imprime `tier:<x>`; el job lo usa para decidir qué etapas corren. Una persona puede subir el tier, nunca bajarlo.
