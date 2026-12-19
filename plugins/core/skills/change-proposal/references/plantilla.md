# Plantilla del change OpenSpec

Estructura de `openspec/changes/<TICKET>-<slug>/` (con hub de specs, dentro de `<repo specs>`, §29 P1):

```
<TICKET>-<slug>/
├── proposal.md          # ≤ 1 página
├── tasks.md             # plan de hijos y checklist de oleadas
├── threat.md            # solo tier alto (skill threat-model)
└── specs/
    └── <capacidad>/
        └── spec.md      # delta: ADDED / MODIFIED / REMOVED Requirements con escenarios SC-*
```

El scaffold del repo hub copia `plugins/core/templates/docs/openspec/templates/proposal.md`: si cambias esta plantilla, mantén ambas alineadas.

`harness spec-coverage` lee todos los `*.md` del change (excluye `archive/`), así que los IDs que aparezcan en `proposal.md` y en `spec.md` deben ser los mismos.

## proposal.md

```markdown
# <TICKET> <Título corto>
**Tier:** <bajo|medio|alto> (<señales de §4>) · **Ticket:** <TICKET> · **Tickets incluidos:** <OTRO-1 (motivo)>, … | ninguno

## Problema
<1–3 líneas: qué duele y a quién. Sin solución todavía.>

## Alcance
- Incluye: <…>
- Excluye: <…>

## Escenarios (detalle en specs/<capacidad>/spec.md)
- SC-<TICKET>-1 <título> → <resultado observable>
- SC-<TICKET>-2 <error/validación> → <código + problem type>
- SC-<TICKET>-3 <authz: sin token / sin scope / recurso ajeno> → <401|403|404>

## Datos personales
1. Datos y clasificación: <campo (public|internal|personal|sensitive)>, …
2. Finalidad y base legal: <finalidad>; <base legal>
3. Minimización: <por qué cada dato es imprescindible; qué se descartó>
4. Retención y borrado: <plazo o evento>; <mecanismo de borrado>
5. Exposición: <quién lo ve>; <security/scope por operación>
<!-- o, en una sola línea: N/A: no toca datos personales -->

## Contrato
- Nuevas: <operationId>, … (`x-change-id: <TICKET>-<slug>`)
- Modificadas: <operationId> (<qué cambia>)
- Breaking: <no | sí: motivo y plan de versionado>

## Liberación
- Ambiente: <dev al mergear en develop; staging/prod con el release>
- Visibilidad: <todos | flag `<nombre>` (valor por ambiente) | grupo piloto>
- Bloqueos: <ninguno | p. ej. falta el pipeline de despliegue>

## Infraestructura y configuración

<!-- "ninguna" si el change no crea ni cambia infraestructura, variables ni secretos. Una persona aprueba esto con el intent. -->

- Recursos: <!-- OpenTofu: qué se crea o cambia, en qué ambiente; destroy/replace de algo con estado o IAM nuevo se marcan -->
- Variables: <!-- no secretas, por ambiente (deploy/envs/<ambiente>.env o SSM String) -->
- Secretos: <!-- nombre, origen (generated | external) y ambientes; el manifiesto es deploy/secrets.yaml -->
- Prod: <!-- el despliegue o apply a prod siempre lo aprueba una persona sobre el plan (§32 S7) -->

## Plan de hijos
| Hijo | Repo / capa | Rutas | Escenarios | Depende de |
|---|---|---|---|---|
| `--esquema` | liquibase | `changelog/changes/` | SC-<TICKET>-1 | — |
| `--api` | back | `src/<modulo>/`, `contracts/` | SC-<TICKET>-1, -2, -3 | --esquema |
| `--app` | front | `app/<ruta>/` | SC-<TICKET>-4 | --api |
```

## specs/<capacidad>/spec.md

```markdown
## ADDED Requirements
### Requirement: <Nombre>
El sistema SHALL <comportamiento>.

#### Scenario: SC-<TICKET>-1 <título>
- **GIVEN** <estado inicial con datos sintéticos>
- **WHEN** <acción única>
- **THEN** <resultado observable>
- **AND** <resultado adicional, opcional>

## MODIFIED Requirements
### Requirement: <Nombre existente>
<texto completo del requisito tal como queda>

#### Scenario: SC-<TICKET>-4 <título>
- **WHEN** …
- **THEN** …

## REMOVED Requirements
### Requirement: <Nombre>
**Reason:** <motivo> · **Migration:** <qué hace el consumidor>
```

## tasks.md

```markdown
# Tareas <TICKET>-<slug>

## 0. Preparación (orquestador)
- [ ] Rama padre `feature/<TICKET>-<slug>` desde `develop` en cada repo afectado
- [ ] Dependencias nuevas añadidas antes del fan-out (lockfile)
- [ ] threat.md validado por una persona (solo tier alto)

## 1. Contrato (bloqueante, contract-author)
- [ ] OpenAPI actualizado, Spectral y oasdiff en verde

## 2. Tests en rojo (test-writer)
- [ ] unit/int: SC-<TICKET>-1, -2, -3
- [ ] e2e-web / e2e-mobile: SC-<TICKET>-4
- [ ] `harness lock-tests add <archivos>` (orquestador)

## 3. Implementación (implementer, un hijo por repo/capa)
- [ ] `--esquema` …
- [ ] `--api` …
- [ ] `--app` …

## 4. Verificación
- [ ] `harness spec-coverage` = 100 %
- [ ] `harness test-integrity` en verde
```
