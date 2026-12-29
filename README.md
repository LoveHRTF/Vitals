# Vitals

Mac 硬件监控 Dashboard（Strata 风格）：单个 Rust 二进制 `vitalsd`（axum 服务 + Apple Silicon 采集器）+ root 特权助手 `vitals-helper`（功耗 / 真实风扇转速）+ Tauri 2 App shell（窗口 / 托盘）+ React 19 前端（单 bundle 内嵌进二进制）。

本文件描述**当前代码的实际行为**。设计文稿见 [DESIGN.md](DESIGN.md)（设计意图，与实现的差异见其开头的对照表），实现疑问见 [IMPLEMENTATION_PUZZLE.md](IMPLEMENTATION_PUZZLE.md)，开发日志见 [IMPLEMENTATION_LOG.md](IMPLEMENTATION_LOG.md)。`FEATURE-ROADMAP.md`、`TEST-PLAN.md`、`TEST-REPORT.md` 是各自日期的历史快照，不随代码更新。

## 功能

- **Monitor 页**：统一 4 列卡片网格。默认卡序：CPU / 统一内存 / GPU（三张大卡）+ 功耗 / 温度 / 风扇 / 逐盘卡 / 网络 / 电池 / 进程。
  - 逐盘卡：每块盘（内置 + 外置）一张，集中显示读写速率、SMART（型号 / 温度 / 健康 / 读写 TB / 通电小时）和容量。
  - 没有独立的 ANE 卡、SSD 卡、磁盘容量卡：ANE 功率并入功耗卡副行，SSD 与容量信息并入逐盘卡。
  - 无电池 / 无风扇的机型不显示对应卡。
  - 卡片 ⋯ 菜单可隐藏；整卡拖拽排序；右下角拖拽切换三档大小（小 / 大 / 特大）。全部持久化到 config。
  - About 页可勾选"自定义序列卡"，在网格末尾追加迷你卡（实时值 + sparkline）。
- **CPU 卡四种显示模式**（⋯ 菜单切换，持久化）：总利用率 / 分核心类型（P、E 双图）/ 逐核心·分类型（双图）/ 逐核心·全部（每核一行细图）。纵轴固定 0–100%。
- **卡片展开视图**：uPlot 范围图，支持拖拽 zoom、shift+拖拽平移、双击重置、共享 crosshair、阈值线、min/max/mean legend、Cmd/Ctrl+click 加注释、zoom 回写顶栏时间范围、导出 CSV/JSON、"对比上一周期"虚线叠绘。CPU 展开含逐核热力图；内存展开含压力 timeline；电池展开含充放电 timeline；进程 / 网络接口 / SSD 展开为表格。
- **全局时间栏**：Live（WS 1Hz 推流）+ 5m/15m/1h/6h/24h/7d/30d 预设 + 自定义区间。时间控件默认显示，可在 About 页关掉。
- **历史保留**：1s 精度保留 24h，之后降采样为 1min，保留到"日志保留时长"为止（About 页可改，**默认 7 天**，超出即删除）。因此默认配置下 30d 预设只有最近 7 天有数据；把保留时长调大后，90 天以内的窗口走 1min 档。compaction 每小时跑一次。
- **告警**：CPU 温度 / 内存压力 / 功耗（有特权助手时为整机板级功耗，否则为 CPU+GPU+ANE 合计，与功耗卡大数字同口径）/ SSD 温度 / SSD 健康 / 电池健康 / CPU 节流七项状态机。触发时写注释（图上垂直线）、WS 广播、macOS 原生通知，并可推送到 webhook / Bark / ntfy。支持静默 1 小时。只有 CPU 温度和功耗的阈值可在 About 页编辑，其余阈值写死在 `server/src/alerts.rs`。
- **事件页**：告警 / 手动注释 / 系统事件（如重启）的合并时间线，可按类型过滤。
- **About 页**：本机配置（含刷新率 / FileVault / Time Machine / USB / 序列号）；告警阈值与通知渠道；服务与访问（日志保留时长、顶栏时间控件开关、托盘读数开关、端口、可复制的地址与 token、mDNS 名）；采集器诊断（每个 collector 状态、vitalsd 自身 CPU/RSS、特权助手状态与一键安装、powermetrics 授权按钮）。
- **托盘**：菜单只有"打开 Vitals / 退出"。菜单栏文字读数 "CPU 42% · MEM 18G"（2s 刷新）**默认关闭**，在 About 页打开。App 内嵌的 server 出错会在 2s 后自动重启。
- **Hub 模式**：多台 Mac 各自跑 `vitalsd --agent` 上报 hub，Hub 页显示多机总览和多机同图序列对比。

