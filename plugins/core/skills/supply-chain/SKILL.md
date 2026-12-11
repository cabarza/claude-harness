---
name: supply-chain
description: Usar cuando se agregan o actualizan dependencias, imágenes o actions, se configura Renovate, SBOM, escaneo de vulnerabilidades o firma de imágenes, o aparece un CVE. Disparadores - pnpm add, pnpm audit, lockfile, CVE, GHSA, Trivy, OSV-Scanner, gitleaks, syft, CycloneDX, SBOM, cosign, provenance, SLSA, attestation, renovate.json, digest, pin SHA.
---

# Cadena de suministro

## Principio
Todo lo que entra al build está fijado (lockfile, SHA, digest), inventariado (SBOM) y escaneado; todo lo que sale está firmado con provenance. Actualizar es trabajo de Renovate y de PRs revisados, y firmar es trabajo de la CI, nunca del agente.

## Cuándo
- Agregar, quitar o subir de versión una dependencia, imagen base o action.
- Configurar `renovate.json`, escaneos, SBOM o firma en la CI.
- Responder a un CVE o a un hallazgo de gitleaks/Trivy/OSV.

## Cuándo no
- Estructura de los workflows y permisos: `ci-pipelines`. Dockerfile: `container-deploy`.
- Vulnerabilidades en el código propio (inyección, authz): `secure-by-design`.

## Reglas
1. **Lockfile siempre** (`pnpm-lock.yaml`), `pnpm install --frozen-lockfile` en CI y un solo gestor (`repo-standards`). Una dependencia nueva o mayor sube el triage a tier medio (`harness triage`).
2. **Pinning:** actions por SHA de 40 caracteres, imágenes por `@sha256:` y herramientas de CI por versión exacta o digest. Gate: zizmor (actions sin pin) + revisión.
3. **Renovate** (app gratuita o self-hosted con su action) mantiene lockfile, digests y SHAs con PRs normales que mergea una persona. Sin automerge en `main`/`develop` (§28 U1).
4. **Escaneo en cada PR:** `pnpm audit --audit-level high` y `osv-scanner` sobre el lockfile; `trivy fs`/`trivy config` sobre el repo; `gitleaks` sobre el diff. En el build: `trivy image` sobre el digest.
5. **Gate de merge:** bloquea CVE **crítico con fix disponible** (`--severity CRITICAL --ignore-unfixed --exit-code 1`). Lo demás se reporta y se registra; una excepción es un archivo de ignore con justificación, ticket y fecha de vencimiento, revisado por CODEOWNERS.
6. **SBOM CycloneDX** por imagen (Trivy o syft), publicado como artefacto del run de `cd-staging` (y como attestation del digest donde se usa cosign).
7. **Evidencia de release (acuerdo §31 D3):** en repos privados, la evidencia es el tag de release inmutable en ECR, que `cd-staging` pone solo tras `task release:verify`; en sitios estáticos, el SHA-256 del asset del release en el lock. cosign keyless (OIDC de Actions) + provenance solo en repos públicos: Rekor es un log público y publicaría el nombre de un repo privado. El agente tiene deny para `cosign sign|attest`, `docker|podman push` y `crane copy`.
8. **Verificar antes de promover:** `cd-prod` comprueba que el tag de release apunta al digest del lock (o el SHA-256 del bundle) antes de desplegar. Con cosign, `cosign verify`/`verify-attestation` con identidad fija (repo + workflow).
9. **Secretos filtrados:** si gitleaks encuentra algo, no se "limpia" el historial ni se lee el valor: se avisa a la persona para revocar/rotar y se documenta el nombre en el PR.
10. **Solo herramientas libres** (§24): syft, Trivy, OSV-Scanner, gitleaks, cosign, Renovate, Semgrep CE.

## Patrón
Firma con cosign en repos **públicos** (en privados, ver regla 7; los pasos de build están en `cd-staging.yml` de la plantilla):

```yaml
permissions: { contents: read, packages: write, id-token: write }   # id-token para OIDC y cosign keyless
steps:
  - uses: docker/setup-buildx-action@<sha40> # vX.Y.Z
  - id: build
    uses: docker/build-push-action@<sha40> # vX.Y.Z
    with:
      push: true
      tags: ${{ env.REGISTRY }}/${{ env.IMAGE }}:sha-${{ github.sha }}
      provenance: mode=max                  # provenance SLSA de BuildKit
      sbom: true                            # SBOM adjunto a la imagen
  - name: Escaneo del digest (bloquea crítico con fix)
    run: trivy image --severity CRITICAL --ignore-unfixed --exit-code 1 "$REGISTRY/$IMAGE@${{ steps.build.outputs.digest }}"
  - name: SBOM CycloneDX como artefacto
    run: syft "$REGISTRY/$IMAGE@${{ steps.build.outputs.digest }}" -o cyclonedx-json=sbom.cdx.json
  - uses: sigstore/cosign-installer@<sha40> # vX.Y.Z
  - name: Firma keyless y attestation del SBOM
    env: { REF: "${{ env.REGISTRY }}/${{ env.IMAGE }}@${{ steps.build.outputs.digest }}" }
    run: |
      cosign sign --yes "$REF"
      cosign attest --yes --type cyclonedx --predicate sbom.cdx.json "$REF"
```

Verificación en el deploy:
```bash
cosign verify "$REF" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github.com/<org>/<repo>/\.github/workflows/_build-image\.yml@'
```

## Checklist de revisión
- [ ] Dependencia nueva justificada (mantenimiento, licencia libre, alternativa existente).
- [ ] Lockfile actualizado en el mismo PR; un solo lockfile.
- [ ] Actions por SHA, imágenes por digest.
- [ ] Escaneos en verde o excepción con ticket y vencimiento.
- [ ] SBOM y firma generados por la CI; verificación con identidad fija antes de desplegar.

## Errores comunes
| Error | Corrección |
|---|---|
| `pnpm add` en cada rama hija | El orquestador agrega deps en la rama padre antes del fan-out |
| Ignorar un CVE sin fecha | Ignore con ticket, justificación y vencimiento |
| `cosign verify` sin identidad | `--certificate-identity(-regexp)` + `--certificate-oidc-issuer` |
| Firmar el tag (`:v1.2.3`) | Firmar y verificar el digest |
| Pedir al agente que firme en local | La firma la hace la CI (hook deny) |
| Renovate con automerge a `develop` | PRs normales que mergea una persona |

## Referencias
- `references/renovate-and-scanners.md`: `renovate.json`, comandos de escaneo y notas sobre Rekor público.
- Skills relacionadas: `ci-pipelines`, `container-deploy`, `ci-failure-triage`, `secure-by-design`.
