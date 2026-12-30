#!/bin/sh
# 从对端拉 big.bin（T4-05）。用法: net_pull.sh <peer-ip> [port]
set -eu
PEER=${1:?usage: net_pull.sh <peer-ip> [port]}
PORT=${2:-8000}
exec curl --fail --connect-timeout 10 --max-time 600 -o /dev/null "http://$PEER:$PORT/big.bin"
