# Límites de permisos y de gasto en AWS (§32 S6)

## Intención
Hoy el workflow que aplica infraestructura usa un solo rol de AWS, con todos sus permisos, para todo. `harness plan-gate` decide qué es rutinario, pero si se equivoca AWS no lo frena. Tampoco hay aviso si el gasto se dispara. Es lo que S6 dejó pendiente (`2026-12-22-s6-plan-gate-design.md`, riesgo aceptado).

## Objetivos
- Que AWS rechace lo que no es rutinario cuando nadie lo aprobó, aunque el clasificador falle.
- Que llegue por `harness sync`, sin crear ni cambiar nada en AWS para los permisos.
- Que cada proyecto tenga un aviso de gasto con el monto que fije una persona.

## Fuera de alcance
- Permissions boundary (enfoque B): se puede agregar después sin rehacer esto.
- Cortar servicios al superar el presupuesto.
- Agregar el módulo de presupuesto a proyectos ya creados: `harness sync` no toca los `.tf`.

## Enfoques
| | Enfoque | A favor | En contra |
|---|---|---|---|
| **A (elegido)** | El workflow pide sesiones con permisos recortados | Sin cambios en AWS; llega por `sync` | El recorte lo pide el workflow: no protege si alguien cambia el workflow o ejecuta código en el job |
| B | Tope fijo (permissions boundary) en el rol | Lo impone AWS siempre | Una persona lo instala en cada cuenta y hace a mano lo que prohíbe |
| C | Dos roles, rutina y completo | Permisos separados en AWS | Dos roles que mantener; el workflow igual elige cuál usar |

Decisión del FDE (2026-12-31): A, más aviso de presupuesto **con el monto fijado por una persona**. El riesgo de A lo cubre `merge-gate`: el bot no mergea workflows ni código que se ejecute durante el plan.

## Diseño

### Sesiones en `infra-apply.yml`
El rol es el mismo (`INFRA_APPLY_ROLE_ARN`). Cambia la política de sesión: AWS solo permite lo que autorizan el rol **y** la sesión.

| Momento | Sesión |
|---|---|
| `init`, `plan` y clasificación | Lectura: `ReadOnlyAccess`, más `kms:Decrypt` y `secretsmanager:GetSecretValue`. El plan corre con `-lock=false`, como el de los PR; si el estado cambia entretanto, OpenTofu rechaza el plan guardado |
| Aplicar un plan `auto` | Rutina: lectura más la política de abajo |
| Aplicar un plan con el digest aprobado | Rol completo, sin recorte |

`plan-gate` informa qué sesión corresponde y el workflow usa la completa solo si lo dice de forma explícita; ante cualquier otro valor, usa la de rutina.

### Política de rutina
Va escrita en el workflow. Máximo 2.048 caracteres (límite de AWS), con una prueba que lo verifica.

| Servicio | Permitido |
|---|---|
| SSM | Crear y cambiar parámetros, y sus tags |
| CloudWatch Logs | Crear log groups, fijar la retención, tags |
| CloudWatch | Crear y cambiar alarmas, tags |
| SNS | Crear tópicos y cambiar sus atributos, tags |
| Route53 | Crear y cambiar registros A, AAAA y CNAME cuyo nombre tenga la etiqueta `staging` o `dev`; nunca borrar |
| S3 | Escribir solo en el bucket de estado; borrar solo el archivo de bloqueo (`*.tflock`) |
| KMS | Cifrar y descifrar solo a través de S3, para el estado |

El permiso de escritura en SSM, Logs, CloudWatch y SNS excluye los recursos donde `prod` es un tramo del nombre (`/prod/`, `-prod-`, `-prod` al final), aunque el rol lo permita. Las demás formas (`production`, `prod-` al inicio) las cubre el clasificador.

