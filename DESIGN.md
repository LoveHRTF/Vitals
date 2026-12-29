# Vitals 设计文稿
## Mac 硬件监控 Dashboard（Strata 风格，本地 App + LAN 服务）

> 版本 v0.4 · 2026-12-28 · 开放问题已全部定稿；v0.4 增补历史数据查看功能集（参考 Grafana/Beszel），待批准开工
> 命名：App `Vitals.app` · 服务二进制 `vitalsd` · mDNS `_vitals._tcp` · LaunchAgent `dev.vitals.server.plist`
> 配套文档：`TEST-PLAN.md`（集成测试计划，用户视角，T1–T14）
> 参考对象：LM Studio / Strata 的 Monitor 页（大数字卡片 + sparkline 网格）与 About 页（设备信息 + 可复制的访问地址）。

---

## 0. 与当前实现的差异（2026-12-29 按代码核对）

本文是**设计意图**，正文保留原样以便追溯决策。下表列出正文与代码不一致之处；当前实际行为以 `README.md` 和代码为准。

| 正文位置 | 设计写法 | 代码实际 |
|---|---|---|
| R3、§2 结论、§4 采集表 | IOReport / AppleSMC 无 sudo 拿全功耗、GPU、ANE、温度、风扇 | macOS 27 上 IOReport 值 API 消失、用户态 SMC 不可用。温度走 HID 传感器；功耗 / 频率 / GPU 利用率走 powermetrics（需特权助手或免密 sudo）；风扇与板级功率由特权助手读 SMC；ANE 利用率无路径 |
| §3 架构图 | 采集器列表含 gpu / ane（IOReport） | 没有独立的 gpu / ane 采集器，数值来自 power 采集器；另有 temp(HID)、thermal、proc、ssd、wifi、selfmon、device |
| §3、R6、M4 | 分级保留 1s×24h / 1min×90d / 5min×1y | 1s×24h，之后 1min，保留到 `log_retention_days`（默认 7 天）即删除；5min 档表存在但实际不留数据 |
| §3 架构图 | Tauri shell 提供"暴露到 LAN"开关与开机自启 | 托盘菜单只有 打开 / 退出；LAN 只能经 `--lan`（仅本次进程，不持久化）或 `POST /api/v1/config`（持久化），自启只能经 `--install-service` |
| §4 特权助手 | 攻击面只有 powermetrics + 只读 SMC | 属实；但 socket 权限 0666，本机任意用户可读广播 |
| §4 | SoC key 表 toml 化 | `server/data/smc_keys.toml` 存在，但只被旧的 84 字节用户态 SMC 采集器使用，该采集器在 macOS 27 上不可用 |
| §5 鉴权 | token 存 Keychain；LAN 访问需 token | token 明文存 `config.json`（0600）。`/api/v1/*` 与 `/metrics` 经统一中间件鉴权（loopback 豁免） |
| §5 About"服务与访问"卡 | 状态 [停止]、开机自启开关、暴露到局域网开关 | 没有停止按钮，两个开关已移除；该卡现有：日志保留时长、顶栏时间控件开关、托盘读数开关、端口、地址、token、mDNS |
| §5 API 草图 | `snapshot` / `device` / `history` / `annotations` / `stream` | 另有 `export`、`config`、`collectors`、`alerts/stream`、`hub/*`、`power/sudo`、`helper/install`、`helper/status`、`client-log`、`/metrics` |
| §6 Monitor 布局 | CPU + 内存 2 大卡，GPU / 温度 / 功耗 / ANE / 磁盘 / 网络 / 电池 / 风扇 8 小卡 | CPU / 内存 / GPU 3 大卡 + 功耗 / 温度 / 风扇 / 逐盘卡 / 网络 / 电池 / 进程；无 ANE 卡；卡片可隐藏、拖拽排序、三档大小 |
| §6 布局图 | 顶栏 `[Live ●]` 徽章 | 徽章已移除，只留 Live 按钮和预设按钮组 |
| §6 历史查看 | 常驻逐核热力图；Cmd+drag 加区域注释；内存压力 / thermalState / 电池三条 timeline | 热力图只在 CPU 展开视图；注释是 Cmd/Ctrl+click 加点，shift+拖拽为平移；timeline 只有内存压力和电池两条 |
| §6 About 布局 | 三卡 | 五卡：本机配置 / 告警与通知 / 服务与访问 / 采集器诊断 / 自定义序列卡 |
| §7 Rust crate | `sysinfo` 兜底、bindgen 生成绑定 | 未使用 sysinfo 和 bindgen；FFI 全部手写（`server/src/ffi/`）。实际依赖见 `server/Cargo.toml` |
| M5 | 阈值告警：温度 / 功耗 / 内存压力 | 七项：另有 SSD 温度、SSD 健康、电池健康、CPU 节流；另有 webhook / Bark / ntfy 渠道与静默 |
| M6 | agent 为 `vitalsd --serve` headless 上报 | agent 是独立模式 `vitalsd --agent <url>` |

