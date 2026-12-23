# S6: apply automático de cambios rutinarios de staging

## Intención
El FDE revisa intents, no planes rutinarios. Un cambio de infraestructura de staging ya cubierto por un intent aprobado y clasificado como rutinario se aplica solo; todo lo demás espera a una persona. Hoy `infra-apply.yml` aplica al mergear a `develop` sin ninguna revisión del plan (el environment `infra` no tiene reglas de protección) y solo frena destroy y replace.

## Objetivos
- Aplicar solo lo que está en una lista de lo permitido; lo desconocido se detiene.
- Que un PR de infra no pueda ampliar lo permitido ni quitar el freno sin una persona.
- Que la persona apruebe exactamente lo que se va a aplicar.

## Fuera de alcance
- Permissions boundary, recorte del rol de apply, budget y separación de estados (enfoques B y C).
- Prod: sigue siendo de una persona (S7).

## Enfoques
| | Enfoque | A favor | En contra |
|---|---|---|---|
| **A (elegido)** | Solo un clasificador de planes en la CI | Poco trabajo, todo en código, sin tocar AWS | El rol de apply conserva todos sus permisos: el clasificador es la única barrera |
| B | Separar estados y roles | Separación dura | Migrar estado de recursos vivos |
| C | Clasificador más rol de CI recortado | Doble barrera sin mover estado | La persona aplica la prohibición en AWS y lo no rutinario desde su máquina |

Decisión del FDE (2026-12-22): A. La recomendación era C. **Riesgo aceptado:** si el clasificador tiene un hueco, AWS no lo detiene. C se puede agregar después sin desechar nada.

## Diseño

### `harness plan-gate`
Lee `tofu show -json <plan>` y decide `auto` (exit 0) o `human` (exit 4), con el motivo por recurso y un **digest** de los cambios (direcciones, acciones y valores nuevos).

Las reglas viven en el CLI del harness, fijado por tag, no en el repo de infra: un PR de infra no puede ampliarlas. El repo no tiene forma de agregar permitidos.

Es `auto` solo si **todos** los cambios cumplen:
- acción `create` o `update`; nunca `delete`, replace, `forget` ni import;
- tipo en la lista: `aws_ssm_parameter` (no `SecureString`), `aws_cloudwatch_log_group`, `aws_cloudwatch_metric_alarm` (sin acciones de EC2 ni de Auto Scaling), `aws_sns_topic` (sin política de acceso), `aws_route53_record` (tipo A, AAAA o CNAME); o bien un `update` de cualquier tipo que solo cambie `tags` y `tags_all`;
- ni la dirección ni el nombre mencionan `prod` o `production`.

Además, el plan completo es `human` si hay:
- un `provisioner` en la configuración (ejecuta código con el rol de apply);
- un data source `external` o `http`;
- un proveedor distinto de `hashicorp/aws`;
- un formato desconocido, un plan ilegible o `errored`.

Un plan sin cambios es `auto`.

Ajustes al implementar, todos más estrictos que lo anterior:
- `aws_route53_record` solo es `auto` si el nombre tiene la etiqueta `staging` o `dev`.
- `overwrite` (SSM) y `allow_overwrite` (Route53) son `human`: pisan un recurso vivo.
- Bajar `retention_in_days` de un log group es `human`.
- Las alarmas solo pueden tener acciones de SNS (una alarma también puede invocar Lambda).
- Un plan sin configuración es `human`.

### `infra-apply.yml`
1. Plan guardado, `show -json`, `harness plan-gate`, resumen en el job (veredicto, motivos, digest).
2. `auto`: aplica el plan guardado.
3. `human`: el job falla sin aplicar y el resumen trae el comando para aprobar.
4. Aprobación: `gh workflow run infra-apply.yml --ref develop -f aprobar=<digest>`. Vuelve a planificar y aplica solo si el digest coincide; si cambió, se detiene. El agente ya tiene `gh workflow run` denegado.
5. El freno de destroy con `INFRA_ALLOW_DESTROY` se mantiene.

Mientras haya un cambio `human` sin aprobar, los apply siguientes también se detienen, porque su plan lo incluye. Es intencional.

`workflow_dispatch` solo funciona si el workflow está en la rama por defecto (ver Puesta en marcha).

### `infra-plan.yml`
Ejecuta el mismo `plan-gate` sobre el plan del PR y deja el veredicto en el resumen. Es informativo; el freno real está en el apply.

### Merge bot
El `plan` corre con las credenciales antes de `plan-gate`, así que en un repo con `infra/tofu` el bot solo mergea lo que está permitido: bloques `resource` y `data` de AWS (sin `provisioner`, `connection` ni `aws_lambda_invocation`), `variable`, `locals`, `output`, llamadas a módulos locales dentro de `infra/tofu`, `*.tfvars` y documentación. Es `human` tocar `.github/**`, un bloque `provider`, `terraform` u otro, o cualquier otro archivo de `infra/`. En los demás repos no cambia nada. (La primera versión buscaba patrones peligrosos con una expresión regular; la revisión mostró cómo esquivarla.)

El digest incluye el árbol de `infra/` (`--tree`): si el código cambia entre que la persona lo lee y lo aprueba, hay que aprobar de nuevo. Un proveedor con `profile` o archivos de credenciales es `human`, y el chequeo de prod mira los atributos que identifican el recurso (`name`, `identifier`, `bucket`, `arn`, tags `Name`/`Environment`…).

### Propagación
`infra-apply.yml` e `infra-plan.yml` pasan a ser plantillas gestionadas por `harness sync`, y la plantilla `tofu` las incluye.

## Errores
Cualquier fallo de `plan-gate` (excepción, JSON inválido, exit distinto de 0) impide el apply.

## Pruebas
Planes JSON de ejemplo: cada tipo permitido, destroy, replace, IAM, security group, SecureString, provisioner, `external`, recurso de prod, solo tags, plan vacío y plan corrupto. Digest estable ante reordenamiento y distinto si cambia un valor. `merge-gate` con `.github/**` en un repo de infra. `actionlint` sobre las plantillas nuevas.

## Puesta en marcha
1. Release del harness y tag.
2. `harness sync` al repo de infra; el PR lo mergea una persona.
3. Solo después, cambiar la rama por defecto de piggy-bank-infra a `develop`.

## Qué esperar
La lista es corta a propósito: un recurso nuevo de una feature (bucket, rol, instancia, schedule) pedirá aprobación. Se amplía con releases del harness a medida que se vea qué se repite. El texto de S6 en el acuerdo se ajusta a esto: sin boundary ni budget en esta entrega.
