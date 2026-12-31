# Vitals 设计文稿
## Mac 硬件监控 Dashboard（Strata 风格，本地 App + LAN 服务）

> 版本 v0.5 · 2026-12-29 · **本文描述当前代码的实际设计**（按代码核对重写；v0.4 及以前的"设计意图 vs 实现差异"对照表已删除——差异已不存在）。
> 命名：App `Vitals.app` · 服务二进制 `vitalsd` · root 助手 `vitals-helper` · mDNS `_vitals._tcp`（target 固定 `vitals.local`）· LaunchAgent `dev.vitals.server.plist` · root LaunchDaemon `com.vitals.helper`
> 配套：实际行为速查见 [`REFERENCE.md`](REFERENCE.md)（项目的目的和用法见 [`README.md`](../README.md)），决策与实测记录见 `IMPLEMENTATION_PUZZLE.md` / `IMPLEMENTATION_LOG.md`。

---

## 1. 背景与目标

参考 Strata / LM Studio 的 Monitor 页（大数字卡片 + sparkline 网格）与 About 页（设备信息 + 可一键复制的局域网地址），做一台 Mac 的硬件监控面板：**既是本地原生 App，又能一键把同一个面板暴露到局域网**。

### 需求

| # | 需求 | 说明 | 现状 |
|---|------|------|------|
| R1 | 本地 Mac App | 菜单栏托盘 + 可打开的窗口，原生体验，低占用 | ✅ Tauri 2 shell |
| R2 | App 内启动网络服务 | dashboard 暴露到 LAN；About 页显示并复制地址（含 token） | ✅ About "允许局域网访问"开关（第二十九轮恢复）；手机 / 平板布局见 §6 |
| R3 | Apple Silicon 深度指标 | P/E（或 S/P）集群、GPU 利用率与功耗、统一内存、压力、温度、package/板级功耗、ANE 功率、电池、风扇 | ⚠️ macOS 27 现实：功耗/GPU 利用率/频率需特权助手或免密 sudo；ANE 利用率无路径；内存带宽无路径 |
| R4 | 低占用 | 监控自身 CPU < 2%、内存 < 100MB（含 App shell） | 自监控进 About 诊断卡（P9），未设硬门槛 |
| R5 | 本地优先 | 无云依赖，数据不出本机（LAN 暴露是用户主动行为） | ✅ 纯本地 HTTP |
| R6 | 历史 | 分级保留 + 全局时间栏 + 卡片展开图（zoom/共享 crosshair/阈值注释）+ 逐核热力图 + 注释 | ✅ 告警部分缩水：阈值状态机/原生通知/推送渠道已删（见 §5.4） |

### 非目标

- Intel Mac（SMC 80B ABI 不覆盖；powermetrics 仍工作）
- Windows / Linux
- 只读立场（用户决定 2026-12-28）：不做 terminate / eject / Wi-Fi 开关 / 阻止睡眠等系统动作；dashboard 自身的配置写操作（LAN/端口/注释/卡片布局）保留。

---

## 2. 市面方案调研（结论保留）

| 方案 | 借鉴点 |
|------|--------|
| Stats (exelban/stats) | 采集层事实标准；其 84 字节 `SMCKeyData_t` 在 macOS 27 上错位（0xE00002C2），真实 ABI 是 80 字节 Message |
| macmon | 证明 powermetrics/IOReport 路线可做成可复用 Rust 库 |
| iStat Menus 7 | **特权助手架构的直接来源**：root LaunchDaemon 读 SMC + 跑 powermetrics，无权限菜单栏 App 连它（本机验证 `com.bjango.istatmenus.daemon`） |
| Grafana | 时间选择器全面板同步、zoom 回写、legend min/max/mean、annotations、table 面板 |
| Netdata / node_exporter | 分级保留、errors/drops、page-in/out、load average |

调研时的核心假设"无 sudo 拿全 Apple Silicon 指标"（IOReport 值 API + 用户态 AppleSMC）在 macOS 27 上**部分破产**：IOReport 值 API 消失，AppleSMC 用户态可读但 ABI 与 Stats 不同，powermetrics 需 root。最终形态 = 用户态 SMC（风扇/板级功率/GPU 温度键）+ HID 温度 + mach 计数 + powermetrics（经特权助手或免密 sudo）。

---

## 3. 总体架构

**一个 Rust 二进制，两个壳，一套前端。** workspace 两个 crate：`server`（lib + bin `vitalsd` + bin `vitals-helper`）、`app`（Tauri shell，依赖 server lib）。前端 `web/` 构建产物经 rust-embed 嵌进 vitalsd。

```
┌─────────────────────────  vitalsd (Rust, ~7.2k 行)  ──────────────────────┐
│  CollectorSet::sample(dt)  1Hz tick，任一采集器失败只影响对应卡片          │
│  ├─ cpu    host_statistics64 + host_processor_info 差分；perflevel 拓扑    │
│  ├─ mem    vm_statistics64 + memory-pressure dispatch source + swapusage   │
│  ├─ disk   IOBlockStorageDriver 差分（按 BSD 名）+ diskutil 元数据         │
│  ├─ net    getifaddrs/if_data 差分 + lsof TCP 数                           │
│  ├─ temp   HID AppleVendor 温度传感器（0xff00/0x05）                       │
│  ├─ smc    AppleSMC 80B Message：FNum/F{i}Ac、PSTR、Tg*（用户态直读）      │
│  ├─ batt   IOPSCopyPowerSourcesInfo + system_profiler 健康（300s 异步）    │
│  ├─ ssd    smartctl -j（60s 慢 tick，可选依赖）                            │
│  ├─ proc   proc_listpids + proc_pid_rusage top12（2s 节流）                │
│  ├─ wifi   CoreWLAN（5s 慢 tick）                                          │
│  ├─ power  powermetrics：助手 socket 优先 → sudo -n 子进程兜底             │
│  ├─ thermal NSProcessInfo.thermalState（objc msgSend）                     │
│  ├─ device sysctl/IORegistry/statfs/CGDisplay/fdesetup                     │
│  └─ selfmon proc_pid_rusage 自身 CPU/RSS                                   │
│        │                                                                  │
│        ▼                                                                  │
│  ring buffer 300 帧(5min@1Hz) ─► snapshot.history / sparkline             │
│  SQLite 三档宽表 1s×24h → 1m×90d → 5m×1y，按保留时长裁剪（默认 7d）        │
│        │                                                                  │
│        ▼                                                                  │
│  axum server ─ REST + WS 1Hz + 内嵌 SPA + /metrics                        │
└──────────┬─────────────────────────────────┬──────────────────────────────┘
           │ 进程内嵌（同一 run_serve）        │ 同一二进制 headless
           ▼                                 ▼
    Vitals.app (Tauri 2)                vitalsd --serve
    ├─ 窗口（初始隐藏）+ 托盘            ├─ --lan 绑 0.0.0.0 + mDNS
    ├─ 托盘文字读数（默认关）            ├─ --install-service LaunchAgent
    └─ 内嵌 server 崩溃 2s 自愈         └─ --compact 历史压缩
           │                                 │
           ▼                                 ▼
    React 19 + Vite + TS + zustand + uPlot（同一 bundle，WKWebView 与浏览器共用）
```

### 关键决策

- **单二进制双壳**：Tauri shell 只做窗口/托盘；server 就是进程内同一个 axum 实例（`vitalsd::run_serve`）。headless 是同一二进制的 `--serve`。避免"App 一套指标、服务另一套指标"。
- **前端单 bundle**：rust-embed 嵌 `web/dist`；index.html no-store、带哈希资产 immutable（WKWebView 持久缓存曾喂旧前端造成"只有 CPU 在刷新"，补28c 又加 `?v=BUILD_ID` 缓存粉碎导航）。
- **推拉结合**：WS 1Hz 推 Frame 驱动 sparkline 与大数字；REST snapshot 1s 轮询兜底（首屏/WS 死/历史模式末点）。前端 watchdog：WS 断 >15s 且 snapshot API 活 → 自动 reload（限 3 次/10min）。
- **内存 ring + SQLite 分级**：ring 300 帧常驻内存；SQLite 宽表（~47 列 + per_core/temps/disks JSON blob），WAL，compaction 每小时。
- **手写 FFI，不用 bindgen/sysinfo**：`server/src/ffi/`（mach/iokit/cf/dispatch）+ 各采集器内裸 extern；objc 互操作直接 `objc_msgSend`（thermal/wifi/device）。
- **降级是设计的一部分**：每个指标独立采集器，失败 → 卡片 "—" + 诊断卡可见原因（`CollectorDiag`）。