---

## 1. 背景与目标

参考截图的两个界面：

- **Monitor 页**：深色卡片网格。每张卡片 = 图标 + 标题 + 大数字（带灰色单位）+ 副行（min/max/avg 或说明文字）+ 单序列 sparkline 面积图。顶部两张大卡（Speed / Model），下方 4×2 小卡（GPU load、VRAM、GPU temp、Power、PCIe、CPU、Disk read、System RAM）。
- **About 页**：左右两栏卡片。左栏是引擎/模型详情，右栏是 "This PC"（GPU/CPU/RAM 静态信息）和 "Connect your tools"（`http://10.0.0.72:8080/v1` 这类**可一键复制的局域网地址**）。

我们要做的东西把两者合起来：一台 Mac 的硬件监控面板，**既是本地原生 App，又能一键把同一个面板暴露到局域网**，About 页里给出可复制的 LAN 地址——正是 Strata "Connect your tools" 的硬件版。

### 需求

| # | 需求 | 说明 |
|---|------|------|
| R1 | 本地 Mac App | 菜单栏托盘 + 可打开的窗口，原生体验，低占用 |
| R2 | App 内启动网络服务 | 一个开关把 dashboard 暴露到 LAN；About 页显示并复制地址（含 token） |
| R3 | Apple Silicon 深度指标 | P/E 集群 CPU、GPU 利用率与功耗、统一内存、内存压力、温度、package 功耗、ANE、电池、风扇——**无需 sudo** |
| R4 | 低占用 | 监控自身 CPU < 2%、内存 < 100MB（含 App shell） |
| R5 | 本地优先 | 无云依赖，数据不出本机（LAN 暴露是用户主动行为） |
| R6 | 历史与告警 | 分级保留历史（1s×24h / 1min×90d / 5min×1y）+ 全局时间栏 + 卡片展开图（zoom/共享 tooltip/阈值线）+ 逐核热力图 + 注释 + 告警原生通知 |
| R7 | 多 Mac 聚合 | vitalsd headless agent 上报 hub，单页多 Mac 总览（借鉴 Beszel hub 模式，自托管单二进制） |

### v1 非目标

- Intel Mac：v1 完全不支持（任何指标都不跑 Intel 路径），二期补齐
- Windows / Linux

---

## 2. 市面方案调研

| 方案 | 形态 | Apple Silicon 指标深度 | 网络暴露 | 许可 | 评价 |
|------|------|------------------------|----------|------|------|
| **Stats** (exelban/stats, 44k★) | 菜单栏 App | ★★★ SMC 温度/风扇/电压 + IOReport 功耗，无 sudo；Apple Silicon 专用 SMC key 表 | 仅自家云（api.mac-stats.com）远程模块，**无自托管 web UI** | MIT | 采集层事实标准；但远程是云托管，UI 是菜单栏 dropdown，不是 Strata 式面板 |
| **iStat Menus**（付费） | 菜单栏 App | ★★★ 温度/功耗/风扇全有，Intel+AS | 无 | 商业 | 菜单栏之王，无 web、不可 LAN |
| **macmon** (vladkens/macmon, 2.3k★) | Rust TUI + **JSON/Prometheus metrics server** | ★★★ IOReport 全通道（CPU/GPU/ANE 功耗、集群 residency），无 sudo | 有 Prometheus/JSON server，但无 UI、无 App shell | MIT | **采集库的最佳参考**：证明了"无 sudo 拿全 AS 指标"完全可行，且做成了可复用 Rust library |
| **Glances** | Python TUI + web + REST API | ★☆ macOS 可跑，但传感器几乎不可用（AS 温度拿不到） | ★★★ `glances -w` :61208，web UI + REST + 密码保护 | LGPL | 部署最轻（pip），但 UI 是老式服务器风，离 Strata 最远；AS 指标是硬伤 |
| **Netdata** | Agent + 自托管 web | ★★ macOS 支持，硬件传感器标注 "Some" | ★★★ 1s 延迟流式 dashboard | GPLv3 agent / UI 闭源 | 全能 observability，<5% 一核；但对"一台 Mac"来说太重，UI 风格自成一套 |
| **Beszel** (henrygd/beszel, 28k★) | hub + agent（Docker 为主） | ★☆ agent 以 Linux 为中心，macOS 支持未确认 | ★★★ hub web UI，历史图+告警 | MIT | 架构（轻量 agent + hub）值得借鉴；AS 指标和原生 App 都没有 |
| **Grafana + node_exporter / prometheus-smc-exporter** | DIY 组合 | ★★☆ smc exporter 拿温度，功耗要自己接 IOReport | ★★★ | AGPL/各组件 | 最强但最重：三件套部署，不是"App" |
| **TG Pro / Macs Fan Control** | 菜单栏控制工具 | ★★★ 温度/风扇**控制** | 无 | 商业 | 控制工具不是 dashboard |

