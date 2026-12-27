# `.harness/client.yaml` (repo del cliente)

Lo que el cliente adopta del harness, versionado en cada repo. Sin secretos, URLs internas ni datos del cliente. Formato `yaml-lite` (mapas, listas y escalares). Editarlo pide confirmación (hook: perfil del cliente).

## Esquema

```yaml
project: <Proyecto>                # project.name del perfil
key: <KEY>                         # clave del tracker
repo:
  name: <repo>
  role: specs | schema | api | app | site | infra
  stack: docs | liquibase | nest | expo | astro | tofu
hub: <repo con rol specs>
conventions:
  branches: harness                # feature/<KEY>-<n>-<slug> desde develop; hijos --<parte>; fix/ desde main
  protected_branches: [main, develop]
  merge: squash-features, merge-commit-promocion   # develop → main con merge commit; sin rebase
  commits: conventional            # footer Refs: <KEY>-<n>
  package_manager: pnpm
  task_runner: task
  # Solo las que apliquen al stack:
  migrator: liquibase              # schema
  changesets: sql-formateado       # schema (por defecto; xml/yaml si es la convención del cliente)
  contract: contracts/openapi.yaml # api (contract-first)
  orm: prisma-introspeccion        # api: prisma db pull; nunca prisma migrate
gates:
  local: [<de la tabla>]           # lefthook: pre-commit, commit-msg, pre-push
  ci: [<de la tabla>]
  tiers:
    bajo: [verify, review-humano]
    medio: [verify, <extra medio del stack>, review-humano]
    alto: [verify, <extra medio>, <revisor del stack>, review-humano]
approvers:
  merge: [<usuario o rol>]         # lo confirma la persona; el perfil no lo inventa
  prod: [<usuario o rol>]
```

## Gates por stack

| Stack | `local` | `ci` | extra medio | revisor (alto) |
| --- | --- | --- | --- | --- |
| docs | markdownlint, commitlint, verify | ci, guard-direct-push | — | — |
| liquibase | markdownlint, commitlint, verify | check-sql, db-proof, guard-direct-push | check-sql, db-proof | db-migration-reviewer |
| nest | markdownlint, commitlint, verify | lint, typecheck, test, test-int, contract-lint, contract-diff, guard-direct-push | test-int, contract-diff | security-privacy-reviewer |
| expo | markdownlint, commitlint, verify | lint, typecheck, test, build-web, e2e, guard-direct-push | e2e | security-privacy-reviewer |
| tofu | markdownlint, commitlint, verify | verify (fmt, validate, tofu test), infra-plan, guard-direct-push | infra-plan | pipeline-security-reviewer |
| astro | markdownlint, commitlint, verify | verify (astro check, test, build), guard-direct-push | build | — |

Un cambio a `.github/workflows`, IaC o deploy suma `pipeline-security-reviewer` en cualquier stack.