---

## 4. 采集层（Apple Silicon · macOS 27 实测）

| 指标 | API / 来源 | sudo | 备注 |
|------|-----------|------|------|
| CPU 总利用率 / 逐核 | `host_statistics64` + `host_processor_info` 差分 | 否 | 首帧逐核 = 0（差分需第二轮） |
| 核心类型拓扑 | sysctl `hw.nperflevels` / `hw.perflevelN.name` / `.logicalcpu` | 否 | 名字和数量按 sysctl，不写死 P/E：P+E、S+P、三级都按系统报告。CPU 序号 → 级别读设备树 `IODeviceTree:/cpus/cpuN` 的 `logical-cpu-id` + `cluster-type`，再把簇类型字母配到 perflevel（已知字母按 P > M > E 排名并用核数校验，没见过的字母按核数配）；配不上才回落"最低性能级在前"（`LOWEST_FIRST`）。注意簇类型字母不是标签：M5 Max 上 `P` 簇 = Super 核、`M` 簇 = Performance 核 |
| P/E residency | 逐核利用率按类型求均值（近似推导） | 否 | p_res = perflevel0 级，e_res = perflevel1 级 |
| 负载平均 | `getloadavg` | 否 | |
| 温度 | HID AppleVendor（event type 15，值 °C） | 否 | 关键词分组：tdie/pACC/eACC/sacc/cpu→cpu；含 gpu→gpu；battery/gauge→battery；nand→nand；tdev 仅无明确 GPU 传感器时归 gpu |
| 热状态 | `NSProcessInfo.thermalState` | 否 | 取不到 → nominal（保守） |
| 内存 used/分解/换页 | `vm_statistics64` | 否 | used = internal+wired+compressor（活动监视器近似口径）；app/cache/purgeable = internal/external/purgeable；pagein/out 差分 |
| 内存压力 | dispatch memory-pressure source | 否 | 无事件时启发式：压缩占比 >8% 或 swap >4GB → warn |
| swap | `vm.swapusage` | 否 | |
| 内存带宽 | — | — | macOS 27 powermetrics 无 bandwidth sampler，IOReport 值 API 死 → 字段恒 None（P14） |
| 磁盘读写（逐盘） | `IOBlockStorageDriver` statistics 差分 | 否 | 按 **BSD 名**记账（枚举序号随插拔变，曾串盘）；5s 重新枚举 |
| 磁盘元数据 | `diskutil list/info` + IOMedia Size | 否 | 60s 后台线程（几十个子进程，不能进 1Hz tick）；APFS 容器可用空间只计一次 |
| 网络 per-iface + errors/drops | `getifaddrs` + if_data 差分 | 否 | macOS if_data 32 位计数器，wrapping_sub 差分 |
| TCP 连接数 | `lsof -nP -iTCP -sTCP:ESTABLISHED` | 否 | netstat 非 tty 下 TCP 表为空（P15）；lsof 只数当前用户进程 |
| Wi-Fi 链路 | CoreWLAN `CWWiFiClient`（objc msgSend） | 否 | 选择器是 `sharedWiFiClient`；SSID 需定位权限（P19），RSSI/信道/速率不受限 |
| 电池 电量/状态/速率/剩余 | `IOPSCopyPowerSourcesInfo` | 否 | 无电池 → None → 前端藏卡；循环计数键本机缺失 |
| 电池健康 | `system_profiler SPPowerDataType` | 否 | IORegistry 容量键移位进 BatteryData blob（P16）；300s 异步刷新缓存，不阻塞 tick |
| SSD 温度/健康/TBW | `smartctl -j -x diskN` | 否 | 后台单线程扫描，完成 60s 后再扫，1Hz 主循环读取缓存。`diskutil list`、`smartctl`、`system_profiler` 单次超时分别为 10s、5s、15s，SMART 超时跳过该盘的剩余桥接探测；退出码 4（prefail 语义）忽略只认 JSON（P17）；按候选路径找二进制不靠 PATH，且**每轮 scan 重查**（启动后装 smartmontools 无需重启）；裸探测识别不出设备类型 → `-d sat/usbjmicron/sntasmedia/usbcypress/usbprolific` 桥接链兜底（外置 USB 盘）；无 smartctl → system_profiler SPNVMeDataType 静态档（只含内置盘） |
| 进程 Top 表 | `proc_listpids` + `proc_pid_rusage(v6)` | 否 | 2s 节流 + top 12；rusage_info_v6 结构体大小必须按内核 464B 对齐（曾写穿栈） |
| CPU/GPU/ANE 功耗、簇频率、GPU 利用率、节流 | powermetrics | **是** | 特权助手（cpu_power,gpu_power,ane_power）或免密 sudo（cpu_power,gpu_power，**无 ANE**）；见 §4.1 |
| 板级整机功率 | SMC `PSTR` → `PDTR` → `PD0R`（取第一个 > 0.05 W 的） | 否 | 用户态直读；助手广播作后备；都没有 → 前端回落 SoC 合计。M5 Ultra Studio 的前两个键恒 0，所以有第三个 |
| 风扇转速 | SMC `FNum` + `F{i}Ac` | 否 | 用户态直读（80B ABI）；助手广播后备；见风扇降级链。无风扇机型没有 `FNum` 键（结果码 0x84），与读失败区分 |
| GPU 温度 | HID gpu 传感器 > SMC `Tg*` > HID tdev | 否 | 三级优先级；`Tg*` 按前缀枚举（各代键名不同）；诊断写明实际来源 |
| ANE 利用率 | — | — | 无路径，恒 None |
| 设备静态信息 | sysctl + IORegistry + statfs + CGDisplay + `fdesetup` | 否 | 起子进程的几项在后台线程取，取到后并进设备信息 |
| 自身 CPU/RSS | `proc_pid_rusage` | 否 | About 诊断卡（P9） |

### 4.1 特权助手：root LaunchDaemon + unix socket

macOS 27 实测：IOReport 值 API 已死；PMGR user client 需 root；powermetrics 普通用户跑不了。iStat Menus 7 的 root daemon 架构被验证有效，Vitals 采用同款：

- **`vitals-helper`**（同包第二个 bin，随 App bundle Resources 分发）：
  - spawn `powermetrics --samplers cpu_power,gpu_power,ane_power -i 1000 -n 999999999`，stdout 逐行广播 `{"pm":"…"}`（进程死了 5s 重启）；
  - 每 1s 读 SMC 板级功率广播 `{"type":"pwr","board_w":w}`；每 1s 读风扇（先 `FNum`：键不存在或 0 → 广播 `{"fans":[]}` = fanless；>0 → `F0Ac..F(min(FNum,8)-1)`，与主进程同一份 `read_fans`）广播 `{"type":"fans","fans":[…]}`；
  - SMC 连接**每线程长期持有一条**（每 tick 重开会在十几分钟内泄漏内核 SMC client 饱和后全 hang，补27c）；
  - socket `/var/run/vitals-helper.sock`（0666），多客户端广播，newline-delimited JSON；**阻塞写**（nonblocking 下客户端内核缓冲一满 WouldBlock → 客户端被静默踢掉 = 功耗冻住盲窗的根因，补26）；
  - 攻击面：只 spawn powermetrics、只读 SMC key、只绑固定 socket，不开 shell。
- **安装**（About 一键）：osascript `with administrator privileges` 弹一次密码 → 二进制拷 `/Library/PrivilegedHelperTools/vitals-helper`（root:wheel 755）+ 写 `/Library/LaunchDaemons/com.vitals.helper.plist`（RunAtLoad+KeepAlive，plist 走 base64 过 osascript）+ `launchctl bootstrap` + kickstart。升级 Vitals 后需"重新安装"换新二进制。
- **App 侧消费**（`collectors/power.rs` PowerManager）：socket 存在 → 连接并读；**连接存活 ≥10s 才算成功**（短命/EOF 立刻判失败落子进程兜底；读 watchdog 10s 静默判死）；失败 → `sudo -n powermetrics` 子进程；每 60s 或 poke（装好 sudoers/助手）重试。断连时清掉助手给的风扇/board_w，不抱旧值当实时。
- **powermetrics 行解析**（`parse_line`，有单测）：大小写不敏感（实测 macOS 27 输出 "CPU Power: 3233 mW" 大写 P）；功率单位按行内 mW/W/uW 认；簇频率按簇名首字母归类（P0/P1 取大、**每采样块重置**，跨块取 max 会让频率只升不降）；"GPU HW active residency" → GPU 利用率；"CPU Speed Limit" → throttled（块头重置）。

