# Vitals 实施日志（IMPLEMENTATION_LOG.md）

> 记录所有实施动作，便于随时复盘。倒序追加：最新在最上。
> 疑问与待决事项另见 `IMPLEMENTATION_PUZZLE.md`。

---

## 2026-12-28 · 私有 API 实测（C 原型阶段）

### 工具链
- `brew install rust` 完成：rustc/cargo 1.101.0。
- C 原型在 `server/proto/`（smc_test.c / iosreport_test.c / memp_test.c / build.sh），clang 直接编。
- 参考源码克隆到 /tmp：exelban/stats（SMC 协议 ground truth：`SMC/smc.swift`、HID 传感器：`Modules/Sensors/reader.m`）、vladkens/macmon。

### macOS 27.3 上三大私有路径的实测结论

**1. AppleSMC —— 老协议已死，新 client 不透明**
- `IOServiceMatching("AppleSMC")` 现在匹配到 **AppleSMCKeysEndpoint**（RTBuddy 架构，user client 类 `AppleSMCClient`，挂在 SMCEndpoint1 下）。传统 AppleSMC service 不存在了。
- AppleSMCClient 方法表实测：selector 0/1 = 空操作（返回 512B 全零）；selector 2 = 唯一真方法，但对 input size 8..512 × data8 0..255 × key 位置变体全部返回 `0xE00002C2 invalid argument`；selector 3+ = `0xE00002C7 unsupported`。scalar/struct 组合法、async 法均无效。
- stats 的老协议（selector 2 + data8 9=readKeyInfo / 5=readBytes / 8=readIndex，84 字节 SMCKeyData_t）在这台机器上完全打不通。
- **结论**：macOS 27 上 SMC key 读取（逐核温度 Tf*、风扇 F*Ac、电压）不可用。SMC 模块仍按 stats 协议实现（macOS ≤26 可用），27 上降级为"—"+ 诊断提示。

**2. IOReport —— 移到 /usr/lib/libIOReport.dylib，只剩元数据 API**
- 磁盘无 framework（/System/Library/PrivateFrameworks 下已无 IOReport.framework），但 **dlopen("/usr/lib/libIOReport.dylib") 成功**（dyld 缓存内）。
- 导出函数只剩 6 个：`IOReportCreateSubscription`（返回 NULL sub，无错误，vestigial）、`IOReportCopyChannelsInGroup`、`IOReportCopyAllChannels`、`IOReportChannelGetGroup`、`IOReportChannelGetUnitLabel`、`IOReportMergeChannels`。
- **老的值读取 API（IOReportCreateUpdates / IOReportChannelCopyValue / ChannelGetName）全部消失**。
- CopyChannelsInGroup 返回 CFDictionary `{QueryOpts, IOReportChannels: [通道字典...]}`；通道字典含 IOReportGroupName/IOReportSubGroupName/DriverName/DriverID(=IORegistry entry id)/LegendChannel[类型,驱动id,名字]。
- 本机通道规模：CPU Stats 107 个（驱动 AppleT6031PMGR——t6031 确认是 M3 Max 裸片；子组 "CPU Core Performance States"/"CPU Complex Voltage State Time"/"CPU Complex Voltage States"，LegendChannel 名如 'ECPU'/'ECPM v1'），GPU Stats 227 个（AGXAcceleratorG15X，"Power Zone Filters"），Energy Model 存在，全部只有元数据无值。CopyAllChannels = 11437 个通道。
- 值要从驱动 service 读：**AppleT6031PMGR**（IOUserClientClass=ApplePMGRUserClient）直接 IOServiceOpen → `0xE00002C1 privilege violation`（需 root）；**AGXAcceleratorG15X** → `0xE00002C7 unsupported`。sudo 需要密码（`sudo -n` 失败），无法非交互提权。
- **结论**：macOS 27 上 IOReport 值读取不可用（无 sudo）。P/E residency 改用 per-core 利用率 + hw.perflevel* 拓扑推导；功耗走 powermetrics（sudo）兜底 = 文稿 §4 的既定降级路径。

**3. HID AppleVendor 传感器 —— 全通，成为温度/功耗主路径**
- 公开 API `IOHIDEventSystemClientCreate/SetMatching/CopyServices` + `IOHIDServiceClientCopyProperty/CopyEvent` + `IOHIDEventGetFloatValue`。
- 温度：page 0xff00 usage 0x5，event type **15**，值 = °C。本机实测：`PMU tdie0..tdie10`（CPU 裸片，~43-46°C）、`PMU tdev1..tdev8`（~33-46°C）、`PMU tcal`（51.85°C）、`gas gauge battery`（31-32°C 电池温度）、`NAND CH0 temp`（31°C）。
- 电压/电流：page 0xff08 usage 3(压)/2(流)，event type **25**。本机 78 个轨：vbuck0-9（~16.1-16.5V 输入级）、vldo0-18（1.2/1.5/1.8/3.8V 等）、ibuck0-9、ildo0-18（~14.6-16A 原始值）。值呈原始 ADC 形态（stats 的电压 <300/电流 <100 过滤会把大部分轨滤掉），**不足以干净地算 package 功耗** → 功耗主路径 = powermetrics，HID 轨数据进诊断页原始展示。
- 风扇：HID 137 个服务里无任何风扇服务 → 风扇卡 macOS 27 上显示"—"。

