# Vitals 第二轮功能规划（面板与功能缺口）

> v0.1 · 2026-12-28 · 基于第一轮实测状态（README「macOS 27 降级表」、IMPLEMENTATION_LOG 第七轮、web/src/components 实读）
> 范围：Monitor 面板上还缺什么卡、缺什么功能。数据路径全部按 **macOS 27 / Apple Silicon 实测结论** 标注（SMC 已死、IOReport 值 API 已消失、HID AppleVendor 温度可用、powermetrics 需 sudo）。

---

## 0. 现状盘点（第一轮已有）

**Monitor 卡（10）**：CPU、统一内存（大）；GPU、温度、功耗、ANE、磁盘、网络、电池、风扇（小）。
**展开视图**：uPlot 范围图 + 阈值线 + Cmd+click 注释 + zoom 回写顶栏；CPU 展开 = 逐核热力图；内存展开 = 压力 Timeline；电池展开 = 电池 Timeline。
**顶栏**：Live + 5m→30d 预设 + 自定义。
**About**：本机配置 / 服务与访问（LAN/token/mDNS/端口/自启）/ 采集器诊断 + 自监控。
**告警**：温度 / 内存压力 / package 功耗 → 原生通知 + toast + 图上垂直线 + alerts WS。
**Hub**：多机 agent→hub + HubView。**API**：snapshot/device/history/annotations/config/collectors/stream/alerts/hub 代理/metrics/client-log。

---

## 1. 缺失面板（按优先级）

### P0 —— 数据已在服务端/系统里，只差 UI 或薄采集

| # | 面板 | 现状 | 数据路径（macOS 27） | 成本 |
|---|------|------|---------------------|------|
| 1 | **网络 per-interface 分解** | 数据在（`net: BTreeMap<String, IfaceMetrics>`），UI 把 en0/utun/bridge/AWDL 加成一个数 | 无新采集；UI 加小卡或展开视图多序列（utun=VPN、AWDL=AirDrop/侧行，分开看才有意义） | 低 |
| 2 | **内存分解条**（app/wired/compressed/swap） | wired/compressed/swap 字段已有，UI 只有 used 一个数 + 副行文字 | 无新采集；内存卡下加堆叠分段条（dataviz：2px 间隙、单色 ramp），展开视图加 stacked 多序列 | 低 |
| 3 | **负载平均**（load 1/5/15） | 完全没采 | `getloadavg()` 一行 libc；node_exporter 同款 staples | 低 |
| 4 | **热状态**（thermalState nominal/fair/serious/critical） | 没采（DESIGN §4 列了，漏了） | `NSProcessInfo.thermalState`（objc FFI，复用现有 cf/dispatch FFI 基建）；做进温度卡副行 + Timeline 色带 | 低 |
| 5 | **磁盘容量卡** | total/free 只在 About 一行字 | 无新采集（device.storage_*）；小卡：已用/可用 + 展开视图容量 timeline（SQLite 里存每日快照或从 history 推） | 低 |
| 6 | **逐盘 IO 分解** | 磁盘卡只有聚合 read/write | disk collector 的 IOBlockStorageDriver 差分改成 per-device map，UI 展开多序列（内置 NVMe vs 外置盘） | 低 |
| 7 | **风扇全量** | 卡只显示 `fans[0]` | 无新采集；副行列全部风扇 | 极低 |

### P1 —— 需要新采集器，中成本

| # | 面板 | 数据路径（macOS 27） | 备注 |
|---|------|---------------------|------|
| 8 | **进程 Top 表**（CPU/内存/磁盘 IO top10） | `proc_listpids` + `proc_pid_rusage(rusage_info_v6)`：per-proc CPU、内存、`ri_diskio_bytesread/written`；rusage 基建第一轮已趟过（selfmon 同源，栈溢出已修） | htop/Strata 血统的核心面板；TEST-PLAN T8-10 的 stretch 转正 |
| 9 | **CPU 频率（P/E 集群 Hz）** | powermetrics `--samplers cpu_power` 输出每集群当前频率 → 解析；sudo 模式已有（功耗卡同款开关） | 无 sudo 时显示 "—"，与功耗卡同一降级模式 |
| 10 | **GPU 利用率**（现在是死的 "—"） | powermetrics gpu sampler 的 GPU Active Residency % → 解析；sudo 同上门 | 把 README 降级表里的 ❌ 变成 ⚠️（sudo 可用） |
| 11 | **电池健康**（最大容量/设计容量 %） | IORegistry `AppleSmartBattery`：`DesignCapacity` / `AppleRawMaxCapacity`（循环计数同键族，第一轮缺的那个键顺带再试） | 健康 <80% 可进告警规则 |
| 12 | **每块 SSD 温度 + 健康** | 实测零 sudo 可行，详见下方专节 | `smartctl -j` 全量 SMART；无 smartctl 降级 system_profiler 档 |
| 13 | **Swap 独立可见** | 并入 #2 分解条 | — |
| 14 | **内存带宽（DRAM 读/写 GB/s）** | powermetrics `--samplers bandwidth`（"Bandwidth Counters" 段）；**macOS 27 实测**：IOReport DMC/EMF 组与值 API 全死，此为唯一路径；sudo 同功耗卡模式，无 sudo 显示 "—"。注意 `IOMobileFramebufferShim` 的 `GPBandwidth` 是 framebuffer 带宽，别混 | 内存卡副行加 `带宽 读 X / 写 Y GB/s` + sparkline；进 history |

