#!/bin/sh
set -eu
mkdir -p /evidence
cp /out/build.txt /evidence
{
    cat /etc/os-release
    uname -a
    dpkg-query -W crew-platform-check libgtk-3-0t64 libwebkit2gtk-4.1-0 libsoup-3.0-0 xvfb openbox
    dpkg -L crew-platform-check
    sha256sum /usr/bin/crew-runtime /usr/bin/crew-workbench /out/crew-platform-check.deb
} > /evidence/system.txt
chown verifier:verifier /evidence /evidence/system.txt
install -d -m 700 -o verifier -g verifier /tmp/crew-xdg
runuser -u verifier -- env HOME=/home/verifier LANG=C.UTF-8 CHECK_MODE="${1:-m0}" XDG_RUNTIME_DIR=/tmp/crew-xdg \
  dbus-run-session -- xvfb-run -a -s '-screen 0 1440x1000x24' sh -ec '
    id >> /evidence/system.txt
    openbox >/evidence/openbox.log 2>&1 &
    if [ "$CHECK_MODE" = project-timeline ]; then exec /usr/bin/python3 /checks/project-timeline-window.py; fi
    if [ "$CHECK_MODE" = project-recovery ]; then exec /usr/bin/python3 /checks/project-recovery-window.py; fi
    if [ "$CHECK_MODE" = project-handoff ]; then exec /usr/bin/python3 /checks/project-handoff-window.py; fi
    if [ "$CHECK_MODE" = project-stop ]; then exec /usr/bin/python3 /checks/project-stop-window.py; fi
    if [ "$CHECK_MODE" = channel-disable ]; then exec /usr/bin/python3 /checks/channel-disable-window.py; fi
    /usr/bin/python3 /checks/processes.py /usr/bin/crew-runtime /out/fixture /evidence/processes
    /usr/bin/python3 /checks/window.py
'
