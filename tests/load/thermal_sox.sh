#!/bin/sh
# 持续满载 MIN 分钟逼热节流（笔记本）。跟随本进程退出，复用 CPU 脚本的清理逻辑。
set -eu
MIN=${1:-15}
[ "$MIN" -ge 0 ] || exit 2
caffeinate -i -w "$$" &
exec "$(dirname "$0")/cpu_spin.sh" "$(sysctl -n hw.ncpu)" "$((MIN * 60))"