### 调研结论（gap）

1. **采集层已被验证**：Stats 和 macmon 证明无 sudo 即可拿到 Apple Silicon 全套指标（IOReport 功耗/集群 residency + AppleSMC 温度 + thermal state 兜底）。我们直接复用这条技术路线，不必自己趟坑。
2. **没有现成组合同时满足**：原生 App 体验 + Strata 式卡片 UI + 一键 LAN 暴露 + AS 深度指标。Stats 的远程是云、Glances/Netdata/Beszel 是服务器风 web、macmon 只有 TUI。
3. **因此自建，但站在采集层的巨人肩上**：Rust 采集核心（IOReport/SMC FFI）+ 自写 Strata 风格前端 + 同一个二进制兼任 App 与 LAN 服务。

---

## 3. 总体架构

**一个 Rust 二进制，两个壳，一套前端。**

```
┌─────────────────────────  vitals-core (Rust)  ───────────────────────┐
│                                                                      │
│  collectors (1Hz tick, tokio)                                        │
│  ├─ cpu    host_statistics64 + IOReport (P/E residency, power)       │
│  ├─ gpu    IOReport GPU channels / MTLDevice                         │
│  ├─ mem    vm_statistics64 + memory-pressure source + swap           │
│  ├─ disk   IOBlockStorageDriver stats delta                          │
│  ├─ net    getifaddrs / if_data delta (per iface)                    │
│  ├─ smc    AppleSMC IOKit: temps, fans   (+ thermalState fallback)   │
│  ├─ ane    IOReport ANE channel                                      │
│  └─ batt   IOPSCopyPowerSourcesInfo                                  │
│        │                                                             │
│        ▼                                                             │
│  ring buffer 5min @1Hz  ──►  snapshot JSON                           │
│        │                                                             │
│        ▼                                                             │
│  axum server                                                         │
│  ├─ GET  /api/v1/snapshot      全量（device + 当前值 + 5min 历史）    │
│  ├─ GET  /api/v1/device        About 页静态信息                      │
│  ├─ GET  /api/v1/history       范围查询（series/from/to/step auto）   │
│  ├─ GET/POST /api/v1/annotations  注释读写（告警/事件/手动标记）      │
│  ├─ WS   /api/v1/stream        1Hz 推送帧                            │
│  └─ GET  /                     SPA（构建产物内嵌）                    │
└──────────┬──────────────────────────────────┬────────────────────────┘
           │ 进程内嵌                          │ 同一二进制 headless
           ▼                                  ▼
    Tauri 2 App shell                  `vitalsd --serve`
    ├─ 窗口 + 菜单栏托盘                ├─ bind 0.0.0.0:8787
    ├─ "暴露到 LAN" 开关                ├─ token 鉴权
    ├─ 开机自启 (LaunchAgent)           └─ mDNS 广播 _vitals._tcp       
    └─ WKWebView 加载同一 SPA
           │                                  │
           ▼                                  ▼
    React + Vite 前端（单 codebase：App 内与 LAN 浏览器加载同一 bundle）
```

### 关键决策

- **单二进制双壳**：Tauri shell 只做窗口/托盘/LaunchAgent 管理，server 就是进程内同一个 axum 实例。headless 模式（SSH 装到别的 Mac、或不要 App 只要服务）是同一二进制的 `--serve` 参数。避免 "App 一套指标、服务另一套指标" 的分裂。
- **前端单 bundle**：App 内 WKWebView 和 LAN 浏览器访问的是同一份静态资源（axum 内嵌），零重复维护。
- **推拉结合**：WS/SSE 1Hz 推快照帧驱动 sparkline；REST snapshot 用于首屏和轮询客户端（Prometheus 抓取方也可二期加 `/metrics`）。
- **内存 ring buffer + SQLite 分级保留**：5min @1Hz 全指标常驻内存驱动 sparkline；同时落 SQLite（rusqlite），分级保留 **raw 1s × 24h → 1min × 90d → 5min × 1y**，后台 compaction 任务定期降采样，支撑范围查询与多机 hub 查询。

---

## 4. 采集层（Apple Silicon 独占 · v1）

