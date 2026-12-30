#!/usr/bin/env python3
"""逐级吃内存到 warn/critical（T4-03）。用法: mem_fill.py --gb 40 --hold 120"""
import argparse
import mmap
import time

ap = argparse.ArgumentParser()
ap.add_argument("--gb", type=float, default=40.0)
ap.add_argument("--hold", type=int, default=120)
ap.add_argument("--step-gb", type=float, default=4.0)
a = ap.parse_args()
target = int(a.gb * 1e9)
step = int(a.step_gb * 1e9)
if min(target, step) <= 0 or a.hold < 0:
    ap.error("gb and step-gb must be positive, hold must be nonnegative")

bufs = []
filled = 0
# 复用小块，避免每一步临时再分配数 GB。
block = b"\xAB" * (1024 * 1024)
try:
    while filled < target:
        chunk = min(step, target - filled)
        buf = mmap.mmap(-1, chunk)
        bufs.append(buf)
        for offset in range(0, chunk, len(block)):
            buf.write(block[:chunk - offset])
        filled += chunk
        print(f"filled {filled / 1e9:g} GB", flush=True)
        if filled < target:
            time.sleep(2)
    print(f"holding {filled / 1e9:g} GB for {a.hold}s ...", flush=True)
    time.sleep(a.hold)
finally:
    for buf in bufs:
        buf.close()
    print("released", flush=True)
