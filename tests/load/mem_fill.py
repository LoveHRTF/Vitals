#!/usr/bin/env python3
"""逐级吃内存到 warn/critical（T4-03）。用法: mem_fill.py --gb 40 --hold 120"""
import argparse, time, mmap, os, sys

ap = argparse.ArgumentParser()
ap.add_argument("--gb", type=float, default=40.0)
ap.add_argument("--hold", type=int, default=120)
ap.add_argument("--step-gb", type=float, default=4.0)
a = ap.parse_args()

total = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
bufs = []
filled = 0.0
chunk = int(a.step_gb * 1e9)
deadline = time.time() + a.hold + 30
while filled < a.gb and time.time() < deadline:
    m = mmap.mmap(-1, chunk)
    m.write(b"\xAB" * chunk)  # 真实落页
    bufs.append(m)
    filled += chunk / 1e9
    print(f"filled {filled:.1f} GB", flush=True)
    time.sleep(2)
print(f"holding {filled:.1f} GB for {a.hold}s ...", flush=True)
time.sleep(a.hold)
bufs.clear()
print("released", flush=True)
