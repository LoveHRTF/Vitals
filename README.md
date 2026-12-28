# Vitals

Mac 硬件监控 Dashboard（Strata 风格）：单个 Rust 二进制 `vitalsd`（axum 服务 + Apple Silicon 采集器）+ Tauri 2 App shell（托盘/窗口/LAN 开关/开机自启）+ React 19 前端（单 bundle 内嵌进二进制）。

设计文稿见 [DESIGN.md](DESIGN.md)，实现疑问见 [IMPLEMENTATION_PUZZLE.md](IMPLEMENTATION_PUZZLE.md)，开发日志见 [IMPLEMENTATION_LOG.md](IMPLEMENTATION_LOG.md)。

## 功能

- **Monitor 页**：CPU / 统一内存 2 张大卡 + GPU / 温度 / 功耗 / ANE / 磁盘 / 网络 / 电池 / 风扇 8 张小卡，手写 SVG sparkline；点击卡片展开 uPlot 范围图（拖拽 zoom、shift+drag 平移、双击重置、共享 crosshair、阈值线、min/max/mean legend、Cmd+click 加注释、zoom 回写顶栏时间范围）。
- **逐核热力图**：16 核（E0-3 / P0-11，E-first 映射实测）× 时间canvas，绿色 ramp。
- **全局时间栏**：Live（WS 1Hz 推流）+ 5m/15m/1h/6h/24h/7d/30d 预设 + 自定义区间；历史分级保留（1s×24h / 1min×90d / 5min×1y，SQLite + 自动 compaction）。
- **告警**：温度 / 内存压力 / package 功耗三指标状态机，原生通知 + 图表垂直线标注。
- **About 页**：This Mac 设备信息；服务与访问（LAN 地址 + token 一键复制、mDNS `_vitals._tcp`、开机自启、端口改）；采集器诊断（每个 collector 状态 + vitalsd 自监控 CPU/RSS）。
- **Hub 模式**：多台 Mac 各自跑 `vitalsd --agent` 上报 hub，单页多机总览。
- **API**：`/api/v1/snapshot` `/device` `/history` `/annotations` `/config` `/collectors`、WS `/api/v1/stream`（1Hz）、`/metrics`（Prometheus）。token 鉴权（loopback 豁免）。

## 构建

依赖：Rust（brew `rust`）、Node（brew `node`）、Xcode CLang。Tauri 打包另需 `cargo install tauri-cli`。

```sh
# 前端（产物 web/dist，被 rust-embed 嵌进二进制）
cd web && npm install && npm run build && cd ..

# 纯二进制（无 App shell）
cargo build -p vitalsd --release

# 完整 .app（target/release/bundle/macos/Vitals.app）
cargo tauri build
```

## 运行

```sh
# 内嵌服务（默认 127.0.0.1:8787），浏览器打开即 dashboard
./target/release/vitalsd --serve

# 暴露到局域网（重绑 0.0.0.0，运行期可经 About 页开关）
./target/release/vitalsd --serve --lan

# 开机自启（LaunchAgent dev.vitals.server，~/.local/share 下存 config/db）
./target/release/vitalsd --install-service
./target/release/vitalsd --uninstall-service

# 打印当前 token
./target/release/vitalsd --token
```

App shell：直接跑 `target/release/Vitals.app`（或 `open`）。首次打开若被 Gatekeeper 拦（本地构建无签名），右键 → 打开。App 进程内嵌同一个 vitalsd serve（127.0.0.1:8787），托盘菜单：打开 Vitals / 暴露到局域网 / 开机自启 / 退出。

### 多 Mac 聚合（hub）

```sh
# A 机器（hub，默认 8788）
./vitalsd --hub
# B 机器（agent，每秒 POST 快照到 hub；token 与 hub 端 config 一致）
./vitalsd --agent http://<A的IP>:8788 --host-id my-mac
```

serve 端会把 `/api/v1/hub/*` 代理到 hub（`--hub-url` 可改，默认 `http://127.0.0.1:8788`），前端 Hub 页经由此看所有机器。

## 配置与数据

- 配置/数据库：`~/Library/Application Support/Vitals/`（`config.json` 0600、`vitals.db` serve 数据、`vitals-hub.db` hub 数据，均 SQLite WAL）；`VITALS_HOME` 环境变量可覆盖。
- token：首次启动随机生成 12 字节 hex；远程访问需 `?token=`、`Authorization: Bearer` 或 `X-Vitals-Token`；loopback 豁免。
- 功耗采集：可选 `powermetrics`（需 sudo，About 页开关）。非 sudo 下 package/GPU/ANE 功耗显示 "—"。

## macOS 27 指标降级（实测，详见 IMPLEMENTATION_LOG.md）

| 指标 | 路径 | macOS 27 状态 |
|---|---|---|
| CPU 利用率/逐核 | mach host_statistics64 / host_processor_info | ✅ |
| P/E residency | 逐核利用率按 E-first 映射推导 | ✅（IOReport 值 API 已消失） |
| 温度 | HID AppleVendor page 0xff00（tdie→CPU、tdev→GPU、gas gauge→电池） | ✅（SMC 全拒 0xE00002C2） |
| 内存/压力 | vm_statistics64 + dispatch memory pressure source | ✅ |
| 磁盘/网络 | IOBlockStorageDriver / getifaddrs 差分 | ✅ |
| 电池 | IOPSCopyPowerSourcesList | ✅（循环计数键缺失→null） |
| package/GPU/ANE 功耗 | powermetrics（sudo） | ⚠️ 需 sudo |
| GPU/ANE 利用率 | IOReport AGXAcceleratorG15X | ❌ open 即 0xE00002C7，显示 "—" |
| 风扇 | SMC | ❌ macOS 27 SMC 死路，显示 "—" |

## 目录

```
server/   vitalsd：FFI(mach/IOKit/CF/dispatch) + collectors + store(ring/SQLite) + api + hub + service
app/      Tauri 2 shell（托盘、内嵌 serve、LAN/自启开关）
web/      React 19 + Vite + TS + zustand + uPlot 前端
proto/    私有 API C 原型（SMC stats / IOReport dlopen / memory pressure）
```