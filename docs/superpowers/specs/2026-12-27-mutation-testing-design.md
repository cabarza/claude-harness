# Mutation testing local con evidencia en el PR

Fecha: 2026-12-27. Estado: aprobado el 2026-12-27.

## Intención

Comprobar que las pruebas detectan errores de verdad, y no solo que pasan. Stryker introduce errores pequeños en las
líneas que cambió el PR (cada uno es un «mutante») y mira si alguna prueba falla. Es parte de la Fase 2 (acuerdo §19 y
§23): hoy el harness lo exige en papel, pero nada lo ejecuta.

## Objetivos

- Medir la lógica cambiada en cada PR padre → `develop` de tier medio y alto, con todas las pruebas necesarias:
  unitarias **y** de integración.
- Bloquear bajo 60 % en ambos tiers, después de 5 PR de calibración.
- Dejar el resultado en el PR, con los errores que ninguna prueba detectó, y que el merge bot lo exija.
- No gastar minutos de GitHub Actions.

## No objetivos

- Correrlo en la CI, en hooks o en los PR hijos.
- El front, la web y Java. El comando no depende del stack, pero esta entrega solo prepara la plantilla `nest`.
- Código fuera de `src/` (monorepos) u otros lenguajes: el harness avisa qué quedó sin medir, pero no bloquea.
- La corrida semanal completa y el ratchet en `develop`. Con el gate en ambos tiers el ratchet aporta poco, y la
  corrida completa del back con integración no está medida.

## Mediciones (2026-12-27, copia temporal de un back NestJS real, 22 núcleos)

| Corrida | Mutantes | Detectados | Tiempo |
|---|---|---|---|
| Todo `src`, solo unitarias | 1.780 | 25 % | 43 s |
| PR grande (555 líneas), unitarias + integración, 10 procesos | 430 | 76 % | 8 min 16 s |
| El mismo PR sin cambios de textos, 16 procesos | 326 | 81 % | 5 min 36 s |

- Las unitarias solas no sirven: la lógica principal se prueba con las de integración.
- Con el comando definitivo, 11 procesos y la máquina ocupada con otras tareas, el mismo PR dio 80 % en 9 min 35 s.
- Con una base compartida, 56 de los 59 archivos de pruebas corren en 5 s. Quedaron fuera los de MinIO, Mailpit y
  drift de Prisma.
- Los mutantes que terminan por tiempo agotado cuentan como detectados y subieron de 7 a 15 con más procesos: una
  máquina sobrecargada puede inflar el puntaje.

## Alternativas consideradas

| Opción | A favor y en contra | Decisión |
|---|---|---|
| Local, con evidencia en el PR | 0 minutos y con integración; se confía en la máquina local, como en el E2E | **Elegida** |
| En la CI, con integración | Independiente; gasta minutos y es bastante más lenta | Descartada |
| En la CI, solo unitarias | Rápida; bloquearía PR bien probados | Descartada |

## Tiempo

El tope de 5 minutos del acuerdo se reemplaza. **Nunca se recorta la medición ni se toma una muestra**: se evalúan todos
los mutantes de las líneas cambiadas. Hay un límite de seguridad de 30 minutos solo para cortar una corrida colgada. Si se
alcanza, no se escribe evidencia y el comando lo dice; `--max-minutes <n>` lo amplía.

## Cómo funciona

### Comando

`harness mutation run --change <id>`, en la rama padre del repo:

1. Exige el árbol limpio y la rama `feature/<id>`.
2. Calcula contra `develop` las líneas de lógica agregadas o modificadas. No cuentan pruebas, código generado,
   declaraciones de tipos, `*.module.ts` ni `main.ts`.
3. Si no hay ninguna, lo informa y termina: ese PR no necesita evidencia.
4. Ejecuta `task mutation` del repo, con las líneas y la ruta del reporte en variables de entorno.
5. Lee el reporte JSON estándar de mutation testing y calcula el puntaje. Los archivos pedidos que no aparecen (por
   ejemplo, los que solo declaran tipos) se listan como «sin mutantes» en el PR.
6. Vuelve a comprobar que el árbol esté limpio y escribe `.harness/evidence/mutation-<id>.json`.

La evidencia se escribe aunque el puntaje sea bajo: quien decide es el gate. No se escribe si la corrida falla.

`harness mutation report --change <id>` imprime el resumen para el cuerpo del PR: puntaje, totales y los mutantes no
detectados, con archivo, línea y tipo.

### Puntaje

