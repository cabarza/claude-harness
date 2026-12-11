#!/usr/bin/env bash
# Imagen de migraciones desplegada en <ambiente>: la registra en SSM el cd-staging del repo de esquema
# (/<proyecto>/<ambiente>/deploy/<repo>). La E2E de release de la API corre contra ese esquema (§29 P10).
set -euo pipefail
env_name=${1:-staging}
set -a
# shellcheck disable=SC1090
. <(deploy/scripts/load-env.sh "$env_name")
set +a
# Sin repo de migraciones (SCHEMA_REPO vacío), compose.e2e.yaml usa su imagen por defecto.
[ -n "${SCHEMA_REPO:-}" ] || exit 0
digest=$(aws ssm get-parameter --name "/$PROJECT_SLUG/$env_name/deploy/$SCHEMA_REPO" --query Parameter.Value --output text)
echo "$REGISTRY/$SCHEMA_REPO@$digest"