"暴露到局域网"和"开机自启"在界面上**没有开关**（About 页与托盘菜单里都已移除），只能通过命令行或 API 设置，见下文。

## 构建

依赖：Rust、Node、Xcode Command Line Tools。打包 `.app` 另需 `cargo install tauri-cli`。可选运行时依赖：`smartctl`（`brew install smartmontools`，用于 SSD 温度与健康）。App 最低系统版本 macOS 14；只支持 Apple Silicon。

```sh
# 1. 前端（产物 web/dist，被 rust-embed 嵌进 vitalsd）
cd web && npm install && npm run build && cd ..

# 2. vitalsd + vitals-helper（两个 bin 同一个包）
cargo build -p vitalsd --release

# 3. 完整 .app（target/release/bundle/macos/Vitals.app）
cargo tauri build
```

顺序有要求：`tauri.conf.json` 没有配置前置构建命令，并且把 `target/release/vitals-helper` 作为资源打进 bundle，所以第 1、2 步必须先完成。

可选：构建时设置环境变量 `VITALS_BUILD_ID`，它会显示在 About 页的版本行，并作为 App 窗口 URL 的缓存粉碎参数；不设则为 `dev`。

## 运行

```sh
# 内嵌服务（默认 127.0.0.1:8787），浏览器打开即 dashboard；不带参数等同 --serve
./target/release/vitalsd --serve

# 暴露到局域网（绑定 0.0.0.0，并广播 mDNS）
./target/release/vitalsd --serve --lan

# 开机自启（LaunchAgent dev.vitals.server；加 --lan 则自启时也暴露）
./target/release/vitalsd --install-service
./target/release/vitalsd --uninstall-service

# 打印当前 token
./target/release/vitalsd --token
```

其他参数：

| 参数 | 作用 |
|---|---|
| `--port P` | 监听端口（serve 默认 8787，hub 默认 8788） |
| `--bind ADDR` | 未开 LAN 时的绑定地址（形如 `127.0.0.1:8787`） |
| `--token-value T` | 把 token 设为指定值并写入 config |
| `--hub-url URL` | serve 模式下 `/api/v1/hub/*` 的代理目标（默认 `http://127.0.0.1:8788`） |
| `--compact` | 立即执行一次 compaction 后退出 |
| `--seed-fixture 30d` | 向 `vitals.db` 灌入合成历史数据（测试用，会污染真实数据） |
| `--probe-hid` | 打印 HID 服务列表及 SMC / IOReport 风扇探测结果（调试用） |

`--lan` 只对本次进程生效，不写回 config.json；下次不带 `--lan` 启动（包括 Vitals.app）就只绑定 127.0.0.1。`--port` 和 `--token-value` 会写回 config.json。

想让暴露状态持久化（不依赖启动参数），用 API 设置 `lan_enabled`，同样用它关闭：

```sh
curl -X POST http://127.0.0.1:8787/api/v1/config \
  -H 'Content-Type: application/json' -d '{"lan_enabled": true}'
```

`GET /api/v1/config` 返回的 `lan_enabled` 是实际生效值（持久化配置或 `--lan`），`lan_persisted` 是 config.json 里的值。

LAN 与端口的变化在运行期生效（listener 每秒检查并重新绑定），无需重启。

**App shell**：直接打开 `target/release/bundle/macos/Vitals.app`。本地构建无签名，首次被 Gatekeeper 拦截时右键 → 打开。App 进程内嵌同一个 vitalsd serve（端口取自 config，默认 8787），窗口初始隐藏，从托盘"打开 Vitals"显示。

**LaunchAgent**：plist 在 `~/Library/LaunchAgents/dev.vitals.server.plist`（KeepAlive），日志在 `~/Library/Logs/vitalsd.out.log` 与 `vitalsd.err.log`。

### 多 Mac 聚合（hub）

```sh
# A 机器（hub，绑定 0.0.0.0，默认 8788）
./vitalsd --hub
# B 机器（agent，每秒 POST 快照到 hub）
./vitalsd --agent http://<A的IP>:8788 --host-id my-mac --agent-token <A机器的token>
```

