# Vitals 第二轮功能规划 → 实际完成状态

> v0.2 · 2026-12-29 · 原 v0.1（2026-12-28）是 R2 开工前的缺口盘点；本版按代码核对，逐项标注**实际**完成状态。
> 数据路径按 macOS 27 / Apple Silicon 实测结论（SMC 80B ABI 用户态可读、IOReport 值 API 已死、HID 温度可用、powermetrics 需特权助手或免密 sudo）。

---

## 0. R1 基线（第一轮已有，核对后仍成立）

Monitor 卡：CPU、统一内存（大）+ GPU、温度、功耗、风扇、磁盘、网络、电池（小）。展开视图、顶栏时间栏、About 三卡、hub、snapshot/device/history/annotations/config/collectors/stream/metrics/client-log API。~~告警~~（R2 期间扩到 7 指标，随后整体删除，见 §2 功能 #6 与 PUZZLE P21）。

## 1. 面板（逐项核对）

### R2.1（纯 UI / 薄采集）—— 全部完成

| # | 面板 | 状态 | 实际实现 |
|---|------|------|---------|
| 1 | 网络 per-interface 分解 | ✅ | 副行只列活跃接口（≥0.05 MB/s 且 ≥2 个，最多 3 个 + "等 N 个"）；全量明细在展开视图逐接口表（↓/↑/错/丢，按流量排序） |
| 2 | 内存分解条 | ✅ | MemBreakdownBar：App/Wired/压缩/缓存四段（vm_statistics64 internal/wire/compressor/external） |
| 3 | 负载平均 | ✅ | `getloadavg`，CPU 卡副行 load 1/5/15 |
| 4 | 热状态 | ✅ | NSProcessInfo.thermalState（objc 裸 msgSend），温度卡副行 + 展开图 thermal 序列 |
| 5 | 磁盘容量卡 | ✅（并入） | 没有独立容量卡——容量/可用并入逐盘卡（大数字 = 可用空间，UsageBar 占用条） |
| 6 | 逐盘 IO 分解 | ✅ | IOBlockStorageDriver per-service 差分，**按 BSD 名**记账；每盘一张卡（disk-\<bsd\>），展开图每盘读/写两条线 |
| 7 | 风扇全量 | ✅ | 主行并列全部风扇（停转显示 0 rpm）；fanless（SMC FNum=0）藏卡 |

### R2.2（新采集器）—— 13/14 完成，内存带宽死路

| # | 面板 | 状态 | 实际实现 |
|---|------|------|---------|
| 8 | 进程 Top 表 | ✅ | proc_listpids + proc_pid_rusage(v6)，2s 节流 + top 12；进程卡 + 展开表（PID/名称/CPU/内存/读写）；进程/线程总数进 CPU 卡副行 |
| 9 | CPU 频率 | ✅ | powermetrics 簇频率（P0/P1 取大、块内重置），按 perflevel 对应到 freq_p/freq_e（名字历史遗留）；无提权 → "—" |
| 10 | GPU 利用率 | ✅ | powermetrics "GPU HW active residency %"；无提权 → 卡显 "—"，图退功耗/温度 |
| 11 | 电池健康 | ✅ | **改道**：IORegistry 容量键移位进 BatteryData blob（P16）→ `system_profiler SPPowerDataType` 文本解析，300s 异步刷新 |
| 12 | 每块 SSD 温度+健康 | ✅（并入） | `smartctl -j`（60s，退出码 4 忽略 P17，候选路径找二进制不靠 PATH）；没有独立 SSD 卡——型号/温度/健康/TBW/通电 h 全并入逐盘卡副行，展开 = 逐盘 SMART 表 + 该盘 IO 图（按 BSD name join）；无 smartctl → system_profiler SPNVMeDataType 静态档 |
| 13 | Swap 独立可见 | ✅ | 内存卡副行 swap + 分解条压缩段 |
| 14 | 内存带宽 | ❌ | macOS 27 powermetrics 无 bandwidth sampler（P14），IOReport 值 API 死。`bw_read_gbs/bw_write_gbs` 字段恒 None，前端不显示。commit message 宣称做了，实际是空壳 |

### R2.3（体验）—— 完成度见下

| # | 面板 | 状态 | 实际实现 |
|---|------|------|---------|
| 15 | Wi-Fi 链路 | ✅ | CoreWLAN（5s），网络卡副行 SSID/RSSI/信道/速率；SSID 需定位权限（P19） |
| 16 | 逐核热力图常驻行 | ⚠️ 做了又删 | 实现过（16 格 color-mix），补19 用户反馈"底部莫名长条方块"→ 删；逐核视图由 CPU 卡 core 模式 + 展开热力图承担 |
| 17 | Bluetooth 设备列表 | ❌ | 未做 |
| 18 | 登录项 / LaunchAgents 列表 | ❌ | 未做 |

### 标杆补充（§3 表）核对