### 4.2 SMC：80 字节 Message ABI

macOS 27 真实客户端 ABI（Stats 的 84 字节 `SMCKeyData_t` 多一个 padding 导致 command/result/bytes 全错位 → 0xE00002C2）：

```
key@0(LE u32)、version[6]@4、limits[4]@12、info{size@28,type@32,attr@36}、
result@40、status@41、command@42、index@44、bytes[32]@48
```

selector 恒 2。读一个 key 两遍：`command=9 GET_KEY_INFO` 取 info.size/type 回填 → `command=5 READ_BYTES` 取 bytes；校验 `kr==0 && len==80 && result==0`。枚举：`#KEY` 取总数，`command=8 READ_INDEX` 取第 i 个 key 名。解码 `flt `(4B float LE)/`ui8 `/`fpe2`(=(256·b0+b1)/4)。公开佐证：symaira-cockpit #185（M4/macOS 27）、onepluspad-2pro libSMC（P3 补25）。key info 缓存后每次读只需一次 struct call。

### 4.3 风扇降级链

1. 用户态 SMC `FNum`+`F{i}Ac`（真实，`inferred:false`）→ 2. 助手广播（同上，root 冗余）→ 3. SMC 明确没有 `FNum` 键，或 `FNum=0`（Some(空)）= fanless，任何机型藏卡 → 4. 都没有：按 CPU 温度推断两条风扇（40°C 起转，55–75→3800，75–95→5200，>95 封顶 5800；压力 fair/serious/critical +700/+2000/+3500，上限 6000，`inferred:true`）→ 5. SMC 整个读不到时，设备树产品名含 `MacBook Air` / `MacBook Neo` 或命中无风扇机型名单（`FANLESS_MODELS`）当 fanless。0 rpm 是真实读数（idle 停转），不是缺数据。

---

### 4.4 机型适配（M1 – M6）

只在一台 M5 Max Mac Studio（Mac17,14，macOS 27.2）上实机验证过；其余机型照公开的实机数据适配并写成测试用例。原则是读系统报告的，不按机型查表。

| 芯片 | 核心（sysctl 名） | CPU 序号排列 | 依据 | 状态 |
|---|---|---|---|---|
| M1 / M2 / M3 / M4（基础款、Pro、Max） | Performance + Efficiency | E 在前、P 在后 | iSMC 实机数据、公开 powermetrics 原文 | 按公开资料适配，未实机验证 |
| M1 Ultra / M2 Ultra | Performance + Efficiency | 每个 die 各一段 E：M1 Ultra 是 CPU 0–1、10–11 为 E | iSMC 实机数据（M1 Ultra）；M2 / M3 Ultra 的具体序号没找到公开资料 | 同上；设备树读得到就按设备树 |
| M5（基础款） | Super + Efficiency（macOS 26.3.1 之前叫 Performance） | E 在前 | 公开 sysctl / powermetrics 原文 | 按公开资料适配，未实机验证 |
| M5 Pro / M5 Max | Super + Performance，**没有 E 核** | Performance 在前、Super 在后 | **本机实测（Mac17,14，M5 Max，macOS 27.2）**；M5 Pro 有公开 powermetrics 原文 | ✅ M5 Max 已验证 |
| M5 Ultra | Super ×12 + Performance ×24 | 未知 | 只有 Apple 新闻稿；SMC `PSTR`/`PDTR` 恒 0 有公开 dump | 未验证；板级功率走 `PD0R` |
| M6 | **三级**：Super ×2 + Performance ×4 + Efficiency ×6 | E 0–5、S 6–7、P 8–11（不按性能排） | Stats issue 里贴的 ioreg、iSMC 实机数据；powermetrics 文本没有公开样本 | 按公开资料适配，未实机验证 |

各层怎么做到不依赖机型：

- **核心拓扑**（`cpu.rs`）：`core_types_from_dt` 把设备树每个 CPU 的 `cluster-type` 配到 sysctl 的 perflevel，按 `logical-cpu-id` 切成连续段。同一级可以有多段（Ultra），段的顺序可以不按性能（M6）。`CoreType` 列表就是这些段；`level_util` 按级别跨段求均值。
- **簇频率**（`power.rs`）：解析簇头时记下当前簇，后面的 `CPU n frequency` 行归它，得到 CPU 序号 → 簇。`level_freq` 取某一级所含 CPU 所在各簇的最大频率。没有 `CPU n` 行时才回落到簇名首字母 = 标签。
- **三级核心**：`CpuMetrics.l2_residency` / `freq_l2_mhz`，历史列 `cpu_l2_res` / `cpu_freq_l2`（启动时缺列自动补），两级机型上为空。
- **前端**（`cores.ts`）：一种核心一个分组，分组记的是 CPU 序号列表（`indices`）而不是起止位置；逐核标签在类型内跨段连续编号。
- **排查工具**：`vitalsd --probe` 打印以上每一步的输入和结论。

已知缺口见 [REFERENCE.md](REFERENCE.md) "机型适配"。

## 5. 服务与网络暴露

### 5.1 端口 / 绑定 / LAN

- 默认 8787，config 可改。
- 默认绑 127.0.0.1；`--lan`（仅本次进程，`AppState.lan_override`）或 `POST /config {"lan_enabled":true}`（持久化）→ 绑 0.0.0.0 + 注册 mDNS。listener 生命周期任务每秒检查 (lan, port) 变化重绑；bind 失败睡 1s 重试。
- **LAN 开关在 About 页**（"服务与访问"卡，`POST /config {"lan_enabled"}`）。补28 用户要删的是托盘菜单里的两项，About 里的被一并误删，第二十九轮恢复；托盘菜单仍只有 打开 / 退出。自启没有界面开关（Tauri command `toggle_lan`/`install_autostart` 还在，前端不调）。
- **关闭必须真的关**：重绑只停掉 accept，已建立的连接各有自己的任务，会继续活着。所以 `require_auth` 对非 loopback 请求先问 `AppState::remote_allowed()`（`lan_effective() || --bind`），否 → 403；`handle_ws` 对远程流逐帧再问一次，否 → 关闭。
- **开关的三种状态**：关；开（持久化）；开但 `lan_persisted=false`（本次进程带 `--lan`）→ 开关置灰并说明。页面不是从 loopback 打开时，关闭前 `confirm`（关掉等于把自己踢下线）。
- mDNS：`_vitals._tcp`，instance "vitals"，target **固定 `vitals.local.`**（机器 hostname 千奇百怪，About 对外承诺的就是这个名）；跟踪 (lan, port) 变化重注册。

### 5.2 鉴权与登录