- hub 用 A 机器 config 里的 token 校验上报；agent 不带 `--agent-token` 时用本机 config 的 token，两台机器 token 不同就会被拒。
- `--host-id` 缺省为机型标识（如 `Mac15,9`），同型号多机需手动指定。
- serve 端把 `/api/v1/hub/*` 代理到 hub，前端 Hub 页经由此看所有机器。

## 特权助手与功耗权限

macOS 27 上功耗、频率、GPU 利用率和风扇转速在普通用户态拿不到，有两条提权路径，都在 About 页"采集器诊断"里：

1. **特权助手（推荐）**：点"安装"，弹一次管理员密码。它把 `vitals-helper` 拷到 `/Library/PrivilegedHelperTools/`，写入 root LaunchDaemon `com.vitals.helper`。助手以 root 运行 `powermetrics`（cpu_power, gpu_power, ane_power），并每秒读 SMC 的板级功率（`PSTR`）和风扇转速（`FNum` / `F0Ac…`），通过 unix socket `/var/run/vitals-helper.sock`（权限 0666）广播。
2. **免密 powermetrics**：功耗采集器不可用时点"授予权限"，弹一次管理员密码，写入 `/etc/sudoers.d/vitals-powermetrics`。vitalsd 随后以 `sudo -n powermetrics`（cpu_power, gpu_power）子进程采集。这条路径没有板级功率，也没有真实风扇转速；ANE 功率是否有值取决于 powermetrics 是否在这两个 sampler 下输出该行，未验证。

vitalsd 优先连助手 socket，连不上或连接 10 秒内断开则回落到 `sudo -n powermetrics`，60 秒后重试。两条路径都没有时，功耗 / 频率 / GPU 利用率显示 "—"，风扇转速按 CPU 温度估算。

卸载助手需手动执行：

```sh
sudo launchctl bootout system/com.vitals.helper
sudo rm /Library/LaunchDaemons/com.vitals.helper.plist /Library/PrivilegedHelperTools/vitals-helper
```

## 配置与数据

- 目录：`~/Library/Application Support/Vitals/`（环境变量 `VITALS_HOME` 可覆盖）。
  - `config.json`（权限 0600）：端口、LAN、token、阈值、通知渠道、卡片布局、保留时长等。
  - `vitals.db`：serve 模式的采样与注释（SQLite）。
  - `vitals-hub.db`：hub 模式的数据。
- token：首次启动随机生成 12 字节 hex，明文存在 `config.json`（不进 Keychain）。把 token 置空等于关闭鉴权。

## API

| 端点 | 说明 |
|---|---|
| `GET /api/v1/snapshot` | 当前全量 + 最近 5 分钟历史 |
| `GET /api/v1/device` | 设备静态信息 |
| `GET /api/v1/history` | 范围查询（`series` `from` `to` `step`） |
| `GET /api/v1/export` | 导出 CSV / JSON |
| `GET/POST /api/v1/annotations` | 注释读写 |
| `GET/POST /api/v1/config` | 读取 / 修改配置（响应含 token） |
| `GET /api/v1/collectors` | 采集器诊断 |
| `WS /api/v1/stream` | 1Hz 帧推流 |
| `WS /api/v1/alerts/stream` | 告警事件流 |
| `GET /api/v1/hub/*` | 代理到 hub |
| `POST /api/v1/power/sudo` | 安装 / 撤销免密 powermetrics |
| `POST /api/v1/helper/install`、`GET /api/v1/helper/status` | 特权助手安装与状态 |
| `POST /api/v1/client-log` | 前端错误上报 |
| `GET /metrics` | Prometheus 文本 |
| `GET /` 及静态资源 | SPA（不鉴权，页面本身不含数据） |

**鉴权**：`/api/v1/*` 和 `/metrics` 全部经过同一个中间件（`require_auth`，`server/src/api/routes.rs`）。来自 loopback 的请求免鉴权；其余请求必须带 token，三种传法都可以：查询参数 `?token=`、`Authorization: Bearer <token>`、`X-Vitals-Token: <token>`。`POST /api/v1/annotations` 另外接受把 token 放在 JSON body 的 `token` 字段。

**hub 进程**（`--hub`）固定绑定 0.0.0.0。`hosts` / `snapshot` / `history` 三个读端点：loopback 免鉴权，远程需 `Authorization: Bearer`。`push` 始终校验 token。

