# Targets `aws-ec2-ssm` y `aws-s3-cloudfront` (§18, §29, §31)

## Estructura (la genera `harness scaffold`)
```
deploy/deploy.env                 # TARGET, KIND, IMAGE_NAME, PLATFORMS, PROJECT_SLUG, REGISTRY, AWS_REGION
deploy/envs/<ambiente>.env        # AWS_ROLE, SMOKE_URL (+ BUCKET, DISTRIBUTION_ID en web)
deploy/envs/<ambiente>.lock       # lo desplegado; solo lo escriben los workflows
deploy/scripts/                   # load-env.sh, smoke.sh, open-pr.sh (+ schema-image.sh en la API)
deploy/targets/aws-ec2-ssm/       # run.sh (runner), host.sh (instancia), compose.yaml
deploy/targets/aws-s3-cloudfront/ # run.sh (sitio estático)
deploy/config/<ambiente>.js       # web: configuración pública en runtime
deploy/Taskfile.yml               # task deploy:run ENV=… LOCK=… · task deploy:smoke
infra/tofu/                       # repo de infraestructura (tipo tofu): ECR, roles OIDC, instance profile
```

## Formato de los locks
Un `KEY=valor` por línea. Contenedores:
```
RELEASE_TAG=v1.4.0
IMAGE_DIGEST=sha256:<digest>
```
Sitio estático:
```
RELEASE_TAG=v1.4.0
ARTIFACT_SHA256=<sha256 de site.tar.gz>
```

## Flujo de `cd-staging.yml` (contenedores)
1. Verifica que el tag está en `main` y carga `deploy/deploy.env` + `deploy/envs/staging.env`. Sin `AWS_ROLE`, termina con un aviso.
2. Asume el rol de staging por OIDC, construye y publica `sha-<commit>` (buildx, `PLATFORMS`), escanea con Trivy y genera el SBOM CycloneDX (artefacto del run).
3. `task release:verify IMAGE=<registry>/<repo>@<digest>`: DB-proof en el repo de esquema; E2E en la API contra la imagen de migraciones desplegada en staging (`deploy/scripts/schema-image.sh`).
4. Pone el tag de release al digest (`docker buildx imagetools create`). ECR tiene tags inmutables: el tag es la evidencia que exige `cd-prod.yml`.
5. `task deploy:run ENV=staging`, registra el digest en SSM (`/<proyecto>/staging/deploy/<repo>`) y corre el smoke.
6. Abre con el token de la GitHub App el PR `deploy/prod-<tag>`, que escribe `staging.lock` y `prod.lock`.

## En el host (`host.sh`, vía SSM)
1. Escribe los secretos de `/<proyecto>/<ambiente>/<repo>/` en `/run/<proyecto>-<repo>.env` (modo 600).
2. Login a ECR con el instance profile y crea la red `<proyecto>` si no existe.
3. `KIND=service`: `compose pull` + `up -d --wait`. Si falla, vuelve a `current.lock`. `KIND=migration`: `compose run --rm migrate`.
4. Si todo sale bien, el lock pasa a ser `current.lock`.

## Sitio estático (`aws-s3-cloudfront`)
- `task release:build` genera `deploy/out/site.tar.gz` sin `config.js`. `cd-staging.yml` lo verifica (`task release:verify`) y lo sube como asset del release de GitHub.
- `run.sh` descarga el asset si no está, verifica el SHA-256 del lock, agrega `deploy/config/<ambiente>.js` como `/config.js`, hace `s3 sync --delete` (assets con caché inmutable; HTML y `config.js` sin caché) e invalida CloudFront.
- `index.html` carga `/config.js` antes del bundle; la app lee `window.__APP_CONFIG__`.

## Caddyfile (en el host; lo instala la entrega de infraestructura)
```
{$APP_DOMAIN} {
  encode zstd gzip
  reverse_proxy 127.0.0.1:3000
  header -Server
}
```
Caddy obtiene TLS automáticamente. El security group solo abre 80 y 443; no hay puerto 22.

## Antes del primer deploy (una persona)
1. `task infra:plan` y `task infra:bootstrap` en el repo de infraestructura.
2. Personalizar el `sub` OIDC de cada repo (acuerdo §31 D5).
3. Copiar `registry` y `deploy_roles` a `deploy/deploy.env` y `deploy/envs/<ambiente>.env` de cada repo, por PR.
4. Cargar los secretos de la aplicación en SSM (`SecureString`).
5. Crear `.github/prod-approvers` (un usuario de GitHub por línea).
6. Etiquetar las instancias con `Project=<proyecto>` y `Env=<ambiente>`, con el instance profile del ambiente.

## Runbook de rollback (copiar a `handoff-docs`)
| Caso | Acción | Quién |
|---|---|---|
| Healthcheck falla en el deploy | Automático al digest anterior + PR de revert del lock | CI; la persona mergea el PR |
| Bug funcional en prod | PR de revert de `deploy/envs/prod.lock` al release previo | persona |
| Esquema incompatible | No se revierte la BD: el back anterior tolera el esquema (expand/contract). `rollback-to-tag before-<release>` solo en job manual y para changesets no destructivos | persona |

## Portabilidad
- Otro proveedor: `infra/tofu/providers/<nube>/` + `deploy/targets/<target>/` + copia de los digests al nuevo registry (la CI o una persona).
- Cambia `TARGET` en `deploy/deploy.env`; `task deploy:run` no cambia.
