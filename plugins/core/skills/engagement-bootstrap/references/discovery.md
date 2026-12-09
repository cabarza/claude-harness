# Discovery, CLAUDE.md y scaffold greenfield

## Discovery determinista (solo lectura, por repo)
Ejecutar desde la raíz de cada clon. Nada aquí lee `.env*` ni secretos; si un comando toca uno, el hook lo bloquea.

```bash
# Identidad y ramas
git remote -v | awk '{print $2}' | sort -u
git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null       # rama por defecto
git branch -r --format='%(refname:short)' | sed 's|origin/||' | sort | head -50
gh api "repos/{owner}/{repo}/branches?protected=true" -q '.[].name' 2>/dev/null   # GET: permitido
gh ruleset list 2>/dev/null                                           # permitido (solo lectura)

# Convención de ramas y commits (últimos 200)
git log --format=%s -n 200 | grep -oE '^[a-z]+(\([^)]+\))?!?:' | sort | uniq -c | sort -rn | head
git log --format=%B -n 200 | grep -oE '\b[A-Z][A-Z0-9]+-[0-9]+\b' | sed 's/-[0-9]*$//' | sort | uniq -c   # tracker key
git branch -r --format='%(refname:short)' | sed -E 's|origin/||; s|/.*||' | sort | uniq -c        # prefijos

# Stacks y gestores
ls package.json pnpm-lock.yaml package-lock.json yarn.lock pom.xml build.gradle* go.mod pyproject.toml 2>/dev/null
jq -r '.packageManager // "sin packageManager", (.dependencies // {} | keys | map(select(test("^(@nestjs/core|expo|react|react-native|astro|prisma|@prisma/client)$"))) | join(","))' package.json 2>/dev/null

# CI, linters y tareas
ls .github/workflows .gitlab-ci.yml azure-pipelines.yml bitbucket-pipelines.yml Taskfile.yml Makefile 2>/dev/null
ls -a | grep -E '^(\.eslintrc.*|eslint\.config\..*|\.prettierrc.*|biome\.json|lefthook\.ya?ml|\.husky|commitlint\.config\..*|\.editorconfig|renovate\.json|\.github/dependabot\.yml)$'

# Contratos, esquema, ownership, docs
git ls-files | grep -iE '(openapi|swagger|asyncapi)[^/]*\.(ya?ml|json)$' | head
git ls-files | grep -iE '(db/changelog|liquibase|flyway|migrations?)/' | head -5
git ls-files | grep -E '(^|/)CODEOWNERS$|^openspec/|^docs/adr|README\.md$' | head
```

Resumen a volcar en el PR (tabla): repo · stack · gestor · CI · linters · rama por defecto · protegidas · convención commits · tracker · contratos · migrador · CODEOWNERS.

Contratos (§3): registro de APIs del cliente → `contracts/` en el productor → repo central en la org del cliente solo con ≥ 3 consumidores y aprobación. Con repos separados (§29): `<repo api>/contracts/openapi.yaml` (§29 P2).

## Precedencia y waivers
| Nivel | Ejemplo | Puede |
|---|---|---|
| core | denies de hooks, test-integrity | fija el piso de seguridad |
| pack | convenciones NestJS, Liquibase | agrega reglas de stack |
| perfil | ramas `master`, commits sin Conventional, Flyway | adapta convenciones y **endurece** (más ramas protegidas, regulated) |
| repo | `.harness/client.yaml`, CLAUDE.md del repo | ajusta lo local |

Waiver en el perfil (relajar requiere registro explícito):
```yaml
waivers:
  - id: W-001
    rule: devcontainer
    reason: el cliente no permite contenedores en la estación del FDE
    approved_by: <rol del cliente>
    expires: 2027-01-31
```

## Plantilla de CLAUDE.md (≤ 100 líneas)
```markdown
# <repo>
Propósito en una línea. Specs en <hub>/openspec; contrato en <ruta>.

## Comandos
- `task setup` · `task dev` · `task verify` (lo mismo que la CI) · `task e2e`

## Convenciones
- Ramas: feature/<TICKET>-<slug> desde develop; hijos --<parte>; fix/ desde main.
- Commits Conventional con `Refs: <TICKET>`; CHANGELOG lo genera release-please.
- pnpm (packageManager fijado). Nada de npm/yarn.
- Toda integración por PR que mergea una persona.

## Reglas del repo
- <2–5 reglas específicas del repo: p. ej. "el esquema lo cambia solo <repo schema>">
```

## Scaffold `--greenfield`
Archivos que genera el agente en la rama de bootstrap:
- `README.md` (plantilla de `repo-standards`), `Taskfile.yml`, `lefthook.yml`, `commitlint.config.mjs`, `release-please-config.json`, `renovate.json`, `.editorconfig`, `.gitignore`, `.dockerignore`.
- `package.json` con `packageManager`, `Dockerfile`, `compose.yaml`, `compose.e2e.yaml` (según stack).
- `.github/workflows/*` (ver `ci-pipelines/references/workflows.md`) y `.github/pull_request_template.md`.
- `openspec/` o el enlace al hub de specs; `docs/adr/0001-*.md`.

Los crea una persona (deny para el agente), con el contenido propuesto en el PR:
- `CODEOWNERS`, `.github/prod-approvers`, `.release-please-manifest.json`.
- Configuración del repo (merge permitido, borrado de ramas), GitHub App de release, roles OIDC (`tofu apply`).

Orden en un proyecto con repos separados (§29): `specs` → `schema` → `api` → `app` → `site` (roles; los nombres reales salen de `harness project`) (el esquema antes que el back, §29 P3).