| 指标 | API / 来源 | sudo | 备注 |
|------|-----------|------|------|
| CPU 总利用率 / 逐核 | `host_processor_info` + `host_statistics64` 差分 | 否 | sysinfo crate 可兜底 |
| CPU P/E 集群 residency、package 功耗 W | **IOReport**（IOReportShell 私有框架，Energy/Dynamic 通道） | 否 | Stats / macmon 同路线；无 sudo 是核心卖点 |
| GPU 利用率、GPU 功耗 | IOReport GPU 通道（renderer/business idle residency）；`MTLDevice` 兜底 | 否 | AS 无独立 VRAM，统一内存即显存 |
| ANE 利用率/功耗 | IOReport ANE 通道 | 否 | Strata 没有，我们多给一张卡 |
| 统一内存 used/total、压力、swap | `vm_statistics64` + memory-pressure dispatch source + `sysctl hw.memsize` + `vm.swapusage` | 否 | 压力等级（normal/warn/critical）直接做状态色 |
| 磁盘读写 MB/s | IOKit `IOBlockStorageDriver` statistics 差分 | 否 | 按物理盘聚合；SMART 健康二期（smartctl 可选） |
| 网络 per-iface 收发 | `getifaddrs` + `if_data` 差分；default route 选主接口 | 否 | Wi-Fi/Ethernet/Thunderbolt 分卡或分序列 |
| 温度 °C | **AppleSMC** IOKit 私有接口，key 表按 SoC 代际（M1/M2/M3/M4 的 Tp*/Tg*/Th* 不同） | 否 | Stats 维护着同款 key 表；`NSProcessInfo.thermalState` + `powermetrics` 兜底 |
| 风扇 RPM | AppleSMC 风扇 key（AS 桌面款可能无风扇 → 卡显示 "—"） | 否 | 降级不报错 |
| 电池 电量/状态/循环 | `IOPSCopyPowerSourcesInfo` | 否 | 台式机无电池则隐藏卡 |
| 设备静态信息 | `sysctl hw.model` / `machdep.cpu.brand_string` / `hw.ncpu` / `hw.perflevel*` + IOKit registry | 否 | About 页 "This Mac" 卡片 |
| 兜底采样器 | `powermetrics --samplers cpu_power,gpu_power,thermal` 子进程 | **是** | 仅当 IOReport 通道缺失时提示用户开启，非常态 |

**私有 API 稳定性**：IOReport / AppleSMC 是 "私有但多年未变" 的 API，Stats 四年、macmon 持续在用，风险可控。缓解措施：每个指标独立采集器，任一失败只让对应卡片显示 "—"，绝不拖垮整个 snapshot；SoC key 表做成数据文件（toml）而非硬编码，新 SoC 只加表不改代码。

### 特权助手：root LaunchDaemon + unix socket（补22，2026-12-29）

macOS 27 实测：IOReport 值 API 已死、Generation-4 AppleSMCClient 对用户进程 `IOServiceOpen` 直接拒绝（0xE00002C2）——深度指标（功耗/频率/GPU 利用率/ANE/风扇 rpm）在用户态拿不到。iStat Menus 7 的做法（本机已验证）：**root LaunchDaemon**（`com.bjango.istatmenus.daemon`）在 root 上下文读 SMC + 跑 powermetrics，无权限菜单栏 App 连它。Vitals 采用同款架构。

**补23 突破（SMC 真实风扇 rpm 已通）**：root 上下文 `IOServiceOpen(AppleSMC, mach_task_self(), 0)` 其实**成功**——之前 0xE00002C2 不是 open 被拒，而是 Stats 的 84 字节 `SMCKeyData_t` 布局与 macOS 27 真实客户端 ABI 不符。真实布局是 **80 字节 Message**（`key@0, version[6]@4, limits[4]@12, info{size@28,type@32,attrs@36}, result@40, status@41, command@42, index@44, bytes[32]@48`；Stats 多一个 `padding:UInt16` 导致 command/result/bytes 全错位）。读法：selector 2（SMC_METHOD），**两遍**——pass0 `command=9 GET_KEY_INFO` 取 `info.size/type` 回填请求，pass1 `command=5 READ_BYTES` 取 `bytes`；校验 `kr==0 && len==80 && result==0`。解码 `flt `(4B float LE)/`ui8 `/`fpe2`(=(256·b0+b1)/4)。原型 `server/proto/fanrpm.c`（用户提供的 ABI，本机实测 M3 Max `FNum=2 F0Ac≈1356 F1Ac≈1480 RPM`）。

- **`vitals-helper`**（独立 bin，随 App bundle Resources 分发）：root LaunchDaemon（`com.vitals.helper`，RunAtLoad + KeepAlive）。
  - spawn `powermetrics --samplers cpu_power,gpu_power,ane_power -i 1000` 流式读 stdout，逐行广播 `{"pm":"…"}`；
  - 每 1s 读 SMC 板级功率 `PSTR`，广播 `{"type":"pwr","board_w":w}`（补27）；
  - 每 1s（补27d，原为 5s）读 SMC 风扇：open `AppleSMC` + 80 字节 Message 两遍读（GET_KEY_INFO→READ_BYTES，selector 2）取 `FNum`/`F0Ac..FnAc`；通 → 广播 `{"type":"fans","fans":[{name,rpm,inferred:false}]}`（补23 已实测通，真实 rpm）；
  - socket `/var/run/vitals-helper.sock`（0666，多客户端广播，newline-delimited JSON）。
