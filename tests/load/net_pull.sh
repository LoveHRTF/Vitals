#!/bin/sh
# 从对端拉 500MB（T4-05）。用法: net_pull.sh <peer-ip> [port]
PEER=${1:?usage: net_pull.sh <peer-ip> [port]}
PORT=${2:-8000}
curl -o /dev/null http://$PEER:$PORT/big.bin
