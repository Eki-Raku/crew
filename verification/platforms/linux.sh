#!/bin/sh
# From a clean, committed product baseline. Only tracked desktop/runtime sources enter the build.
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
repo=$(git -C "$here" rev-parse --show-toplevel)
ref=HEAD
mode=m0
scenario=m0
case "${1:-}" in
  --project-stop|--project-handoff|--channel-disable|--project-recovery|--project-timeline)
    scenario=${1#--}
    mode=project-stop
    ref=${2:?specify a candidate and a new evidence directory}
    shift 2
    ;;
esac
rev=$(git -C "$repo" rev-parse --verify --end-of-options "$ref^{commit}")
out=${1:?usage: linux.sh NEW_EVIDENCE_DIRECTORY}
mkdir "$out"
out=$(cd "$out" && pwd)
ctx=$(mktemp -d)
trap 'rm -rf "$ctx"' EXIT
git -C "$repo" archive "$rev" desktop runtime | tar -x -C "$ctx"
mkdir -p "$ctx/verification/platforms"
cp "$here/package.sh" "$here/fixture.go" "$ctx/verification/platforms/"
# Resolve the exact Go modules on the host. Only the vendored build sources go into Docker.
(cd "$ctx/desktop" && go mod vendor)
if [ "$mode" = project-stop ]; then
    (cd "$ctx/runtime" && go mod vendor)
fi
git -C "$repo" rev-parse "$rev:runtime" "$rev:desktop" "$rev" > "$out/revision.txt"
docker version --format '{{.Server.Os}} {{.Server.Arch}} {{.Server.Version}}' > "$out/engine.txt"
tag=crew-platform-check:$(git -C "$repo" rev-parse --short "$rev")
if [ "$mode" = project-stop ]; then tag=$tag-project-stop; fi
target=standard
if [ "$scenario" = project-handoff ] && [ "${HANDOFF_WORKSPACE:-daily}" = git ]; then
    target=handoff-git
    tag=$tag-git
fi
if [ "$scenario" = channel-disable ]; then
    target=channel-disable
    tag=$tag-channels
fi
docker build --target "$target" --build-arg "CHECK_MODE=$mode" -f "$here/Dockerfile" -t "$tag" "$ctx"
docker image inspect --format '{{.Id}} {{.Os}}/{{.Architecture}}' "$tag" >> "$out/engine.txt"
mkdir "$ctx/checks"
cp "$here/session.sh" "$here/processes.py" "$here/window.py" "$ctx/checks/"
if [ "$mode" = project-stop ]; then
    cp "$here/project-stop-window.py" "$here/project-stop-codex.py" "$ctx/checks/"
fi
if [ "$scenario" = project-recovery ]; then
    cp "$here/project-recovery-window.py" "$ctx/checks/"
    arch=$(docker image inspect --format '{{.Architecture}}' "$tag")
    (cd "$ctx/runtime" && CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -mod=vendor -trimpath -o "$ctx/checks/offline-project-step" "$here/offline-project-step.go")
fi
if [ "$scenario" = project-timeline ]; then
    cp "$here/project-timeline-window.py" "$ctx/checks/"
fi
if [ "$scenario" = project-handoff ]; then
    cp "$here/project-handoff-window.py" "$ctx/checks/"
fi
if [ "$scenario" = channel-disable ]; then
    cp "$here/channel_providers.py" "$here/channel-disable-window.py" "$ctx/checks/"
fi
cid=$(docker create --env "CREW_VERIFIED_REV=$rev" --env "HANDOFF_AT=${HANDOFF_AT:-running}" \
    --env "HANDOFF_HISTORY=${HANDOFF_HISTORY:-absent}" --env "HANDOFF_WORKSPACE=${HANDOFF_WORKSPACE:-daily}" \
    --network none --shm-size=512m --init "$tag" sh /checks/session.sh "$scenario")
trap 'docker rm -f "$cid" >/dev/null; rm -rf "$ctx"' EXIT
docker cp "$ctx/checks" "$cid:/checks"
status=0
docker start -a "$cid" || status=$?
if [ "$status" -eq 0 ]; then status=$(docker wait "$cid"); fi
docker cp "$cid:/evidence/." "$out"
docker cp "$cid:/out/crew-platform-check.deb" "$out"
exit "$status"
