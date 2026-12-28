# Vitals 实施日志（IMPLEMENTATION_LOG.md）

> 记录所有实施动作，便于随时复盘。倒序追加：最新在最上。
> 疑问与待决事项另见 `IMPLEMENTATION_PUZZLE.md`。

---

## 2026-12-28 · 前端收尾 + Tauri App + hub 实测（M3/M6 完成）

### 前端（web/，17 个源文件全部写完并通过 tsc + vite build）
- 构建产物：`dist/assets/index-BPDbsB58.js` 323 KB（gzip 108 KB）+ css 9.8 KB，rust-embed 内嵌进 vitalsd，`curl /` 验证 SPA 真身 200。
- 修复的 TS 错误：
  - `Timeline.tsx` 上次 Write 截断留下的孤儿 `</div>`（TS1128）。
  - `ExpandedChart.tsx` 对齐 uPlot 1.6.30 实际类型（与旧版 API 差异大）：
    - `Plugin` 必须带 `hooks`：阈值线/注释绘制挪进 `hooks.draw`；
    - zoom 回写顶栏改用 `hooks.setScale`（uPlot 内部 drag zoom 走闭包 `_setScale`，monkey-patch 实例方法拦不到）；
    - `cursor.drag` 字段是 `{x, y, setScale}` 不是 `{scaleX, scaleY}`；
    - `setScale(scaleKey, {min, max})` 两参签名：双击重置/shift+drag 平移都改用它；
    - scale `range` 函数签名 `(self, initMin, initMax, scaleKey) => [min, max]`（y 轴加 8% padding）；
    - `uPlot.Data` → `uPlot.AlignedData`。

### 服务端补全
- `POST /api/v1/config` 增加 `autostart` 字段：true→`service::install(lan)`、false→`service::uninstall()`（About 页开机自启开关此前无服务端处理）。
- **serve→hub 代理**（M6 收尾）：新增 `GET /api/v1/hub/{*path}` 路由，裸 TCP GET 转发到 hub（`--hub-url` 可配，默认 `http://127.0.0.1:8788`），带 Bearer token（读本地 config），loopback 豁免鉴权同其他路由。此前前端 HubView 打 `/api/v1/hub/*` 会 404。
- 编译小坑：axum 0.8 的 `RawPath` 已改名 `RawPathParams`（且是 tuple-struct 不能模式解构）→ 改用 `axum::http::Uri` 提取器拿原始路径；`http::HeaderMap` 非 tuple struct，提取器写法 `headers: HeaderMap`。

### hub 双进程实测（全通）
- `vitalsd --hub`（8788）+ `vitalsd --agent http://127.0.0.1:8788 --host-id mbp-m3`：
  - agent 1Hz POST push 成功；`/api/v1/hub/hosts` 返回 mbp-m3（设备信息 Mac15,9/M3 Max/68.7GB + last_seen 心跳）；
  - `/api/v1/hub/snapshot?host=mbp-m3` 返回完整 Snapshot（cpu/mem/batt/collectors 诊断齐全）；
  - `/api/v1/hub/history` 分档查询正常（step=5 聚合）；
  - 经 serve 8787 代理三个端点全部透传成功。

### Tauri App（M3）
- `cargo build -p vitals-app` 通过；`cargo tauri build` 产出 `target/release/bundle/macos/Vitals.app`（9.85 MiB，release lto+strip）。
- App 行为：进程内 spawn `run_serve`（127.0.0.1:8787），600ms 后建托盘菜单（打开 Vitals / 暴露到局域网 / 开机自启 / 退出）；窗口加载内嵌 SPA。
- 注意：hub-proxy 改动是在第一次 tauri build 期间提交的，已重跑 release build 纳入。

### 文档
- 新增 `README.md`：构建/运行（serve/hub/agent/自启）、token、macOS 27 指标降级表、目录结构。

