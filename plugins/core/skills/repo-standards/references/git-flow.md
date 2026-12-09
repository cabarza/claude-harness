# Flujo git, PRs y release-please (§16, §28)

## Ramas e integraciones
| Rama | Base | Integra en | Cómo | Quién mergea |
|---|---|---|---|---|
| `feature/<TICKET>-<slug>--<parte>` | padre | padre | PR | persona |
| `feature/<TICKET>-<slug>` | `develop` | `develop` | PR squash, título Conventional + ticket | persona |
| `fix/<TICKET>-<slug>` | `main` | `main` (y back-merge a `develop`) | PR squash | persona |
| `develop` | `main` | `main` | PR de promoción, merge commit | persona |
| `release-please--branches--main` | `main` | `main` | PR de release (versión, CHANGELOG, tag) | persona |
| `main` → `develop` | — | `develop` | back-merge tras el release (`sync-develop.yml`, por PR para no disparar `guard-direct-push.yml`) | persona o workflow |

`harness branch-check` reconoce además `develop` → `main` y las ramas de release-please.

## Lo que bloquean los hooks (no lo repitas en cada skill)
- push/commit/merge/rebase en `main`/`develop` (o las `git.protected_branches` del perfil);
- `gh pr merge`, `gh pr review --approve`, `--auto`;
- `git tag`, push de tags, `gh release create`;
- `--no-verify`; edición de `CHANGELOG.md`, `.release-please-manifest.json`, `CODEOWNERS`, `.github/prod-approvers`, `deploy/envs/*.lock`.

## Configuración manual del repo (la hace una persona, §28 U3)
- Merge permitido: squash y merge commit; sin rebase merge.
- Borrado automático de ramas mergeadas.
- Si el plan es de pago (cliente FDE): rulesets en `main`/`develop` (PR obligatorio, checks, CODEOWNERS, sin force-push) y tags `v*` solo para la app de release.

## lefthook.yml mínimo
```yaml
commit-msg:
  commands:
    commitlint:
      run: pnpm exec commitlint --edit {1}
pre-commit:
  parallel: true
  commands:
    lint:
      glob: "*.{ts,tsx,js,mjs}"
      run: pnpm exec eslint --no-warn-ignored {staged_files}
```
`harness branch-check` corre en `ci.yml`; no se agrega a lefthook para que el repo no dependa del plugin en local (criterio de `handoff-docs`).

## release-please (un paquete por repo)
`release-please-config.json`:
```json
{
  "packages": {
    ".": { "release-type": "node", "include-component-in-tag": false }
  }
}
```
`.release-please-manifest.json` lo crea una persona en el bootstrap (`{ ".": "0.1.0" }`) y después solo lo toca release-please.

Importante: un tag o PR creado con el `GITHUB_TOKEN` por defecto **no dispara otros workflows**. Para que el tag `v*` dispare `cd-staging.yml` y el PR de release corra `ci.yml`, `release-please.yml` usa un token de una GitHub App del cliente (gratuita), cuyo secreto el agente nunca ve. Ver `ci-pipelines`.

## Título del PR
`<type>(<scope>)?: <descripción> (<TICKET>)`, p. ej. `feat(auth): enviar OTP por correo (PROJ-42)`. Tipos: feat, fix, perf, refactor, docs, test, build, ci, chore, revert.
