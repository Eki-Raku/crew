#!/bin/sh
set -eu
pkg=/tmp/crew-check-pkg
mkdir -p "$pkg/usr/bin" "$pkg/usr/share/applications" "$pkg/DEBIAN" /out
cd /src/runtime
if [ "${1:-m0}" = m0 ]; then go test ./...; fi
go build -trimpath -o "$pkg/usr/bin/crew-runtime" ./cmd/crew-runtime
cd /src/desktop
(cd frontend && npm run build && if [ "${1:-m0}" = m0 ]; then npm test; fi)
if [ "${1:-m0}" = m0 ]; then go test -tags webkit2_41 ./...; fi
go build -trimpath -tags desktop,production,webkit2_41 -o "$pkg/usr/bin/crew-workbench" .
go build -trimpath -o /out/fixture /src/fixture.go
cat > "$pkg/usr/share/applications/crew-platform-check.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=Crew 工作台
Exec=/usr/bin/crew-workbench
Terminal=false
Categories=Development;
DESKTOP
cat > "$pkg/DEBIAN/control" <<CONTROL
Package: crew-platform-check
Version: 0.0.1
Architecture: $(dpkg --print-architecture)
Maintainer: Crew verification <verification@localhost>
Depends: libgtk-3-0t64, libwebkit2gtk-4.1-0, libsoup-3.0-0, libc6
Description: Non-release Crew desktop and runtime for platform verification
CONTROL
dpkg-deb --root-owner-group --build "$pkg" /out/crew-platform-check.deb
{ go version; node --version; pkg-config --modversion gtk+-3.0 webkit2gtk-4.1 libsoup-3.0; go version -m "$pkg/usr/bin/crew-workbench"; } > /out/build.txt