通信是明文 HTTP，token 在局域网内可被嗅探，LAN 暴露仍只适合可信网络。

## 指标路径与降级（macOS 27 / Apple Silicon）

| 指标 | 路径 | 状态 |
|---|---|---|
| CPU 利用率 / 逐核 | mach `host_statistics64` / `host_processor_info` | ✅ |
| P/E residency | 逐核利用率按 E-first 核序推导（近似值） | ✅ 核序只在 M3 Max 上验证过 |
| 负载平均 / 进程数 / 线程数 | `getloadavg` / `proc_listpids` | ✅ |
| 温度 | HID AppleVendor 传感器（tdie→CPU、tdev→GPU、gas gauge→电池） | ✅ |
| 热状态 | `NSProcessInfo.thermalState` | ✅ |
| 内存 / 压力 / swap | `vm_statistics64` + dispatch memory pressure source | ✅ |
| 磁盘 IO（逐盘）/ 容量 | `IOBlockStorageDriver` 差分 | ✅ |
| 网络（逐接口） | `getifaddrs` 差分 | ✅ |
| TCP 连接数 | `lsof -iTCP -sTCP:ESTABLISHED`（10s） | ✅ |
| Wi-Fi 链路 | CoreWLAN（5s），显示在网络卡副行 | ⚠️ SSID 需定位权限，RSSI / 信道不受限 |
| 电池电量 / 状态 | `IOPSCopyPowerSourcesInfo` | ✅ 循环计数键缺失时为空 |
| 电池健康 | `system_profiler SPPowerDataType`（300s） | ✅ |
| SSD 温度 / 健康 | `smartctl -j`（60s） | ✅ 无需 sudo；没装 smartctl 时降级为 `system_profiler`，只有型号等静态信息 |
| 进程 Top 表 | `proc_listpids` + `proc_pid_rusage`（2s，按 CPU 取前 12） | ✅ |
| CPU / GPU / ANE 功耗 | powermetrics | ⚠️ 需特权助手或免密 sudo |
| 整机板级功耗 | SMC `PSTR` | ⚠️ 需特权助手；没有时功耗卡显示 CPU+GPU+ANE 合计 |
| GPU 利用率 | powermetrics GPU HW active residency | ⚠️ 需特权助手或免密 sudo |
| P/E 集群频率、CPU 节流 | powermetrics cpu_power | ⚠️ 需特权助手或免密 sudo |
| 风扇转速 | SMC `FNum` + `F0Ac…`（经特权助手，1s） | ⚠️ 没有助手时按 CPU 温度 + 内存压力等级估算（固定两个风扇，标记为推断值） |
| ANE 利用率 | 无 | ❌ |
| 内存带宽 | 无 | ❌ |

补充说明：

- 用户态的 `SmcCollector`（`server/src/collectors/smc.rs`）仍是旧的 84 字节协议，在 macOS 27 上不可用，诊断里显示 `smc: missing` 属于正常。真实 SMC 读取只在 `vitals-helper` 里（80 字节协议）。`server/data/smc_keys.toml` 只被这个旧采集器使用。
- 无风扇机型的判定：特权助手读到 SMC `FNum=0` 时广播空风扇列表，采集器据此不显示风扇卡（任何机型）。没有助手时按机型前缀 `MacBookAir` 判断，其余机型按有风扇估算。助手连接断开后，它给出的风扇和板级功率读数会被清掉，回落到估算 / SoC 合计。
- 任一采集器失败只影响对应卡片（显示 "—"），不影响其他指标。
- Intel Mac 不支持。

## 目录

```
server/            vitalsd：ffi（mach / IOKit / CF / dispatch）+ collectors + store（ring / SQLite）
                   + api + alerts + hub + mdns + service
server/src/bin/    vitals-helper（root 特权助手）
server/proto/      私有 API 的 C 原型（SMC / IOReport / 内存压力 / 风扇转速）
server/data/       smc_keys.toml（旧 SMC 协议的 key 表）
app/               Tauri 2 shell（窗口、托盘、内嵌 serve）
web/               React 19 + Vite + TS + zustand + uPlot 前端
tests/             Playwright UI 脚本（r2_ui_test.mjs、click_tour.mjs）与负载脚本（load/）
third_party/       打过补丁的 tray-icon crate（经 [patch.crates-io] 引用）
```
