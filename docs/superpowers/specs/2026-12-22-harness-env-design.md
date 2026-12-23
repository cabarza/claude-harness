# `harness env`: variables de entorno generadas, aplicadas y documentadas por el agente

## Intención
El agente carga las variables de cada ambiente y las deja documentadas, sin pasarle scripts sueltos a la persona. Caso real (PiggyBank, 2026-12-22): tras reemplazar la instancia de staging, `DEPLOY_INSTANCE_ID`, `STAGING_API_URL` y `APP_BASE_URL` quedaron mal y se corrigieron con scripts hechos a mano. Entra en la versión 0.2.17, junto con el arreglo de `harness secrets`.

## Objetivos
- Un solo lugar declara qué variables existen, de dónde sale cada valor y dónde va.
- El agente aplica dev y staging solo; lo que toca prod pide aprobación.
- Documentación generada, nunca escrita a mano.

## Fuera de alcance
Valores de secretos (siguen en `harness secrets`), crear environments de GitHub, borrar variables, login de AWS (lo hace la persona).

## Enfoques
| | Enfoque | A favor | En contra |
|---|---|---|---|
| **A (elegido)** | Comando que el agente ejecuta en su sesión | Funciona ya, sin permisos nuevos en GitHub App | Necesita sesión de AWS abierta |
| B | Workflow de CI tras cada apply | Sin sesión local | Permisos de escritura de variables para la App |
| C | Scripts del agente, relajando el guard | Rápido | Sin control ni documentación |

## Diseño

### Manifiesto `deploy/vars.yaml`, en el repo de infra
```yaml
tofu_dir: infra/tofu/providers/aws
backend: { bucket: piggybank-tfstate, region: us-east-1 }
vars:
  - name: DEPLOY_INSTANCE_ID
    repos: [piggy-bank-back, piggy-bank-liquibase]
    env: staging
    output: app_instances.staging.instance_id
    description: Instancia donde se despliega
  - name: APP_BASE_URL
    repos: [piggy-bank-back]
    env: staging
    file: deploy/envs/staging.env
    output: web_sites.staging.site_url
  - name: AWS_REGION
    repos: [piggy-bank-back]
    env: all
    value: us-east-1
```
- Valor: `output` (ruta dentro de `tofu output -json`, con `format: "https://{}"` opcional) o `value` fijo.
- Destino: sin `file`, una variable de GitHub. `dev`, `staging` y `prod` van al environment de GitHub (`prod` → `production`); `all` va a nivel de repo, donde también la lee prod. Con `file`, una línea `NOMBRE=valor` en ese archivo.

### Comandos (desde el repo de infra, con perfil activo o `--repos-dir`)
- `harness env status [--env E]`: declarado contra real. Sale 3 si algo falta o difiere. Lista las variables no declaradas.
- `harness env apply [--env E]`: carga las variables que difieren y actualiza los archivos `file`, en el árbol de trabajo, para que viajen por PR.
- `harness env docs [--check]`: genera `docs/variables.md` con nombre, repo, ambiente, origen, destino y descripción, más los **nombres** de los secretos de cada `deploy/secrets.yaml`. Sin valores de secretos.

### Límites
- `apply` hace `fetch` y lee el manifiesto y el `backend.tf` de `origin/develop`, no del árbol de trabajo: el agente no puede cargar un valor que no pasó por un PR ni apuntar a otro estado.
- `bash-guard` niega redefinir `HARNESS_GH_BIN` o `HARNESS_TOFU_BIN` al invocar `harness env`.
- Un destino `file` es siempre `deploy/envs/<env>.env` de ese mismo ambiente.
- Nombres que el comando rechaza, porque son frenos o identidades: `MERGE_BOT_*`, `INFRA_*`, `DEPLOY_ENABLED`, `HUB_REPO`, `*_APP_CLIENT_ID`, `HARNESS_*`.
- Rechaza outputs marcados `sensitive`, valores con forma de secreto y nombres con `SECRET`, `TOKEN`, `PASSWORD` o `PRIVATE_KEY`.
- La salida y la documentación muestran valores no secretos; nunca el resto del estado.
- `bash-guard`: `harness env apply --env dev|staging` pasa; con `prod`, `all` o sin `--env` pide confirmación. `gh variable set` directo sigue denegado.
- Cada escritura queda en la bitácora (repo, ambiente, nombre).

## Errores
Sin sesión de AWS, output inexistente o environment inexistente: el comando dice qué falta y no inventa valores. Se calcula todo antes de escribir; si un valor no se puede obtener, no se escribe nada.

## Pruebas
`tofu` y `gh` falsos: diferencias, idempotencia, los rechazos, manifiesto local distinto de `origin/develop`, documentación estable y las reglas de `bash-guard`.

## Puesta en marcha en PiggyBank
Un PR en infra con `deploy/vars.yaml` y `docs/variables.md`. Las variables de staging hoy están a nivel de repo; al cargarlas en el environment `staging`, este las sustituye. Las de nivel repo no se borran.

## Para quien construye
Formato de la salida y de `docs/variables.md`.