### P2 —— 有价值但非刚需

| # | 面板 | 数据路径 | 备注 |
|---|------|---------|------|
| 15 | **Wi-Fi 链路**（SSID/RSSI/TX rate/信道） | CoreWLAN `CWWiFiClient`（objc FFI）或 SystemConfiguration `CNCopyCurrentNetworkInfo` | iStat 招牌卡；有线时代可隐藏 |
| 16 | **逐核热力图常驻行** | 数据已有（Heatmap 组件现在只在 CPU 展开里） | Monitor 网格下加一条常驻 mini 热力图，负载分布一眼可见；可选开关 |
| 17 | **Bluetooth 设备列表** | IORegistry AppleBluetooth 族 | Stats 同款；小众 |
| 18 | **登录项 / LaunchAgents 列表** | `sfltool`/`launchctl list` + `~/Library/LaunchAgents` 枚举 | 排"开机变慢"时有用 |

### 专节：每块 SSD 温度与健康面板（本机实测，macOS 27.3 / smartctl 7.5）

**实测结论：零 sudo。** `smartctl -j -a disk0` 一次给全每块盘：

```jsonc
// smartctl -j → nvme_smart_health_information_log
{ "critical_warning": 0,
  "temperature": 31,                    // °C，逐盘独立
  "available_spare": 100, "percentage_used": 2,   // 健康度 = 100 - percentage_used
  "data_units_read": 144127750, "data_units_written": 113114288,  // ×1000×512B → TB（本机 73.7/57.9 TB）
  "power_on_hours": 1147, "power_cycles": 300, "unsafe_shutdowns": 17,
  "media_errors": 0, "num_err_log_entries": 0 }
// 同级还有 model_name / serial_number / firmware_version；overall self-assessment: PASSED
```

**采集**：vitalsd 探测 smartctl 存在性（复用 powermetrics 的"可选依赖"模式）；枚举物理盘（disk0/disk1…，排除 sN 分区，IORegistry IOMedia 或 `diskutil list` 来源）；**60s 慢 tick** 跑 `smartctl -j -a diskN`（SMART 与盘温不需要 1Hz），缓存进 Frame/Snapshot：

```jsonc
"ssds": [{ "bsd": "disk0", "model": "APPLE SSD AP1024Z", "serial": "…", "fw": "591.40.3",
           "temp_c": 31, "pct_used": 2, "available_spare": 100, "poh": 1147,
           "tb_read": 73.7, "tb_written": 57.9, "media_errors": 0,
           "critical_warning": 0, "overall": "PASSED" }]
```

**无 smartctl 降级档**：`system_profiler SPNVMeDataType` 给 model/serial/容量/BSD 名/"S.M.A.R.T. status: Verified" 但无数字；逐盘温度退到 HID NAND 传感器（若可映射），否则 "—"。

**UI**：
- 新小卡 **SSD**：主数字 = 盘数或最热盘温度；副行 `model · 健康 98% · 31 °C · 1147 h`；
- 展开视图 = 逐盘表格（Grafana table 风格）：上列全字段 + **逐盘 IO sparkline**（与 #6 逐盘 IO 按同一 BSD name join）；
- 多盘多行；健康状态色：绿（used <50%）/ 琥珀（50–90%）/ 红（≥90% 或 critical_warning≠0 或 media_errors>0）。

**告警**（扩展现有三规则状态机，alerts.rs 同款 warn/critical 语义）：盘温 >70 °C 持续 5min；percentage_used ≥90；critical_warning ≠ 0；media_errors 增量 >0。

**成本**：中低（一个 JSON parser + 一张卡 + 展开表 + 告警规则），与 #8–#11 同批进 R2.2。

---

## 2. 缺失功能（非面板）