- **App 侧**：power 采集器优先连 socket（`{"pm"}` 喂现有 parse_line；`{"fans"}` 覆盖温度推断为真实 rpm）；socket 不在 → 回落 `sudo -n powermetrics` 子进程（现状）。
- **安装**：About「采集器诊断」一键安装 → osascript 管理员弹窗一次：二进制拷 `/Library/PrivilegedHelperTools/vitals-helper` + 写 `/Library/LaunchDaemons/com.vitals.helper.plist` + `launchctl bootstrap`。装完零弹窗、零 sudoers 依赖。
- **攻击面**：daemon 只 spawn powermetrics、只读 SMC key、只绑固定 socket；不开 shell、不任意 exec。
- **不变的事实**：内存带宽 macOS 27 无 sampler、IOReport 值 API 死路——helper 也拿不到，诚实降级不变（P14）。

---

## 5. 服务与网络暴露

- **端口/绑定**：默认 `8787`（可配）。App 模式默认 bind `127.0.0.1`；用户打开 "暴露到 LAN" 开关后改 bind `0.0.0.0` 并重启 listener。
- **鉴权**：首次启动生成 token，存 Keychain；LAN 访问需 `?token=` 或 `Authorization: Bearer`（WS 同）。可在设置里关闭（纯信任局域网场景）。
- **mDNS/Bonjour**：开启 LAN 暴露时广播 `_vitals._tcp`（mdns-sd crate），About 页显示发现名；局域网内其他设备/工具可自动发现。
- **HTTPS**：v1 纯 HTTP（与 Strata 暴露 OpenAI base URL 同姿势）；二期可内嵌自签证书。
- **开机自启**：App 内开关写 `~/Library/LaunchAgents/dev.vitals.server.plist`（KeepAlive）；headless 模式复用同一 plist 机制，`vitalsd --install-service` 一条命令搞定。

### API 草图

```jsonc
// GET /api/v1/snapshot
{
  "ts": "2026-12-28T01:03:59Z",
  "device": {
    "model": "Mac15,7", "chip": "Apple M3 Pro", "cores": {"p": 6, "e": 6},
    "ram_gb": 36, "os": "macOS 26.2", "uptime_s": 86400
  },
  "cpu":  {"util": 0.42, "per_core": [0.31, 0.55, "..."], "p_residency": 0.61,
           "e_residency": 0.23, "package_w": 8.4, "temp_c": 54.2},
  "gpu":  {"util": 0.62, "power_w": 4.1, "temp_c": 48.0},
  "ane":  {"util": 0.0, "power_w": 0.3},
  "mem":  {"used_gb": 18.2, "total_gb": 36, "pressure": "normal", "swap_gb": 0.0},
  "disk": {"read_mbs": 1.2, "write_mbs": 0.3},
  "net":  {"en0": {"rx_mbs": 0.4, "tx_mbs": 0.1}},
  "battery": {"pct": 0.82, "charging": false, "cycle_count": 143},
  "fans": [{"name": "Right", "rpm": 1200}],
  "history": { "window_s": 300, "step_s": 1, "series": { "cpu.util": [0.4, "..."] } }
}
```

```jsonc
// WS /api/v1/stream — 每帧
{ "ts": "...", "cpu": {...}, "gpu": {...}, "mem": {...}, "disk": {...}, "net": {...} }

// GET /api/v1/history?series=cpu.util,cpu.temp_c&from=...&to=...&step=auto
{ "step_s": 60,
  "series": { "cpu.util": [[1766880000, 0.42], ["..."]],
              "cpu.temp_c": [[1766880000, 54.2], ["..."]] } }
// step=auto：目标每序列 ~600 点（Grafana max-data-points 思路），按范围自动选 1s/1min/5min 档

// GET /api/v1/annotations?from=&to=  ·  POST /api/v1/annotations {ts, text, tags[], region?: {from,to}}
```

### About 页的 "Connect" 卡（对应 Strata 截图右下一卡）

```
┌─ 服务与访问 ─────────────────────────────┐
│ 状态            ● 运行中   [停止]        │
│ 开机自启        [开关]                   │
│ 暴露到局域网    [开关]   端口 [8787]     │
│                                         │
│ LAN 地址   http://10.0.0.72:8787  [复制] │
│ Token      9f3a…c1e8              [复制] │
│ mDNS       vitals.local                 │
└─────────────────────────────────────────┘
```

---

## 6. 前端与视觉（Strata 复刻）

### Monitor 页布局

