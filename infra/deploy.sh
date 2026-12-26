#!/usr/bin/env bash
# Runs on the server, from the checked-out release. Usage: infra/deploy.sh <git sha>
set -euo pipefail
cd "$(dirname "$0")/.."
export IMAGE_TAG="${1:?usage: infra/deploy.sh <git sha>}"
previous="$(cat .release 2>/dev/null || true)"

exec 9>.deploy.lock
flock -n 9 || { echo "another deploy is running"; exit 1; }

docker compose build --quiet gateway
if docker compose ps -q --status running postgres | grep -q .; then
  mkdir -p backups
  docker compose exec -T postgres pg_dump -U tomato -Fc tomato > "backups/$(date +%Y%m%d-%H%M%S).dump"
  ls -t backups/*.dump | tail -n +8 | xargs -r rm --
fi

if docker compose up -d --no-build --remove-orphans --wait --wait-timeout 180; then
  echo "$IMAGE_TAG" > .release
  echo "released $IMAGE_TAG"
else
  docker compose logs --tail 60 migrate gateway control
  # Migrations only ever add, so the previous code still runs on the new schema.
  [ -n "$previous" ] && IMAGE_TAG="$previous" docker compose up -d --no-build --no-deps gateway control worker agent && echo "rolled back to $previous"
  exit 1
fi
