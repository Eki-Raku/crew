#!/bin/sh
set -eu
umask 077

release=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
app="$release/Crew.app"
data="$release/验收数据"

if [ ! -x "$app/Contents/MacOS/Crew" ]; then
    echo "请将启动文件与 Crew.app 放在同一文件夹，再次打开启动文件。" >&2
    exit 1
fi
if [ -L "$data" ]; then
    echo "验收数据路径是链接，请先选择一个未重定向的可写文件夹。" >&2
    exit 1
fi
mkdir -p "$data"

/usr/bin/open -n -a "$app" --env "CREW_DESKTOP_DATA_DIR=$data"