**4. 其他实测**
- memory pressure：`DISPATCH_SOURCE_TYPE_MEMORYPRESSURE` 是特殊指针常量（非小整数），等级 NORMAL=0x01/WARN=0x02/CRITICAL=0x04（位掩码），handler 用 `dispatch_source_set_event_handler`（不是 set_handler）。memp_test.c 已按此写好，待 Rust 集成时验证触发。
- 内核二进制在磁盘（/System/Library/Kernels/kernel.release.t60xx），AppleSMC kext 3.1.9 已加载但二进制缓存-only，无法反汇编方法表。
- vm_statistics64 / host_processor_info 字段 dump 待 Rust 阶段对照 vm_stat 校准（AS 页大小 16KB）。

### 指标路径终版（macOS 27 / M3 Max）
| 指标 | 路径 | 状态 |
|------|------|------|
| CPU 总/逐核利用率 | host_processor_info | ✅ |
| P/E 集群 residency | per-core 利用率 × perflevel 拓扑推导 | ✅（近似） |
| 温度 | HID PMU tdie/tdev/tcal | ✅ |
| 内存/压力/swap | vm_statistics64 + dispatch memory pressure | ✅ |
| 磁盘 | IOBlockStorageDriver | ✅ |
| 网络 | getifaddrs | ✅ |
| 电池 | IOPSCopyPowerSourcesInfo | ✅ |
| 功耗 (CPU/GPU/ANE W) | powermetrics 子进程（sudo）；无 sudo → "—" + 提示 | ⚠️ 降级 |
| GPU 利用率 | 无路径（AGX 打不开、IOReport 无值）→ "—" | ❌ 降级 |
| ANE | 功耗可从 powermetrics 拿；利用率 "—" | ❌ 降级 |
| 风扇 | 无路径 → "—" | ❌ 降级 |
| 逐核温度热力图 | HID tdie0-10（11 个裸片传感器，非逐核）| ⚠️ 变体 |
| 自监控 | proc_pid_rusage | ✅ |

## 2026-12-28 · 开工

### 环境勘察
- 目标机：Mac15,9（Apple M3 Max，P 12 核 + E 4 核 = 16 核），64 GB 统一内存，macOS 27.3.1 (26C91)，arm64。
- 工具链：Node v25.9.0 / npm 11.12.1 / Homebrew 7.0.22 / Xcode 26.x（`/Applications/Xcode.app`，clang + SDK 齐全）。
- **缺失**：Rust 工具链 → `brew install rust`（后台安装中）。
- 设计文稿 `DESIGN.md` v0.4 已通读：M1–M6 全范围进 v1，命名 Vitals/vitalsd/`_vitals._tcp`/`dev.vitals.server.plist`，开放问题已定稿。

### 决策与动作
1. `git init -b main`（本地仓库，不配置远程；用户要求仅本地版本管理）。git user 设为 ziweic <ziweic@local>。
2. 仓库结构定为 monorepo：
   - `server/` — vitalsd Rust crate（axum + 采集器 + SQLite + WS），headless 与 Tauri 内嵌共用。
   - `web/` — React 19 + Vite + TS + zustand 前端（单 bundle，rust-embed 内嵌进 server，App 与 LAN 浏览器加载同一份）。
   - `app/` — Tauri 2 壳（托盘/窗口/LaunchAgent/LAN 开关），M3。
   - 根 `Cargo.toml` 为 workspace（server + app）。
3. 文件名说明：用户指令中写的是 `IMPLEMENTATION_PUZZLE_MD`，按惯例落地为 `IMPLEMENTATION_PUZZLE.md`（与 `IMPLEMENTATION_LOG.md` 配对）。
4. 私有 API（IOReport / AppleSMC / memory-pressure dispatch source）先用 C 小程序在本机原型验证（clang 直接编译，迭代快），确认结构体布局、selector、通道名、数值量纲后再移植进 Rust。原型代码保留在 `server/proto/`。

### 下一步
- [ ] C 原型：AppleSMC（结构体/selector/key 枚举）
- [ ] C 原型：IOReport（subscription、CPU Stats / GPU Stats / Energy Model / ANE 通道）
- [ ] C 原型：memory-pressure dispatch source type 常量
- [ ] Rust workspace 骨架 + M1 采集器（CPU/内存/磁盘/网络/电池）+ axum API + ring buffer
- [ ] 前端 M1：Strata 风格 Monitor 页 + SVG sparkline + WS Live