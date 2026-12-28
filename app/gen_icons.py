#!/usr/bin/env python3
"""生成 Vitals 图标：深色圆角方块 + 绿色心电脉冲线。纯 zlib/struct 手写 PNG，无 PIL 依赖。"""
import zlib, struct, os, math, subprocess

def png_chunk(tag, data):
    c = tag + data
    return struct.pack(">I", len(data)) + c + struct.pack(">I", zlib.crc32(c) & 0xffffffff)

def write_png(path, w, h, pixels):
    # pixels: bytearray RGBA w*h*4
    raw = bytearray()
    for y in range(h):
        raw.append(0)  # filter none
        raw.extend(pixels[y*w*4:(y+1)*w*4])
    png = b"\x89PNG\r\n\x1a\n"
    png += png_chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
    png += png_chunk(b"IDAT", zlib.compress(bytes(raw), 9))
    png += png_chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)

BG = (0x16, 0x18, 0x1b)
FG = (0x10, 0xb9, 0x81)  # #10b981
BORDER = (0x23, 0x25, 0x29)

def make(size):
    px = bytearray(size*size*4)
    r = size * 0.22  # 圆角半径
    cx, cy = size/2, size/2
    # 心电脉冲路径：基线 + 一个尖峰
    # 点序列（归一化 0..1）
    path = [
        (0.12, 0.55), (0.30, 0.55), (0.38, 0.55), (0.44, 0.30), (0.50, 0.78),
        (0.56, 0.42), (0.62, 0.55), (0.88, 0.55),
    ]
    def in_rounded(x, y):
        # 圆角矩形判定
        if r <= x < size-r or r <= y < size-r:
            return True
        # 四角
        corners = [(r, r), (size-r, r), (r, size-r), (size-r, size-r)]
        for ccx, ccy in corners:
            if (x < r or x >= size-r) and (y < r or y >= size-r):
                if (x-ccx)**2 + (y-ccy)**2 <= r*r:
                    return True
        return False
    def stamp(x, y, rad, color):
        for dy in range(-rad, rad+1):
            for dx in range(-rad, rad+1):
                if dx*dx+dy*dy <= rad*rad:
                    ix, iy = int(x+dx), int(y+dy)
                    if 0 <= ix < size and 0 <= iy < size:
                        o = (iy*size+ix)*4
                        px[o], px[o+1], px[o+2], px[o+3] = color[0], color[1], color[2], 255
    # 背景
    lw = max(1, size//64)
    for y in range(size):
        for x in range(size):
            o = (y*size+x)*4
            if in_rounded(x, y):
                # 边框
                edge = (x < lw or x >= size-lw or y < lw or y >= size-lw)
                # 圆角处边框判定粗略：到边距离
                if edge or not (r <= x < size-r or r <= y < size-r):
                    # 检查是否靠近圆角外弧
                    pass
                c = BORDER if (x < lw or x >= size-lw or y < lw or y >= size-lw) else BG
                px[o], px[o+1], px[o+2], px[o+3] = c[0], c[1], c[2], 255
    # 脉冲线
    rad = max(2, size//48)
    pts = [(p[0]*size, p[1]*size) for p in path]
    for i in range(len(pts)-1):
        x0, y0 = pts[i]; x1, y1 = pts[i+1]
        dist = math.hypot(x1-x0, y1-y0)
        steps = max(2, int(dist))
        for s in range(steps+1):
            t = s/steps
            stamp(x0+(x1-x0)*t, y0+(y1-y0)*t, rad, FG)
    return px

os.makedirs("icons", exist_ok=True)
write_png("icons/icon.png", 512, 512, make(512))
write_png("icons/32x32.png", 32, 32, make(32))
write_png("icons/128x128.png", 128, 128, make(128))
write_png("icons/128x128@2x.png", 256, 256, make(256))
# iconset → icns
iset = "icons/icon.iconset"
os.makedirs(iset, exist_ok=True)
for n, s in [("icon_16x16", 16), ("icon_16x16@2x", 32), ("icon_32x32", 32), ("icon_32x32@2x", 64),
             ("icon_128x128", 128), ("icon_128x128@2x", 256), ("icon_256x256", 256), ("icon_256x256@2x", 512),
             ("icon_512x512", 512), ("icon_512x512@2x", 1024)]:
    write_png(f"{iset}/{n}.png", s, s, make(s))
subprocess.run(["iconutil", "-c", "icns", iset, "-o", "icons/icon.icns"], check=True)
print("icons done")