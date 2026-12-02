#!/bin/sh
# From a clean, committed product baseline. Only tracked desktop/runtime sources enter the build.
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
repo=$(git -C "$here" rev-parse --show-toplevel)
out=${1:?usage: linux.sh NEW_EVIDENCE_DIRECTORY}
mkdir "$out"
out=$(cd "$out" && pwd)
ctx=$(mktemp -d)
trap 'rm -rf "$ctx"' EXIT
git -C "$repo" archive HEAD desktop runtime | tar -x -C "$ctx"
mkdir -p "$ctx/verification/platforms"
cp "$here/package.sh" "$here/fixture.go" "$ctx/verification/platforms/"
# Resolve the exact Go modules on the host. Only the vendored build sources go into Docker.
(cd "$ctx/desktop" && go mod vendor)
git -C "$repo" rev-parse HEAD:runtime HEAD:desktop HEAD > "$out/revision.txt"
docker version --format '{{.Server.Os}} {{.Server.Arch}} {{.Server.Version}}' > "$out/engine.txt"
tag=crew-platform-check:$(git -C "$repo" rev-parse --short HEAD)
docker build -f "$here/Dockerfile" -t "$tag" "$ctx"
docker image inspect --format '{{.Id}} {{.Os}}/{{.Architecture}}' "$tag" >> "$out/engine.txt"
mkdir "$ctx/checks"
cp "$here/session.sh" "$here/processes.py" "$here/window.py" "$ctx/checks/"
cid=$(docker create --network none --shm-size=512m --init "$tag" sh /checks/session.sh)
trap 'docker rm -f "$cid" >/dev/null; rm -rf "$ctx"' EXIT
docker cp "$ctx/checks" "$cid:/checks"
status=0
docker start -a "$cid" || status=$?
if [ "$status" -eq 0 ]; then status=$(docker wait "$cid"); fi
docker cp "$cid:/evidence/." "$out"
docker cp "$cid:/out/crew-platform-check.deb" "$out"
exit "$status"