- **访问 token 是一张列表**（`config.tokens`，每项 `id` / `name` / `token` / `created`）。每个 token 是 32 个随机字节（`OsRng`，256 位）的 base64——URL 安全字母表、不带填充，43 个字符；选这个字母表是因为 token 要放进 `?token=` 登录链接。首次启动生成一个（名字 Default）。**明文存 config.json（0600），不进 Keychain**。旧版本的单个 hex token 加载时并进列表（`adopt_legacy_token`），继续有效直到被轮换 / 删除；`config.json` 里旧的 `token` 字段仍然写出第一个 token，供旧脚本读。
- **列表为空 = 谁也进不来**（不是关闭鉴权）。
- 统一中间件 `require_auth`：`/api/v1/*` + `/metrics`。`AppState::trusted(addr)` = loopback 且没有 `--require-token`；不受信任的请求要带任意一个有效 token（`?token=` / `Authorization: Bearer` / `X-Vitals-Token`），比较用常数时间（`config::same_secret`），命中后记下最近使用时间。例外：`POST /api/v1/annotations` 中间件放行，handler 自查 body `token`。
- `GET /api/v1/auth` 不鉴权：告诉页面“你带的 token 对不对”，以及登录页需要的 `theme` / `color_scheme` / `language` / `local` / `lan`——只有这六项，别的什么都不给。带了错的 token 时睡 400 ms 再答（拖慢猜测）。
- **token 管理只在本机**：`/api/v1/tokens`（GET 列出、POST 生成，最多 32 个）、`/api/v1/tokens/{id}/rotate`、`DELETE /api/v1/tokens/{id}` 一律要求请求来自 loopback，远程设备带着有效 token 也是 403。配置接口（`/api/v1/config`）的响应和 patch 里都没有 token。
- **轮换 / 删除立刻生效**：HTTP 请求下一次就 401；WebSocket 连接记着自己是用哪个 token（id + 值）进来的，每推一帧前查一次 `token_alive`，不在了就断开。
- **前端**：`App` 挂载时先问 `/api/v1/auth`，状态存在 store 的 `auth`（`checking` / `ok` / `login` / `unreachable`）。不是 `ok` 就只渲染 `Login`，不取快照、不连数据流。`?token=` 进来的 token 存下后立刻用 `history.replaceState` 从地址栏抹掉；勾了“保持登录”存 `localStorage`，否则存 `sessionStorage`。任何请求 401 → 清掉 token、回登录页并提示“token 已失效”。登录页用 `/api/v1/auth` 给的风格和语言，所以和桌面一致。
- `--require-token`：本机请求也要 token。给放在反向代理后面的部署用（那时所有请求都来自 loopback）；测试也靠它在回环地址上走完整套远程流程。
- 明文 HTTP，LAN 暴露只适合可信网络。

### 5.3 API

```jsonc
// GET /api/v1/snapshot —— 全量 + history{window_s:300, step_s:1, series}
//   series = DEFAULT_SERIES（ring.rs）+ 逐盘 disk.<bsd>.read_mbs/write_mbs
{
  "ts": "...", "ts_ms": 0,
  "device": { "model": "Mac15,9", "chip": "Apple M3 Max", "cores": {"p":12,"e":4},
              "core_types": [{"label":"E","name":"Efficiency","count":4,"level":1}, …],
              "ram_gb": 64, "os": "macOS 27.3.1", "uptime_s": 0,
              "serial": "...", "computer_name": "...", "os_build": "...",
              "storage_total_gb": 0, "storage_free_gb": 0,
              "display_w": 0, "display_h": 0, "refresh_hz": 120,
              "filevault": "Off" },
  "cpu":  { "util": 0.42, "per_core": [0.31, …], "p_residency": 0.61, "e_residency": 0.23,
            "package_w": 8.4, "board_w": 16.2, "temp_c": 54.2, "load": [3.4,3.5,3.3],
            "freq_p_mhz": 3997, "freq_e_mhz": 2525, "throttled": false,
            "proc_count": 412, "thread_count": 1800 },
  "gpu":  { "util": 12.8, "power_w": 1.4, "temp_c": 48.0 },
  "ane":  { "util": null, "power_w": 0.07 },
  "mem":  { "used_gb": 18.2, "total_gb": 64, "pressure": "normal", "swap_gb": 0,
            "compressed_gb": 0, "wired_gb": 0, "app_gb": 0, "cache_gb": 0, "purgeable_gb": 0,
            "pagein_ps": 0, "pageout_ps": 0, "bw_read_gbs": null, "bw_write_gbs": null },
  "disk": { "read_mbs": 1.2, "write_mbs": 0.3,
            "devices": [{"name":"disk0","display_name":"Macintosh HD","read_mbs":0,"write_mbs":0,
                         "size_gb":1000,"free_gb":500,"external":false}] },
  "net":  { "en0": {"rx_mbs":0.4,"tx_mbs":0.1,"rx_err_ps":0,"tx_err_ps":0,"rx_drop_ps":0,"tx_drop_ps":0} },
  "battery": {"pct":0.82,"charging":false,"cycle_count":null,"temperature_c":null,"present":true,
              "health_pct":91,"rate_w":12.3,"time_min":180},
  "fans": [{"name":"Fan 0","rpm":1356,"inferred":false}],
  "temps":[{"name":"PMU tdie1","temp_c":54.2,"group":"cpu"}],
  "selfmon": {"cpu_pct":1.2,"rss_mb":80},
  "collectors": [{"name":"cpu","status":"ok","detail":"…"}],
  "thermal": "nominal",
  "ssds": [{"bsd":"disk0","model":"APPLE SSD AP1024Z","serial":"…","fw":"…","temp_c":31,
            "pct_used":2,"available_spare":100,"poh":1147,"tb_read":73.7,"tb_written":57.9,
            "media_errors":0,"critical_warning":0,"overall":"PASSED","life_pct":98}],
  "processes": [{"pid":1,"name":"…","cpu_pct":12.3,"mem_mb":500,"disk_read_mbs":0,"disk_write_mbs":0}],
  "wifi": {"ssid":"","rssi":-43,"tx_rate_mbps":720,"channel":48},
  "tcp_established": 40,
  "history": { "window_s": 300, "step_s": 1, "series": { "cpu.util": [0.4, …] } }
}

// WS /api/v1/stream —— 每帧 = Frame（Snapshot 去 device/collectors/tcp/history）

// GET /api/v1/history?series=cpu.util,cpu.core.0,temp.PMU tdie1,disk.disk0.read_mbs&from&to&step=auto
//   档位：范围≤24h 且窗口末端在 24h 内 → 1s；否则 90d 内 → 1m；否则 5m。
//   step=auto → ~600 点/序列，不低于档位粒度。返回 {step_s, series:{name:[[ts,v],…]}}

// GET /api/v1/annotations?from&to   → [{id,ts,text,tags,region_from,region_to,kind}]
// POST /api/v1/annotations {ts,text,tags,region_from,region_to,token?}  → kind 恒 "manual"
//   旧库 kind='alert' 行不再返回。

// GET /api/v1/config → {port, lan_enabled(生效值), lan_persisted, token, powermetrics_enabled,
//                       autostart(信息), lan_url, mdns_name, running, started_ms, build,
//                       hidden_cards, card_order, panel_order, panel_hidden, gauge_order, gauge_hidden, card_sizes, custom_series,
//                       tray_readout, tray_popover, theme, color_scheme, dock_icon, log_retention_days, cpu_display_mode, rev}
// POST /api/v1/config 同上子集 patch；autostart 另触发 LaunchAgent install/uninstall

// GET /api/v1/export?series&from&to&format=csv|json&filename
// GET /api/v1/collectors · GET /api/v1/device
// POST /api/v1/power/sudo {enable} · POST /api/v1/helper/install · GET /api/v1/helper/status
// POST /api/v1/client-log（text/plain JSON）
// GET /metrics（Prometheus 0.0.4 文本）
// GET /api/v1/smart/{bsd} → 单盘设备报告缓存，未采集到时为 null
```


### 5.4 注释与事件（告警已删）

v0.4 设计的七项阈值状态机（CPU 温度/内存压力/功耗/SSD 温度/SSD 健康/电池健康/CPU 节流）+ 原生通知 + webhook/Bark/ntfy + 静默窗口，在 round 2 squash（681a6db）中整体删除。现存的事件面：

- **手动注释**：展开视图 Cmd+click 加点、Cmd+drag 加区域；`POST /annotations`。
- **系统注释**：启动时 uptime < 1h → 写一条 `kind=service` 重启注释（仅一次，无持久化启停事件）。
- **事件页已删**（用户反馈 2026-12-29：注释时间线没用）：顶栏按钮、Events 视图、About 入口全部移除；注释只以图上垂直线 / 区域阴影呈现。
- 图上垂直线/区域阴影渲染保留（数据源只剩上面两类）。

没有 LAN 开关切换注释（v0.4 设计里有，从未实现对应代码路径）。

### 5.5 存储

