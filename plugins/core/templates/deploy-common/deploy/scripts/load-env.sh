#!/usr/bin/env bash
# Imprime la configuración de despliegue (no secreta) como KEY=valor, para $GITHUB_ENV o `set -a; . <(...)`.
# Lee deploy/deploy.env (común) y deploy/envs/<ambiente>.env. Ignora comentarios y líneas vacías.
set -euo pipefail
env_name=${1:?Uso: load-env.sh <dev|staging|prod>}
for f in deploy/deploy.env "deploy/envs/$env_name.env"; do
  [ -f "$f" ] || { echo "load-env: falta $f" >&2; exit 1; }
  sed -e 's/[[:space:]]#.*$//' -e '/^[[:space:]]*#/d' -e 's/[[:space:]]*$//' -e '/^$/d' "$f" | while IFS= read -r line; do
    [[ $line =~ ^[A-Z_][A-Z0-9_]*=[^[:space:]]*$ ]] || { echo "load-env: línea inválida en $f: $line" >&2; exit 1; }
    printf '%s\n' "$line"
  done
done
printf 'DEPLOY_ENV=%s\n' "$env_name"
