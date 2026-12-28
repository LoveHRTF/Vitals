#!/bin/sh
# 原型编译脚本：clang 直接编，迭代用
set -e
cd "$(dirname "$0")"
SDK=$(xcrun --show-sdk-path)
for f in smc_test iosreport_test memp_test; do
  clang -O1 -isysroot "$SDK" -framework IOKit -framework CoreFoundation \
    "$f.c" -o "$f" -lm 2>&1
  echo "built $f"
done