| # | 功能 | 现状 | 方案 | 优先级 |
|---|------|------|------|--------|
| 1 | **阈值编辑 UI** | `config.thresholds`（temp_c/package_w）存在但 About 没有编辑入口（TEST-PLAN T10-04 未覆盖） | About 加两个输入框 + 持久化走现有 `POST /config` | P0 |
| 2 | **卡片 hide/show + 排序持久化** | 固定 10 卡网格（T10-05 未覆盖） | 卡片菜单 ⋯ → 隐藏；设置存 config；网格自适应 | P0 |
| 3 | **托盘快速读数** | 托盘只有菜单 | Tauri tray title 显示 `CPU 42% · MEM 18G`，菜单项同步；iStat 式 glanceable | P0 |
| 4 | **历史/注释导出** | 只有 JSON API | 展开视图加 CSV/JSON 下载按钮（`/api/v1/history?format=csv` 或前端拼） | P1 |
| 5 | **注释/事件列表页** | 注释只以图上垂直线存在，没有可浏览的列表 | About 或独立 "事件" 视图：annotations + alerts 合并时间线，可过滤（kind=alert/manual/service/lan） | P1 |
| 6 | **通知渠道扩展** | 只有 macOS 原生通知 | webhook / Bark / ntfy 三选一配置进 config；Beszel 同款思路 | P1 |
| 7 | **Hub 多机同图对比** | HubView 是每机卡片 | host 多选 → 同图叠序列（Grafana 变量复用的硬件版）；每机展开历史 | P1 |
| 8 | **移动端响应式** | 桌面网格，手机（T11-04）未验证 | 单列折叠 + 卡片横滑；底线可用 | P2 |
| 9 | **API 文档页** | 无 | `/docs` 静态 OpenAPI 或手写一页（端点少，成本低） | P2 |
| 10 | **重启自动注释** | 注释 kind 有 service/lan，重启事件未确认 | 启动时检测 uptime 跳变 → 写 `kind=service` 重启注释 | P2 |

---

## 3. 通用 dashboard 标杆补充

对标 iStat Menus / Stats / Netdata / Prometheus node_exporter / Beszel / TG Pro / htop，类别标配但 Vitals 还没列的：

| 层 | 项 | 标杆 | 数据路径（macOS 27） | 优先级 / 批次 |
|----|----|------|---------------------|---------------|
| 网络 | **接口 errors/drops** | node_exporter、Netdata | `if_data` 的 ierrors/oerrors/drops——差分路径第一轮已建，只是没暴露字段 | P1 / R2.2 |
| 网络 | TCP 连接数 / top listeners | Netdata apps | `netstat -an` 快照解析（sysctl `net.inet.tcp` 计数更快但语义粗） | P2 / R2.3 |
| 内存 | **file cache / purgeable 分解** | iStat（app/wired/compressed/cache） | `vm_stat` 的 File-backed/Purgeable；并入 #2 分解条成 app/wired/compressed/cache/swap 五段 | P1 / R2.2（并入 #2） |
| 内存 | page-in/out 速率 | node_exporter | vm_statistics64 的 pageins/pageouts 差分 | P2 / R2.3 |
| 电源 | **充放电速率 W + 预计剩余时间** | iStat 招牌卡副行 | `IOPSCopyPowerSourcesInfo` 的 Amperage/Voltage（→ W）、TimeToEmpty/TimeToFull | P1 / R2.2 |
| 热 | **速度限制 / 节流指示** | iStat、TG Pro | powermetrics "CPU Speed Limit" 标志 + thermalState；节流时卡片/温度卡出"降频中"标记 | P1 / R2.2 |
| 系统 | **进程/线程总数** | htop、macOS 活动监视器 | `proc_listpids` 计数（#8 进程采集器顺带返回） | P0 / R2.1 |
| 系统 | FileVault / 防火墙状态 | （个人仪表盘加分项，标杆无） | `fdesetup status`、`socketfilterfw --getglobalstate`；About 加一行 | P2 / R2.3 |
| 系统 | Time Machine 最近备份 | （同上） | `tmutil latestbackup`；About 一行 | P2 / R2.3 |
| 连接 | **USB/Thunderbolt 设备树** | iStat 招牌面板 | IORegistry IOUSBHost 族枚举 | P2 / R2.3 |
| 连接 | 显示器刷新率 | iStat | `CGDisplayMode` 主显 refresh rate；About 分辨率行补 | P2 / R2.3 |
| ~~控制~~ | ~~"阻止睡眠"开关~~ | — | 只读立场（见追加判断 B）：IOPMAssertion 是系统动作，不做 | 撤 |
| 元功能 | **自定义卡片 / series picker** | Grafana 核心（lite explore） | 从 history 任意序列挑进一张自定义卡；存 config | P2 / R2.3 |

**标杆已覆盖、无需补的**：逐核视图（热力图）、负载、逐接口流量、电池循环、风扇、多机聚合（Beszel hub 对标）、告警状态机+渠道（Beszel 对标）、历史分级（Netdata 对标）、进程表（htop 对标，#8）、托盘读数（iStat 对标）。

