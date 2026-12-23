---
name: handoff-docs
description: Usar cuando se prepara el traspaso o cierre de un engagement o proyecto (/handoff, /engagement-close), o se piden runbooks, inventario de secretos, matriz de ownership, CODEOWNERS de traspaso o revocación de accesos. Disparadores - handoff, traspaso, offboarding, runbook, rollback, ADR, CODEOWNERS, revocar token, bitácora, audit log, "quitar el plugin".
---

# Paquete de traspaso (handoff)

## Principio
El cliente debe poder operar, cambiar y desplegar todo sin el FDE ni el agente. Criterio de éxito: **quitar el plugin no rompe nada**.

## Cuándo
- `/handoff` al final del engagement o de una fase.
- Antes de `/engagement-close` (que borra config dir, bitácora y credenciales locales).
- Cuando se pide un runbook, el inventario de secretos o la matriz de ownership.

## Cuándo no
- Diseñar el deploy o los workflows: `container-deploy`, `ci-pipelines`.
- Documentación de producto o de negocio: specs y ADRs del hub, vía `change-proposal`.

## Reglas
1. **Todo en el repo del cliente** (o en su hub de docs), por PR que mergea una persona: `docs/handoff/` con los entregables de abajo. Nada queda solo en el repo privado del FDE.
2. **ADRs y specs archivadas:** ADRs vigentes enlazados; changes OpenSpec cerrados movidos a `archive/` (`/archive`); los abiertos listados con estado.
3. **Runbooks** de deploy, rollback y migraciones, con quién ejecuta cada paso (CI o persona) y comandos `task`. Base: `container-deploy/references/deploy-target-aws-ec2-ssm.md`.
4. **Estado de cambios abiertos:** PRs, ramas `feature/*` vivas, issues de flaky/cuarentena, waivers y su vencimiento.
5. **Mapa "qué se verifica dónde":** cada gate con su herramienta, workflow y si es preventivo o detectivo (en Free, la protección de ramas es solo detectiva, §28 U3).
6. **Matriz de ownership** por ruta y propuesta de `CODEOWNERS` de traspaso sin el FDE. El agente no edita `CODEOWNERS` ni `.github/prod-approvers` (hook): deja el contenido propuesto en el PR.
7. **Inventario de secretos solo con nombres:** de `gh secret list`, `gh variable list` y `secrets.*` en workflows, más parámetros del host por nombre. Nunca valores; sin `aws secretsmanager get-secret-value` (hook).
8. **Bitácora resumida** desde `$CLAUDE_CONFIG_DIR/harness/audit/<cliente>.jsonl` (ya redactada): conteos por tipo de acción, PRs abiertos, reruns propuestos. Nunca el JSONL crudo en el repo del cliente.
9. **Riesgos aceptados:** sin plan de pago, cualquier colaborador con escritura puede saltarse los gates (§28); waivers vigentes; iOS sin verificación automática (U4).
10. **Independencia del harness:** CI, lefthook y Taskfile no deben requerir el plugin. Si `ci.yml` usa `harness …`, se vendoriza en el repo, se instala desde una fuente que controla el cliente o se reemplaza; `harness-conformance` se elimina salvo que el cliente lo adopte. Los archivos de Claude (`CLAUDE.md`, `.claude/`, `.harness/`) se entregan o se eliminan según elija el cliente.
11. **Checklist de revocación** completo (abajo); cada ítem con responsable y fecha. El agente no revoca: prepara la lista y la persona la ejecuta.

## Patrón
Resumen de bitácora y de secretos (solo lectura):

```bash
AUDIT="$CLAUDE_CONFIG_DIR/harness/audit/<cliente>.jsonl"
# Acciones externas por tipo y resultado (los comandos ya vienen redactados)
jq -r '[(.command | split(" ")[0:3] | join(" ")), (.exit|tostring)] | @tsv' "$AUDIT" \
  | sort | uniq -c | sort -rn | head -30
jq -r 'select(.command|test("gh pr create")) | .ts[0:10]' "$AUDIT" | sort | uniq -c   # PRs por día
# Inventario de secretos: solo nombres
gh secret list --json name -q '.[].name'
gh variable list --json name -q '.[].name'
grep -rhoE 'secrets\.[A-Za-z0-9_]+' .github/workflows | sort -u
```

Mapa "qué se verifica dónde" (extracto):
| Qué | Herramienta | Dónde | Tipo |
|---|---|---|---|
| Nombre de rama y base | `harness branch-check` | `ci.yml` | preventivo si la persona revisa el check |
| Título Conventional + ticket | commitlint | `harness merge-gate` en `merge-bot.yml` | preventivo (revisión) |
| Push directo a `main`/`develop` | API de commits/PRs | `guard-direct-push.yml` | **detectivo** |
| Tests no debilitados | `harness test-integrity` | `ci.yml` | preventivo (revisión) |
| CVE crítico con fix | Trivy | `_build-image.yml` | bloqueante |
| Autor del deploy a prod | `.github/prod-approvers` | `cd-prod.yml` | bloqueante |

## Checklist de revocación
- [ ] Token fine-grained del agente revocado (y GitHub App de bootstrap si era del FDE).
- [ ] FDE fuera de colaboradores/equipos, `CODEOWNERS` y `.github/prod-approvers` (lo edita una persona).
- [ ] Accesos del FDE en la nube (IAM/SSO), Jira, EAS y registries retirados; roles OIDC intactos (son del cliente).
- [ ] Tokens del tracker y MCP en el keyring/config dir borrados; MCP de solo lectura desautorizados.
- [ ] Secretos que el FDE pudo conocer, rotados por el cliente (lista por nombre).
- [ ] `/engagement-close`: config dir, bitácora (según retención acordada), devcontainer y clones locales eliminados.
- [ ] Waivers cerrados o traspasados con dueño del cliente.

## Checklist de revisión
- [ ] Cada runbook dice quién ejecuta cada paso y se probó al menos en dev.
- [ ] Ningún valor de secreto, dato real ni URL interna en `docs/handoff/`.
- [ ] La CI pasa en una rama de prueba sin el plugin instalado.
- [ ] Riesgos aceptados y waivers explícitos.

## Errores comunes
| Error | Corrección |
|---|---|
| Copiar el JSONL de auditoría al repo | Solo el resumen agregado |
| Inventario con valores "enmascarados" | Solo nombres |
| `ci.yml` llama a `harness` instalado desde el plugin | Vendorizar o reemplazar los pasos |
| Runbook "ejecutar el deploy" sin actor | Indicar CI o persona y el comando `task` |
| Olvidar quitar al FDE de `prod-approvers` | Ítem explícito en la revocación |

## Referencias
- `references/handoff-structure.md`: árbol de `docs/handoff/` y plantillas de runbook y ownership.
- Skills relacionadas: `container-deploy`, `ci-pipelines`, `engagement-bootstrap`, `repo-standards`.
