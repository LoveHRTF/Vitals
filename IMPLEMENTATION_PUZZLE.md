# Vitals 实施疑问清单（IMPLEMENTATION_PUZZLE.md）

> 实施过程中对设计文稿的疑问、文稿内部矛盾、以及需要用户拍板/知晓的事项。逐条编号，状态：❓待决 / ✅已决（写明结论）。
> 2026-12-29 按代码核对重写：过时的结论已更新，告警系统删除记为 P21。

---

## P1 · mDNS 服务名文稿内不一致 ✅已按 `_vitals._tcp` 实现
- 文稿开头命名一节与 R2/§5 写 `_vitals._tcp`，但 §3 架构图里写的是 `_resource-dash._tcp`。
- **处理**：按命名一节实现为 `_vitals._tcp`；instance "vitals"，target 固定 `vitals.local.`（机器 hostname 千奇百怪，About 页对外承诺的就是这个名）。跟踪 (lan, port) 变化重注册。

## P2 · 本机不在文稿 SoC 表内（M3 Max / Mac15,9） ✅已决：经验主义，toml 表已退役
- 文稿 §4 说 SMC key 表按 SoC 代际（M1/M2/M3/M4）做成 toml 数据文件。曾按此生成 `server/data/smc_keys.toml`（按 hw.model 匹配）。
- **后续**：macOS 27 上真实路径根本不走 key 表——SMC 80B ABI 直接按 fourcc 键读（FNum/F{i}Ac/PSTR/Tg*），全系通用（symaira #185 在 M4 验证同布局）。`smc_keys.toml` 连同 `server/data/` 已删，`smc.rs` 不再读任何 toml。新 SoC 无需建表。

## P3 · macOS 27.3 上私有 API 可用性 ✅已决（补23/补25）
- **实测结论**：IOReport 值 API 已死（功耗走 powermetrics）；AppleSMC **可用但 ABI 与 Stats 不同**——macOS 27 真实客户端是 80 字节 Message（command@42/result@40/bytes@48），Stats 的 84 字节 SMCKeyData_t 错位 → 0xE00002C2。两遍读（GET_KEY_INFO→READ_BYTES，selector 2）已通，风扇真实 rpm（原型 `server/proto/fanrpm.c`，M3 Max 实测 FNum=2、F0Ac≈1356、F1Ac≈1480）。**用户态即可 open+读**，不需要 root；root 助手只是冗余 + powermetrics 的载体。
- **公开来源（补25）**：80 字节布局并非孤本——danieljustus/symaira-cockpit issue #185（M4/macOS 27）与 yzddmr6/onepluspad-2pro-macos PR #329（libSMC：type-0 open、selector 2、command@0x2a）均已公开文档化；URL 记在 `server/proto/fanrpm.c` 头注释。教训：私有 API 黑盒探测前先搜现成逆向结果。

## P4 · Tauri 托盘在 macOS 26+ 的系统限制 ❓已知风险
- Stats 同样遇到（需在系统设置允许菜单栏项）。文档说明即可，不另做处理。

## P5 · 内存压力等级来源 ✅已决
- memory-pressure dispatch source 实测可用（`DISPATCH_MEMORYPRESSURE_WARN/CRITICAL` 位掩码）。未收到事件前用启发式兜底：compressor 占用 >8% 或 swap >4GB → warn，否则 normal。

## P6 · 电池循环计数键名 ✅已决：恒 null
- `IOPSCopyPowerSourcesInfo` 描述字典里没有 Cycle Count 键；SMC 死路上后无替代。字段保留，UI 有值才显示。

## P7 · powermetrics 兜底需要 sudo ✅已决：两条提权路径
- v0.4 文稿设想的"诊断卡提示用户手动开 sudo"演化为两条一键路径：特权助手（root LaunchDaemon，推荐，含 ANE）与免密 sudoers（`/etc/sudoers.d/vitals-powermetrics`，无 ANE sampler）。都走 osascript 管理员弹窗，装完零弹窗。见 DESIGN §4.1。

## P8 · 前端 uPlot 依赖 ✅已决：引入
- MIT，~40KB。范围图/热力图/展开图/Hub 对比全用。sparkline 仍手写 SVG（零依赖）。

