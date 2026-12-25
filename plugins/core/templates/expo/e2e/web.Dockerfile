# Export web de Expo servido por nginx, solo para E2E (contexto: la raíz del repo).
FROM docker.io/library/node:24.24.0-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yam[l] .npmr[c] ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm exec expo export --platform web

FROM docker.io/library/nginx:1.29-alpine@sha256:5616878291a2eed594aee8db4dade5878cf7edcb475e59193904b198d9b830de
COPY e2e/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
# Como en producción: la URL de la API llega por config.js, no dentro del bundle.
ARG EXPO_PUBLIC_API_URL
RUN echo "window.__APP_CONFIG__ = { apiUrl: '$EXPO_PUBLIC_API_URL' };" > /usr/share/nginx/html/config.js
