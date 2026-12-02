#!/bin/sh
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
repo=$(git -C "$here" rev-parse --show-toplevel)
out=${1:?usage: windows-build.sh NEW_DIRECTORY}
mkdir "$out"
out=$(cd "$out" && pwd)
src=$(mktemp -d)
trap 'rm -rf "$src"' EXIT
git -C "$repo" archive HEAD desktop runtime | tar -x -C "$src"
wails=${WAILS:-$(go env GOPATH)/bin/wails}
(cd "$src/desktop" && "$wails" build -platform windows/amd64 -o Crew.exe)
cp "$src/desktop/build/bin/Crew.exe" "$out/"
export GOOS=windows GOARCH=amd64 CGO_ENABLED=0
(cd "$src/runtime" && go build -trimpath -o "$out/crew-runtime.exe" ./cmd/crew-runtime)
go build -trimpath -o "$out/fixture.exe" "$here/fixture.go"
cp "$here/processes.py" "$here/WINDOWS.md" "$out/"
git -C "$repo" rev-parse HEAD:runtime HEAD:desktop HEAD > "$out/revision.txt"
go version -m "$out/Crew.exe" > "$out/build.txt"
(cd "$out" && python3 -c 'from pathlib import Path; import hashlib; print("\n".join(hashlib.sha256(p.read_bytes()).hexdigest()+"  "+p.name for p in sorted(Path(".").glob("*.exe"))))' > SHA256SUMS)
(cd "$out" && python3 -m zipfile -c Crew-windows-x64-verification.zip *.exe *.txt *.py *.md SHA256SUMS)
