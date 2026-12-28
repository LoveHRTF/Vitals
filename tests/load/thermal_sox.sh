#!/bin/sh
# 持续满载 MIN 分钟逼热节流（T4-07，笔记本）
MIN=${1:-15}
caffeinate -i sh -c "for i in \$(seq \$(sysctl -n hw.ncpu)); do yes >/dev/null & done; sleep $((MIN*60))"
