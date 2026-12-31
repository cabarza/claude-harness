# Pruebas inestables: investigar, arreglar y, como último recurso, poner en cuarentena

Fecha: 2026-12-28. Estado: aprobado el 2026-12-28.

## Intención

Una prueba inestable falla y pasa sin que cambie el código. Si nadie la trata, el equipo aprende a relanzar la CI y una
falla real pasa por ruido. El acuerdo (§19) ya define qué hacer, pero hoy nada lo ejecuta ni lo hace cumplir.

## Objetivos

- Saber con evidencia si una prueba es inestable y en qué condiciones falla.
- Arreglar la causa. La cuarentena es el último recurso, y siempre la aprueba una persona.
- Que la cuarentena venza: máximo 14 días, y 5 pruebas o el 2 % del total, lo que sea menor (al menos 1).
- Que la métrica cuente solo pruebas inestables, no cualquier CI relanzada.

## No objetivos

- Reintentar en la CI o correr la suite de noche. Se puede sumar después si aparecen más casos.
- Que el agente relance la CI: lo sigue haciendo una persona.
- Investigar E2E: Playwright ya detecta los inestables (`failOnFlakyTests`). La cuarentena sí los cubre.
- Maestro y Java: hoy ningún repo los usa.

## Datos (piloto, unas 300 corridas recientes por repo)

| Causa de las 7 fallas de CI revisadas | Casos |
|---|---|
| Prueba bloqueada modificada, esperando el label de una persona | 4 |
| Prueba inestable real | 1 |
| Descarga del repo (git) | 1 |
| Revisión del SQL | 1 |

- La métrica actual cuenta toda CI que pasa al relanzarse, así que mezcla estas causas.
- El caso real comprueba que no queden conexiones a la base justo después de cerrar la app, pero el servidor las suelta
  un instante después. Se arregla esperando la condición, no con una pausa fija.
- GitHub conserva el artefacto `junit` de cada intento de una corrida: sirve para saber qué prueba cambió de resultado.

## Alternativas consideradas

| Opción | A favor y en contra | Decisión |
|---|---|---|
| A. Investigar cuando algo falla | Sin minutos de CI; actúa después de la primera falla | **Elegida** |
| B. A + un reintento en la CI | Detecta antes; más minutos y cambios en cada repo | Más adelante, si hace falta |
| C. A + corrida nocturna | La más completa; gasta minutos cada noche | Descartada con un solo caso |

## Cómo funciona

### 1. Investigar: `harness flaky check --file <ruta> --name <texto> [--times 20] [--max-minutes 15]`

Corre en local la prueba en tres condiciones y lee el JUnit de cada corrida:

1. **Sola**, `--times` veces.
2. **Con las demás** de su proyecto, en orden aleatorio, 5 veces.
3. **Sola con la máquina cargada**: procesos que ocupan los núcleos con prioridad baja, `--times` veces. Los cierra
   siempre, también si se interrumpe.

El harness no conoce el framework: llama a `task test:repeat` del repo con `HARNESS_TEST_FILE`, `HARNESS_TEST_NAME`,
`HARNESS_TEST_RANDOM` y `HARNESS_TEST_REPORTS`. La plantilla `nest` lo trae para Jest.

| Resultado | Qué significa | Salida |
|---|---|---|
| Pasa y falla | Inestable. Dice en qué condición, cuántas veces y el primer error | 1 |
| Falla siempre | No es inestable: hay un error en el código o en la prueba | 1 |
| Pasa siempre | No se reprodujo. No prueba que sea estable | 0 |
| No corrió, o el nombre no calza con ninguna prueba | Sin medición | 2 |

Si se acaba el tiempo, informa lo que alcanzó a medir y lo dice. No guarda archivos en el repo: el resultado va en el PR
o en el ticket.

### 2. Arreglar: subagente `flaky-investigator`

Lo llama `/ci-fix` cuando sospecha de una prueba inestable. Solo lee y corre pruebas: no edita.

1. Mira el error de la CI y corre `flaky check`.
2. Busca la causa: tiempos, orden entre pruebas, datos compartidos, fecha u hora, red, o **un error real del código** (una
   condición de carrera). Este último caso se arregla en el código, nunca en la prueba.
