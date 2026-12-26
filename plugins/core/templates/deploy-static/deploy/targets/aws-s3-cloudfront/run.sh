#!/usr/bin/env bash
# Target aws-s3-cloudfront (lo corre la CI con el rol OIDC del ambiente; el agente nunca, §11).
# Publica el mismo bundle en todos los ambientes: solo cambia config.js (deploy/config/<ambiente>.js).
# Uso: run.sh <ambiente> <lock>. El lock trae RELEASE_TAG y ARTIFACT_SHA256. Usa deploy/out/site.tar.gz si
# existe (recién construido en la misma corrida); si no, lo descarga del release de GitHub (necesita GH_TOKEN).
set -euo pipefail
env_name=${1:?ambiente} lock=${2:?lock}
: "${BUCKET:?falta en deploy/envs/$env_name.env}" "${DISTRIBUTION_ID:?falta en deploy/envs/$env_name.env}"
: "${AWS_REGION:?falta en deploy/deploy.env}"
set -a
# shellcheck disable=SC1090
. "$lock"
set +a
: "${RELEASE_TAG:?}" "${ARTIFACT_SHA256:?}"
config=deploy/config/$env_name.js
[ -f "$config" ] || { echo "run: falta $config" >&2; exit 1; }

art=deploy/out/site.tar.gz
if [ ! -f "$art" ]; then
  mkdir -p deploy/out
  gh release download "$RELEASE_TAG" --pattern site.tar.gz --output "$art"
fi
echo "$ARTIFACT_SHA256  $art" | sha256sum --check --strict -

site=$(mktemp -d)
# -m: con la fecha del build, `aws s3 sync` omitiría un index.html del mismo tamaño que el publicado (p. ej. al reponer).
tar -xzmf "$art" -C "$site"
cp "$config" "$site/config.js"
# Qué versión está publicada: cd-prod.yml la repone si el siguiente despliegue falla. No es un dato sensible.
printf 'RELEASE_TAG=%s\nARTIFACT_SHA256=%s\n' "$RELEASE_TAG" "$ARTIFACT_SHA256" > "$site/release.lock"
# Assets con hash: caché larga. HTML, config.js y release.lock: sin caché, para que un deploy se vea al instante.
aws s3 sync "$site" "s3://$BUCKET" --delete --only-show-errors \
  --exclude '*.html' --exclude config.js --exclude release.lock --cache-control 'public,max-age=31536000,immutable'
aws s3 sync "$site" "s3://$BUCKET" --delete --only-show-errors \
  --exclude '*' --include '*.html' --include config.js --include release.lock --cache-control 'no-cache'
aws cloudfront create-invalidation --distribution-id "$DISTRIBUTION_ID" --paths '/*' --query Invalidation.Id --output text
echo "run: $RELEASE_TAG publicado en $env_name"