### 追加判断（对标表照不出的，我的 opinion）

| # | 项 | 为什么 | 路径 / 批次 |
|---|----|--------|------------|
| A | **离散系统事件总线**：外接盘插拔、睡眠/唤醒、电源插拔、Wi-Fi 切换 | 现在全是连续量；逐 SSD 面板加了之后"disk1 何时插上"这类问题查不到。事件落进事件列表 + 自动注释 | IOKit 通知（IOMedia/MachineKit）+ NSWorkspace 睡眠通知 + IOPS power-source 通知 + SCNetworkReachability；P1 / R2.2 |
| B | **只读立场（用户决定 2026-12-28）**：监控台只观察、不动手 | 无 terminate / eject / Wi-Fi 开关 / 阻止睡眠（IOPMAssertion）等系统动作。配置类写操作（阈值/LAN/端口/注释/静默）属于 dashboard 自身内容，保留 | — |
| C | **告警静默 / 维护窗口** | 现成痛点：跑 TEST-PLAN 压测脚本（cpu_spin/thermal_sox）会疯狂触发通知。Grafana 标配 | config 加 silence 区间 + 一键 mute；P1 / R2.2 |
| D | **时间位移对比**：展开视图叠上一周期（1d/7d offset） | 硬件场景"今天比昨天热吗"；history 多拉一个 offset 区间叠绘，成本近零 | P1 / R2.2 |
| E | **App 模式内嵌 server 崩溃自愈** | headless 有 KeepAlive，App 内嵌的 vitalsd 崩了需要 supervise 循环重启，可靠性底线 | Tauri shell 里 spawn + 重启循环；P1 / R2.1 |
| F | WidgetKit 桌面小组件 | Stats 的 glanceable 层；但要 Swift extension、破坏单二进制纯度 | P2 / 可选 |
| G | Hub 机群 rollup 条（哪台在告警）+ "添加 Mac"向导（agent 命令一键复制） | 多机时 hub 页应一眼见 fleet 健康；装 agent 的 UX 门槛 | P2 / R2.3 |

**明确不加**：ML 异常检测（Netdata 那套，单机过度）、per-app 流量归因（已延后）、风扇控制（macOS 27 SMC 写死路）。

---

## 4. 明确不做 / 延后

- **风扇控制**（写 SMC）：macOS 27 SMC 读已死，写同样死路，无意义。
- **per-app 网络/能耗归因**：需要 NetworkExtension/流量钩子或 powermetrics per-process，复杂度高收益低，延后。
- **Intel 路径**：已定 v1 不管（DESIGN §10 决定二）。
- **GPU/ANE 利用率的非 sudo 路径**：macOS 27 IOReport AGX open 即 0xE00002C7（第一轮实测），Metal counter 需要活跃渲染上下文、对桌面监控不现实；接受 sudo 降级模式。

## 5. 第二轮批次建议

| 批次 | 内容 |
|------|------|
| **R2.1**（纯 UI/薄采集） | P0 全部：#1–#7 面板 + 功能 #1–#3 + 进程/线程总数 |
| **R2.2**（新采集器） | #8 进程表、#9/#10 powermetrics 频率+GPU 利用率、#11 电池健康、#14 内存带宽、**每块 SSD 温度+健康面板**（smartctl -j，含逐盘 IO join）+ 标杆 P1：接口 errors/drops、cache 分解并入 #2、充放电速率 W、节流指示 |
| **R2.3**（体验） | 功能 #4–#7 + P2 面板挑做（#15 Wi-Fi、#16 常驻热力图）+ 标杆 P2：连接数、page-in/out、FileVault/TM、USB 设备树、刷新率、自定义卡片 |

每批配套 TEST-PLAN 增补：R2.1 补 T2/T10 用例（per-iface 断言、分解条求和=used、阈值 UI 持久化、托盘读数与 snapshot 一致）；R2.2 补进程表与 `top`/`powermetrics` 交叉验证（T4 系）、sudo 降级矩阵；R2.3 补导出/事件页/Hub 对比用例。

## 6. 风险

- **powermetrics 解析脆弱**：输出格式随 macOS 版本变；解析器要宽容（正则 + 字段缺失→null），与现有 sudo 开关同生命周期。
- **proc_listpids 性能**：全量 pid 每秒扫一次在进程数多的机器上有感；限流到 2s 一次 + 只取 topN。
- **IORegistry 键族随机型变**（AppleSmartBattery/NVMe）：同 SMC key 表策略，数据文件化 + 缺失降级 "—"。
- **smartctl 缺失/版本差异**：可选依赖模式（同 powermetrics）——没装就降级 system_profiler 档并在诊断卡提示安装；`-j` JSON schema 在 smartmontools 7.x 内稳定，parser 对缺字段一律 null 降级。