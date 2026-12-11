#!/usr/bin/env bash
# Target aws-ec2-ssm, lado host: lo envía run.sh por SSM y corre como root en la instancia.
# Requisitos del host (los deja la infraestructura): Docker con compose v2, CLI de AWS y un instance profile
# con lectura de ECR y de /<proyecto>/<ambiente>/<repo>/ en SSM Parameter Store.
set -euo pipefail
: "${DEPLOY_ENV:?}" "${PROJECT_SLUG:?}" "${IMAGE_NAME:?}" "${KIND:?}" "${REGISTRY:?}" "${AWS_REGION:?}"
set -a
# shellcheck disable=SC1091
. ./release.lock            # RELEASE_TAG e IMAGE_DIGEST (escritos por la CI)
set +a
: "${RELEASE_TAG:?}" "${IMAGE_DIGEST:?}"

base=/opt/$PROJECT_SLUG/$IMAGE_NAME
install -d -m 750 "$base"
cp compose.yaml "$base/compose.yaml"
cp release.lock "$base/next.lock"
cd "$base"

# Secretos: /<proyecto>/<ambiente>/<repo>/<NOMBRE> en SSM Parameter Store, leídos con el instance profile.
# Quedan en tmpfs (/run) con permisos 600 y nunca pasan por el runner ni por el repo. Sin comillas simples en los valores.
umask 077
secrets=/run/$PROJECT_SLUG-$IMAGE_NAME.env
aws ssm get-parameters-by-path --region "$AWS_REGION" --path "/$PROJECT_SLUG/$DEPLOY_ENV/$IMAGE_NAME/" \
  --with-decryption --query 'Parameters[].[Name,Value]' --output text \
  | awk -F'\t' '{ n = $1; sub(/.*\//, "", n); print n "='\''" $2 "'\''" }' > "$secrets"

aws ecr get-login-password --region "$AWS_REGION" | docker login --username AWS --password-stdin "$REGISTRY" > /dev/null
docker network inspect "$PROJECT_SLUG" > /dev/null 2>&1 || docker network create "$PROJECT_SLUG" > /dev/null

deploy() {
  set -a
  # shellcheck disable=SC1090
  . "$1"
  set +a
  export IMAGE="$REGISTRY/$IMAGE_NAME@$IMAGE_DIGEST" SECRETS_FILE="$secrets" NETWORK="$PROJECT_SLUG"
  docker compose pull --quiet
  if [ "$KIND" = migration ]; then
    docker compose run --rm migrate          # one-shot: Liquibase tag + update (§29 P3)
  else
    docker compose up -d --wait --wait-timeout 180
  fi
}

if deploy next.lock; then
  mv next.lock current.lock
  echo "host: $IMAGE_NAME $RELEASE_TAG desplegado en $DEPLOY_ENV"
  exit 0
fi
echo "host: falló el despliegue de $RELEASE_TAG" >&2
# Rollback automático de servicios al digest anterior; las migraciones no se revierten solas (expand/contract).
if [ "$KIND" != migration ] && [ -f current.lock ]; then
  echo "host: vuelvo al digest anterior" >&2
  deploy current.lock || echo "host: el rollback también falló" >&2
fi
exit 1