### Release 构建重大 bug：rusage_info_v6 栈溢出（已修）
- 症状：debug 二进制一切正常；**release** 二进制 snapshot 的 mem 变成 `used=0 / total=0 / pressure="" / swap=0`（compressed/wired 却是真值，数学上不可能同源）；关 LTO 后更严重——启动 ~2s 直接 SIGSEGV（exit 139，lldb：tokio worker 跳 `0x0`，栈全毁）。
- 定位过程：VITALS_TRACE 插桩逐采集器排除（cpu/temp/smc/mem/disk/net/batt/selfmon 全打出 trace 后才崩）→ 锁定 selfmon 之后的 tick 路径 → 对照 clang 实测 `sizeof(struct rusage_info_v6)=464`（uuid@0 16B、user@16、system@24、resident@64），而 Rust `RusageInfoV6` 只有 `rest[32]` = **336 字节**。
- 根因：`proc_pid_rusage(pid, RUSAGE_INFO_V6, &mut ru, &mut size)` 内核按 464 字节写 → **每 tick 溢出 128 字节栈**。debug 下溢出落在死区相安无事；release 下毁掉相邻栈上的 `Snapshot`/`parts`（mem 前四字段被清零）甚至返回地址/vtable（NULL 跳）。经典 Heisenbug：加一行 eprintln 就"好了"（栈布局变了）。
- 修复：`rest: [u64; 48]`（补足 464）+ `const _: () = assert!(size_of == 464)` 编译期断言；`Default` derive 对 `[u64;48]` 不可用 → selfmon 改 `mem::zeroed()`。
- 验证：release（LTO on/off 都测）mem 22.5/68.7GB、pressure normal、连续多 tick 稳定；selfmon CPU 0.003%（R4 <2% 达标）、RSS 9.7MB（<100MB 达标）。
- 教训写进代码注释：所有 FFI struct 必须和内核头文件 sizeof 对账，加编译期 assert。

### App 端口导航修复 + 最终端到端验证
- 发现：`tauri.conf.json` 窗口 URL 写死 `http://127.0.0.1:8787`，但 server 端口来自 `config.json`（About 页可改）——端口一改 webview 白屏。修复：setup 里 `port != 8787` 时 `webview_window.navigate(实际端口)`（tauri 2 的 `navigate` 要 `Url` 不是 `String`）。
- 附带教训：`vitalsd --serve --port N` 会把 N **持久化**进 config.json（run_serve 里 `config.port = opts.port; config.save()`），测试时反复污染默认端口——这是设计行为（About 页改端口同样持久化），但 CLI 测试记得改回。
- 最终验证（Vitals.app 9.92 MiB，进程内 serve）：
  - mem 23.2/68.7 GB pressure normal（rusage 修复后 release 正确）；
  - cpu util 0.175、temp 48.8°C、**selfmon CPU 0.038%**（R4 <2% 达标，RSS ~10MB <100MB 达标）；
  - SPA `/` 200（内嵌 dist）、hub 代理 `/api/v1/hub/hosts` 200（mbp-m3 在线，agent 持续上报中）。

### Git
- 本节改动待提交（前端 dist 不入库，.gitignore 已排除）。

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

## 2026-12-28 · Rust 服务端跑通（M1+M2 核心 + M4 存储 + M5 告警 + M6 hub 代码就位）

### 编译修错记录（41 → 0）
- axum 0.8：`ConnectInfo<SocketAddr>` 需要 `into_make_service_with_connect_info`；WS `Message::Text(String.into())`；`IntoResponse` 要在作用域内。
- rust-embed 8：`Asset::get()` 返回 `EmbeddedFile`，要 `.data.into_owned()`。
- mdns-sd 0.13：`ServiceInfo::new` 6 参（ty_domain 要 `_vitals._tcp.local.` 全名、hostname 要 `.local.` 尾点、properties 传空 HashMap）。
- tokio：`MutexGuard` 不能跨 await（powermetrics 读循环改块级作用域）。
- rusqlite：`query_row(...).ok()` 做 optional；`&[u8]` 参数要 `.to_vec()`。

