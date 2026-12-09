---
name: change-proposal
description: Usar cuando se abre un ticket (Jira PBK-n, GH-n) o se ejecuta /propose y hay que redactar la propuesta OpenSpec del change: proposal.md, escenarios WHEN/THEN con ID SC-*, tier, bloque de datos y plan de hijos. Keywords: change proposal, openspec change, spec delta, acceptance criteria, scenarios, SC-PBK, tier, data block, child branches.
---

# Propuesta de cambio (OpenSpec)

## Principio
Una página o menos que fija **qué** cambia y **cómo se verifica** antes de tocar código. Todo lo que no esté como escenario `SC-*` no existe para QA (§19): una duda se convierte en un escenario nuevo.

## Cuándo
- `/propose <TICKET>` o cualquier ticket que cambie comportamiento, contrato, esquema o datos.
- Al cambiar el alcance de un change abierto (se edita la propuesta y sus SC antes que el código).

## Cuándo no
- Tier bajo sin cambio de comportamiento (typo, refactor puro, estilos): basta el commit con `Refs:`.
- Diseño de amenazas detallado: va en `threat.md` (skill `threat-model`), no aquí.

## Reglas
1. **Ubicación.** En PiggyBank el change vive en el hub `piggy-bank-docs/openspec/changes/<PBK-n>-<slug>/` (§29 P1); en otros proyectos, en `openspec/changes/<TICKET>-<slug>/` del repo. El change-id es `<TICKET>-<slug>` en kebab-case y coincide con la rama `feature/<TICKET>-<slug>` (gate: `harness branch-check`).
2. **Archivos.** `proposal.md` (≤ 1 página), `specs/<capacidad>/spec.md` (delta OpenSpec con los escenarios) y `tasks.md` (plan de hijos). `threat.md` solo en tier alto.
3. **Escenarios.** Cada escenario va como `#### Scenario: SC-<TICKET>-<n> <título>` con viñetas `**GIVEN**`/`**WHEN**`/`**THEN**`. El ticket va en mayúsculas (`SC-PBK-12-1`), `n` es correlativo y **nunca se reutiliza** aunque el escenario se elimine. Gate: `harness spec-coverage` (regex `SC-[A-Z0-9-]+-\d+`) exige 100 % en la CI del PR padre.
4. **Un THEN observable por escenario.** Resultado verificable desde fuera (respuesta HTTP, estado en BD, texto o rol en pantalla). Nada de "funciona correctamente".
5. **Cobertura del ticket.** Cada criterio de aceptación del ticket se mapea a uno o más SC. Incluye al menos un escenario de error/denegación por cada operación nueva (401/403/404/422).
6. **Tier.** Estímalo con la tabla §4 al proponer y anota las señales. Se confirma con `harness triage --json` en cada repo de código cuando hay diff; vale el **más alto**. Una persona puede subirlo, nunca bajarlo.
7. **Bloque de datos (§5)** en tier medio y alto: exactamente 5 líneas (datos+clasificación, finalidad+base legal, minimización, retención+borrado, exposición+scope) o la línea `N/A: no toca datos personales`. Cómo llenarlo: skill `privacy-by-design`.
8. **Contrato afectado.** Lista los operationId nuevos/modificados y si hay breaking change (lo decide `oasdiff` en CI, skill `api-first`). Toda operación nueva lleva `x-change-id: <TICKET>-<slug>`.
9. **Plan de hijos por repo/capa.** Orden fijo en PiggyBank (§29 P2–P3): `liquibase` → `back` (contrato + implementación) → `front`. BD y back comparten hijo cuando están en el mismo repo (§21). Sufijos de hijo del scaffold: `--esquema` (liquibase), `--api` (back), `--app` (front). Cada hijo es `feature/<TICKET>-<slug>--<parte>` y termina en un PR que mergea una persona (§28 U1).
10. **Sin datos reales.** Ejemplos con valores ficticios; el ticket se lee con `harness tracker get <KEY>`, que redacta la PII antes de entregarla al agente.

## Patrón
`piggy-bank-docs/openspec/changes/PBK-12-meta-ahorro/proposal.md` (ficticio):

```markdown
# PBK-12 Meta de ahorro mensual
**Tier:** alto (campo `personal` nuevo en la API; changelog aditivo) · **Ticket:** PBK-12 · threat.md

## Problema
El usuario no puede fijar un monto objetivo mensual ni ver su avance.

## Alcance
- Incluye: crear/consultar la meta del mes del usuario autenticado.
- Excluye: notificaciones push y metas compartidas (ticket aparte).

## Escenarios (detalle en specs/savings-goal/spec.md)
- SC-PBK-12-1 Crear meta válida → 201 con la meta.
- SC-PBK-12-2 Monto ≤ 0 → 422 problem+json.
- SC-PBK-12-3 Sin token → 401 problem+json.
- SC-PBK-12-4 La pantalla Metas muestra el avance en %.

## Datos personales
1. `goal.amount`, `goal.month` (sensitive: datos financieros del titular, §29 P9); `goal.id` (internal).
2. Finalidad: mostrar avance del ahorro. Base legal: ejecución del contrato del servicio.
3. Minimización: no se guarda descripción libre; solo monto y mes.
4. Retención: mientras la cuenta exista; se borra con la cuenta (job de purgado).
5. Exposición: solo el titular, `security: bearer` con scope `goals:write`/`goals:read`.

## Contrato
- Nuevas: `createSavingsGoal`, `getCurrentSavingsGoal` (`x-change-id: PBK-12-meta-ahorro`). Breaking: no.

## Plan de hijos
0. `threat.md` validado por una persona antes del fan-out (tier alto, secuencial §21).
1. `--esquema` piggy-bank-liquibase: tabla `savings_goal` (createTable, remarks con clasificación).
2. `--api` piggy-bank-back: contrato → tests en rojo → implementación.
3. `--app` piggy-bank-front: cliente generado desde el artefacto → pantalla Metas → E2E.
```

Escenario en `specs/savings-goal/spec.md`:

```markdown
## ADDED Requirements
### Requirement: Meta de ahorro mensual
El sistema SHALL permitir al titular fijar una meta por mes.

#### Scenario: SC-PBK-12-2 Monto no positivo
- **GIVEN** un usuario autenticado sin meta en el mes
- **WHEN** envía POST /v1/savings-goals con amount = 0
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

## Errores comunes
| Error | Corrección |
|---|---|
| `SC-pbk-12-1` o `SC-12-1` | `SC-PBK-12-1`: el ticket completo y en mayúsculas |
| THEN vago ("se guarda bien") | Estado observable: código HTTP, cuerpo, fila, texto visible |
| Tier bajado "porque es pequeño" | El tier solo sube; manda `harness triage` y §4 |
| Bloque de datos en prosa larga | 5 líneas numeradas, una por punto |
| Change en el repo de código en PiggyBank | Va en `piggy-bank-docs/openspec/changes/` (§29 P1) |
| Renumerar escenarios al borrar uno | Los números no se reutilizan; se borra y se crea uno nuevo |

## Referencias
- `references/plantilla.md`: plantilla de `proposal.md`, `spec.md` y `tasks.md` (el scaffold copia `plugins/core/templates/docs/openspec/templates/proposal.md`; ambas deben coincidir).
- Skills: `privacy-by-design` (bloque de datos), `api-first` (contrato), `threat-model` (tier alto), `test-strategy` y `e2e-from-spec` (de SC a tests).
- Acuerdo §4, §5, §16, §19, §20, §29.
