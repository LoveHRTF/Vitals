#!/bin/sh
# 2GB 写 + 读回（TEST-PLAN T4-04）
F=/tmp/vitals-test.bin
dd if=/dev/zero of=$F bs=1m count=2048 2>&1 | tail -1
dd if=$F of=/dev/null bs=1m 2>&1 | tail -1
rm -f $F