### 实机调试修复（全部本机验证）
1. **host_statistics64 / host_processor_info 要 host port**：误用 `mach_task_self()` → kr=22 (KERN_INVALID_ARGUMENT)。改 `mach_host_self()` 后逐核 16 核全出。
2. **rusage_info_v6 开头有 `ri_uuid[16]`**：漏掉导致 ri_user_time 读到 uuid 垃圾 → debug 模式加法溢出 panic（SIGTRAP 133 的真凶）。
3. **IOPSCopyPowerSourcesList 直接返回 blob 同指针**（实测 blob==list、ps==desc）：双 CFRelease → over-release → `__CF_IS_OBJC` trap。改条件单次 release。
4. **IOServiceMatching 的 &str 必须 NUL 结尾**：`class.as_ptr()` 不带 NUL → AppleSMC/IOBlockStorageDriver 全部匹配失败（"no AppleSMC service" 假象）。CString 修复后磁盘/SMC 探测正常。
5. **P/E 核映射实测为 E-first**：M3 Max 上 spinner 钉核法（THREAD_AFFINITY_POLICY tag 梯度 + 12/13/16 spinner 差分）证明 **E 核 = index 0-3，P 核 = index 4-15**，与"P 在前"惯例相反。cpu.rs 改 E_FIRST 映射（其他机型若反转改常量）。
6. **sysctl 字符串带尾部 NUL**："Mac15,9\0" → 截断修复。
7. **vm_statistics64 字段对照 vm_stat 全部校准**（free@0 active@1 inactive@2 wire@3 zero_fill@4 reactivations@6 pageins@8 pageouts@10 faults@12 cow@14 hits@18 purges@20 purgeable@22 speculative@23 decompressions@24 compressions@26 swapins@28 swapouts@30 compressor_page_count@32 external@34 internal@35）。used 口径 = internal+wire+compressor（Activity Monitor 近似），实测 21.5GB 与手算吻合。
8. **LAN 运行期重绑**：listener 生命周期任务（1s 轮询 config，lan/port 变化 → abort 旧 serve + 重新 bind）。实测 127.0.0.1 ↔ 0.0.0.0 切换 ✓。
9. **token 鉴权实测**：远程无 token → 401，带 ?token= → 200 ✓。loopback 豁免。
10. **mDNS**：`_vitals._tcp.local.` + hostname 尾点 → "mDNS registered _vitals._tcp port 8787" ✓。

### API 端点全测通过
- GET /api/v1/snapshot（全量 + device + 5min ring history）✓
- GET /api/v1/device ✓
- GET /api/v1/history?series=&from=&to=&step=auto → step_s=1，215 点/序列 ✓
- GET/POST /api/v1/annotations ✓（POST 返回 id，GET 范围查询）
- GET/POST /api/v1/config（lan/port/thresholds/token/powermetrics + lan_url/mdns_name/autostart 富化）✓
- GET /api/v1/collectors ✓
- WS /api/v1/stream（1Hz 帧推流，curl 挂住=流正常）✓
- WS /api/v1/alerts/stream ✓
- GET /metrics（Prometheus 文本）✓
- GET / SPA（占位 index.html，200）✓

### 采集器实机状态
| 采集器 | 状态 | 实测值 |
|--------|------|--------|
| cpu | ok | util 0.105，16 核 per_core，p_res/e_res 推导 |
| temp(hid) | ok | 45 传感器，tdie max 46.2°C，tdev max 42.2°C |
| smc | missing | macOS 27 AppleSMCClient 拒老协议（kr=0xe00002c2），诊断卡注明 |
| mem | ok | used 21.5/68.7GB，compressed 1.63，wired 4.42，pressure normal |
| disk | ok | IOBlockStorageDriver 差分 ✓ |
| net | ok | en0-en6（虚拟接口已滤） |
| battery | ok | 99% charging（cycle_count/Temperature 键缺失 → None 降级） |
| power | missing | sudo 需密码 → "run `sudo -v`" 提示（文稿兜底路径） |
| gpu/ane | degraded | util 无路径，power 靠 powermetrics |
| self | ok | cpu/rss 自监控 ✓ |
| fans | missing | SMC 不可用 |

### Git
- `886c37c` proto + 文档
- `d76d99f` server 全量跑通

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