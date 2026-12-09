# Estructura del paquete de traspaso

```
docs/handoff/
  README.md                 # índice, alcance, fecha, responsables del cliente
  estado.md                 # cambios abiertos, ramas vivas, flaky/cuarentena, waivers
  verificaciones.md         # mapa "qué se verifica dónde"
  ownership.md              # matriz por ruta + CODEOWNERS propuesto
  secretos.md               # inventario por nombre
  bitacora.md               # resumen agregado de la bitácora del agente
  riesgos.md                # riesgos aceptados (§28) y waivers
  revocacion.md             # checklist con responsable y fecha
  runbooks/
    deploy.md
    rollback.md
    migraciones.md
docs/adr/                   # ADRs vigentes (enlazados desde README)
openspec/changes/archive/   # specs cerradas (o en el hub de docs)
```
En multirepo con hub de docs (p. ej. PiggyBank, §29), `docs/handoff/` vive en el hub y cada repo de código enlaza su runbook específico desde el README (sección Despliegue).

## Plantilla de runbook
```markdown
# Runbook: <deploy | rollback | migraciones> de <repo/servicio>

| Campo | Valor |
|---|---|
| Disparo | <push a develop | tag v* | PR de promoción de prod.lock> |
| Ejecuta | <CI (workflow) | persona (rol)> |
| Prerrequisitos | <checks en verde, attestation, aprobador en prod-approvers> |

## Pasos
1. <acción> — <quién> — `task …` o workflow
2. ...

## Verificación
- Healthcheck: <endpoint o comando>
- Señales a observar: <métrica/log por nombre>

## Si falla
- <acción de rollback y quién la ejecuta>
```

Migraciones (Liquibase, §18, §29 P3): el one-shot corre antes del back en el host; `liquibase tag` previo a cada `update`; rollback de BD solo en job manual y para changesets no destructivos; el esquema se cambia primero en el repo de Liquibase y después en el back (expand/contract).

## Plantilla de ownership
| Ruta | Dueño (equipo/rol del cliente) | Reviewer de respaldo | Notas |
|---|---|---|---|
| `.github/**`, `deploy/**`, `infra/**` | <plataforma> | <...> | tier alto |
| `contracts/**` | <backend> | <frontend> | consumidores afectados |
| `db/changelog/**` | <datos> | <backend> | tier mínimo medio |
| `src/**` | <equipo del servicio> | <...> | |

`CODEOWNERS` propuesto (lo escribe una persona del cliente):
```
.github/**            @<org>/<plataforma>
deploy/**             @<org>/<plataforma>
infra/**              @<org>/<plataforma>
contracts/**          @<org>/<backend>
db/changelog/**       @<org>/<datos>
.github/prod-approvers @<org>/<plataforma>
CODEOWNERS            @<org>/<plataforma>
```

## Plantilla de inventario de secretos
| Nombre | Dónde vive | Usado por | Rotación | Dueño |
|---|---|---|---|---|
| `JIRA_API_TOKEN` | secret de Actions | `tracker-sync.yml` | <frecuencia> | <rol> |
| `DB_PASSWORD` | SSM Parameter Store | host (instance profile) | <frecuencia> | <rol> |

## Resumen de bitácora (formato)
| Periodo | PRs abiertos | Pushes | Reruns propuestos | Comandos con exit ≠ 0 |
|---|---|---|---|---|
| <semana> | n | n | n | n |
La bitácora fuente (`$CLAUDE_CONFIG_DIR/harness/audit/*.jsonl`) se conserva o borra según la retención acordada y nunca se entrega cruda.
