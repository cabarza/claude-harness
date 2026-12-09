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
5. **Si es flaky,** no reintentes a ciegas. Abre un issue con la evidencia y aplica la política de cuarentena de `test-strategy`: issue enlazado y expiración de 14 días.
6. **Haz como máximo 2 intentos.** Si después del segundo sigue fallando, detente y entrega el diagnóstico a la persona.
