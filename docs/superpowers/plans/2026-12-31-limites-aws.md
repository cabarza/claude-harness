# Límites de AWS Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que AWS rechace lo que no es rutinario si nadie lo aprobó, y que cada proyecto nuevo avise por correo cuando el gasto llega al monto que fijó una persona.

**Architecture:** `infra-apply.yml` pide hasta dos sesiones del mismo rol: lectura para planificar y, para aplicar, rutina o completa según la línea `permisos:` de `harness plan-gate`. La política de rutina va en el workflow. El presupuesto es un módulo de la plantilla `tofu`, sin valores por defecto.

**Tech Stack:** Node ≥ 22.23.4, ESM sin dependencias, `node --test`; GitHub Actions; OpenTofu con `mock_provider`.

**Spec:** `docs/superpowers/specs/2026-12-31-limites-aws-design.md`

## Global Constraints

- Harness sin dependencias externas. Código, mensajes y ayuda en español.
- Repo público: fixtures con `acme-*` y `PROJ`, sin nombres ni datos del piloto.
- Política de sesión en línea: máximo 2.048 caracteres, contando un bucket de 63.
- Sin comodines en el segmento del servicio de un ARN.
- Monto y correos: sin valor por defecto ni cifra sugerida en ningún archivo.
- Acciones fijadas por SHA, las mismas que ya usa el workflow.
- No mergear, publicar tags ni hacer push sin que la persona lo pida. Sin cambio de versión en esta rama.
- Verificación: `npm test` y `npm run validate`.

## Review Focus

1. `plan-gate` no escribe `permisos:` o escribe otro valor: se usa la sesión de rutina (tarea 2).
2. Falla la petición de la segunda sesión: el apply no corre con la de lectura ni con otra (tarea 2).
3. AWS rechaza a medio aplicar: el resumen dice qué hacer aunque el digest ya haya cambiado (tarea 2).
4. Se agrega un tipo a la lista de rutina sin su permiso: falla una prueba (tarea 2).
5. Proyecto existente sin el módulo ni las variables `INFRA_*BUDGET*`: su plan sigue funcionando (tarea 3).

---

### Task 1: `plan-gate` — tags y digest sobre un plan `auto`

**Files:** Modify `plugins/core/lib/plan-rules.mjs`, `plugins/core/scripts/plan-gate.mjs`; Test `tests/scripts/plan-gate.test.mjs`

**Interfaces — Produces:**
- `ROUTINE_TYPES: string[]` exportado por `plan-rules.mjs` (las claves de `RULES`).
- Salida de texto de `harness plan-gate`: línea `permisos: rutina` (auto sin aprobar) o `permisos: completos` (digest aprobado); no aparece con exit 4. En `--json`: `permissions: 'rutina' | 'completos' | null`.

- [ ] **Step 1: Pruebas que fallan**

En «se aplica solo», cambiar el caso de tags por:
```js
'solo tags en un log group': update('aws_cloudwatch_log_group', { ...logs(7), tags: { a: '1' } }, { ...logs(7), tags: { a: '2' } }),
```
En «espera a una persona»:
```js
'solo tags en un security group': update('aws_security_group', sg, { ...sg, tags: { a: '2' }, tags_all: { a: '2' } }),
```
En «harness plan-gate»:
```js
test('permisos: rutina en auto, completos solo con el digest, nada si espera', async () => {
  const perms = async (p, args = []) => /^permisos: (.*)$/m.exec((await gate(p, args)).stdout)?.[1] ?? null;
  assert.equal(await perms(allowed), 'rutina');
  assert.equal(await perms(allowed, ['--approve', digest(denied)]), 'rutina');
  assert.equal(await perms(allowed, ['--approve', digest(allowed)]), 'completos');
  assert.equal(await perms(denied), null);
  assert.equal(await perms(denied, ['--approve', digest(denied)]), 'completos');
});
```
- [ ] **Step 2:** `node --test tests/scripts/plan-gate.test.mjs`. Expected: fallan el caso del security group y el de permisos.
- [ ] **Step 3: Implementar.** `onlyTags` solo exime si el tipo está en `RULES`. `approved = o.approve === hash`, sin mirar el veredicto. Actualizar `HELP` con la línea `permisos:`.
- [ ] **Step 4:** Mismo comando. Expected: 0 fail.
- [ ] **Step 5:** Commit `feat(core): plan-gate informa los permisos y limita los tags a los tipos de rutina`.

### Task 2: Sesiones recortadas en `infra-apply.yml`

