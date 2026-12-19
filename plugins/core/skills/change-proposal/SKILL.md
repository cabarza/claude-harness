---
name: change-proposal
description: Usar cuando se abre un ticket (Jira <KEY>-<n>, GH-n) o se ejecuta /propose y hay que redactar la propuesta OpenSpec del change: proposal.md, escenarios WHEN/THEN con ID SC-*, tier, bloque de datos y plan de hijos. Keywords: change proposal, openspec change, spec delta, acceptance criteria, scenarios, SC-PROJ, tier, data block, child branches.
---

# Propuesta de cambio (OpenSpec)

## Principio
Una página o menos que fija **qué** cambia y **cómo se verifica** antes de tocar código. Todo lo que no esté como escenario `SC-*` no existe para QA (§19): una duda se convierte en un escenario nuevo. Cada change es una **rebanada vertical**: cruza las capas que necesita y termina en algo que un usuario puede usar en un ambiente desplegado (§30).

## Cuándo
- `/propose <TICKET>` o cualquier ticket que cambie comportamiento, contrato, esquema o datos.
- Al cambiar el alcance de un change abierto (se edita la propuesta y sus SC antes que el código).

## Cuándo no
- Tier bajo sin cambio de comportamiento (typo, refactor puro, estilos): basta el commit con `Refs:`.
- Diseño de amenazas detallado: va en `threat.md` (skill `threat-model`), no aquí.

## Reglas
1. **Ubicación.** Con hub de specs (§29) el change vive en `<repo specs>/openspec/changes/<KEY>-<n>-<slug>/` (§29 P1); en un solo repo, en `openspec/changes/<TICKET>-<slug>/` del repo. El change-id es `<TICKET>-<slug>` en kebab-case y coincide con la rama `feature/<TICKET>-<slug>` (gate: `harness branch-check`).
2. **Archivos.** `proposal.md` (≤ 1 página), `specs/<capacidad>/spec.md` (delta OpenSpec con los escenarios) y `tasks.md` (plan de hijos). `threat.md` solo en tier alto.
3. **Escenarios.** Cada escenario va como `#### Scenario: SC-<TICKET>-<n> <título>` con viñetas `**GIVEN**`/`**WHEN**`/`**THEN**`. El ticket va en mayúsculas (`SC-PROJ-12-1`), `n` es correlativo y **nunca se reutiliza** aunque el escenario se elimine. Gate: `harness spec-coverage` (regex `SC-[A-Z0-9-]+-\d+`) exige 100 % en la CI del PR padre.
4. **Un THEN observable por escenario.** Resultado verificable desde fuera (respuesta HTTP, estado en BD, texto o rol en pantalla). Nada de "funciona correctamente".
5. **Cobertura del ticket.** Cada criterio de aceptación del ticket se mapea a uno o más SC. Incluye al menos un escenario de error/denegación por cada operación nueva (401/403/404/422).
6. **Tier.** Estímalo con la tabla §4 al proponer y anota las señales. Se confirma con `harness triage --json` en cada repo de código cuando hay diff; vale el **más alto**. Una persona puede subirlo, nunca bajarlo.
7. **Bloque de datos (§5)** en tier medio y alto: exactamente 5 líneas (datos+clasificación, finalidad+base legal, minimización, retención+borrado, exposición+scope) o la línea `N/A: no toca datos personales`. Cómo llenarlo: skill `privacy-by-design`.
8. **Contrato afectado.** Lista los operationId nuevos/modificados y si hay breaking change (lo decide `oasdiff` en CI, skill `api-first`). Toda operación nueva lleva `x-change-id: <TICKET>-<slug>`.
9. **Plan de hijos por repo/capa.** Orden fijo con repos separados (§29 P2–P3): `schema` → `api` (contrato + implementación) → `app` (roles de `harness project`). BD y back comparten hijo cuando están en el mismo repo (§21). Sufijos de hijo del scaffold: `--esquema` (liquibase), `--api` (back), `--app` (front). Cada hijo es `feature/<TICKET>-<slug>--<parte>` y termina en un PR que mergea una persona (§28 U1).
10. **Sin datos reales.** Ejemplos con valores ficticios; el ticket se lee con `harness tracker get <KEY>`, que redacta la PII antes de entregarla al agente.
11. **Rebanada vertical.** Al menos un SC tiene un THEN que ve el usuario final (pantalla, email, respuesta que consume la app).
    - Si el ticket es de una sola capa (por ejemplo "integrar Prisma" o "cliente de API generado"), se avisa a la persona y se le pregunta si sigue así o si se buscan tickets relacionados para abordarlos juntos (`/propose`, paso 1b).
    - Si sigue así, es porque se trata del esqueleto andante o de un habilitador aprobado. La propuesta anota el motivo en `Alcance`.
    - Si se juntan, la historia de usuario es el ticket principal: da el change-id, la rama y los `SC-*`. Los demás van en `Tickets incluidos` y en el `Refs:` de commits y PRs.
    - Guía para elegir el conjunto: skill `engagement-bootstrap`, `references/backlog-vertical.md`.
12. **Liberación.** La sección `Liberación` dice a qué ambiente llega el change al mergearse y cómo lo ve el usuario: visible para todos, detrás de un flag (nombre y valor por ambiente) o solo para el grupo piloto. Si el proyecto aún no tiene pipeline de despliegue, se anota como bloqueo de la liberación, no se omite la sección.
13. **Infraestructura y configuración.** La propuesta declara qué recursos, variables y secretos crea el change, o dice `ninguna`. Es parte del intent que una persona aprueba (§32 S1); el despliegue a prod siempre se aprueba aparte. `harness intent check` exige la sección.

