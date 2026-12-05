#!/bin/sh
set -eu

repo=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
mode=${1:-check}
wails=${WAILS:-wails}

case "$mode" in
  check)
    cd "$repo"
    python3 contracts/verify.py
    (cd runtime && go test -race ./... && go vet ./...)
    (cd desktop && go test -race ./... && go vet ./...)
    ;;
  package)
    if [ "$#" -ne 3 ]; then
      echo "usage: $0 package /absolute/frontend/source /absolute/output-directory" >&2
      exit 2
    fi
    frontend=$2
    output=$3
    case "$frontend:$output" in
      /*:/*) ;;
      *) echo "frontend and output must use absolute paths" >&2; exit 2 ;;
    esac
    if [ "$(uname -s)" != Darwin ]; then
      echo "this command packages a macOS build" >&2
      exit 2
    fi
    if [ ! -f "$frontend/package-lock.json" ] || [ ! -f "$frontend/src/main.tsx" ]; then
      echo "provide the integrated React frontend with its npm lockfile" >&2
      exit 2
    fi
    umask 077
    stage=$(mktemp -d "${TMPDIR:-/tmp}/crew-mvp-package.XXXXXXXX")
    trap 'rm -rf "$stage"' EXIT HUP INT TERM
    test -d "$output" || mkdir -p "$output"
    if [ -e "$output/Crew.app" ]; then
      echo "output already contains Crew.app; choose a new directory" >&2
      exit 2
    fi
    mkdir "$stage/runtime" "$stage/desktop"
    rsync -a --exclude '.local' "$repo/runtime/" "$stage/runtime/"
    rsync -a --exclude frontend --exclude build --exclude '.local' "$repo/desktop/" "$stage/desktop/"
    mkdir "$stage/desktop/frontend"
    rsync -a --exclude node_modules --exclude dist --exclude dist-ui --exclude wailsjs "$frontend/" "$stage/desktop/frontend/"
    (
      cd "$stage/desktop/frontend"
      npm ci --no-audit --no-fund
      npm run build
      test -f dist/index.html
      if ! grep -q 'type="module"' dist/index.html; then
        echo "normal npm build did not produce the React/Vite entry" >&2
        exit 1
      fi
    )
    (
      cd "$stage/desktop"
      "$wails" build -s -m -nosyncgomod -trimpath -nocolour
    )
    app="$stage/desktop/build/bin/Crew.app"
    codesign --verify --deep --strict "$app"
    ditto "$app" "$output/Crew.app"
    install -m 0755 "$repo/verification/mvp/启动 Crew 验收.command" "$output/启动 Crew 验收.command"
    codesign --verify --deep --strict "$output/Crew.app"
    {
      git -C "$repo" rev-parse HEAD
      go version
      go version -m "$output/Crew.app/Contents/MacOS/Crew"
      shasum -a 256 "$output/Crew.app/Contents/MacOS/Crew"
    } > "$output/build-evidence.txt"
    printf '%s\n' "$output/启动 Crew 验收.command" "$output/Crew.app" "$output/build-evidence.txt"
    ;;
  *)
    echo "usage: $0 check | package /absolute/frontend/source /absolute/output-directory" >&2
    exit 2
    ;;
esac