| 项 | 状态 |
|----|------|
| 接口 errors/drops | ✅ if_data 差分（ierrors/oerrors/iqdrops，swift dump 逐偏移校准），展开表显示 |
| TCP 连接数 | ✅ lsof（netstat 非 tty 空，P15），网络卡副行 |
| file cache / purgeable 分解 | ✅ 并入 #2 分解条 + snapshot 字段 |
| page-in/out 速率 | ✅ vm_statistics64 差分，内存卡副行（>0 才显示） |
| 充放电速率 W + 剩余时间 | ✅ IOPS Amperage×Voltage + TimeToEmpty/Full，电池卡副行 |
| 速度限制 / 节流指示 | ✅ powermetrics "CPU Speed Limit"，CPU 卡副行"降频中" |
| 进程/线程总数 | ✅ proc_listpids 计数 + kern.num_threads |
| FileVault / Time Machine | ✅ fdesetup / tmutil（后者需 FDA，P18），About 本机配置卡 |
| USB 设备树 | ✅ SPUSBDataType -json 递归 ProductName，About 一行 |
| 显示器刷新率 | ✅ CGDisplayModeGetRefreshRate（实测 120Hz），About 一行 |
| 自定义卡片 / series picker | ✅ About chip picker（28 序列）→ 网格末尾迷你卡 |
| 事件总线（追加 A：盘插拔/睡眠/电源/Wi-Fi 切换） | ❌ **从未实现**。盘插拔只是 disk.rs 5s 重枚举；commit message 宣称做了，没有 |
| 告警静默 / 维护窗口（追加 C） | ❌ 随告警系统删除（P21） |
| 时间位移对比（追加 D） | ✅ 展开视图"对比上一周期"虚线叠绘 |
| App 内嵌 server 崩溃自愈（追加 E） | ✅ run_serve 重启循环（Err → 2s 重 spawn） |
| WidgetKit 小组件（追加 F） | ❌ 未做（破坏单二进制纯度，明确可选） |
| Hub rollup 条 + 添加 Mac 向导（追加 G） | ❌ 未做 |

**明确不做**（维持）：风扇控制（SMC 写）、per-app 流量归因、Intel 路径、ML 异常检测。

## 2. 功能（非面板）核对

| # | 功能 | 状态 | 实际实现 |
|---|------|------|---------|
| 1 | 阈值编辑 UI | ❌ | 随告警系统整体删除（P21）。config 无 thresholds 字段 |
| 2 | 卡片 hide/show + 排序持久化 | ✅ 且超出 | ⋯ 菜单隐藏 + 整卡拖拽排序（指针事件自实现，WKWebView HTML5 DnD 不可靠）+ FLIP 动画 + **右下角拖拽三档大小**（补14-16，超出原计划） |
| 3 | 托盘快速读数 | ✅ | "CPU 42% · MEM 18G"，2s 轮询 snapshot；**默认关**（用户反馈后改默认，About 开） |
| 4 | 历史/注释导出 | ✅ | `GET /api/v1/export?format=csv\|json`，展开视图下载按钮 |
| 5 | 注释/事件列表页 | ✅（缩水） | Events 页存在，但只有 手动注释 + 系统注释（重启）两类；~~alerts 合并时间线~~ 随告警删除 |
| 6 | 通知渠道扩展 | ❌ | webhook/Bark/ntfy 实现过（curl POST 零依赖），随告警系统删除 |
| 7 | Hub 多机同图对比 | ✅ | HostCompare：序列选择 + host 多选 → uPlot 每机一条（30s 刷新，共享 crosshair） |
| 8 | 移动端响应式 | ❌ | 未做未验证 |
| 9 | API 文档页 | ❌ | 未做（REFERENCE.md 的 API 表兼任） |
| 10 | 重启自动注释 | ✅ | 启动时 uptime < 1h → kind=service 注释 |

## 3. 计划外实际发生的事（v0.1 没预见到的）

- **特权助手**（补22，PUZZLE P3/P7 的演化）：root LaunchDaemon + unix socket，powermetrics 三 sampler（含 ANE）+ SMC 风扇/板级功率广播。iStat Menus 7 同款架构。
- **SMC 80B ABI 打通**（补23）：用户态直读风扇/板级功率/GPU 温度键，"SMC 死路"判断被推翻一半——死的只是 Stats 的 84B 布局。
- **FNum 权威风扇数**（补29）：fanless 判定从"MacBookAir 前缀猜"升级为 SMC FNum=0 硬件事实。
- **板级功耗 PSTR**（补27）：功耗卡大数字 = 整机板级瓦数，回落 SoC 合计。
- **功耗卡冻住系列根因**（补26/27b）：helper nonblocking 写踢客户端、hist 列缺失、hub 覆写——功耗链路修了五轮。
- **WKWebView 缓存系列**（第十三轮/补28c）：持久 data store 喂旧前端 → index.html no-store + BUILD_ID 缓存粉碎导航。
- **告警系统整体删除**（round 2 squash）：见 PUZZLE P21。这是 R2 期间最大的功能倒退，v0.1 规划完全没预料。

## 4. 下一步候选（按代码现状排）

1. **告警重做**（如果要）：输入全在，缺 alerts.rs 本体 + config 字段 + 通知发送 + 前端接线；建议这次带冷却窗口（历史上无冷却，50s 6 事件的风暴实锤过）。
2. hub_samples compaction（hub 库无限涨）。
3. 事件总线（追加 A）：盘插拔/睡眠/电源/Wi-Fi → 系统注释，成本低。
4. 移动端响应式 + API 文档页（R2.3 欠账）。
5. 核心索引序 E-first 假设的第二机型验证（目前只钉过 M3 Max）。