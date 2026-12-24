# `harness metrics`: diseño

Fecha: 2026-12-24. Estado: aprobado (2026-12-24).

## Intención

Saber con datos cuánto cuesta y cuánto demora cada cambio, cuánto espera por una persona y cómo va el gate de fase
(acuerdo §23). Hoy se reconstruye a mano.

## Objetivos

1. Tokens por cambio.
2. Duración de cada cambio y de sus tareas.
3. Tiempo esperando a la persona (aprobaciones y respuestas).
4. Lo que sale de GitHub: tiempo hasta el PR verde, merges del bot y de personas, despliegues a staging.
5. Registro manual de escapes.
6. Estado de las 8 métricas; la que no se puede calcular dice `sin datos` y por qué.

## Fuera de alcance

Hooks nuevos, OpenTelemetry, costo en dinero, gráficos, publicar el reporte y comparar contra una línea base.
**Sería un fracaso** mostrar un número inventado o incompleto como si fuera exacto.

## Enfoques

| | Cómo | A favor | En contra |
|---|---|---|---|
| **A (elegido)** | Calcular al pedirlo desde GitHub y las sesiones locales, con registro acumulado | Incluye el pasado, sin hooks | Atribución aproximada; formato de sesiones interno |
| B | Hooks que anotan tokens y cambio por turno | Atribución precisa | No recupera el pasado; exige publicar plugin |
| C | OpenTelemetry con recolector | Vía oficial | Servicio que mantener; sin historial |

Se eligió A. B se suma solo si la parte sin atribuir resulta grande.

## Interfaz

```
harness metrics [<repo>...] [--change <KEY>-<n>] [--since AAAA-MM-DD] [--key <KEY>] [--sessions <dir>...] [--json]
harness metrics escape add --kind secreto|pii|contrato|migracion|defecto --note <texto> [--change <KEY>-<n>]
```

Repos y clave salen del perfil (`project`), como en `harness sync`; sin perfil se pasan como argumentos y `--key`.
Las sesiones salen de `$CLAUDE_CONFIG_DIR/projects` (por defecto `~/.claude/projects`), solo las de la raíz del
proyecto y sus repos; `--sessions` suma otras raíces.

## Registro acumulado

En `<config>/harness/metrics/<cliente>/`, fuera de los repos, permisos 0600. Claude Code borra las sesiones antiguas
(30 días por defecto); cada corrida incorpora lo nuevo sin duplicar (por id de mensaje). Guarda solo ids, fechas,
modelo, contadores y cambio: **nunca** texto de mensajes, comandos ni rutas de archivos.

## Cálculos

**Atribución.** En cada sesión y subagente, en orden: cuando un mensaje de la persona, la entrada de una herramienta o
la rama mencionan exactamente una clave `<KEY>-<n>`, ese pasa a ser el cambio activo. Lo anterior a la primera mención
se asigna a ella; una sesión sin menciones queda `sin atribuir`. El reporte muestra siempre ese porcentaje.
Prueba rápida sobre el piloto, contando solo entradas de herramientas y sin asignar lo anterior: 87 % atribuible.
Mide cobertura, no acierto.

**Tokens.** Entrada, salida, caché leída y caché escrita, por cambio y modelo, con los subagentes aparte.

**Duración del cambio.** Desde la primera actividad (sesión o PR) hasta el último PR padre mergeado a `develop`.
Las tareas son los PR hijos (esquema, contrato, api, app), de su primer commit a su merge.

**Espera por la persona**, en dos medidas separadas:
- Aprobación del intent: desde que se abre el PR de la propuesta hasta el label `intent-approved`.
- En sesión: desde el fin del turno del agente hasta el siguiente mensaje humano (`origin.kind = human`), y lo que
  tarda cada `AskUserQuestion`. Las esperas de más de 4 h se informan aparte como ausencia. Los permisos que se piden
  durante una herramienta no se distinguen del tiempo de ejecución y no se cuentan.

Las sesiones en paralelo pueden solaparse: las esperas no se restan de la duración del cambio.

**GitHub.** PR verde: de la apertura del PR padre a la primera corrida de `ci` correcta (GitHub no guarda la historia del estado de los checks). Merges: bot (autor
App) o persona. No se distingue lo que hizo el agente con la cuenta de la persona, y el reporte lo advierte.
Despliegues: solo jobs de staging; correctos sobre el total sin contar saltados ni cancelados.

**Las 8 métricas.** Escapes: del registro manual (sin entradas se lee "0 registrados", no "0 escapes"). Cobertura de
escenarios: del comentario del merge bot en el PR padre. Flaky: corridas de CI que pasan al relanzarse sobre el mismo
commit. Falsos positivos de hooks, eficiencia del fan-out y línea base de tokens: `sin datos`.

## Errores

Si GitHub falla o falta un repo, el reporte sale igual con esa sección marcada como incompleta. Una línea de sesión
ilegible se cuenta y se informa; si ninguna se puede leer, se avisa que el formato pudo cambiar.

## Pruebas

`node --test` con sesiones y respuestas de GitHub de ejemplo (sintéticas, sin datos del piloto) y `gh` inyectado:
atribución, deduplicación, esperas, despliegues y métricas sin datos.

## Queda a criterio de quien implemente

División en módulos, formato de los archivos del registro y disposición del reporte de texto.

## Entrega

En `feature/harness-metrics`. Se usa desde el repo, sin publicar versión mientras haya un change en curso en el piloto.
