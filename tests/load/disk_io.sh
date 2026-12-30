#!/bin/sh
# 默认 2 GiB 写 + 读回（T4-04），可传入 MiB 数量。
set -eu
count=${1:-2048}
[ "$count" -gt 0 ] || exit 2
file=$(mktemp "${TMPDIR:-/tmp}/vitals-io.XXXXXXXX")
trap 'rm -f "$file"' EXIT
trap 'exit 130' INT TERM HUP
dd if=/dev/zero of="$file" bs=1m count="$count"
dd if="$file" of=/dev/null bs=1m
