# Métricas de la Fase 2: diseño

Fecha: 2026-12-26. Estado: aprobado (2026-12-27).

## Intención

Que las métricas del acuerdo §23 digan si la Fase 2 se puede cerrar. Hoy dos salen en rojo en parte por defectos de
medición y cuatro no tienen datos.

## Ya decidido por la persona

- La fase se mide desde su fecha de inicio; el total histórico se sigue mostrando.
- La eficiencia del fan-out queda como informativa: no bloquea la fase.

## Fuera de alcance

Esperar a un servidor apagado, guardar el log del contenedor y elegir la versión del rollback (cambios del despliegue,
con ticket propio en cada proyecto). Mutation testing y `flaky-investigator`.
**Sería un fracaso** poner una métrica en verde ocultando una falla real.

## Enfoques

| Tema | Elegido | Descartado |
|---|---|---|
| Bloqueos de los hooks | Leerlos de las sesiones: Claude Code ya los guarda, con el historial | Registrarlos desde el hook: sin pasado y con otro archivo que mantener |
| Escenarios de infra | `harness tofu-test`, que corre los módulos y escribe JUnit | `-json-into`: requiere OpenTofu 1.12 y la plantilla usa un contenedor 1.11 |
| Despliegue que no llegó | Mirar el job y, solo si falló, su log | Contarlo todo como falla (hoy) o descartar fallas sin mirar la causa |

## Cambios

### 1. Infra: escenarios visibles para el merge bot

- `harness tofu-test [--modules infra/tofu/modules] [--out reports] [--tofu "<comando>"]`: por cada módulo con
  `*.tftest.hcl` corre `init -backend=false` y `test -json`, muestra los mensajes y escribe un JUnit con un caso por
  `run`. Sale con error si falla un módulo o si no encuentra ninguna prueba.
- Plantilla `tofu`: tarea `test` dentro de `verify`; la CI trae el CLI y publica el artefacto `junit`, también si falla.
- `.harness/client.yaml` en los repos de infra. Sin él, el gate no sabe qué repo evalúa y exige los escenarios de todo
  el plan. Es lo que le pasó al PR de front que figuró sin cobertura: el archivo llegó a ese repo después del merge.
- Si falta ese archivo, el merge bot lo dice en el detalle de `escenarios`.
- GUIA: cómo agregar JUnit a las pruebas de `node --test`.

### 2. Despliegues que no llegaron al servidor

Se cuentan aparte, y el reporte siempre muestra cuántos son y por qué:

- **no iniciado**: el job falló sin runner ni pasos;
- **servidor apagado**: lo primero que devuelve el despliegue es `InvalidInstanceId`; si antes corrió o falló algo, cuenta como
  falla (precisado tras la revisión).

Si el log no se puede leer, cuenta como falla. Umbral sin cambios (≥ 90 %).

### 3. Período y líneas base

- `harness metrics phase start --name <n> --since AAAA-MM-DD` guarda inicio y línea base en el registro local, nunca en
  el repo. La línea base es la mediana de los cambios cerrados antes de esa fecha. No sobrescribe una fase existente
  sin `--force`.
- El reporte muestra dos columnas: fase e histórico. El estado sale de la fase. `--since` sigue funcionando.
- `tokens-pr`: verde si la mediana de la fase es ≤ línea base + 20 %. Es un cambio al acuerdo, que hoy dice ≤ línea
  base: sin margen, la variación normal entre tickets bastaría para ponerla en rojo.
- `pr-verde`: verde si el E2E p95 es < 15 min, el único umbral del acuerdo. El tiempo hasta el PR verde se informa junto
  a su línea base. `harness e2e run` guarda su duración total en la evidencia (campo opcional) y el reporte la lee de
  la rama `develop` de cada repo, sin contar dos veces la misma corrida. Las evidencias anteriores no la tienen.
- Con menos de 5 datos en la fase, las medianas y el p95 salen `sin-datos`.

### 4. Bloqueos de los hooks

- El lector de sesiones reúne cada bloqueo del harness, sin duplicar. El registro guarda id, fecha, herramienta y
  regla; **nunca** el comando ni la ruta.
- `harness metrics blocks`: lista los pendientes de revisar; el detalle se lee en el momento de la sesión local.
- `harness metrics blocks mark <id>… --false|--ok`: lo decide una persona.
- Métrica: falsos / revisados. Verde < 10 %, rojo desde 10 %. Si queda alguno sin revisar, `sin-datos`.
- **Falso positivo ya identificado:** el aislamiento impide leer los resultados que Claude Code guarda de la propia
  sesión (`projects/<proyecto>/<sesión>/tool-results/`). Se permite solo leer (Read, Grep, Glob), solo en carpetas del
  proyecto activo. Lo demás sigue bloqueado.

### 5. Fan-out informativo

Estado `informativo`: mediana de tokens y duración de los cambios con subagentes, sin veredicto. El acuerdo §23 pasa a
exigir 7 métricas en verde, y la regla de desactivar el fan-out según esta métrica queda sujeta a hacer antes una prueba
comparativa.

## Errores

Igual que hoy: si GitHub falla, la métrica afectada sale `sin-datos`. Un log ilegible nunca mejora el resultado.

## Pruebas

`node --test`, con datos sintéticos: JSON de `tofu test` (aprobado, fallido, módulo que no inicia), job sin runner,
servidor apagado, log ilegible, fase con y sin línea base, menos de 5 datos, bloqueos duplicados y sin revisar, registro
sin comandos ni rutas, y lectura permitida o denegada de `tool-results` (otro proyecto, escritura, `..`).

## Entrega

Una versión del harness (0.2.27). Después, en cada proyecto: `harness sync` y un PR en infra con `client.yaml`, la
tarea de pruebas y la publicación del JUnit.
