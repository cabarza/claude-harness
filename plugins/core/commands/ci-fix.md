---
description: Diagnostica y corrige la última falla de CI de la rama actual (máximo 2 intentos)
argument-hint: [--run <id>]
---

Usa la skill `ci-failure-triage`.

1. **Obtén el log.** Ejecuta `harness ci-logs $ARGUMENTS`. Trae solo el paso fallido, truncado y con secretos redactados. No descargues logs completos.
2. **Clasifica la falla.** Las categorías son: código, test, flaky, infra o secreto/permiso.
3. **Si es infra o secreto/permiso,** no la corrijas. Explica a la persona qué debe revisar: nombres de secretos, permisos o runners. Nunca relances el workflow tú.
4. **Si es código o test:**
   1. Reprodúcela en local con el `task` equivalente.
   2. Corrige en la rama actual.
   3. Ejecuta `/verify`.
   4. Commitea `fix(ci): …` y haz push.
5. **Si sospechas de una prueba inestable (flaky),** no reintentes ni la desactives:
   1. Lanza `flaky-investigator` con el archivo, el nombre de la prueba y el error de la CI.
   2. Si encuentra la causa, aplica su arreglo. Repite `harness flaky check`: tiene que pasar en la misma condición en que fallaba. Si la causa es un error real del código, corrige el código, no la prueba. Si la prueba está bloqueada, la persona aprueba el arreglo con el label `spec-changed`.
   3. Si no se reproduce, dilo: esta máquina no es la de la CI. Deja la evidencia en un ticket abierto.
   4. Solo si no hay arreglo todavía, propón la cuarentena: `harness quarantine add --file <ruta> --name "<prueba>" --issue <ticket>`. Vence en 14 días y la aprueba una persona en el PR.
6. **Haz como máximo 2 intentos.** Si después del segundo sigue fallando, detente y entrega el diagnóstico a la persona.