`detectados / (detectados + sobrevivientes + sin cobertura)`. Los tiempos agotados cuentan como detectados y se informan
aparte. Los mutantes que no compilan no cuentan.

- No se mutan los textos (`StringLiteral`): casi todos los sobrevivientes eran mensajes y agregan tiempo.
- Excluir en la configuración cualquier otro tipo de mutante no sirve para subir el puntaje: cuenta como no detectado.
- `// Stryker disable` sirve para mutantes que no cambian el comportamiento, y exige un motivo escrito. Sin motivo, el
  mutante cuenta como no detectado. Los que tienen motivo aparecen en el reporte del PR.
- Con menos de 10 mutantes el puntaje solo se informa: uno solo lo movería más de 10 puntos.

### Evidencia

Huella del código (`codeHash`), líneas evaluadas (el gate las recalcula y compara), fecha, segundos, totales por estado y la lista de no detectados y de excluidos con
motivo. No guarda código fuente. `file-guard` impide editarla a mano.

### Merge gate

Se activa por repo con `mutation: required` en `.harness/client.yaml`, leído de la base.

| Situación en padre → `develop` | Resultado |
|---|---|
| Tier bajo, o sin líneas de lógica cambiadas | No se exige |
| Falta la evidencia o el código cambió después | `blocked` |
| Puntaje ≥ 60 % | Pasa |
| Puntaje < 60 %, con menos de 5 evidencias de mutation en la base | Pasa con aviso (calibración) |
| Puntaje < 60 %, después | `blocked` |

- El tier es el que ya calcula el gate: el mayor entre la propuesta y el diff.
- La calibración se cuenta con las evidencias ya integradas en `develop` con 10 mutantes o más. No necesita consultar a
  GitHub.
- El 60 % vive en el harness: un repo no lo puede bajar.
- Si `develop` se mezcla en la rama y cambia el código, hay que repetir la corrida, igual que con el E2E.

### Flujo del agente

`/review` lo ejecuta antes del E2E, porque es probable que obligue a agregar pruebas. Si queda bajo 60 %, el
`test-writer` refuerza las pruebas a partir de los no detectados y se repite. Tras dos intentos sin llegar, se detiene y
le muestra la lista a la persona. No se baja el umbral ni se excluyen mutantes para llegar.

### Repo NestJS

- Plantilla: `stryker.config.mjs`, `jest.mutation.cjs` (unitarias e integración juntas), tarea `mutation` y Stryker
  fijado en 10.2.0. La 10.3.0 se publicó hoy.
- Una sola base por corrida, con las migraciones reales aplicadas una vez como plantilla. Cada archivo de pruebas crea su
  propia base desde esa plantilla y la borra al terminar, así no comparten datos.
- MinIO y Mailpit también se levantan una vez, para que el código de archivos y correos se mida con sus pruebas.
- La prueba de drift de Prisma queda fuera: compara el esquema, no ejercita la lógica.
- La mitad de los núcleos por defecto, para no inflar los tiempos agotados.
- Todo se destruye al terminar, también con Ctrl-C.

## Riesgos aceptados

- La evidencia la produce la misma máquina donde trabaja el agente. La huella prueba a qué código corresponde, no que sea
  imposible falsificarla.
- Un PR grande suma unos 6 a 10 minutos de máquina, y se repite si cambia el código.

## Cambios al acuerdo

- §19: el tope de 5 minutos pasa a ser un límite de seguridad de 30, la ejecución es local y el gate es de 60 % en tier
  medio y alto.
- §19 y §25: ratchet y corrida semanal completa quedan fuera hasta tener datos de la calibración.
- GUIA y `test-strategy`: el comando nuevo y qué hacer con los no detectados.

## Despliegue

1. Harness: comando, gate, plantilla y documentación. Va en la versión siguiente a la 0.2.27.
2. Back del piloto: un PR con la configuración de Stryker y los helpers de pruebas que aceptan la base compartida. Sin
   las variables de la base compartida, las pruebas siguen levantando la suya como hoy.
3. Activar `mutation: required` en ese repo cuando una corrida completa funcione. Ahí empiezan los 5 PR de calibración.

Aparte, y solo si se decide después: usar la base compartida también en la CI podría acortar sus 4 minutos de pruebas de
integración.

## Queda para el plan de implementación

- Forma exacta del JSON de evidencia y nombres de las variables.
- Cómo distingue el reporte de Stryker un mutante excluido por comentario de uno excluido por configuración.
- Cómo se levantan y se destruyen los servicios compartidos.
