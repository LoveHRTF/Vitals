#!/bin/sh
# 打满 N 核（默认=核数），持续 SECS 秒（默认 60）
N=${1:-$(sysctl -n hw.ncpu)}
SECS=${2:-60}
PIDS=""
for i in $(seq "$N"); do yes >/dev/null & PIDS="$PIDS $!"; done
sleep "$SECS"
for p in $PIDS; do kill $p 2>/dev/null; done
echo "cpu_spin done: $N cores x ${SECS}s"