- `vitals.db`：`samples_1s/1m/5m` 三张同构宽表（ts 主键，~47 列 + per_core/temps/disks JSON blob）；`annotations`。旧库走幂等 ALTER 迁移。
- `insert_sample`：按 SMC 编号存储风扇转速（fan_rpm、fan1_rpm 到 fan7_rpm），各档独立求均值。序列 fan.0.rpm 至 fan.7.rpm，fan.rpm 兼容第 0 路，旧库新增列为 NULL；ssd_temp/pct_used = 全盘 max；net rx/tx = 接口和；disk d0/d1 列 = 前两盘（逐盘全量在 disks blob）。
- `compact(retention_days)`：>24h 的 1s 折进 1m（AVG）；>retention 的 1m 折进 5m；三张表超 retention 全删。每小时一次（tick 循环内 spawn_blocking）+ `--compact` 手动。

---

## 6. 前端（Strata 复刻）

### Monitor 页

统一 4 列网格；界面默认英语。macOS 的 Language / 语言菜单修改配置 language（en 或 zh），切换时通知 WebView 刷新文案。默认卡序 `cpu / mem / gpu / power / temp / fan / disk(→逐盘展开) / net / battery / proc`，默认大小 cpu/mem/gpu=大（2 列），其余小。电池/风扇条件显示。自定义序列卡追加在末尾。

```
┌──────────────────────────────────────────────────────────────┐
│ Vitals.   [5m] 15m 1h 6h 24h 7d 30d 自定义    ⚙   │
├──────────────────────────────┬──────────────────────────────┤
│ ◔ CPU                        │ ▤ 统一内存   18.2 / 64 GB     │
│  42 %  P 61% E 23%  8.4 W 54 °C │  [App|Wired|压缩|缓存 分解条]  │
│  load 2.5 · P 3.60 GHz        │  压力 normal · swap 0        │
├──────────────┬───────────────┼──────────────┬───────────────┤
│ GPU   12.8 % │ 功耗  16.2 W   │ 温度  54 °C  │ 风扇  1356 rpm│
├──────────────┼───────────────┼──────────────┼───────────────┤
│ Macintosh HD │ 网络 ↑0.4 MB/s│ 电池  82 %    │ 进程  412 个  │
│ 500 GB 可用   │ Wi-Fi -43 dBm │ 充电中 12 W   │ Top: …       │
└──────────────┴───────────────┴──────────────┴───────────────┘
```

