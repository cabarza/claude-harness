---
name: ci-failure-triage
description: Usar cuando un job de CI falla o se pide /ci-fix - check rojo en un PR, workflow failed, build roto, test que falla solo en CI, timeout, error de permisos o de registry. Disparadores - gh run view, --log-failed, gh pr checks, GitHub Actions failure, flaky test, exit code 1, ECONNRESET, rate limit, AccessDenied, ci.yml rojo.
---

# Triage de fallas de CI

## Principio
Diagnosticar con el mínimo de log, reproducir en local con `task`, corregir la causa en la rama propia y escalar pronto. Nunca se "hace pasar" la CI: ni reintentos a ciegas ni tests debilitados.

## Cuándo
- Un check de un PR o de una rama de trabajo está en rojo.
- `/ci-fix` o la persona pide "arregla la CI".

## Cuándo no
- Diseñar o cambiar pipelines: `ci-pipelines`. CVE o firma fallida: `supply-chain`.
- Fallas en `main`/`develop` o en `cd-*` (deploy): se informa a la persona con el diagnóstico; el agente no actúa sobre ramas protegidas ni ambientes.

## Reglas
1. **Solo el paso fallido:** `harness ci-logs [--run <id>]` (envuelve `gh run view --log-failed`, trunca y redacta secretos). Sin el script, `gh run view <id> --log-failed | tail -n 200`. Nunca logs completos ni artefactos con datos.
2. **Clasificar antes de tocar código** en una de cinco clases (tabla de abajo) y anotar la evidencia (línea del log).
3. **Reproducir con `task`** (`task lint|test|verify|e2e|build`) en la misma rama. Si falla siempre en local, **no es flaky ni infra**; si falla a veces, es flaky.
4. **Corregir en su rama y hacer push** (rama no protegida). Commit Conventional con `Refs:`; el push dispara la CI de nuevo.
5. **Máximo 2 intentos de corrección.** Si al segundo sigue rojo, parar y escalar con el informe (formato abajo).
6. **Nunca relanzar:** `gh run rerun`/`cancel` y `gh workflow run` están en deny. Ante infra, se **propone** el rerun a la persona y queda en la bitácora.
7. **Flaky:** no se reintenta ni se marca `.skip`. `flaky-investigator` corre `harness flaky check` y busca la causa; se arregla y se repite la medición. Si la causa es una condición de carrera del código, se corrige el código. Sin arreglo todavía: `harness quarantine add` con ticket (vence en 14 días) en un PR que mergea una persona (`test-strategy`).
8. **Secreto o permiso:** no se inspeccionan valores ni se crean secretos; se informa el **nombre** del secreto o permiso faltante y quién debe configurarlo.
9. **Nunca debilitar:** sin `.only`/`.skip`, sin bajar umbrales, sin tocar tests bloqueados, sin `continue-on-error`, `|| true` ni `--no-verify`. Gates: `harness test-integrity` (CI y SubagentStop), hook `bash-guard`.
10. **Snapshots y tests bloqueados:** actualizar snapshots requiere el label `snapshots-approved`, y cambiar un test bloqueado el label `spec-changed`. Los pone una persona en el PR; el agente no los crea, no los pone ni define `HARNESS_LABELS` (hook `deny`). La CI del PR los lee y vuelve a correr al ponerlos.

## Clasificación
| Clase | Señales típicas | Acción |
|---|---|---|
| **código** | error de compilación, lint, tipo, import | corregir y push |
| **test** | aserción falla y se reproduce en local | corregir el código (o el test si la spec cambió, con `harness lock-tests` solo desde el orquestador) |
| **flaky** | pasa/falla sin cambios; timing, orden, red simulada | `flaky-investigator`; arreglar la causa, no reintentar |
| **infra** | runner perdido, `ECONNRESET`, 429/5xx del registry, timeout de descarga, disco lleno | proponer rerun a la persona |
| **secreto/permiso** | `AccessDenied`, `Resource not accessible by integration`, `Could not assume role`, secreto vacío | escalar con el nombre del secreto/permiso |

## Patrón
```bash
gh pr checks --json name,state,link | jq -r '.[] | select(.state=="FAILURE") | "\(.name)\t\(.link)"'
harness ci-logs --max-lines 150     # última ejecución fallida de la rama: solo el paso fallido, truncado
task test                          # ¿se reproduce? sí → código/test; no → sospecha flaky (`harness flaky check`) o infra
# intento 1: corregir la causa, luego:
task verify && git commit -am "fix(api): validar monto negativo en depósito

Refs: PROJ-42" && git push
```

Informe de escalamiento (a la persona o en el PR):
```
CI: <workflow>/<job> · run <id> · intento <n>/2
Clase: <código|test|flaky|infra|secreto/permiso>
Evidencia: <línea del log>
Reproduce en local: <sí|no> (`task <x>`)
Hecho: <cambios y commits>
Propuesta: <rerun por persona | configurar secreto NOMBRE | cuarentena | decisión de diseño>
```

## Checklist de revisión
- [ ] La clase está justificada con una línea concreta del log.
- [ ] Se intentó reproducir con `task` y se informó el resultado.
- [ ] El fix no toca tests bloqueados, umbrales ni flags de omisión (`harness test-integrity` verde).
- [ ] No hubo más de 2 intentos; si los hubo, hay informe de escalamiento.
- [ ] Ningún valor de secreto aparece en commits, PR ni comentarios.

## Errores comunes
| Error | Corrección |
|---|---|
| Pegar el log completo al contexto | `harness ci-logs` (o `--log-failed` + `tail`) |
| Pedir `gh run rerun` "para ver si pasa" | Clasificar; si es infra, proponerlo a la persona |
| `.skip` al test que falla solo en CI | `harness flaky check` y arreglar; la cuarentena la decide una persona |
| Subir el timeout global para un test lento | Buscar la causa; timeout local y justificado si aplica |
| Tercer intento "porque ya casi" | Escalar con el informe |
| Imprimir `env` en un step para depurar | Nunca: expone secretos; pedir a la persona |

## Referencias
- Skills relacionadas: `ci-pipelines` (workflows y permisos), `supply-chain` (CVE, firma), `test-strategy` (flaky y cuarentena), `repo-standards` (commits).
