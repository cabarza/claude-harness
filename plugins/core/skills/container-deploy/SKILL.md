---
name: container-deploy
description: Usar cuando se escribe o revisa un Dockerfile, compose.yaml, compose.e2e.yaml, Caddyfile, infra/tofu, deploy/targets o deploy/envs/*.lock, o se planea un despliegue, rollback o migración remota. Disparadores - Docker, Podman, multi-stage, digest, ECR, GHCR, OpenTofu, Terraform, EC2, SSM, Caddy, Liquibase en deploy, promoción a staging/prod, rollback.
---

# Contenedores y despliegue portable

## Principio
Se construye **una vez** y se promueve **el mismo digest** de dev a prod. La lógica vive en el Taskfile y en targets portables; la CI despliega y una persona aprueba prod. El agente escribe y planifica, nunca despliega.

## Cuándo
- Crear o cambiar `Dockerfile`, `compose.yaml`, `compose.e2e.yaml` o `Caddyfile`.
- Escribir módulos en `infra/tofu/` o un target en `deploy/targets/<target>/`.
- Redactar el plan o runbook de un despliegue, rollback o migración remota.

## Cuándo no
- Definir jobs de GitHub Actions y OIDC: `ci-pipelines`. Firma, SBOM y escaneo: `supply-chain`.
- Contenido de los changesets de Liquibase: `liquibase-migrations` (pack-pg).
- Builds móviles (EAS): skills `expo:eas-*`.

## Reglas
1. **Dockerfile multi-stage**: base fijada por digest (`image:tag@sha256:…`), usuario no root (`USER` numérico), `HEALTHCHECK`, sin secretos en capas, `.dockerignore` estricto. Lo leen Docker y Podman. Gate: hadolint + `trivy config` en `ci.yml`.
2. **Local con Podman rootless** (Docker Engine CE permitido; Docker Desktop no, salvo licencia). CI con buildx. `COMPOSE_PROJECT_NAME` único por worktree y sin puertos fijos de host en `compose.e2e.yaml`.
3. **Build once:** la imagen se construye una vez por commit (`sha-<sha>` en dev, el tag `v*` en staging) y todo ambiente posterior referencia `REGISTRY/<repo>@sha256:<digest>`. Nunca `:latest` ni reconstruir para prod.
4. **Registry abstraído en `REGISTRY`:** ECR si el target es AWS (el instance profile hace pull sin secretos); GHCR para repos públicos o targets fuera de AWS.
5. **Ambientes:** dev en push a `develop`; staging en tag `v*` (E2E completa sobre el digest **antes** de desplegar); prod por **PR de promoción** que cambia `deploy/envs/prod.lock`, abierto por un workflow y mergeado por una persona. El agente no edita `deploy/envs/*.lock` (hook).
6. **Deploy a EC2 por SSM, sin SSH:** la CI obtiene credenciales por OIDC y `aws ssm send-command` ejecuta en el host el script del target: Liquibase → `compose pull && up -d` → healthcheck. El agente tiene deny para `aws ssm send-command`.
7. **Liquibase antes del back (§29 P3):** contenedor one-shot de la imagen del repo de esquema (`liquibase tag` + `update --contexts=<env>`) que corre en el host, porque la BD no es pública. El back espera con `depends_on: condition: service_completed_successfully`. Expand/contract: el back nuevo debe funcionar con el esquema anterior.
8. **Rollback:** si falla el healthcheck, el target vuelve al digest anterior y abre un PR que revierte el `*.lock`. Manual: PR de revert del lock. `rollback-to-tag` de BD solo en job manual y solo para changesets no destructivos.
9. **IaC con OpenTofu** (Terraform no: BSL). `infra/tofu/modules/` agnóstico + `infra/tofu/providers/<nube>/`. `tofu plan` lo comenta `infra-plan.yml`; `tofu apply` lo corre solo una persona (`task infra:bootstrap` o `infra-apply.yml`). Hook deny para `tofu apply|destroy|import`.
10. **Portabilidad:** AWS puede no ser la nube final. Nada específico de AWS fuera de `infra/tofu/providers/aws/` y `deploy/targets/aws-ec2-ssm/`; los workflows llaman a `task deploy TARGET=… ENV=…`. Cambiar de nube = provider + target nuevos + `crane copy` de los digests.
11. **TLS e ingreso con Caddy en el host** (reverse proxy hacia los puertos internos de compose); el back no expone su puerto a internet.
12. El agente no hace `docker|podman push`, `crane copy`, `cosign sign` ni `aws` mutante: todo eso es de la CI (hook `bash-guard`).

## Patrón
`compose.yaml` del host (lo que ejecuta el target tras `pull`); los digests los inyecta el script desde `deploy/envs/<env>.lock`:

```yaml
name: app
services:
  migrate:                                  # one-shot: corre y termina (§29 P3)
    image: ${REGISTRY}/piggy-bank-liquibase@${LIQUIBASE_DIGEST}
    entrypoint: ["sh", "-c"]                # tag para rollback y luego update del ambiente
    command: ["liquibase tag --tag=${RELEASE_TAG} && liquibase update --contexts=${ENV}"]
    environment:                            # nombres; valores desde SSM Parameter Store en el host
      LIQUIBASE_COMMAND_URL: ${DB_URL}
      LIQUIBASE_COMMAND_USERNAME: ${DB_USER}
      LIQUIBASE_COMMAND_PASSWORD: ${DB_PASSWORD}
    restart: "no"
  back:
    image: ${REGISTRY}/piggy-bank-back@${BACK_DIGEST}   # mismo digest que pasó la E2E
    depends_on:
      migrate:
        condition: service_completed_successfully       # sin migración OK no arranca
    ports: ["127.0.0.1:3000:3000"]          # solo loopback; Caddy publica 443
    healthcheck:
      test: ["CMD", "node", "dist/healthcheck.js"]
      interval: 10s
      retries: 6
    restart: unless-stopped
```

El esqueleto del Dockerfile y del script del target está en `references/`.

## Checklist de revisión
- [ ] Bases fijadas por digest; `USER` no root; `HEALTHCHECK`; sin `ARG`/`ENV` con secretos.
- [ ] Ninguna referencia `:latest`; los ambientes usan digest.
- [ ] Liquibase corre antes del back y el back tolera el esquema anterior (expand/contract).
- [ ] Puertos solo en loopback detrás de Caddy; sin SSH en el target.
- [ ] Nada de AWS fuera de `providers/aws` y `targets/aws-ec2-ssm`.
- [ ] Runbook de rollback actualizado (`handoff-docs`).

## Errores comunes
| Error | Corrección |
|---|---|
| `FROM node:lts` | `FROM node:<versión>@sha256:<digest>`; Renovate lo actualiza |
| Reconstruir la imagen al promover | Promover el digest del lock; nunca `build` en cd-prod |
| Migrar desde el runner contra la BD | One-shot de Liquibase en el host vía SSM |
| `depends_on: [migrate]` sin condición | `condition: service_completed_successfully` |
| `ports: ["3000:3000"]` en el host | `127.0.0.1:3000:3000` + Caddy |
| Pedir al agente "aplica el tofu" | Plan en PR; `apply` lo hace una persona |

## Referencias
- `references/dockerfile-node.md`: Dockerfile multi-stage para NestJS/Expo web con pnpm.
- `references/deploy-target-aws-ec2-ssm.md`: estructura, script del target, Caddyfile y runbook de rollback.
- Skills relacionadas: `ci-pipelines`, `supply-chain`, `liquibase-migrations`, `handoff-docs`.
