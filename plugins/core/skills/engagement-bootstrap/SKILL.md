---
name: engagement-bootstrap
description: Usar cuando se inicia un engagement o proyecto (/engagement-init, incluido --greenfield), se redacta o interpreta profile.yaml, o hay dudas de qué convención manda entre harness, pack, perfil del cliente y repo. Disparadores - nuevo cliente, onboarding, discovery, profile.yaml, HARNESS_PROFILE, CLAUDE_CONFIG_DIR, CLAUDE.md, scaffold, greenfield, regulated, waiver, remotes, precedencia.
---

# Bootstrap de engagement y perfil del cliente

## Principio
Primero se descubre, después se propone: el harness **adopta** las convenciones del cliente y deja la huella mínima. El perfil solo endurece; nunca relaja los denies de seguridad.

## Cuándo
- `/engagement-init` en repos existentes o `--greenfield` para un proyecto nuevo.
- Redactar, revisar o interpretar `profile.yaml` (absorbe `client-profile`).
- Resolver un conflicto de convenciones entre harness, pack, perfil y repo.

## Cuándo no
- Cerrar o traspasar el engagement: `handoff-docs`. Detalle de workflows: `ci-pipelines`.
- Convenciones de código de un stack: la skill del pack correspondiente.

## Reglas
1. **Aislamiento antes que nada:** `CLAUDE_CONFIG_DIR` propio del cliente y perfil en `$CLAUDE_CONFIG_DIR/harness/profile.yaml` (o `HARNESS_PROFILE`). El original vive en el repo privado del FDE `engagements/<cliente>/profile.yaml`, nunca en el repo del cliente. Gate: hook SessionStart + PreToolUse (remotes y rutas fuera de `root` se bloquean; perfil inválido bloquea todo).
2. **Devcontainer por defecto**; obligatorio si `regulated: true`. Desactivarlo es un waiver registrado.
3. **Discovery determinista y de solo lectura** (script en `references/discovery.md`, explorador Haiku): stacks y gestores, CI, linters/formatters, ramas y su protección, convención de commits, ubicación de contratos, tracker, migrador, CODEOWNERS. Sin leer `.env*` ni secretos (hook).
4. **Borrador de `profile.yaml`** con los campos que usa `lib/engagement.mjs`: `client`, `root`, `regulated`, `git.remotes` (globs), `git.protected_branches`, `isolation.allow_paths`; más los de §10 (CI, convenciones, migrador, régimen, proveedor de modelo, aprobadores, waivers) como datos. Formato YAML simple: mapas, listas y escalares; sin anclas ni bloques multilínea (`yaml-lite`).
5. **Precedencia `core < pack < perfil < repo`:** la convención del cliente gana (nombres de rama, commits, linters), pero ningún nivel relaja un deny del core. Relajar exige waiver en el perfil, y no se admite waiver de protección de ramas si `regulated: true` con repo privado Free (§17, §28).
6. **Ramas protegidas del cliente:** si usa `master`, `release/*` o `trunk`, se listan en `git.protected_branches`; los hooks las respetan.
7. **CLAUDE.md ≤ 100 líneas** y solo si el cliente adopta Claude: comandos `task`, convenciones del repo y enlaces; sin secretos, URLs internas ni datos del cliente. Si adopta el harness, se exporta solo `.harness/client.yaml` (convenciones, gates, aprobadores).
8. **PR de footprint mínimo:** una rama `feature/<TICKET>-harness-bootstrap` (o la convención del cliente), con lo imprescindible (Taskfile si falta, CLAUDE.md, ajustes de CI aprobados). No cambia linters, formatos ni flujo del cliente. La persona lo revisa y mergea.
9. **`--greenfield`:** scaffold completo con los estándares del harness (`repo-standards`, `ci-pipelines`, `container-deploy`). `CODEOWNERS`, `.github/prod-approvers` y `.release-please-manifest.json` están en deny para el agente: se proponen en la descripción del PR y los crea una persona.
10. **Ajustar `harness triage`** a las rutas detectadas (contratos, changelogs, auth) y registrar el resultado del discovery en el PR.
11. **Token del agente** fine-grained, solo los repos del engagement, sin `administration`, `secrets` ni `actions:write`; `workflows: write` solo durante el scaffold.

## Patrón
Proyecto multirepo de referencia (§29): 5 repos clonados bajo una raíz, `docs` como hub de specs.

```yaml
# $CLAUDE_CONFIG_DIR/harness/profile.yaml  (copia del repo privado de engagements)
client: acme
root: ~/work/acme                   # contiene los 5 clones; fuera de aquí, deny
regulated: false                    # confirmar con el cliente: si hay datos financieros reales, true
git:
  host: github
  remotes:
    - github.com/<owner>/<proyecto>-*   # docs, back, liquibase, front, landing
  protected_branches: [main, develop]
isolation:
  allow_paths: []
ci: github-actions
tracker:
  kind: jira
  key: PROJ
conventions:
  branches: harness                 # feature/<TICKET>-<slug>, hijos --<parte>
  commits: conventional             # Refs: PROJ-<n>
  package_manager: pnpm
migrator: liquibase
specs_hub: <proyecto>-docs/openspec # /propose crea changes aquí (§29 P1)
contracts: <proyecto>-back/contracts/openapi.yaml   # §29 P2
model_provider: anthropic-api
approvers:
  prod: <persona>
waivers: []
```

Repos y packs: `docs` (core), `back` (core + pack-nest), `liquibase` (core + pack-pg, tier mínimo medio), `front` (core + pack-rn + pack-react), `landing` (core, solo estándares).

## Checklist de revisión
- [ ] El perfil carga sin error (SessionStart no avisa "PERFIL INVÁLIDO") y los remotes coinciden.
- [ ] `regulated` confirmado con el cliente; devcontainer acorde.
- [ ] Ningún campo del perfil relaja un deny; los waivers tienen motivo, aprobador y vencimiento.
- [ ] CLAUDE.md ≤ 100 líneas, sin secretos ni datos reales.
- [ ] El PR de footprint no cambia convenciones del cliente y lista el resultado del discovery.
- [ ] En greenfield, los archivos protegidos quedan propuestos para la persona.

## Errores comunes
| Error | Corrección |
|---|---|
| Imponer `feature/<TICKET>` a un cliente con otra convención | Adoptar la suya en el perfil |
| Perfil en el repo del cliente | Repo privado del FDE; al cliente solo `.harness/client.yaml` si adopta |
| `regulated: false` por defecto sin preguntar | Confirmarlo; ante duda, `true` |
| Usar el PAT de admin del FDE | Token fine-grained propio o waiver |
| Bloques `|` multilínea en el perfil | Escalares simples (yaml-lite no los soporta) |
| CLAUDE.md de 300 líneas | ≤ 100; el detalle va en skills y docs |

## Referencias
- `references/discovery.md`: comandos de discovery, plantilla de CLAUDE.md y scaffold greenfield.
- Skills relacionadas: `repo-standards`, `ci-pipelines`, `container-deploy`, `handoff-docs`.
