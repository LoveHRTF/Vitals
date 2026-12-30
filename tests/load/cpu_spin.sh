#!/bin/sh
# 打满 N 核（默认=核数），持续 SECS 秒（默认 60）
set -eu
N=${1:-$(sysctl -n hw.ncpu)}
SECS=${2:-60}
[ "$N" -gt 0 ] && [ "$SECS" -ge 0 ] || exit 2
pids=""
cleanup() {
    for pid in $pids; do kill "$pid" 2>/dev/null || :; done
    wait || :
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP
for i in $(seq "$N"); do
    yes >/dev/null &
    pids="$pids $!"
done
sleep "$SECS" &
timer=$!
pids="$pids $timer"
wait "$timer"
echo "cpu_spin done: $N cores x ${SECS}s"