**Files:** Modify `plugins/core/templates/tofu/.github/workflows/infra-apply.yml`; Test `tests/scripts/infra-workflows.test.mjs`

**Interfaces — Consumes:** `ROUTINE_TYPES` y la línea `permisos:` (tarea 1).

Orden de los pasos: `Sesión de lectura` → `Init` → `Plan guardado` (con `-lock=false`) → freno de destroy → CLI → `Clasificar el plan` (`id: gate`) → `Sesión de rutina` | `Sesión completa` → `Apply del plan` (`id: apply`) → `Explicar un rechazo de AWS`.

- `Sesión de lectura`: `managed-session-policies: arn:aws:iam::aws:policy/ReadOnlyAccess`; en línea, `kms:Decrypt` y `secretsmanager:GetSecretValue`.
- `Sesión completa`: `if: steps.gate.outputs.permisos == 'completos'`, sin políticas de sesión.
- `Sesión de rutina`: `if: steps.gate.outputs.permisos != 'completos'`, con `ReadOnlyAccess` y esta política (`${{ vars.INFRA_STATE_BUCKET }}` donde dice `BUCKET`):

| Allow | Recurso y condición |
|---|---|
| `ssm:PutParameter`, `AddTagsToResource`, `RemoveTagsFromResource`; `logs:CreateLogGroup`, `PutRetentionPolicy`, `TagResource`, `UntagResource`; `cloudwatch:PutMetricAlarm`, `TagResource`, `UntagResource`; `sns:CreateTopic`, `SetTopicAttributes`, `TagResource`, `UntagResource` | `NotResource`: por cada servicio, `arn:aws:<svc>:*:*:*/prod/*`, `*-prod-*` y `*-prod`; en `logs`, además `*-prod:*` |
| `route53:ChangeResourceRecordSets` | `*`; `ForAllValues:StringLike` `route53:ChangeResourceRecordSetsNormalizedRecordNames` = `staging.*`, `*.staging.*`, `dev.*`, `*.dev.*`; `ForAllValues:StringEquals` `…RecordTypes` = `A`, `AAAA`, `CNAME` y `…Actions` = `CREATE`, `UPSERT` |
| `s3:PutObject` | `arn:aws:s3:::BUCKET/*` |
| `s3:DeleteObject` | `arn:aws:s3:::BUCKET/*.tflock` |
| `kms:Decrypt`, `kms:GenerateDataKey` | `*`; `StringLike` `kms:ViaService` = `s3.*.amazonaws.com` |

- `Clasificar el plan` escribe en `$GITHUB_OUTPUT` `digest=` y `permisos=`, leídos de `gate.md`.
- `Explicar un rechazo de AWS`: `if: failure() && steps.apply.outcome == 'failure' && steps.gate.outputs.permisos != 'completos'`. Escribe en el resumen que AWS o el apply rechazó el cambio, el comando `gh workflow run … -f aprobar=<digest>` y que, si se alcanzó a aplicar una parte, esa corrida entrega un digest nuevo.

- [ ] **Step 1: Pruebas que fallan.** Agregar un helper `step(wf, name)` que devuelve el bloque del paso, y pasar `GITHUB_OUTPUT` en `execute` (devolver su contenido en `output`; el `harness` falso recibe el texto que imprime). Casos:
  - el plan usa la sesión de lectura: solo `Sesión de lectura` aparece antes de `tofu … plan`, y trae `managed-session-policies`; el plan lleva `-lock=false`;
  - las condiciones de rutina y completa son complementarias, y solo la completa carece de `inline-session-policy`;
  - ningún paso usa `continue-on-error`, `always()` ni `if:` en `Apply del plan`;
  - `Clasificar el plan` deja `permisos=completos` y `digest=abc123`; sin la línea `permisos:`, deja `permisos=` vacío;
  - el script de `Explicar un rechazo de AWS` escribe el comando con el digest;
  - política: `JSON.parse` válido; largo ≤ 2048 con un bucket de 63 caracteres; ninguna acción `iam:`, `ec2:` ni comodín en la acción; `Delete` solo sobre `*.tflock`; ningún ARN con `arn:aws:*`;
  - cada tipo de `ROUTINE_TYPES` tiene su acción de escritura, con un mapa en la prueba: `aws_ssm_parameter` → `ssm:PutParameter`, `aws_cloudwatch_log_group` → `logs:CreateLogGroup`, `aws_cloudwatch_metric_alarm` → `cloudwatch:PutMetricAlarm`, `aws_sns_topic` → `sns:CreateTopic`, `aws_route53_record` → `route53:ChangeResourceRecordSets`. Un tipo sin entrada en el mapa falla.