3. Entrega causa, evidencia y arreglo propuesto. El agente principal lo aplica y repite `flaky check`, que tiene que
   pasar en la misma condición en que fallaba.

Si la prueba está bloqueada, el arreglo sigue el camino actual: lo aprueba una persona con el label `spec-changed`.

### 3. Cuarentena: `harness quarantine add|remove|list|check`

`add --file --name --issue <ticket>` desactiva la prueba y deja la marca en la misma línea:

```ts
it.skip('SC-PROJ-1-5 cierra las conexiones', async () => { // @quarantine PROJ-77 2027-01-11
```

- La fecha es hoy más 14 días. No hay otro archivo que mantener.
- Avisa qué escenarios quedan sin cubrir.
- Funciona con pruebas bloqueadas: `test-integrity` acepta en ellas un cambio que solo pone o quita la marca.
- `remove` la reactiva; el PR lleva el resultado de `flaky check`.

**Lo que controla `test-integrity`** (en la CI y en el merge bot):

| Regla | Efecto |
|---|---|
| Cuarentena vencida | Falla en todos los PR del repo hasta arreglarla o renovarla |
| Más pruebas que el máximo | Falla |
| Fecha a más de 14 días, o marca sin ticket | Falla |
| `.skip` nuevo sin `@quarantine` | Falla. Hoy basta un ticket en la línea y queda desactivada para siempre |

Los `.skip` que ya existen no se tocan. Un `test.skip(condición, …)` de Playwright y un `.todo` siguen pidiendo solo ticket.

**Aprobación:** el merge bot deja para una persona cualquier PR que agregue o renueve una cuarentena. Un PR no puede
poner en cuarentena la prueba de un escenario suyo: ese escenario queda sin prueba en verde y el gate lo bloquea.

### 4. Métrica

`flaky` pasa a contar una corrida solo si, sobre el mismo commit, **la misma prueba** falló en un intento y pasó en otro,
según los artefactos `junit`. Solo consulta las corridas relanzadas que pasaron.

- Falló otra cosa (integridad, git, SQL): no cuenta.
- No se puede leer el JUnit de algún intento: cuenta, como hoy, y el reporte lo avisa.
- El reporte nombra las pruebas inestables. El límite sigue en 2 %.

## Errores y límites

- La máquina local no es la de la CI: «no se reprodujo» no cierra el caso. El ticket queda abierto con la evidencia.
- Las repeticiones con contenedores pueden dejar restos si fallan: `test:repeat` corre en su propio grupo de procesos y
  el comando avisa si quedaron contenedores nuevos.
- Un repo cuya CI no corre `test-integrity` solo ve el vencimiento en el merge bot. El back del piloto está así: su PR
  de adopción lo agrega.

## Pruebas

- Suites de mentira: estable, inestable solo con carga, dependiente del orden, siempre roja, nombre inexistente.
- Interrupción y límite de tiempo sin procesos vivos.
- Cuarentena: agregar y quitar deja el archivo igual; vencida, excedida, fecha larga, sin ticket, prueba bloqueada con
  otro cambio escondido en la misma línea.
- Merge bot: PR con cuarentena nueva → persona.
- Métrica: los 7 casos de la tabla, con nombres ficticios.
- **Prueba real:** el caso del back, en una copia. `flaky check` tiene que mostrarlo inestable antes del arreglo y pasar
  después.

## Entrega

1. Harness v0.2.29, junto con el arreglo del control de carpetas (`fix/guard-carpeta-intermedia`). Actualiza el acuerdo
   (§19), la guía, `test-strategy`, `ci-failure-triage` y `/ci-fix`.
2. Back del piloto: `test:repeat`, `test-integrity` en la CI y el arreglo de la prueba inestable.
3. Front: `test:repeat`.

## Decisiones mías, corregibles

- «2 % o 5 pruebas» se lee como el menor de los dos. Con 295 pruebas son 5; con 154, 3.
- La marca va en la prueba y no en un archivo aparte: se ve al leerla y no se desincroniza.
- La prueba en cuarentena no corre. Correrla sin que bloquee exigiría cambiar cómo cada repo ejecuta sus pruebas.
