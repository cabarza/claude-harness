# claude-harness

Marketplace de plugins de Claude Code para desarrollo SDD multirepo de un Forward Deployed Engineer (FDE). Stack piloto: React, React Native, NestJS y PostgreSQL con Liquibase 5.x Community. El diseño completo está en [docs/acuerdo-arquitectura-harness.md](docs/acuerdo-arquitectura-harness.md) y el uso diario en [docs/GUIA.md](docs/GUIA.md).

## Estado

**Fase 0: guardrails.** El plugin `core` trae hooks deterministas y el CLI `harness`. Skills, agentes, comandos y plantillas de scaffold llegan en el MVP (§12, §23).

## Instalación

```bash
claude plugin marketplace add /ruta/a/claude-harness
claude plugin install core@claude-harness
```

Requisitos: Node ≥ 22.23.4 y git. Para aislar cada cliente, define un perfil en `$CLAUDE_CONFIG_DIR/harness/profile.yaml` o en `HARNESS_PROFILE` (§10):

```yaml
client: acme
root: ~/engagements/acme
regulated: true
git:
  remotes: [github.com/acme/*]
  protected_branches: [main, develop]
isolation:
  allow_paths: [~/engagements/acme-notes]
```

## Qué hace el plugin `core`

| Hook | Efecto |
|------|--------|
| `PreToolUse` (Bash) | **Bloquea:**<br>• push a `main`/`develop`, `--force` y tags<br>• `gh pr merge`/approve<br>• releases, workflows y secretos de GitHub<br>• `tofu apply`<br>• push de imágenes<br>• Liquibase/psql contra BD no local<br>• lectura de `.env` y credenciales<br>• escritura de archivos protegidos<br><br>**Pide confirmación:**<br>• `curl \| sh`<br>• npm/yarn en repos pnpm<br>• `--update-snapshots`<br>• `--force-with-lease` |
| `PreToolUse` (archivos) | **Bloquea:**<br>• secretos<br>• editar `CHANGELOG.md`, `*.lock` de deploy, `CODEOWNERS` y `prod-approvers`<br>• cambiar `version` de `package.json`<br>• `.only` o `.skip` sin issue<br>• bajar umbrales de cobertura o mutation<br>• editar tests bloqueados<br><br>**Pide confirmación:**<br>• workflows, IaC y deploy<br>• migraciones destructivas |
| Engagement | **Bloquea:**<br>• rutas fuera de `root`<br>• repos con remotes de otro cliente<br>• todo, si el perfil es inválido (fail closed) |
| `SessionStart` | Inyecta el cliente, la rama y las reglas de integración |
| `PostToolUse` | Registra en una bitácora JSONL, con tokens redactados, los comandos con efecto externo. Va en `$CLAUDE_CONFIG_DIR/harness/audit/` |
| `SubagentStop` | Bloquea el cierre de un subagente si falla `test-integrity` o `task verify:changed` |

Los hooks dan feedback temprano y no son la barrera de seguridad. Las barreras reales son:

- los checks de CI;
- los permisos del token;
- la trust policy de IAM;
- la revisión humana de cada PR.

El parser de shell hace lo que puede, pero no cubre todos los casos.

## CLI `harness`

| Comando | Uso |
|---------|-----|
| `harness triage [--base] [--fail-on alto] [--json]` | Tier de riesgo bajo/medio/alto del diff (§4) |
| `harness branch-check [--branch] [--base]` | Nombres y destinos válidos del git flow (§15) |
| `harness readme-check [archivo]` | README estandarizado y sin secretos (§16) |
| `harness spec-coverage [--specs] [--reports] [--change]` | 100 % de escenarios `SC-<TICKET>-<n>` con test (§19) |
| `harness test-integrity [--base] [--labels]` | El diff no debilita tests (§19) |
| `harness lock-tests list\|add\|remove` | Tests fijados por `test-writer`; solo el orquestador puede usarlo |

## Desarrollo

```bash
pnpm test        # node --test: unit + pruebas de abuso de hooks
pnpm validate    # claude plugin validate
```

Los commits siguen Conventional Commits. Toda integración se hace por PR aprobado manualmente.

## Licencia

MIT