- [ ] **Step 2:** `node --test tests/scripts/infra-workflows.test.mjs`. Expected: fallan los casos nuevos.
- [ ] **Step 3: Implementar** el workflow y actualizar su cabecera.
- [ ] **Step 4:** Mismo comando, y `actionlint` con la imagen local `rhysd/actionlint:1.7.7` sobre la plantilla, con `@@HARNESS_VERSION@@` sustituido. Expected: 0 fail y sin avisos.
- [ ] **Step 5:** Commit `feat(core): infra-apply pide a AWS solo los permisos de cada paso`.

### Task 3: Presupuesto en la plantilla `tofu`

**Files:** Create `plugins/core/templates/tofu/infra/tofu/modules/budget/{main,variables}.tf` y `tests/budget.tftest.hcl`; Modify `providers/aws/{main,variables}.tf`, `providers/aws/terraform.tfvars.example`, `infra-plan.yml`, `infra-apply.yml`; Test `tests/scripts/infra-workflows.test.mjs`

**Interfaces — Produces:** variables raíz `monthly_budget_usd` (number) y `budget_emails` (list(string)), sin default y con `nullable = false`; módulo `budget` con `project`, `monthly_usd` y `emails`.

- [ ] **Step 1: Pruebas que fallan**
  - `budget.tftest.hcl`, con `mock_provider "aws" {}`: `limit_amount`, `limit_unit = "USD"`, `time_unit = "MONTHLY"`, `budget_type = "COST"`; avisos exactos `ACTUAL/80`, `ACTUAL/100` y `FORECASTED/100`, en porcentaje y con todos los correos; `expect_failures` con monto 0, sin correos y con 11 correos.
  - Node: las dos variables raíz no tienen `default`; el ejemplo solo las trae comentadas y sin cifra; los dos workflows pasan `TF_VAR_monthly_budget_usd: ${{ vars.INFRA_MONTHLY_BUDGET_USD }}` y `TF_VAR_budget_emails: ${{ vars.INFRA_BUDGET_EMAILS }}`; `aws_budgets_budget` no está en `ROUTINE_TYPES`.
- [ ] **Step 2:** `node --test tests/scripts/infra-workflows.test.mjs`. Expected: fallan los casos nuevos.
- [ ] **Step 3: Implementar.** Descripción de ambas variables: `… Lo fija una persona; el agente no lo propone.`
- [ ] **Step 4: Verificar en un scaffold temporal** dentro del scratchpad: `harness tofu-test` en verde; `tofu validate` y `tofu fmt -check`; `tofu plan -input=false` sin las variables falla nombrándolas; con `TF_VAR_*` vacías también falla.
- [ ] **Step 5: Proyecto sin el módulo:** un `.tf` mínimo que no declara las variables planifica bien con `TF_VAR_monthly_budget_usd=""` y `TF_VAR_budget_emails=""`.
- [ ] **Step 6:** Commit `feat(core): aviso de presupuesto mensual fijado por una persona`.

### Task 4: Documentación

**Files:** Modify `docs/GUIA.md` (§16), `docs/acuerdo-arquitectura-harness.md` (fila S6 y nota sobre los roles de AWS), `plugins/core/skills/engagement-bootstrap/references/discovery.md`, `plugins/core/skills/engagement-bootstrap/SKILL.md`, `plugins/core/skills/container-deploy/SKILL.md`, `plugins/core/skills/ci-pipelines/references/workflows.md`

- [ ] **Step 1:** GUIA §16: tabla de sesiones, tags solo en tipos de rutina, qué hacer ante un rechazo de AWS, y puesta en marcha del presupuesto (variables de GitHub, permiso del rol, copia del módulo en un proyecto existente). Incluir cómo validar la política antes del primer uso: `aws accessanalyzer validate-policy`, que corre una persona.
- [ ] **Step 2:** `engagement-bootstrap`: preguntar monto y correos a la persona; no proponerlos ni inferirlos; las variables `INFRA_*` las crea ella.
- [ ] **Step 3:** Acuerdo S6: sesiones recortadas y presupuesto implementados; boundary queda como opción posterior.
- [ ] **Step 4:** `npm test && npm run validate`. Expected: 0 fail.
- [ ] **Step 5:** Commit `docs: límites de permisos y de gasto en AWS`.

### Cierre
Revisión independiente de toda la rama con un revisor nuevo, corrección de lo importante y verificación final. Después se pide permiso para subir la rama y abrir el PR.