## P9 · "监控自身占用"的落位 ✅已决：About 诊断卡
- vitalsd 自身 CPU%/RSS（proc_pid_rusage）进 About"采集器诊断"卡 + snapshot 的 `selfmon` 字段，不挤占 Monitor 网格。

## P11 · macOS 27 上 SMC/IOReport 值读取全线不可用 ✅已决：部分破产，逐指标降级
- 实测：SMC 老协议（Stats 布局）打不通；IOReport 只剩元数据 API，值要经 AppleT6031PMGR（需 root）或 AGX（unsupported）。**但 80B SMC ABI 用户态通了**（P3），所以最终降级面比当时设想的小：
  - 温度 → HID PMU tdie/tdev/tcal（公开 API，Stats 同款路径）；
  - P/E residency → per-core 利用率 × perflevel 拓扑推导（近似，卡片副行标注）；
  - 功耗/频率/GPU 利用率 → powermetrics（特权助手或免密 sudo）；无 → "—"；
  - ANE 利用率/内存带宽 → "—"（无路径）；
  - 风扇/板级功率/GPU 温度键 → 用户态 SMC 直读（80B ABI），助手广播后备，风扇再后备温度推断。

## P12 · GPU 利用率 ✅已决：powermetrics 路径
- AGXAcceleratorG15X user client 打不开（unsupported），IOReport 无值 API。powermetrics 的 "GPU HW active residency %" 是唯一路径（助手或 sudo）。无提权 → GPU 卡利用率 "—"，图退到功耗/温度。

## P10 · hub 模式 agent 上报协议 ✅已决：HTTP POST 推快照
- agent 每秒 `POST /api/v1/hub/push?host=`（Bearer token），body = 完整 Snapshot JSON；hub 存 `hub_samples(host_id, ts, data)` blob。serve 端 `/api/v1/hub/*` 代理到 hub。hub history 只提取 7 个常用序列。前端 host 下拉 = 模板变量 + HostCompare 同图对比。WS 长连接推流未做（没必要）。

## P13 · 收尾阶段已知残留 ✅大部分已决
- ~~thermalState 未采集~~ → R2 已用 objc_msgSend 裸 FFI 采（进温度卡副行 + 展开图 thermal 序列）。
- 热力图 24h/7d 档位只是标签切换：Heatmap 内部固定 240 列采样 `span/240` 步长，长区间每列聚合粒度变粗（数据正确，视觉密度问题）。热力图只在 CPU 展开视图（常驻底部热力行实现过、补19 又删了——用户嫌"底部莫名长条方块"）。
- powermetrics 功耗路径实测通过：用户输密码批准 → sudoers 落盘 → 发现解析器按小写 "cpu power:" 匹配而 macOS 27 实际输出 **"CPU Power: 3233 mW"（大写 P）** → parse_line 改大小写不敏感。
- 电池循环计数 = null（P6）。
- Vitals.app 未签名：Gatekeeper 右键打开。

## P14 · 内存带宽（DRAM GB/s）macOS 27 无路径 ✅待你知晓
- ROADMAP R2.2 #14 指定 powermetrics `--samplers bandwidth`。**实测 macOS 27.3：该 sampler 不存在**（"unrecognized sampler"；bandwidth_stat/dram/llc/bus 全不认）。IOReport DMC/EMF 值 API 第一轮已判死。
- **处理**：`MemMetrics.bw_read_gbs/bw_write_gbs` 字段保留（**恒 None**），前端不显示带宽行。若 Apple 后续恢复 bandwidth sampler 或 IOReport 值 API，解析即生效。

## P15 · netstat 非 tty 下 TCP 表为空 ✅已决：改 lsof
- macOS 27.3 里 `netstat -an -p tcp` 在管道/重定向（无 tty）下 TCP 段为空；`script -q /dev/null` 包 pty 在子进程上下文也不稳定。
- **处理**：TCP 连接数改 `lsof -nP -iTCP -sTCP:ESTABLISHED`（0.06s）。语义差异：只数当前用户进程的 fd（内核表含 root 进程连接，略多）；对仪表盘语义够用。

