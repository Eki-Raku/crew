#!/bin/sh
# Test a committed runtime with the verifier from this worktree.
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
repo=$(git -C "$here" rev-parse --show-toplevel)
ref=${1:?usage: runtime-stop.sh RUNTIME_GIT_REF NEW_OUTPUT_DIRECTORY}
out=${2:?usage: runtime-stop.sh RUNTIME_GIT_REF NEW_OUTPUT_DIRECTORY}
rev=$(git -C "$repo" rev-parse --verify --end-of-options "$ref^{commit}")
mkdir "$out"
out=$(cd "$out" && pwd)
ctx=$(mktemp -d)
trap 'rm -rf "$ctx"' EXIT
git -C "$repo" archive "$rev" runtime | tar -x -C "$ctx"
cp "$here/fixture.go" "$here/processes.py" "$here/WINDOWS.md" "$ctx/"
git -C "$repo" rev-parse "$rev" "$rev:runtime" > "$out/revision.txt"
docker build --iidfile "$out/image.txt" -f "$here/stop.Dockerfile" "$ctx"
cid=$(docker create --network none --init "$(cat "$out/image.txt")" sh -ec '
    { cat /etc/debian_version; uname -mrs; id; go version; sha256sum /opt/check/* /tmp/processes.py; } > /evidence/system.txt
    (cd /opt/windows && sha256sum *.exe) > /evidence/windows-SHA256SUMS
    python3 /tmp/processes.py /opt/check/crew-runtime /opt/check/fixture /evidence/processes --require-cancel
')
trap 'docker rm -f "$cid" >/dev/null; rm -rf "$ctx"' EXIT
docker cp "$ctx/processes.py" "$cid:/tmp/processes.py"
status=0
docker start -a "$cid" || status=$?
if [ "$status" -eq 0 ]; then status=$(docker wait "$cid"); fi
docker cp "$cid:/evidence/." "$out/"
docker cp "$cid:/opt/windows" "$out/windows"
cp "$ctx/processes.py" "$ctx/WINDOWS.md" "$out/revision.txt" "$out/windows/"
cp "$out/windows-SHA256SUMS" "$out/windows/SHA256SUMS"
(cd "$out/windows" && python3 -m zipfile -c ../Crew-runtime-windows-x64.zip *.exe *.py *.md revision.txt SHA256SUMS)
exit "$status"
