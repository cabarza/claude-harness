---
description: Revisión en capas del cambio (determinista → revisores condicionales → code-review) y apertura del PR padre → develop
argument-hint: [--base <rama>] [--no-pr]
---

Revisa el cambio de la rama padre actual antes de integrarlo a `develop`.

1. **Verificación determinista.** Ejecuta `/verify` sobre todos los repos afectados. Si algo falla, detente y repórtalo.
2. **Triage.** Ejecuta `harness triage --json` para obtener el tier y las señales.
3. **Revisores condicionales,** en paralelo (máximo 3), solo si aplican:
   - `security-privacy-reviewer`: si hay señales de seguridad, auth, PII o secretos, o findings de Semgrep, gitleaks o Spectral.
   - `db-migration-reviewer`: si cambian los changelogs de Liquibase.
   - `pipeline-security-reviewer`: si cambian workflows, Dockerfiles, compose, IaC o el deploy.
4. **Code review.** Ejecuta `/code-review` sobre el diff si el tier es medio o alto, o si la persona lo pide.
5. **Consolidación.** Reúne los findings en una tabla única ordenada por severidad. Los de severidad alta se corrigen en la rama, o se justifican, antes de abrir el PR. Si una corrección exige tocar un test bloqueado, sigue el procedimiento de `/apply` (aprobación de la persona por archivo y por cambio, `MODIFIED` en la spec y label `spec-changed`).
6. **Mutation testing** (antes del E2E: suele obligar a agregar pruebas). En los repos con `mutation: required` en `.harness/client.yaml` y tier medio o alto, ejecuta `harness mutation run --change <TICKET>-<slug>` en la rama padre; puede tardar varios minutos, así que córrelo en segundo plano. Commitea `.harness/evidence/` y haz push. La salida de `harness mutation report --change <TICKET>-<slug>` va en el cuerpo del PR.
   - Si queda bajo 60 %, el `test-writer` agrega pruebas a partir de los errores no detectados, en un PR hijo, y se repite. Tras dos intentos sin llegar, detente y muéstrale la lista a la persona.
   - No bajes el mínimo ni excluyas mutantes para llegar.
7. **E2E.** En los repos con `e2e: required` en `.harness/client.yaml`, ejecuta `harness e2e run --change <TICKET>-<slug>` si cambió el código desde la última corrida, commitea `.harness/evidence/` en la rama padre de cada repo y haz push. La salida de `harness e2e report --change <TICKET>-<slug>` va en el cuerpo del PR. El bot no mergea sin esa evidencia vigente; no la edites a mano.
8. **PR** (se omite con `--no-pr`). Abre el PR `feature/<TICKET>-<slug>` → `develop` con `gh pr create`.
   - Título en Conventional Commits.
   - Cuerpo con resumen, `Refs: <TICKET>`, tier, escenarios SC cubiertos, bloque de datos, checklist de checks y los reportes de mutation y E2E.
   - Ejecuta `harness tracker transition <TICKET> "In Review"` y `harness tracker link <TICKET> <url del PR> --title "PR"`.
9. **Merge:** lo hace el merge bot si `harness merge-gate` lo permite (intent aprobado, CI del PR en verde, título Conventional Commit, diff dentro del plan, escenarios con test en verde; el tier no bloquea). Si el bot comenta que requiere una persona, avisa a la persona para que revise y mergee. En GitHub Free no hay checks requeridos (§28 U3): el bot y el gate son la disciplina, no una barrera de servidor.
