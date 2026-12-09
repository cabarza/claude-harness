# Target `aws-ec2-ssm` y estructura portable (§18, §28, §29)

## Estructura
```
infra/tofu/modules/              # red, cómputo, registry, IAM OIDC (agnósticos)
infra/tofu/providers/aws/        # EC2, SSM, ECR, roles por ambiente
deploy/targets/aws-ec2-ssm/
  deploy.sh                      # corre en el host vía SSM
  compose.yaml                   # servicios por digest (ver SKILL.md)
  Caddyfile
deploy/envs/{dev,staging,prod}.lock   # digests desplegados (GitOps); solo los cambia un workflow + persona
```

## Formato de `deploy/envs/<env>.lock`
Un `KEY=valor` por línea, legible por `compose --env-file`:
```
RELEASE_TAG=v1.4.0
BACK_DIGEST=sha256:<digest>
LIQUIBASE_DIGEST=sha256:<digest>
```

## Flujo del job de deploy (lo ejecuta la CI, nunca el agente)
1. `aws-actions/configure-aws-credentials` (fijada por SHA) asume el rol del ambiente por OIDC.
2. `task deploy TARGET=aws-ec2-ssm ENV=<env>` envía con `aws ssm send-command` el lock y ejecuta `deploy.sh`.
3. En el host, `deploy.sh`:
   ```sh
   set -eu
   ENV_FILE=/opt/app/env/$ENV.lock              # copiado por SSM
   PREV=/opt/app/env/$ENV.prev.lock
   cp /opt/app/env/current.lock "$PREV" 2>/dev/null || true
   # Secretos: desde SSM Parameter Store con el instance profile; nunca en el lock ni en el repo
   export DB_URL DB_USER DB_PASSWORD           # cargados por un helper del host
   compose() { podman compose --env-file "$ENV_FILE" -f compose.yaml "$@"; }   # o docker compose
   compose pull
   compose up -d                               # migrate corre primero (depends_on)
   if ! ./wait-healthy.sh back 120; then
     podman compose --env-file "$PREV" -f compose.yaml up -d   # vuelve al digest anterior
     exit 1                                    # la CI abre el PR que revierte el lock
   fi
   cp "$ENV_FILE" /opt/app/env/current.lock
   ```
4. Si el job falla por healthcheck, el workflow abre un PR que revierte `deploy/envs/<env>.lock` para que el GitOps no quede desalineado.

## Caddyfile
```
{$APP_DOMAIN} {
  encode zstd gzip
  reverse_proxy 127.0.0.1:3000
  header -Server
}
```
Caddy obtiene TLS automáticamente; el security group solo abre 80/443 y no hay puerto 22.

## Runbook de rollback (copiar a `handoff-docs`)
| Caso | Acción | Quién |
|---|---|---|
| Healthcheck falla en el deploy | Automático al digest anterior + PR de revert del lock | CI; la persona mergea el PR |
| Bug funcional en prod | PR de revert de `deploy/envs/prod.lock` al digest previo | persona |
| Esquema incompatible | No se revierte la BD: el back anterior tolera el esquema (expand/contract). `rollback-to-tag` solo en job manual y para changesets no destructivos | persona |

## Portabilidad
- Otro proveedor: `infra/tofu/providers/<nube>/` + `deploy/targets/<target>/` + `crane copy` de los digests al nuevo registry (lo hace la CI o una persona).
- Los workflows no cambian: solo llaman `task deploy TARGET=…`.
- Variables que abstraen la nube: `REGISTRY`, `TARGET`, rol OIDC por ambiente.
