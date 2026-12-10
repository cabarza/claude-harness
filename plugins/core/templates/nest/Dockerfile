# Multi-stage, sin root. Fija la imagen base por digest (Renovate lo mantiene): node:@@NODE_VERSION@@-alpine@sha256:<digest>
FROM docker.io/library/node:@@NODE_VERSION@@-alpine AS deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
# Prisma solo si ya existe el esquema introspectado (llega con el primer change que usa BD).
RUN if [ -f prisma/schema.prisma ]; then pnpm exec prisma generate; fi && pnpm build && pnpm prune --prod

FROM docker.io/library/node:@@NODE_VERSION@@-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/package.json ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["node", "dist/main.js"]