```
┌──────────────────────────────────────────────────────────────┐
│ Vitals   [Live ●]   5m 15m 1h 6h [24h] 7d 30d  自定义    ⚙  │
├──────────────────────────────┬──────────────────────────────┤
│ ◔ CPU                        │ ▤ 统一内存                    │
│    42 %                      │    18.2 / 36 GB              │
│    P 集群 61% · E 集群 23%    │    压力 normal · swap 0      │
│    package 8.4 W · 54 °C      │                              │
│    ~~~~~~~~~~~~~~~ sparkline ~│    ~~~~~~~~~~~~~~~ sparkline ~│
├──────────────┬───────────────┼──────────────┬───────────────┤
│ GPU   62 %   │ 温度  54 °C    │ 功耗  12.5 W  │ ANE   0 %     │
│ ~~~~ green ~ │ ~~~~ amber ~~ │ ~~~~ green ~~ │ ~~~~ green ~~ │
├──────────────┼───────────────┼──────────────┼───────────────┤
│ 磁盘  1.2 MB/s│ 网络  ↑0.4 ↓0.1│ 电池  82 %   │ 风扇  1200 rpm│
│ ~~~~ blue ~~ │ ~~~~ blue ~~  │ ~~~~ green ~~ │ ~~~~ green ~~ │
└──────────────┴───────────────┴──────────────┴───────────────┘
```

### CPU 卡显示模式（补17，2026-12-29 用户指定）

CPU 卡除现有的总利用率外，新增两种显示模式；`config.cpu_display_mode` 持久化，CPU 卡 ⋯ 菜单切换：

| 模式 | 图形 | Y 轴（固定） | 颜色 |
|------|------|--------------|------|
| `total`（默认） | 单线总利用率面积图 | 0–100% | 绿 |
| `type` 分核心类型 | **两张独立图上下排**（不重合到一张）：P 图 = P 类型核心平均利用率，E 图 = E 类型平均利用率 | 各图 0–100% | 每类型一色：P 绿 `#10b981`、E 蓝 `#3b82f6`、S 琥珀 `#d97706`（带 S 核芯片自动多一张） |
| `core-type` 逐核心·分类型 | **两张独立图上下排**：P 图内全部 P 核线重合、E 图内全部 E 核线重合（同类型内重合显示） | 各图 0–100% | P 绿系、E 蓝系（同类型内按核序号递减亮度区分） |
| `core-all` 逐核心·全部 | **每核一张细图上下排**（本机 16 行 = 4E + 12P），互不重叠，每行 = 单核利用率 | 每行 0–100% | 同上色系 |

（补18/18b：多图一律上下排；逐核心·全部行细图不标纵坐标列（轴恒 0–100）。旧值 `core` 按 `core-all` 处理。菜单四项：总利用率 / 分核心类型（双图 P/E）/ 逐核心·分类型（双图）/ 逐核心·全部（16 行）。）

（补20：分核心类型 / 逐核心·分类型 **强制 CPU 卡特大档**（双图需要高度，不受用户档位影响）；逐核心·全部卡高保持档位定高、**16 行细图为卡内可滚动 list**（放不下一档卡高时滚动而非撑高网格行）。）

- **四模式 Y 轴一律固定 0–100%**（Sparkline 新增 `yDomain`；纵坐标标签显 100/0），不随数据自动缩放——模式切换时纵轴不跳。双图模式两张图各自固定 0–100%。
- 大数字恒为总利用率，不随模式变。
- 数据源：live 模式用 WS 帧的 `cpu.per_core`（E 核在前：`per_core[0..e-1]` = E，其余 = P，e/p 数量取 `device.cores`）；历史模式用 `cpu.core.<i>` 序列（服务端从 per_core JSON blob 解析，ring/历史两路已支持），`type` 模式在客户端按类型对逐核序列求平均。
- hover tooltip：type 模式列 P/E 各值；core 模式列各核值（带类型核号标签 E0…/P0…）。

### 卡片规格（对齐 dataviz 规范）

- **形态**：每卡 = stat tile + 单序列 sparkline（面积图，线 2px，填充 12% 不透明度）。大数字 40–48px / weight 700，单位小号灰字，副行承载 min/max/avg 或说明文字——逐字对应 Strata 的 `255.5 t/s` + `min 37.8 · max 287.7` 句式。
- **图例**：单序列无图例，身份由卡片标题承担（符合 "one series → no legend" 规则）。
- **颜色按语义（status/role），已用验证器对深色卡面 `#16181b` 跑过全部六项检查**（lightness band 0.48–0.7、chroma、CVD 相邻对 ΔE≥10.7、对比度≥3:1 全过）：
  - 绿 `#10b981` — 利用率/功耗类（CPU、GPU、内存、电池、风扇）
  - 琥珀 `#d97706` — 温度类
  - 蓝 `#3b82f6` — IO 类（磁盘、网络）
  - 阈值告警时该卡数字转红 `#ef4444` + 图标，不仅靠颜色（dataviz 状态色规则）。
- **表面**：页面底 `#0c0d0f`，卡片 `#16181b`，圆角 16px，1px 边框 `#232529`；文字主 `#e8eaed` / 次 `#9aa0a6`。
- **交互**：sparkline hover 出 crosshair + tooltip（时间 + 数值）——Strata 截图看不出 hover，但按 dataviz 默认补上；卡片点击可展开 1h/24h 历史范围图（uPlot）。
- **主题**：默认 dark，跟随系统（对应 Strata About 页的 Appearance 切换）。
- **图表实现**：sparkline 手写 SVG（单序列面积、≤300 点、零依赖、~3KB）；1h/24h 范围图上 uPlot。
- **技术栈**：React 19 + Vite + TypeScript；状态用 zustand（WS 帧 → ring buffer → 渲染），无重框架。

