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
5. **Ambientes (acuerdo §31):** cada repo despliega lo suyo. dev en push a `develop` (opcional); staging en tag de release, con `task release:verify` sobre el digest **antes** de desplegar; prod por **PR de promoción** que cambia `deploy/envs/prod.lock`, abierto por `cd-staging.yml` y mergeado por una persona de `.github/prod-approvers`. Sin `AWS_ROLE` en `deploy/envs/<ambiente>.env` ese ambiente no se despliega. El agente no edita `deploy/envs/*.lock` (hook).
6. **Deploy a EC2 por SSM, sin SSH:** la CI asume el rol del ambiente por OIDC y `task deploy:run` llama a `deploy/targets/aws-ec2-ssm/run.sh`, que envía `host.sh`, `compose.yaml` y el lock a las instancias con etiquetas `Project=<proyecto>` y `Env=<ambiente>`. En el host, `host.sh` escribe los secretos de SSM (`/<proyecto>/<ambiente>/<repo>/`) en `/run`, hace pull por digest y `compose up --wait`. El agente tiene deny para `aws ssm send-command` y `task deploy:run`.
7. **Liquibase antes del back (§29 P3):** el repo de esquema despliega con `KIND=migration`: one-shot `liquibase tag before-<release>` + `update --contexts=<ambiente>` en el host, porque la BD no es pública. Su PR de promoción se mergea antes que el de la API. Expand/contract: el back nuevo debe funcionar con el esquema anterior.
   **Varios repos (§31 D9):** con `RELEASE_REPO`, un solo PR en el repo de infra aprueba y despliega todos en orden; no hay PR por repo ni `prod.lock` propio. Cada versión debe funcionar con la anterior de los repos que se despliegan después.
8. **Rollback:** si falla el healthcheck (`KIND=service`), `host.sh` vuelve al digest de `current.lock` y `cd-prod.yml` abre un PR que revierte `prod.lock`. Manual: PR de revert del lock. `rollback-to-tag` de BD solo en job manual y solo para changesets no destructivos.
9. **IaC con OpenTofu** (Terraform no: BSL). `infra/tofu/modules/` agnóstico + `infra/tofu/providers/<nube>/`. `infra-plan.yml` publica el plan y el veredicto; `infra-apply.yml` aplica solo lo que `harness plan-gate` permite y lo demás lo aprueba una persona con el digest (§32 S6). Lo rutinario corre con permisos de AWS recortados; un tipo nuevo en la lista necesita también su permiso en la «Sesión de rutina». El agente nunca corre `tofu apply`; el bootstrap (`task infra:bootstrap`) es de una persona. Hook deny para `tofu apply|destroy|import`.
10. **Portabilidad:** AWS puede no ser la nube final. Nada específico de AWS fuera de `infra/tofu/`, `deploy/targets/aws-*` y los pasos de credenciales y registry de `cd-*.yml`; el despliegue es `task deploy:run ENV=… LOCK=…` con `TARGET` en `deploy/deploy.env`. Cambiar de nube = provider + target nuevos + `crane copy` de los digests.
11. **TLS e ingreso con Caddy en el host** (reverse proxy hacia los puertos internos de compose); el back no expone su puerto a internet.
12. **Variables no secretas: `harness env`** (`deploy/vars.yaml` en el repo de infra; `status`, `apply`, `docs`). Tras aplicar infra, corre `harness env status` y `harness env apply --env staging`; no escribas scripts sueltos ni uses `gh variable set` (GUIA §15).
13. El agente no hace `docker|podman push`, `crane copy`, `cosign sign` ni `aws` mutante: todo eso es de la CI (hook `bash-guard`).

## Patrón
`deploy/targets/aws-ec2-ssm/compose.yaml` de la API (la plantilla `nest`). `host.sh` exporta `IMAGE` (registry@digest del lock), `SECRETS_FILE` y `NETWORK` (red compartida del proyecto):

```yaml
services:
  api:
    image: ${IMAGE:?}                       # el mismo digest que pasó release:verify
    env_file: ${SECRETS_FILE:?}             # escrito por host.sh desde SSM; nunca en el repo
    ports: ["127.0.0.1:${HOST_PORT:-3000}:3000"]   # solo loopback; Caddy publica 443
    read_only: true
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://127.0.0.1:3000/health"]
    restart: unless-stopped
networks:
  default:
    name: ${NETWORK:?}
    external: true
```

El repo de esquema tiene un servicio `migrate` one-shot (`compose run --rm migrate`). El Dockerfile y el detalle del target están en `references/`.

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
| Migrar desde el runner contra la BD | One-shot de Liquibase en el host vía SSM (`KIND=migration`) |
| `ports: ["3000:3000"]` en el host | `127.0.0.1:3000:3000` + Caddy |
| Pedir al agente "aplica el tofu" | Plan en PR; `apply` lo hace una persona |

## Referencias
- `references/dockerfile-node.md`: Dockerfile multi-stage para NestJS/Expo web con pnpm.
- `references/deploy-target-aws-ec2-ssm.md`: estructura de `deploy/`, locks, flujo del target, sitio estático, Caddyfile y runbook de rollback.
- Skills relacionadas: `ci-pipelines`, `supply-chain`, `liquibase-migrations`, `handoff-docs`.