- **卡片交互**：每个界面显示哪些卡片、什么顺序在设置页“卡片”的三张列表里定（见下“三个界面的卡片清单”；卡片上没有隐藏入口）；CPU 卡 ⋯ 菜单是四种显示模式；整卡拖拽排序（指针事件自实现——WKWebView HTML5 DnD 的 drop 根本不触发；FLIP 换位动画带门控，否则 1Hz 刷新会误判位移）；右下角手柄拖大/小/特大三档（跟手缩放 + 落档占位指导，档位持久化 `card_sizes`）。
- **大数字取值链**：最新 WS 帧（≤3s）→ snapshot（REST 轮询）→ 默认值。
- **GPU 卡**：大数字 = 利用率（powermetrics GPU HW active residency，需特权助手/免密 sudo）；利用率图固定 0–100%，每 20% 一条网格线。无利用率时回退到功耗或温度，使用对应单位。展开视图分开显示利用率、功耗和温度，GPU 利用率已是百分数。
- **CPU 和 GPU 卡**均在主行末尾用 12px 次要文字显示功耗和温度，缺测项省略。CPU 卡在总利用率旁以次要文字显示各集群利用率，按 perflevel 排列。小卡空间不足时只留 S、P、E 等类型字母。
- **功耗卡**主值为整机板级功率（SMC PSTR），缺失时显示 SoC 合计并调整主线标签；单位 W 跟在主值后面（与 CPU / 内存卡一致），不写在标题里。CPU、GPU、ANE 在主值旁使用集群样式的次要文字，与主值同单位，≥100 时不带小数；卡片宽度 ≤250px 时分项标签移到各自数字上方。
- **温度卡**CPU 与 GPU 读数并排，之间只留间距、不放分隔点。前风道（TaFL、TaFR）和后风道（TaRL、TaRR）的有效读数均值用 12px 次要文字同行显示，单位 °C 跟在每个读数后面，标题不带单位；读数 ≥100 时不带小数，给单位留位置。副行保留异常热状态和可用的电池温度。风道键按 [iSMC 映射](https://github.com/dkorunic/iSMC/blob/master/smc/sensors.go#L102-L105) 白名单读取，悬停显示各测点。
- **风扇卡**各路转速并排，之间只留间距、不放分隔点。实时、历史、展开、导出均按物理编号区分，奇数编号用虚线，以便重合时辨识。
- **sparkline**：手写 SVG，≤300 点；默认 5m，主界面预设每 3 秒从 `/api/v1/history` 取当前窗口，自定义区间固定。速率动态单位（KB/s→MB/s→GB/s）。非负量（功耗/转速/速率/进程数）纵轴**从 0 起**（sparkline `yFloor=0` 固定轴下限；展开视图对应 block `zeroBase`）；CPU / GPU 利用率固定 0–100%；电池固定 0–100%；温度/内存按数据自动。
- **逐盘卡**展开后按 BSD 名请求该盘的完整 SMART 缓存。报告使用 Arc 共享，跳过 WS 和快照序列化。按盘名（不按序号）join SMART 与 IO；新插盘接在最后磁盘卡后；失败着色只看盘自己报告的（SMART FAILED / critical_warning / media_errors / 寿命 ≤5%）。

### CPU 卡显示模式（`cpu_display_mode`）

| 模式 | 图形 | Y 轴 |
|------|------|------|
| `total`（默认） | 单线总利用率 | 固定 0–100% |
| `type` | 每核心类型一张均值图（上下排） | 各图 0–100% |
| `core-type` | 每类型一张逐核重合图 | 各图 0–100% |
| `core-all` | 每核一张细图（卡内滚动 list） | 每行 0–100% |

只有 `core-all` 强制 CPU 卡特大档（双倍高度）；其余三种模式用卡片自己的档位，单倍高度和特大档是同一个版面——几张图上下排、各带纵轴，图的高度随卡片伸缩（一度做成过单倍高度时左右并排，用户否掉了：缩小不应该换版面）。菜单项的名字不带括号说明：总利用率 / 分核心类型 / 逐核心·分类型 / 逐核心·全部。核心分组来自服务端 `device.core_types`（不写死 P/E）。历史模式逐核走 `cpu.core.<i>` blob 序列。

### 展开视图（uPlot）

拖拽 zoom（`hooks.setScale` 回写顶栏时间范围，全卡片跟随）、双击重置全范围、共享 crosshair（All 模式）、legend min/max/mean、annotations 垂直线+区域阴影、Cmd+click 加点 / Cmd+drag 加区域、导出 CSV/JSON；操作提示只在弹窗底部一行。每卡内容块（2026-12-30 清理过，标题不带实现术语）：CPU = 利用率 / 各核心类型利用率 / 平均负载 / 各核心类型频率 / 逐核热力图；内存 = 已用+交换 / 分解 / 压力色带；温度 = CPU+GPU；功耗 = 整机 / 芯片分项；GPU = 利用率 / 功耗 / 温度；电池 = 电量 / 充放电功率 / 充电状态色带；硬盘 = 读写 + SMART + 容量；进程 Top 表、网络逐接口表。删掉的：对比上一周期、热力图 7d / 24h 切换（按钮背后的状态从没被读过，本来就不起作用）、CPU 的温度 / package 功耗混合图（°C 和 W 共用一根轴，且与温度卡、功耗卡重复）、内存压力折线（和色带重复）、换页速率、热状态阶梯图、电池图里的充电 0/1 线和健康度、打不开的 `ane` / `disk` / `ssd` / `capacity` 定义。CPU 展开 = 逐核热力图（240 列，长区间每列聚合变粗，视觉密度问题非数据问题）。

### 卡片菜单（“⋯”）

`Card.tsx::CardMenu`。菜单用 React portal 画到 `<body>` 下，`position: fixed`，位置由按钮的矩形算出（贴右下角；下面放不下就向上翻，类名 `up`）。这样它不在任何卡片的层叠上下文里——卡片有 `overflow: hidden`、图表有自己的层，以前菜单画在卡片里面会被裁掉或者被图表盖住。页面滚动 / 窗口改大小时菜单跟着按钮走，按钮滚出视野、点别处、按 Esc 收起。打开期间按钮带 `open` 类。各风格只管长相：选择器是 `:root[data-theme] .card-menu-pop`（不能带卡片祖先），不设定位和层级。`tests/ui_fixture.mjs::menuOnTop` 在菜单范围内取 25 个点，每个点最上层的元素都得是菜单自己。

### 图表悬停提示框

`Sparkline.tsx::SparkTip`。和卡片菜单同一个做法：portal 到 `<body>`，`position: fixed`，`z-index: 80`。以前它是图表里的绝对定位元素：同一张卡里上下几张图时，上面那张图的提示框会被下面那张图压住；菜单栏面板里卡片又窄又矮，提示框还会被下一张卡盖住、被卡片边缘裁掉。位置在光标右上方，右边放不下翻到左边，上下夹在视口里（先隐藏着量出尺寸再摆）。页面滚动 / 窗口改大小时收起。`tests/ui_fixture.mjs::onTop` 检查它每个点都在最上层。

### 拖拽排序与换位动画

`Monitor.tsx` + `motion.ts`。

- 格子（`.grid-item`）留在网格里当落点，里面的卡片浮起来：每帧朝光标靠近一截（时间常数 50 ms，有一点惯性），按横向速度定倾角（±6° 以内，停下来回正）。
- 光标移到别的卡片上就换位（乐观序）。版面一变，每张卡从“刚才看上去的位置”用**弹簧**滑到新位置：Web Animations，关键帧由阻尼弹簧采样得到（`motion.ts::spring`）；离落点近的先动、远的延后最多 70 ms。
- “刚才看上去的位置”在动画进行中 / 拖动中每帧记录（`trackRects`），所以让位被下一次换位打断时从当前位置接着走，不会先跳回格子。
- 松手：卡片从手里的位置、倾角、放大量用同一根弹簧落进格子。Esc 取消：顺序退回，被拖的卡片从手里的位置滑回原格子。调大小松手：卡片保持手里的尺寸直到新档位生效，再弹到档位尺寸。
- 弹簧手感按风格定（`--reorder-stiffness` / `--reorder-damping`）：金属最硬（380 / 36），樱花粉最弹（250 / 17）。
- **进场动画只播一次**：换位时 React 会挪动卡片的 DOM 节点，浏览器会把被挪节点的 CSS 动画从头再播（让位的卡片闪一下再淡入）。进场播完（或一开始拖）就给 `.grid` 加 `entered`，据此关掉卡片的进场动画。页面刚打开、版面还在定型的那一会儿（配置和硬盘列表陆续到）卡片不滑，直接出现在该在的位置。
- 系统开了“减少动态效果”：不跟手延迟、不倾斜、不滑，直接到位。

### 附加指标卡

`web/src/series.ts` 是唯一的目录：每个指标的服务端序列名、中英文名、单位、分组、小数位、纵轴范围、状态文字。设置页的选择器和主界面的卡片都从这里取，所以卡片标题是“整机功耗”而不是 `power.board_w`，数值带单位，利用率换算成百分比，状态类（内存压力、热压力、是否降频）显示文字。按核心层级命名的序列（`cpu.p_residency` = 第 0 级）显示成本机的叫法（“S 核利用率”）。每把风扇一项（`fan.rpm` 是第一把，沿用老名字；其余 `fan.N.rpm`）。本机没有的硬件（风扇、电池、第三级核心）不列，选过的也不出卡。

### About 页（五卡）

本机配置（见下）/ 外观与菜单栏（明暗跟随系统 + 浅色 / 深色、Dock 图标、菜单栏读数、菜单栏面板；`IS_LOCAL` 才显示）/ 服务与访问（保留时长、局域网访问、端口、LAN 地址、mDNS、访问 token 列表——`IS_LOCAL` 才显示；用 token 登录的设备这里有“退出登录”）/ 卡片（主界面卡片 chip + 按类别分组的附加指标卡 chip，同一种点选）/ 采集器诊断（collector 行 + power 授权按钮 + 助手状态/安装 + 自身占用 + 版本）。用词：macOS 顶上那一条一律叫“菜单栏 / Menu bar”；开关用名词命名。

本机配置的行：名称、机型、机型标识、型号、序列号、芯片、CPU 核心、图形处理器（核心数 · Metal 版本）、统一内存（容量 · 类型 · 厂商）、存储、内置硬盘型号、每块显示器（名字 · 物理分辨率 · 刷新率）、系统、内核、固件、网络名称（Bonjour 主机名）、开机时间、运行时间、FileVault、系统完整性保护、激活锁；有电池时加循环次数和健康度。毫秒级能拿到的（sysctl / IORegistry）在 `device_info()`；要起子进程的（`system_profiler -json` 的硬件 / 显示 / 内存三类、`csrutil status`、`scutil`、`fdesetup`）在后台的 `device_details()`，每条命令 20 秒超时，取到后并进快照。读不到的行不显示。

### 手机 / 平板（经局域网访问）

同一个 bundle，纯 CSS 断点，无单独的移动端代码路径。

- **网格**：>900px 四列；561–900px 两列（手机横屏、平板）；≤560px 单列，三档大小等宽，特大档仍两倍高。
- **顶栏**（≤640px）：品牌 + 设置按钮在首行，时间预设独占第二行、单行横向滑动。
- **展开视图**（≤640px 宽或 ≤480px 高）：占满整屏，关闭行 `position: sticky` 钉顶。uPlot x 轴按标签宽度给最小刻度间距；宽度 <520px 时标签改 24 小时制、整分省秒（"10:01:00 PM" 放不下）。
- **触屏**（`hover: none` / `pointer: coarse`）：卡片 ⋯ 菜单常显；缩放手柄和"拖拽 zoom / Cmd+点击"提示收起；点按目标加大；输入框字号 16px（iOS 聚焦不放大整页）。拖拽排序与大小调整基于鼠标事件，触屏上不触发——布局在 Mac 上调，手机沿用同一份 config。
- **About**：网格列用 `minmax(0, 1fr)`（`1fr` 的下限是内容最小宽度，会把卡片撑出视口）；诊断区 ≤640px 单列。
- **复制按钮**：LAN 上是明文 HTTP，不是安全上下文，`navigator.clipboard` 不存在 → 退回选中输入框 + `execCommand('copy')`；都失败就不显示"已复制"。
- **安全区**：`viewport-fit=cover` + `env(safe-area-inset-*)`，顶栏 / 主区 / 展开视图让开刘海和底部横条。

### 视觉规范

- 颜色按语义：绿 `#10b981` 利用率/功耗/内存/电池/风扇，琥珀 `#d97706` 温度，蓝 `#3b82f6` IO；crit 红 `#ef4444` + 图标（不仅靠颜色）。
- 页面底 `#0c0d0f`，卡片 `#16181b`，圆角 16px；主题默认 dark。
- 技术栈：React 19 + Vite + TS + zustand（单 store，时间范围是唯一全局状态）+ uPlot；无重框架。

### 界面风格（`config.theme`）

上面的规范是默认风格 `classic`。另有五套，按设计语言命名（`metal` 经典金属、`frosted` 毛玻璃、`glass` 液态玻璃、`skeuo` 拟物、`pink` 樱花粉；旧名 `aqua` / `macos27` / `ios5` 由 `config::canonical_theme` 映射到 `metal` / `glass` / `skeuo`，已删除的 `web` 映射到 `classic`）。默认风格自己的加强部分在 `themes/classic.css`（环境光、卡片光泽与分层阴影、图标底块、分段槽、绿色渐变选中项），原生菜单"外观 / Appearance"里切换：

| `theme` | 设计依据 | 要点 |
|---|---|---|
| `glass` | Liquid Glass | 五色壁纸（蓝、紫、青、粉，深色加靛蓝、浅色加暖黄）透过半透明卡片，每张卡片染上不同的色；卡片有渐变折射描边（`::before`）、顶部内发光、底部透镜阴影，悬停时一团跟着指针的柔光（`::after`，见下“液态玻璃的悬停高光”）；没有实心顶栏，时间范围是浮着的玻璃胶囊、选中项是一片透镜，设置按钮是玻璃珠；圆角 24px；系统色；SF Pro；动效带弹性，卡片 / 弹层 / 菜单从模糊里凝出来（卡片只动透明度和 filter，位移留给换位动画） |
| `metal` | OS X Lion（10.7） | 工具栏和标题栏是带细颗粒（SVG 噪点）的金属渐变 `#e4e4e4 → #b4b4b4` 加白色浮雕字；主区域是 Lion 窗口内容区的浅灰 `#ededed`（亚麻布在 Lion 里只在窗口后面，不用）；按钮是灰白渐变小圆角，选中是压下去的深灰，默认动作是蓝色并且会呼吸；滚动条用系统的。卡片是"非活跃窗口"（浅色标题栏，用负 margin 顶到卡片边缘，内容区宽度不变），悬停变成"活跃窗口"（深一档的金属经 `::before` 淡入）。展开视图是活跃窗口，`.close-row` 变标题栏，只有红色关闭按钮。字体全部是 Lucida Grande + 黑体-简。颜色全部走 `metal.css` 顶部的变量；深色（石墨灰，Lion 没有深色模式，自己设计的）在 `@media (prefers-color-scheme: dark)` 里只改变量，造型一条规则都不重写 |
| `frosted` | OS X Yosemite – macOS 10.15 | 浓郁的壁纸（浅色：天蓝、紫、金橙、绿、粉；深色：靛、紫、沙丘、青、玫瑰）透过哑光面板：半透明填充 + 细噪点 + 很淡的顶部光泽，**没有**高光描边和反光（和 `glass` 正相反）；顶部 84px 渐变到 `--bg`，和原生标题栏接上；扁平控件，发丝线分段控件配实心蓝选中项；圆角 8px、0.5px 发丝线；Helvetica Neue 超细体数字（大卡 200，小卡 300）；菜单是 Yosemite 系统菜单（5px 圆角、通栏蓝色高亮）；动效平稳不回弹，按下是变暗而不是缩小 |
| `skeuo` | iOS 5 | 光泽蓝灰导航栏（上半截高光）+ 白色浮雕标题；细条纹底；卡片是白色 9px 圆角分组单元格，卡片标题是通栏的蓝灰小标题条（负 margin 做出来，卡片内宽不变）；ON / OFF 滑动开关、带立体边的分段控件（时间预设、浅色 / 深色）、凹槽里的光泽进度条、黑色半透明气泡；Helvetica Neue 粗体数字（中文黑体-简）；展开视图自下滑入，自带导航栏和蓝色“完成”。深色是自己设计的：黑色半透明导航栏 + 深色亚麻布，只换变量 |
| `pink` | 樱花粉 | 粉色波点底、奶粉色 22px 圆角卡片加实心"贴纸"阴影、Fredoka（随包内嵌；中文正文圆体、标题娃娃体）、药丸形控件、粉色渐变选中态、糖果色序列、开关圆钮上有爱心。**没有纯白**：白底用 `--cream`，白字用 `--milk`。动效都带回弹。颜色主题：只有这一种配色，不跟随系统深浅色 |

实现约定：

- **只换样式，不换结构。** 每套风格是一个 `web/src/themes/<name>.css`，选择器全部挂在 `:root[data-theme="<name>"]` 下，改的是 CSS 变量和外观属性；卡片内容区的宽度不动，所以为默认风格调好的各档容器查询对所有风格都成立（`tests/theme_test.mjs` 逐个量）。
- **颜色只有一个出处：CSS 变量。** `--green/--amber/--blue/--red/--violet`（数据序列）、`--accent/--accent-ink`（选中态）、`--grid/--track`（图表）。canvas 和 uPlot 读不了 CSS 变量，统一经 `web/src/theme.ts` 的 `palette()` 取计算值；序列色必须写成 6 位十六进制（要拼透明度）。
- **切换 = 整棵树重新挂载**（`<div class="app" key={theme-scheme}>`）：图表颜色是画的时候读的，重挂最简单也最不容易漏。系统深浅色变化走同一条路。
- **首帧不闪**：上次的风格存在 `localStorage`，`index.html` 的内联脚本在样式表生效前就设好 `data-theme`；服务端配置到手后以配置为准。
- **原生窗口**：标题栏是透明的，露出窗口底色，`apply_window_theme` 按风格和深浅色给它上色，让它和顶栏接上；明暗由 `config.color_scheme`（`auto` / `light` / `dark`）定：`forced_appearance` 算出窗口该固定成哪一种（`pink` 永远浅色，`auto` 不固定），主窗口和面板窗口都 `set_theme`；页面这边 `applyScheme` 把实际的明暗写到 `<html data-scheme>`，所有风格的明暗样式都挂在 `:where([data-scheme="dark|light"])` 上而不是 `@media (prefers-color-scheme)`（`:where` 不加权重，原来的覆盖顺序不变；`index.html` 的内联脚本在首帧前就按上次的设置写好，不闪）。设置页改了以后，页面立即换，原生这一侧靠 2 秒一次的配置轮询跟上（`Settings` / `apply_settings`）。规则：**新风格必须有明暗两套，除非它本身就是一种颜色的主题**（`tests/theme_test.mjs` 按实际画出来的底色和字色亮度检查）。`classic` 不动窗口底色。
- **展开视图不是可管理的窗口**：任何风格下标题栏都只有关闭，没有最小化 / 放大。
- **设置图标按风格画**（`icons.tsx` 的 `SettingsIcon`）：默认是线条齿轮，`metal` 是 Lion 的实心操作齿轮，`frosted` 是 Yosemite 系统偏好设置式的细齿齿轮，`glass` 是 gearshape，`web` 是圆润的线条齿轮，`pink` 是中间有爱心的小花。齿形由 `gear(齿数, 外径, 内径, 齿顶宽, 齿根宽)` 生成。
- **动效**：公共变量 `--t-fast / --t / --t-slow`、`--ease`、`--spring` 定在 `styles.css` 的"动效"一节，风格文件只改变量和关键帧名。展开窗口的 `transform-origin` 由 ExpandedChart 设成被点卡片的中心；关闭先加 `.closing` 放退场动画（150 ms）再卸载。卡片的悬停位移用独立的 `translate / scale / rotate` 属性，不占 `transform`（`transform` 留给拖拽和 FLIP）。`prefers-reduced-motion` 下全部关闭。
- **配置版本号**：`AppState.config_rev` 每次保存 +1，配置响应带 `rev`，每秒的快照带 `config_rev`。页面发现两者不一致就重取配置（失败了下一秒再来），并拒收 `rev` 比手里旧的回包。所有页面（桌面窗口、局域网网页、菜单栏面板）靠这个保持一致，原生菜单发的 `vitals-config` 事件只是让桌面窗口更快一点。
- **拖拽排序**（Monitor.tsx）：格子留在网格里当落点（虚线框），里面的 `.card` 用内联 `transform` 浮起来跟着光标；拖动中直接改乐观顺序 `orderOpt`，其他卡片走 FLIP 滑动；命中判断用每张卡"最终落在哪"（把 FLIP 的 transform 反算掉），否则滑到一半的卡片会被再次命中来回换；拖拽期间每帧判断一次并处理边缘自动滚动；松手时卡片过渡回落点，Esc 取消。
- **Dock 图标与菜单栏图标**：`scripts/make-icons.mjs` 用同一条心电折线画出菜单栏模板图标和每套风格的 Dock 图标（`app/icons/dock/<风格>-<dark|light>.png`，各风格只换底板材质）。App 里 `refresh_dock_icon` 按当前风格和实际明暗用 `NSApplication.applicationIconImage` 换图（风格、明暗设置、系统外观变化时都调）；包里的静态图标是默认风格深色那张，App 没在运行时 Dock / Finder 显示它。`dock_icon = false` 时 `set_dock_visibility(false)`（进程变成 UIElement）：没有 App 菜单栏，所以菜单栏图标的右键菜单里另有一份外观 / 语言（`menu_set` 建两份，`Menus::sync` 一起更新），关主窗口改为收起。
- **缺数据**：`web/src/gaps.ts` 的 `gapThreshold`（中位采样间隔 ×3，至少 +2 秒）。`Sparkline` 把点切成几段各画各的线和面积；`ExpandedChart` 在缺口中点插一个 `null`（uPlot 断线），对齐多条序列时补的空位用 `undefined`（不断线），`spanGaps: false`。服务端采样循环先空采一轮（差分量第一轮是 0，不入库）。
- **三个界面的卡片清单**（`web/src/cards.ts`）：主界面存 `card_order` / `hidden_cards`，菜单栏面板存 `panel_order` / `panel_hidden`，悬浮窗存 `gauge_order` / `gauge_hidden`，互不影响。`availableCards(界面)` 给出本机在这个界面上能有的卡片（没有的硬件不列；主界面一块盘一张卡，另两个界面所有盘合成 `disks` 一张；附加指标卡是 `custom-<指标>`）；`arrange` 按存的顺序排，存的顺序里没有的接在后面（新插的盘挨着别的盘）。一张卡显示与否：在 hidden 里 → 不显示；在 order 里 → 显示；两边都不在（这个界面上的新卡）→ 按界面的默认：悬浮窗只开功耗 / 频率 / 温度 / CPU，主界面和面板除频率卡外都开。每次保存两张表一起写（`listPatch`）：不显示的一定写进 hidden，“两边都不在”才始终等于“新卡”。设置页 `CardLists.tsx` 的三张列表和主界面的拖拽都走这几个函数——主界面拖完存的是完整清单（`withShownOrder`：没显示的卡留在原位），所以列表顺序和主界面顺序是同一份数据的两种读法。旧配置没有面板清单：`Config::load` 把主界面的清单抄一份过去（`adopt_panel_lists`，只做一次），升级后面板里显示的东西不变。面板的合并硬盘卡里不列主界面上关掉的盘。
- **设置页的卡片列表**：一行 = 把手 + 名字 + 开关。鼠标按住整行拖（触屏只有把手能拖，否则手指按在列表上没法滚页面），被拖的行跟着指针、别的行用 0.2s 过渡让位，松手才保存；把手可聚焦，上 / 下方向键移动一行。
- **悬浮窗**：同一个前端加 `?gauge=1`（`panel.ts` 的 `IS_GAUGE`；和面板共用 `IS_COMPACT` 的单列、小卡、只读）。`.app.panel.gauge` 沿用面板的排版，再把每张卡压成两行：标题和读数同一行（读数靠右，放不下从右边截）、下面一张图，116px 高；进程卡和合并硬盘卡保持原样。顶上一行是名字、CPU / 内存一句话和“完整界面”按钮。原生侧 `ensure_gauge`：340×548 的普通窗口（透明标题栏按风格上色，可拖可调大小，不能最小化 / 最大化），`always_on_top` + `visible_on_all_workspaces`，放在主窗口所在屏幕的右上角（`gauge_origin`）。`show_gauge` 收起主窗口、显示悬浮窗；页面排好后把内容高度报给原生一侧，窗口高度跟着卡片数走（`fit_gauge` / `gauge_height`，不超过屏幕可用高度）。
- **页面 → 原生的动作**：页面导航到 `/__panel/<动作>`，原生一侧拦下执行、页面留在原地（`run_page_action`）：`open`、`quit`、`gauge`（切到悬浮窗）、`full`（回完整界面）、`size/<高度>`（只认悬浮窗报的）。主窗口是 `tauri.conf.json` 建的，没法单独挂导航回调，所以用一个插件（`vitals-actions`）的 `on_navigation` 在所有窗口上统一拦。**动作不能在回调里当场执行**（`run_page_action_later`）：回调是 Tauri 拿着插件表的锁、在主线程上调进来的，建窗口也要这把锁，当场建悬浮窗就是主线程自己等自己；而 `run_on_main_thread` 在主线程上调用时是立刻执行的。所以从另一个线程把动作排进事件循环，等回调返回之后再做。`VITALS_TEST_ACTIONS=gauge,full,panel:gauge` 让页面自己依次走这些导航，用来在点不了按钮的环境里验证这条路。页面怎么知道自己在 App 里：App 给自己窗口的地址加 `app=1`（`IN_APP`）；浏览器里顶栏按钮改用文档画中画（`documentPictureInPicture`，里面放一个指向 `/?gauge=1` 的框），没有这个接口就 `window.open` 一个小窗。
- **液态玻璃的悬停高光**：`spotlight.ts` 在 `document` 上挂一个 `pointermove`，把指针在卡片里的位置写进那张卡的 `--mx` / `--my`（一帧最多一次，触屏不管，“减弱动态效果”时不跟）。`glass.css` 的 `.card::after` 是以这个位置为中心的 260px 径向渐变，遮罩让边框那一圈保持全亮、里面只留两成，所以靠近指针一侧的边更亮、内容上只有很淡的一层；只过渡透明度（进 0.35s、出 0.55s），拖动中的卡不显示，面板里减半。原来的扫光动画和悬停时整块换底色（渐变没法过渡，所以是“跳”的）都删了。
- **菜单栏面板的排版**：`.app.panel` 下取消窄卡的“标签在上、数字在下”堆叠，读数一行排开；`IS_PANEL` 时所有 `disk-*` 卡换成一张 `disks` 卡（`.disk-row`：名字 + 可用 / 总量、占用条、读写 · 温度 · 健康度），高度随盘数。
- **菜单栏面板**：同一个前端加 `?panel=1`（`panel.ts` 的 `IS_PANEL`）：没有顶栏，网格强制单列，卡片固定小号且不可拖、不可改大小、不展开；底部三个按钮导航到 `/__panel/gauge|open|quit`，由原生外壳的 `on_navigation` 拦下执行。原生侧是第二个无边框透明置顶窗口（`ensure_panel / toggle_panel / panel_frame`），设置开着时预先建好、左键点托盘图标切换显示、失焦收起；右键仍是菜单。
- `glass` / `frosted` 的卡片不用 `backdrop-filter`：卡片下面是静态背景，模糊了也看不出区别，白白每秒重算。真正的背景模糊只给顶栏、菜单和展开视图。 展开窗口的底色不透明度在 0.9 以上：没有模糊时背后的大数字也不能透上来。

---

## 7. 技术栈

| 层 | 选型 | 备注 |
|----|------|------|
| 服务 | Rust + tokio + axum 0.8（ws）+ rusqlite（bundled, WAL） | tower-http cors 在依赖里但路由未用 |
| FFI | 手写（libc/cty 级 extern），无 bindgen/sysinfo | mach/iokit/cf/dispatch/objc |
| 内嵌资源 | rust-embed（web/dist） | |
| mDNS | mdns-sd | |
| App | Tauri 2（macos-private-api、tray-icon、image-png）+ 补丁版 tray-icon（third_party/） | |
| 前端 | React 19 + Vite 6 + TS 5.7 + zustand 5 + uPlot 1.6 | Playwright 仅 dev 测试 |
| HTTP 客户端 | 无（托盘读数全手写裸 TCP） | 刻意不引 reqwest |

依赖树刻意小：server 14 个直接依赖，无重量级 HTTP/TLS 栈。

---

## 8. 风险与已知缺口

| 风险/缺口 | 等级 | 现状 |
|------|------|------|
| powermetrics 输出格式随 macOS 变 | 中 | 解析大小写不敏感、单位按行内认、缺字段→null；有单测 |
| SMC 私有 ABI 随大版本变 | 中 | 80B ABI 在 M3 Max/macOS 27 实测；symaira 在 M4 佐证；`--probe`/`--probe-hid` 排查工具 |
| 核心索引序假设（E-first）只在 M3 Max 验证 | 中 | 其他机型若反转改 `LOWEST_FIRST` 常量 |
| smartctl 是可选外部依赖 | 低 | 候选路径查找 + system_profiler 降级档 |
| 明文 HTTP + token 可嗅探 | 低 | 默认 loopback；LAN 是显式行为 |
| 未签名 .app | 低 | 本地构建定案，右键打开 |
| Wi-Fi SSID 需定位权限 | 低 | 空串降级（P19） |
| 监控自身占用 | 低 | 自监控可见（About），1Hz 纯差分 |

---

## 9. 里程碑（全部完成，2026-12-29）

M1 采集核心+API+Monitor 页 → M2 深度指标（IOReport 死路后的 powermetrics/SMC/HID 路线）→ M3 Tauri App+LAN+token+mDNS+LaunchAgent → M4 历史全套（三档保留/时间栏/展开图/热力图/注释/导出）→ M5 告警（**已整体删除**，只剩注释+`/metrics`）。R2（FEATURE-ROADMAP）三批完成，实际状态见该文件。