#!/usr/bin/env bash
# Prueba de humo tras desplegar: GET a SMOKE_URL con reintentos. Sin SMOKE_URL no hace nada.
set -euo pipefail
if [ -z "${SMOKE_URL:-}" ]; then
  echo "smoke: SMOKE_URL vacío en deploy/envs/${DEPLOY_ENV:-?}.env, se omite"
  exit 0
fi
curl -fsS --retry 10 --retry-delay 6 --retry-all-errors --max-time 10 -o /dev/null \
  -w 'smoke: %{http_code} %{url_effective}\n' "$SMOKE_URL"