## P16 · 电池健康键族在 macOS 27 移位 ✅已决：system_profiler
- IORegistry AppleSmartBattery 节点没有 DesignCapacity/AppleRawMaxCapacity（CycleCount 在）；容量全藏在 `BatteryData` 二进制 blob（Apple 私有格式）。
- **处理**：`system_profiler SPPowerDataType` 的 "Health Information: Maximum Capacity: 91%"（文本解析，300s 异步刷新——system_profiler 要 2-4s，不能进 1Hz tick）。实测 91% 与系统设置一致。

## P17 · smartctl 健康盘退出码 = 4 ✅已决：只认 JSON
- `smartctl -j -a disk0` 在本机健康 NVMe（PASSED、0 media errors）上退出码 **4**（prefail 阈值语义，available_spare 触发）。JSON 输出完整有效。
- **处理**：parser 只认 stdout JSON，忽略退出码。

## P18 · tmutil latestbackup 需 Full Disk Access ❓待你知晓
- 无 FDA 时报 "requires Full Disk Access privileges"。Vitals.app 未签名、无 FDA → About 的 Time Machine 行显示 "—（需 Full Disk Access）"。只读立场下不代做授权动作。

## P19 · Wi-Fi SSID 需定位权限 ✅已按降级实现
- CoreWLAN `ssid()` 在 macOS 14+ 需调用方有定位权限。无 entitlement → SSID 空串；RSSI/信道/TX 速率不受限（实测 en0 rssi -43/ch48/720Mbps）。system_profiler SPAirPortDataType 同样被 redact，不是更好路径。
- 附带坑：ObjC 类方法选择器是 `sharedWiFiClient` 不是 `sharedClient`（调错 = ObjC 异常穿 Rust 帧 = abort）；`transmitRate` 返回 double 在 arm64 d0 寄存器，须按 `fn(...) -> f64` transmute。

## P20 · SSD 告警"持续 5min"简化为电平跃迁 ✅已失效：告警系统整体删除
- 原实现用 warn/critical 电平跃迁（盘温 ≥70 warn、≥80 crit）替代 ROADMAP 的"持续 5min"窗。**现在整套状态机没了**（P21），本条随告警一起作废。

## P21 · 告警系统整体删除（round 2 squash，2026-12-29）❓待你知晓：这是现状，不是待办
- commit 681a6db（"round 2 … docs sync"）删掉了 `server/src/alerts.rs`（265 行）及其全部接线，但同一 commit 的 README/DESIGN 仍把告警当现状描述（本轮文档重写已修正）。删除后的实际状态：
  - **没了**：七项阈值状态机（CPU 温度/内存压力/功耗/SSD 温度/SSD 健康/电池健康/CPU 节流）、warn/critical 跃迁与恢复、冷却/静默窗口、macOS 原生通知、webhook/Bark/ntfy 推送、`WS /api/v1/alerts/stream`、About 阈值编辑与通知渠道配置、`config.thresholds/notify/alert_silence_until`（旧 config 加载时忽略）。
  - **还在**：annotations 体系（手动注释 + 启动时 uptime<1h 的 service 重启注释）、图上垂直线/区域阴影渲染、事件页（kind 过滤只剩 全部/手动/系统）、`/metrics`。旧库 `kind='alert'` 行保留在库里但 `list_annotations` 过滤掉不返回。
  - About 页"事件列表（注释 + 告警）→"按钮文案已同步改为"事件列表（注释）→"。
- 若要把告警加回来：状态机输入都在（Snapshot 全字段 + thermal + throttled），缺的只是 alerts.rs 本体、config 字段、通知发送和前端接线。

## P22 · round-2 commit message 与代码不符的两处 ✅已按代码核实
- commit message 宣称"事件总线（盘插拔/睡眠/电源/Wi-Fi 切换）"：**代码里没有任何事件总线**。盘插拔只是 disk.rs 每 5s 重新枚举 + 按 BSD 名记账（不产生事件/注释）；睡眠/唤醒、电源插拔、Wi-Fi 切换均无检测。ROADMAP 追加判断 A 的事件总线从未实现。
- commit message 宣称"内存带宽"：字段与前端类型在，采集器恒 None（P14），等于没做。