### 历史数据查看（参考 Grafana / Beszel 等 O11Y 前端）

调研来源：Grafana time series panel 文档（tooltip 模式、legend 计算值、阈值线、zoom/pan 交互）、Grafana annotations 文档（垂直线+图标、区域阴影、点击添加、HTTP API）、Grafana dashboards 总览（模板变量、library panels、行/标签页）、Beszel 官网（每系统历史页、告警 UI）。

**功能取舍矩阵**

| Grafana 能力 | Vitals | 落地形式 |
|--------------|--------|----------|
| 全局时间选择器，全面板同步 | ✅ | 顶栏：`Live ●` + 预设 5m/15m/1h/6h/24h/7d/30d + 自定义绝对范围；离开 Live 后**所有卡片**切换为所选窗口的范围图 |
| zoom 交互：拖拽选区放大 / 双击对称缩小 / 拖 x 轴平移，且回写 dashboard 时间范围 | ✅ | uPlot 原生手势；任一图上的 zoom 同步回顶栏时间范围（Grafana 同款联动） |
| tooltip 模式（single / all / hidden）+ legend 值 | ✅ | 共享 crosshair：cursor 处所有序列取值（"All" 模式，hover 序列加粗）；展开视图 legend 以 min/max/mean 收尾（Grafana legend calculations） |
| 阈值线 + 越限着色 | ✅ | 每指标默认阈值（温度 95 °C、pressure warn/critical、功耗上限）+ 用户自定义；虚线 + 越限区状态色填充 |
| annotations：垂直线+图标、区域阴影、面板点击添加、HTTP API | ✅ | 自动注释：告警触发/恢复（M5 的 alert state history）、服务启停、LAN 开关切换、重启；手动：Cmd+click 加点对点、Cmd+drag 加区域（如标记一次编译会话）；`POST /api/v1/annotations` |
| heatmap 面板 | ✅ | **逐核 CPU 利用率 24h/7d 热力图**——硬件监控的招牌历史视图，一眼看出核间负载分布与降频时段；单色相 sequential 渐变（绿 ramp 浅→深，按 dataviz 规范实现时验证） |
| state timeline 面板 | ✅ | 内存压力 / thermalState / 电池充放电状态做彩色带时间线 |
| 模板变量 + repeat rows | ✅（M6） | hub 页 host 下拉 = 模板变量；卡片网格按 host repeat |
| 多 y 轴（dual scale） | ⚠️ 改造 | 按 dataviz 铁律**不做双轴**：展开视图里不同量纲的多指标叠加用**共享 x 轴的 stacked small multiples**（如温度+功耗上下两图），而非 Grafana 的 dual y-axis |
| panel expand / view panel | ✅ | 点卡片 → 展开路由/模态，全宽图表 + 上述全部交互 |
| live tail / 自动刷新 | ✅ | WS 流即 Live 态；进入历史范围自动暂停推送，一键回 Live |
| table 面板（top processes） | ◐ stretch | 需新增 processes 采集器（libproc / `proc_pid_rusage`，top10 CPU/内存），放 M4 stretch |
| 拖拽 dashboard 编辑器 / library panels / 150 数据源插件 / query builder / org+RBAC | ❌ | 单用户硬件监控：固定布局 + 每卡 hide/show 即可，不做 Grafana 全壳 |

**与实时态的关系**：顶栏时间范围是唯一的全局状态（zustand 单 store）。`Live` = WS 推流 + 5min ring buffer sparkline；任何历史范围 = `/api/v1/history` 拉数 + uPlot 范围图。两者切换不丢状态：回 Live 即恢复推流。

### About 页布局（对应截图二）

| 卡片 | 内容 |
|------|------|
| **This Mac** | 芯片型号、P/E 核数、统一内存、macOS 版本、机型标识（`Mac15,7`）——对应 Strata 的 "This PC" 卡 |
| **服务与访问** | 上文第 5 节的卡：状态/启停/自启/LAN 地址/token/mDNS，全部可复制 |
| **采集器诊断** | 各 collector 状态（ok / degraded / missing）、IOReport 通道缺失列表、Vitals 版本号——把第 4 节的降级策略可见化 |

---

## 7. 技术栈选型对比

