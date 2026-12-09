# Dockerfile multi-stage para Node con pnpm (NestJS; Expo web con servidor estático)

Los digests son marcadores: se resuelven con `crane digest <imagen>:<tag>` (lectura, permitido) y Renovate los mantiene (`docker:pinDigests`). No inventes versiones: usa la de `.nvmrc`/`engines` del repo.

```dockerfile
# syntax=docker/dockerfile:1
ARG NODE_IMAGE=node:<versión>-bookworm-slim@sha256:<digest>

# ---- deps: solo manifiestos, para cachear la instalación ----
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
RUN corepack enable                       # usa el pnpm fijado en packageManager
COPY package.json pnpm-lock.yaml ./
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile

# ---- build ----
FROM deps AS build
COPY . .
RUN pnpm build && pnpm prune --prod       # deja solo dependencias de runtime

# ---- runtime: mínima, no root ----
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=1000:1000 /app/node_modules ./node_modules
COPY --from=build --chown=1000:1000 /app/dist ./dist
COPY --from=build --chown=1000:1000 /app/package.json ./
USER 1000:1000                            # numérico: funciona en Podman rootless y k8s
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --retries=6 CMD ["node", "dist/healthcheck.js"]
CMD ["node", "dist/main.js"]
```

`.dockerignore` mínimo:
```
.git
node_modules
dist
coverage
.env
.env.*
!.env.example
**/*.pem
```

Notas:
- Multi-arch en CI con `docker buildx build --platform linux/amd64,linux/arm64`; el SBOM y la provenance los agrega la CI (`supply-chain`).
- Expo web: la etapa `runtime` puede ser una imagen de servidor estático fijada por digest, o publicarse detrás de Caddy como archivos estáticos.
- Prisma (§29): el cliente se genera en `build` (`pnpm prisma generate`); Prisma nunca migra, solo `db pull` contra una BD efímera migrada por Liquibase.
- Imagen del repo de esquema: `FROM liquibase/liquibase:<versión 5.x>@sha256:<digest>` + `COPY db/changelog /liquibase/changelog`; sin credenciales en la imagen.
