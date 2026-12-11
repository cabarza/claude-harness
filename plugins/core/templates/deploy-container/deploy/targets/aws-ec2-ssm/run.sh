#!/usr/bin/env bash
# Target aws-ec2-ssm, lado runner (lo corre la CI con el rol OIDC del ambiente; el agente nunca, §11).
# Envía host.sh, compose.yaml y el lock a las instancias con etiquetas Project=<PROJECT_SLUG> y Env=<ambiente>
# mediante SSM (sin SSH) y espera el resultado. Uso: run.sh <ambiente> <lock>
set -euo pipefail
env_name=${1:?ambiente} lock=${2:?lock}
here=$(cd "$(dirname "$0")" && pwd)
: "${PROJECT_SLUG:?falta en deploy/deploy.env}" "${AWS_REGION:?falta en deploy/deploy.env}"
: "${REGISTRY:?falta en deploy/deploy.env}" "${IMAGE_NAME:?falta en deploy/deploy.env}" "${KIND:?falta en deploy/deploy.env}"
[ -f "$lock" ] || { echo "run: no existe el lock $lock" >&2; exit 1; }

b64() { base64 -w0 < "$1"; }
# Variables del host: solo nombres y valores no secretos. Los secretos los lee host.sh de SSM Parameter Store.
script=$(cat <<SCRIPT
set -eu
d=\$(mktemp -d)
cd "\$d"
echo '$(b64 "$here/host.sh")' | base64 -d > host.sh
echo '$(b64 "$here/compose.yaml")' | base64 -d > compose.yaml
echo '$(b64 "$lock")' | base64 -d > release.lock
DEPLOY_ENV='$env_name' PROJECT_SLUG='$PROJECT_SLUG' IMAGE_NAME='$IMAGE_NAME' KIND='$KIND' \
REGISTRY='$REGISTRY' AWS_REGION='$AWS_REGION' HOST_PORT='${HOST_PORT:-}' bash host.sh
SCRIPT
)
params=$(jq -n --arg c "$script" '{commands: [$c], executionTimeout: ["900"]}')
cmd_id=$(aws ssm send-command --region "$AWS_REGION" \
  --document-name AWS-RunShellScript \
  --targets "Key=tag:Project,Values=$PROJECT_SLUG" "Key=tag:Env,Values=$env_name" \
  --max-concurrency 1 --max-errors 0 --timeout-seconds 600 \
  --comment "deploy $IMAGE_NAME $env_name" \
  --parameters "$params" --query Command.CommandId --output text)
echo "run: comando SSM $cmd_id"

for _ in $(seq 1 120); do
  sleep 10
  status=$(aws ssm list-commands --region "$AWS_REGION" --command-id "$cmd_id" --query 'Commands[0].Status' --output text)
  case $status in Pending|InProgress|Delayed) continue ;; esac
  break
done
aws ssm list-command-invocations --region "$AWS_REGION" --command-id "$cmd_id" --details \
  --query 'CommandInvocations[].[InstanceId,Status,CommandPlugins[0].Output]' --output text || true
targets=$(aws ssm list-commands --region "$AWS_REGION" --command-id "$cmd_id" --query 'Commands[0].TargetCount' --output text)
if [ "$targets" = 0 ]; then
  echo "run: ninguna instancia con Project=$PROJECT_SLUG y Env=$env_name (¿está encendida y registrada en SSM?)" >&2
  exit 1
fi
[ "$status" = Success ] || { echo "run: el despliegue terminó en $status" >&2; exit 1; }
