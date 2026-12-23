# Renovate, escáneres y notas de firma

## renovate.json base
```json
{
  "$schema": "https://docs.renovatebot.com/renovate-schema.json",
  "extends": [
    "config:recommended",
    "helpers:pinGitHubActionDigests",
    "docker:pinDigests",
    ":dependencyDashboard"
  ],
  "baseBranches": ["develop"],
  "rangeStrategy": "pin",
  "lockFileMaintenance": { "enabled": true, "schedule": ["before 6am on monday"] },
  "vulnerabilityAlerts": { "labels": ["security"] },
  "packageRules": [
    { "matchUpdateTypes": ["major"], "labels": ["deps-major"] },
    { "matchManagers": ["github-actions"], "groupName": "github actions" }
  ]
}
```
- Valida las opciones contra el `$schema`: Renovate renombra o depreca opciones entre versiones mayores.
- `baseBranches: ["develop"]`: los PRs siguen el flujo normal; los fixes de seguridad urgentes pueden ir a `main` como `fix/` por decisión de la persona.
- Sin `automerge` (§28 U1). Los títulos deben ser Conventional Commits: ajusta `commitMessagePrefix`/`semanticCommits` y el ticket según la convención del repo.
- Las ramas de Renovate (`renovate/*`) no siguen `feature/<TICKET>-…` y `harness branch-check` las rechaza: en `ci.yml` omite ese paso con `if: ${{ !startsWith(github.head_ref || github.ref_name, 'renovate/') }}` (o decide con la persona otra convención).

## Comandos de escaneo (local y CI)
| Herramienta | Comando | Qué revisa |
|---|---|---|
| pnpm | `pnpm audit --audit-level high` | Advisories del registry npm |
| OSV-Scanner | `osv-scanner scan source -r .` (v2; en v1 `osv-scanner -r .`) | Lockfiles contra OSV.dev |
| Trivy | `trivy fs --scanners vuln,secret,misconfig .` · `trivy config .` · `trivy image <ref>@<digest>` | Dependencias, IaC/Dockerfile, imagen |
| gitleaks | `gitleaks git --redact` (en versiones antiguas `gitleaks detect --redact`) | Secretos en commits |
| syft | `syft <ref>@<digest> -o cyclonedx-json=sbom.cdx.json` | SBOM CycloneDX |
| hadolint | `hadolint Dockerfile` | Buenas prácticas de Dockerfile |

Verifica la sintaxis contra la versión fijada en el repo: los CLI cambian entre versiones mayores.

## Excepciones de CVE
`.trivyignore` (o el equivalente de OSV) con una línea por CVE y un comentario:
```
# PROJ-77: sin fix upstream; no alcanzable (solo build). Vence 2027-03-01.
CVE-0000-00000
```
La CI puede fallar si un comentario tiene fecha vencida (script simple en `task security`).

## Firma keyless: consideraciones
- cosign keyless registra en el log de transparencia público de Sigstore (Rekor) el digest y la identidad del workflow (repo y ruta). Si el perfil del cliente no permite publicar esos metadatos, usa cosign con llave gestionada por el KMS del cliente; la llave nunca pasa por el agente.
- Las *artifact attestations* nativas de GitHub (`actions/attest-build-provenance`) no están disponibles en repos privados de los planes gratuitos; por eso el estándar es cosign + provenance de BuildKit. Confírmalo en la documentación vigente si el cliente tiene otro plan.
- Attestation de E2E (gate de prod, §18): `cd-staging.yml` crea con `cosign attest --type custom` un predicado con el resultado de la suite sobre el digest; `cd-prod.yml` la verifica con `cosign verify-attestation`.