| 选项 | 包体/内存 | AS 指标访问 | 前端复用 | 结论 |
|------|-----------|-------------|----------|------|
| **Tauri 2 + React** | ~15MB bundle / ~80MB RAM | Rust FFI 直连 IOReport/SMC ✓ | LAN 与 App 同一 bundle ✓ | **推荐** |
| Electron | ~200MB bundle / ~250MB RAM | 需 sidecar Rust 进程，多一层 IPC | ✓ 但浪费 | 否 |
| SwiftUI + Swifter/Hummingbird | 最原生 | Swift 直连 ✓ | LAN 前端得是 Web 再嵌 WKWebView，双份维护 | 否（除非只要 App 不要 LAN） |
| Python + pywebview + psutil | 轻 | psutil 拿不到 AS 功耗/ANE/温度，IOReport 要自写 pyobjc FFI，性能一般 | ✓ | 否 |

**Rust 侧 crate**：`axum` `tokio` `serde` `sysinfo`(兜底) `mdns-sd`，IOReport/AppleSMC/host_statistics64 走自写 FFI（cty + bindgen 生成头文件绑定，参考 macmon 与 Stats 的 SMC 目录）。
**Tauri 侧**：`tauri` 2.x（tray、LaunchAgent 用 `tauri-plugin-autostart` 或自写 plist）。

---

## 8. 里程碑（v1 = M1–M6，全范围）

| 阶段 | 内容 | 产出 |
|------|------|------|
| **M1** | Rust 采集核心：CPU/内存/磁盘/网络/电池 + axum + snapshot/stream API + 手写 SVG sparkline 复刻 Strata Monitor 页 | `cargo run` 即得完整 web 面板（127.0.0.1） |
| **M2** | IOReport 全通道（功耗/GPU/ANE/P-E residency）+ AppleSMC 温度/风扇 + memory pressure；About 页三卡 | 指标深度对齐 Stats |
| **M3** | Tauri 托盘 App + LAN 暴露开关 + token + mDNS + LaunchAgent 开机自启 | 可分发的 `.app`（本地构建） |
| **M4** | 历史查看全套：分级保留 + compaction（1s×24h/1min×90d/5min×1y）+ `/api/v1/history` + 全局时间栏（Live/预设/自定义、zoom 回写联动）+ 卡片展开图（uPlot：拖拽 zoom/双击缩小/平移、共享 crosshair tooltip、legend min/max/mean、阈值线）+ 逐核热力图 + 压力/热状态 timeline；stretch：processes 采集 + top 表 | Grafana 级历史体验 |
| **M5** | 阈值告警（温度/功耗/内存压力）→ macOS 原生通知 + 告警状态写入 annotations（垂直线/图标）+ `/metrics` Prometheus 端点 | 告警 + 注释打通 |
| **M6** | 多 Mac：`vitalsd --serve` headless agent 上报 hub + host 模板变量下拉 + 按 host repeat 卡片网格（Grafana template variables / repeat rows 同款）；hub 模式同二进制 `vitalsd --hub` | 多机监控形态 |

M4–M6 依赖 M1–M3 的采集与 API 定型，严格串行收益低——M4/M5 可在 M2 后并行启动。

---

## 9. 风险

| 风险 | 等级 | 缓解 |
|------|------|------|
| IOReport/AppleSMC 私有 API 随 macOS 大版本变动 | 中 | Stats/macmon 已验证多年；每指标独立降级（卡片显示 "—"）；key 表数据化；powermetrics 兜底 |
| 新 SoC 代际 SMC key 未知 | 中 | key 表 toml 化，贡献/抓取自动枚举 SMC key 生成候选表 |
| LAN 暴露安全 | 低 | 默认 token + 默认仅 127.0.0.1，暴露是显式开关；mDNS 仅暴露时广播 |
| Tauri 托盘在 macOS 26 的系统设置限制 | 低 | Stats 同样遇到（需在系统设置允许菜单栏项），文档说明即可 |
| 未签名 .app 触发 Gatekeeper 拦截 | 低 | 本地构建即定案：右键打开或 `xattr -d com.apple.quarantine`，README 写明 |
| 监控自身占用 | 低 | 1Hz tick + 纯差分采集，目标 <2% 单核；M1 起就带占用自监控卡 |

---

## 10. 待你决定的开放问题

1. ~~**名字**~~ ✅ 已定：**Vitals**（App `Vitals.app`、二进制 `vitalsd`、mDNS `_vitals._tcp`、LaunchAgent `dev.vitals.server.plist`）。
2. ~~**Intel Mac**~~ ✅ 已定：v1 完全不管 Intel，二期补齐。
3. ~~**M4**~~ ✅ 已定：历史持久化 + 告警 + `/metrics` + 多 Mac 聚合**全部进 v1**（M4–M6）。
4. ~~**分发**~~ ✅ 已定：仅本地构建（`cargo tauri build` 出自用 .app，不签名不公证；Gatekeeper 右键打开即可）。
5. ~~**前端**~~ ✅ 已定：**React**（19 + Vite + TS + zustand；sparkline 手写 SVG，范围图 uPlot）。

---

*五个开放问题已全部定稿（见第 10 节）。批准即从 M1 开工。*