## Patrón
`<repo specs>/openspec/changes/PROJ-12-presupuesto-mensual/proposal.md` (ficticio):

```markdown
# PROJ-12 Presupuesto mensual
**Tier:** alto (campo `sensitive` nuevo en la API; changelog aditivo) · **Ticket:** PROJ-12 · **Tickets incluidos:** PROJ-15 (tabla `budget`) · threat.md

## Problema
El usuario no puede fijar un monto objetivo mensual ni ver su avance.

## Alcance
- Incluye: crear/consultar el presupuesto del mes del usuario autenticado.
- Excluye: notificaciones push y presupuestos compartidos (ticket aparte).

## Escenarios (detalle en specs/budget/spec.md)
- SC-PROJ-12-1 Crear presupuesto válido → 201 con el presupuesto.
- SC-PROJ-12-2 Monto ≤ 0 → 422 problem+json.
- SC-PROJ-12-3 Sin token → 401 problem+json.
- SC-PROJ-12-4 La pantalla Presupuesto muestra el avance en %.

## Datos personales
1. `budget.amount`, `budget.month` (sensitive: datos financieros del titular, §29 P9); `budget.id` (internal).
2. Finalidad: mostrar el avance del gasto. Base legal: ejecución del contrato del servicio.
3. Minimización: no se guarda descripción libre; solo monto y mes.
4. Retención: mientras la cuenta exista; se borra con la cuenta (job de purgado).
5. Exposición: solo el titular, `security: bearer` con scope `budgets:write`/`budgets:read`.

## Contrato
- Nuevas: `createBudget`, `getCurrentBudget` (`x-change-id: PROJ-12-presupuesto-mensual`). Breaking: no.

## Liberación
- Dev al mergear en `develop`; staging y prod con el release siguiente.
- Detrás del flag `budgets` (activo en dev y staging, apagado en prod hasta validar con el grupo piloto).

## Plan de hijos
0. `threat.md` validado por una persona antes del fan-out (tier alto, secuencial §21).
1. `--esquema` <repo schema>: tabla `budget` (createTable, remarks con clasificación).
2. `--api` <repo api>: contrato → tests en rojo → implementación.
3. `--app` <repo app>: cliente generado desde el artefacto → pantalla Presupuesto → E2E.
```

Escenario en `specs/budget/spec.md`:

```markdown
## ADDED Requirements
### Requirement: Presupuesto mensual
El sistema SHALL permitir al titular fijar un presupuesto por mes.

#### Scenario: SC-PROJ-12-2 Monto no positivo
- **GIVEN** un usuario autenticado sin presupuesto en el mes
- **WHEN** envía POST /v1/budgets con amount = 0
- **THEN** responde 422 `application/problem+json` con `type` `.../invalid-amount`
```

## Checklist de revisión
- [ ] Carpeta y change-id `<TICKET>-<slug>` coinciden con la rama padre.
- [ ] `proposal.md` cabe en una página; problema, alcance (incluye/excluye), tier, datos, contrato y plan de hijos presentes.
- [ ] Todo criterio de aceptación del ticket tiene ≥ 1 `SC-*`; hay escenarios de error y de autorización.
- [ ] IDs `SC-<TICKET>-<n>` únicos, en mayúsculas, sin reutilizar números.
- [ ] Bloque de datos de 5 líneas o `N/A: no toca datos personales`, coherente con `x-data-classification`.
- [ ] Tier ≥ señales de §4; si es alto, existe `threat.md`.
- [ ] Orden de hijos respeta liquibase → back → front.
- [ ] Es una rebanada vertical: algún SC lo observa el usuario final, o la propuesta justifica la excepción (esqueleto andante o habilitador aprobado).
- [ ] La sección `Liberación` dice ambiente, visibilidad (todos, flag o piloto) y bloqueos.
- [ ] La sección `Infraestructura y configuración` lista recursos, variables y secretos (o `ninguna`) y `harness intent check` pasa.

## Errores comunes
| Error | Corrección |
|---|---|
| `SC-proj-12-1` o `SC-12-1` | `SC-PROJ-12-1`: el ticket completo y en mayúsculas |
| THEN vago ("se guarda bien") | Estado observable: código HTTP, cuerpo, fila, texto visible |
| Tier bajado "porque es pequeño" | El tier solo sube; manda `harness triage` y §4 |
| Bloque de datos en prosa larga | 5 líneas numeradas, una por punto |
| Change en el repo de código cuando hay hub de specs | Va en `<repo specs>/openspec/changes/` (§29 P1) |
| Renumerar escenarios al borrar uno | Los números no se reutilizan; se borra y se crea uno nuevo |
| Change de una capa "para dejar listo" (Prisma, colas, cliente generado) | Avisar y preguntar: seguir solo (habilitador aprobado) o juntarlo con la primera historia que lo usa |
| Juntar todos los tickets de la épica | Solo los que hacen falta para que un usuario use la historia principal |
| Esquema completo de un dominio por adelantado | Solo las tablas que usan los SC del change; lo demás llega con su historia |
| Change terminado que nadie puede usar | `Liberación` con ambiente y flag; si falta el pipeline, es un bloqueo explícito |

## Referencias
- `references/plantilla.md`: plantilla de `proposal.md`, `spec.md` y `tasks.md` (el scaffold copia `plugins/core/templates/docs/openspec/templates/proposal.md`; ambas deben coincidir).
- Skills: `privacy-by-design` (bloque de datos), `api-first` (contrato), `threat-model` (tier alto), `test-strategy` y `e2e-from-spec` (de SC a tests).
- Acuerdo §4, §5, §16, §19, §20, §29, §30.