Lo que AWS no puede distinguir y sigue dependiendo solo del clasificador: si un parámetro SSM es `SecureString`, si una alarma avisa a algo distinto de SNS, si se baja la retención de logs y si un tópico cambia su política de acceso.

### Cambios en `plan-gate`
- **Solo tags:** hoy es `auto` para cualquier tipo de recurso. Pasa a serlo solo para los cinco tipos de rutina; en los demás pide aprobación. Cubrirlos todos exigiría permisos de tags en cada servicio, y los tags `Project` y `Env` deciden a qué máquinas puede desplegar la CI.
- **Salida para un rechazo de AWS:** si AWS rechaza un plan `auto`, el job falla y el resumen trae el digest y el comando para aprobar. Hoy el digest se ignora cuando el veredicto es `auto`; pasa a valer también ahí, y habilita la sesión completa. Si alcanzó a aplicarse una parte, el plan cambió: la corrida siguiente entrega el digest nuevo.

Ajustes tras la revisión, todos más estrictos: también piden aprobación quitar la retención de un log group, cambiar su clave de cifrado y cambiar el tipo o el `set_identifier` de un registro DNS (la sesión de rutina los rechazaría), y un nombre DNS cuyo único `dev` es el dominio `.dev`. La explicación del rechazo también aparece si AWS no entrega la sesión de rutina.

### Presupuesto
Módulo nuevo `infra/tofu/modules/budget` en la plantilla `tofu`: un presupuesto mensual de costo, en USD, de toda la cuenta.

- **El monto y los correos los fija una persona.** `monthly_budget_usd` y `budget_emails` no tienen valor por defecto: sin ellos, el plan falla y dice qué falta. El ejemplo `terraform.tfvars.example` los trae como espacios por llenar, sin sugerir un monto. `engagement-bootstrap` indica al agente que los pregunte y no los proponga ni los infiera.
- **En la CI** llegan desde dos variables del repo de infra en GitHub, `INFRA_MONTHLY_BUDGET_USD` e `INFRA_BUDGET_EMAILS` (lista JSON), porque los `*.tfvars` no se versionan. El harness ya impide que el agente escriba variables `INFRA_*`. Un proyecto sin el módulo no necesita definirlas.
- **Cambiarlos requiere aprobación:** `aws_budgets_budget` queda fuera de la lista de rutina.
- **Avisos por correo:** 80 % del gasto real, 100 % del gasto real y 100 % de la proyección. El segundo se agrega porque AWS no proyecta hasta tener unas cinco semanas de historia.
- Validaciones: monto mayor que 0; entre 1 y 10 correos (límite de AWS).
- Solo avisa. AWS informa el costo con horas de atraso.

## Errores
Si falla pedir una sesión, clasificar o aplicar, el job falla. Ningún paso de respaldo reintenta con más permisos.

## Pruebas
- Workflow: orden de las sesiones; el plan nunca corre con el rol completo; la sesión completa exige el digest aprobado; un valor desconocido usa la de rutina; el comando para aprobar aparece cuando falla el apply.
- Política: JSON válido, bajo el límite, sin acciones de IAM, EC2 ni de borrado (salvo `*.tflock`), y con permisos para cada tipo de la lista de `plan-gate`. Agregar un tipo sin su permiso rompe la prueba.
- `plan-gate`: tags en un tipo de rutina y en uno fuera; digest sobre un plan `auto`.
- Presupuesto: `tofu test` con proveedor simulado (umbrales, correos, monto inválido, monto ausente).

Sin AWS real no se prueba que la política alcance para cada cambio rutinario. Se confirma con el primer apply; si falta un permiso, AWS rechaza el cambio y la persona puede aprobarlo.

## Puesta en marcha
1. Release del harness y tag.
2. `harness sync` al repo de infra; el PR lo mergea una persona.
3. El presupuesto queda incluido en los proyectos nuevos. En uno existente se copia el módulo, la persona define monto y correos, y el rol de apply necesita permiso para administrar presupuestos.
