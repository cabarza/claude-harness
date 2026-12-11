#!/usr/bin/env bash
# Abre un PR hacia main con archivos generados por la CI (promoción o reversión de un lock).
# Uso: open-pr.sh <rama> <título> <archivo-cuerpo> <destino>=<origen> [...]
# Requiere GH_TOKEN (token de la GitHub App de release: así el PR dispara la CI) y un checkout con ese token.
# El PR lo mergea una persona; nunca se hace push a main.
set -euo pipefail
branch=${1:?rama} title=${2:?título} body=${3:?cuerpo}
shift 3
git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
git fetch -q origin main
git switch -q -c "$branch" origin/main
for spec in "$@"; do
  dst=${spec%%=*} src=${spec#*=}
  mkdir -p "$(dirname "$dst")"
  cp "$src" "$dst"
  git add "$dst"
done
if git diff --cached --quiet; then
  echo "open-pr: sin cambios respecto de main, no se abre PR"
  exit 0
fi
git commit -q -m "$title"
git push -q origin "$branch"
gh pr create --base main --head "$branch" --title "$title" --body-file "$body"
