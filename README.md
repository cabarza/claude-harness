# claude-harness

Marketplace de plugins de Claude Code para desarrollo SDD multirepo de un Forward Deployed Engineer (FDE). Stack piloto: React, React Native, NestJS y PostgreSQL con Liquibase 5.x Community. El diseño completo está en [docs/acuerdo-arquitectura-harness.md](docs/acuerdo-arquitectura-harness.md) y el uso diario en [docs/GUIA.md](docs/GUIA.md).

## Estado

**MVP en curso.** Fase 0 (guardrails) completa. El MVP agrega:

- 21 skills repartidas en `core`, `pack-nest`, `pack-rn`, `pack-react` y `pack-pg`;
- 7 subagentes y 10 comandos;
- `harness tracker` (Jira), `harness ci-logs` y `harness scaffold`, con plantillas para los repos nest, expo, liquibase, astro y docs.

El perfil de referencia multirepo (§29) y su flujo paso a paso están en la [guía §13](docs/GUIA.md).

## Instalación

```bash
claude plugin marketplace add /ruta/a/claude-harness
claude plugin install core@claude-harness
# packs según el stack del repo
claude plugin install pack-nest@claude-harness   # NestJS
claude plugin install pack-rn@claude-harness     # Expo / React Native
claude plugin install pack-react@claude-harness  # React web
claude plugin install pack-pg@claude-harness     # PostgreSQL / Liquibase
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
| `PreToolUse` (Bash) | **Bloquea:**<br>• push a `main`/`develop`, `--force` y tags<br>• `gh pr merge`/approve<br>• releases, workflows y secretos de GitHub<br>• `tofu apply`, `task deploy:run` y `task infra:bootstrap`<br>• push de imágenes<br>• Liquibase/psql contra BD no local<br>• lectura de `.env` y credenciales<br>• escritura de archivos protegidos<br><br>**Pide confirmación:**<br>• `curl \| sh`<br>• npm/yarn en repos pnpm<br>• `--update-snapshots`<br>• `--force-with-lease` |
| `PreToolUse` (archivos) | **Bloquea:**<br>• secretos<br>• editar `CHANGELOG.md`, `*.lock` de deploy, `CODEOWNERS` y `prod-approvers`<br>• cambiar `version` de `package.json`<br>• `.only` o `.skip` sin cuarentena<br>• bajar umbrales de cobertura o mutation<br>• editar tests bloqueados<br><br>**Pide confirmación:**<br>• workflows, IaC y deploy<br>• migraciones destructivas |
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

## Despliegue

`harness scaffold` deja en cada repo desplegable (`nest`, `liquibase`, `expo`, `astro`) los workflows `cd-dev.yml`, `cd-staging.yml` y `cd-prod.yml`, y la carpeta `deploy/`:

| Archivo | Contenido |
|---------|-----------|
| `deploy/deploy.env` | Target, nombre de imagen, plataforma, proyecto, registry y región (no secretos) |
| `deploy/envs/<ambiente>.env` | Rol OIDC, bucket o distribución y URL de smoke del ambiente. Sin `AWS_ROLE`, ese ambiente no se despliega |
| `deploy/envs/<ambiente>.lock` | Lo desplegado (tag y digest o SHA-256). Solo lo escriben los workflows |
| `deploy/targets/<target>/` | `aws-ec2-ssm` (contenedores por SSM, sin SSH) o `aws-s3-cloudfront` (sitio estático) |
| `deploy/config/<ambiente>.js` | Solo web: configuración pública en runtime (`window.__APP_CONFIG__`) |

El tipo `tofu` crea el repo de infraestructura con ECR, los roles OIDC por repo y ambiente, y el instance profile del host. Las decisiones están en el acuerdo, §31; el flujo de release, en la guía (Flujo C).

## CLI `harness`

| Comando | Uso |
|---------|-----|
| `harness triage [--base] [--fail-on alto] [--json]` | Tier de riesgo bajo/medio/alto del diff (§4) |
| `harness branch-check [--branch] [--base]` | Nombres y destinos válidos del git flow (§15) |
| `harness readme-check [archivo]` | README estandarizado y sin secretos (§16) |
| `harness spec-coverage [--specs] [--reports] [--change]` | 100 % de escenarios `SC-<TICKET>-<n>` con test (§19) |
| `harness test-integrity [--base] [--labels]` | El diff no debilita tests (§19) ni, en la CI del PR, cambia el contrato de la API desde una rama sin ticket |
| `harness lock-tests list\|add\|remove` | Tests fijados por `test-writer`; solo el orquestador puede usarlo |
| `harness tracker get\|related\|transition\|comment\|link <KEY>` | Jira sin LLM: lee tickets y sus relacionados con PII redactada y los mueve (§20) |
| `harness ci-logs [--run] [--branch]` | Solo el paso fallido de la CI, truncado y redactado |
| `harness project [show\|key\|repos\|current\|specs\|check]` | Clave del tracker y repos del proyecto (nombre, rol, stack, ruta) definidos en el perfil |
| `harness secrets status\|request\|generate\|set` | Secretos del repo en SSM (§32): el agente crea los generables y avisa los que faltan; los externos los ingresa una persona con `set`, sin eco. Nunca se imprime ni se descifra un valor |
| `harness intent check\|hash\|verify\|approve` | Intent del change y su aprobación (§32 S1): valida la propuesta, calcula su hash y comprueba `approval.json`, que solo escribe la CI tras el label `intent-approved` de una persona |
| `harness merge-gate --head-ref … --base-ref … --checks …` | Decide si el merge bot puede mergear un PR (§32 S2): `merge`, `wait`, `blocked` o `human`. El tier no bloquea (`--max-tier` lo restringe). Solo evalúa; el merge lo hace el workflow `merge-bot.yml` |
| `harness flaky check --file <ruta> --name <texto>` | Repite una prueba en tres condiciones para saber si es inestable |
| `harness quarantine add\|remove\|list\|check` | Desactiva una prueba inestable con ticket y vencimiento de 14 días; la aprueba una persona |
| `harness mutation run\|report --change <id>` | Mide en local si las pruebas detectan errores en las líneas que cambió el PR y deja la evidencia que exige el merge gate con `mutation: required` |
| `harness sync [<repo>...] [--version] [--check\|--apply]` | Alinea los repos con una versión del harness: re-renderiza `merge-bot.yml` e `intent-approval.yml` y sube el pin del CLI; con `--apply` abre un PR por repo y exige que el tag exista |
| `harness promote candidate\|deploy\|verify` | Release del producto con una sola aprobación (§31 D9): arma el PR con lo que está en staging, lo despliega repo por repo y cada repo comprueba quién lo aprobó. Lo corren los workflows; `deploy` está vedado al agente |
| `harness evidence <run\|check>` | Corre `task ci` en local y deja la evidencia ligada al código, que el merge bot exige en los PR hijos (§32 S9) |
| `harness doctor merge-bot [--repo owner/nombre]` | Diagnostica por qué el merge bot no funciona: rama por defecto, tag del pin, variables, secret, hub y causa de la última corrida fallida |
| `harness scaffold [<tipo>] --dest <dir> [--var K=V]` | Plantillas del repo (CI, Taskfile, lefthook, release-please, compose, despliegue…) sin sobrescribir; toma clave, nombre y tipo del perfil. Tipos: `nest`, `liquibase`, `expo`, `astro`, `docs`, `tofu` |

## Comandos y subagentes

**Comandos:**
- `/propose`, `/apply`, `/verify`, `/review`, `/archive`, `/triage` y `/ci-fix`;
- `/engagement-init`, `/engagement-close` y `/handoff`.

**Subagentes:**
- autoría: `contract-author`, `test-writer` e `implementer`;
- revisión: `security-privacy-reviewer`, `db-migration-reviewer` y `pipeline-security-reviewer`;
- diagnóstico: `flaky-investigator` (pruebas inestables).

El detalle de cada uno está en `plugins/core/commands/` y `plugins/core/agents/`. Las reglas para escribir componentes nuevos están en [docs/authoring.md](docs/authoring.md).

## Desarrollo

```bash
pnpm test        # node --test: unit + pruebas de abuso de hooks
pnpm validate    # claude plugin validate
```

Los commits siguen Conventional Commits. Toda integración se hace por PR aprobado manualmente.

## Licencia

MIT
