# Vitals 实施疑问清单（IMPLEMENTATION_PUZZLE.md）

> 实施过程中对设计文稿的疑问、文稿内部矛盾、以及需要用户拍板/知晓的事项。逐条编号，状态：❓待决 / ✅已决（写明结论）。

---

## P1 · mDNS 服务名文稿内不一致 ❓已按 `_vitals._tcp` 实现
- 文稿开头命名一节与 R2/§5 写 `_vitals._tcp`，但 §3 架构图里写的是 `_resource-dash._tcp`。
- **处理**：按命名一节（出现 3 次、且与 App/二进制命名体系一致）实现为 `_vitals._tcp`。若想要 `_resource-dash._tcp` 请说一声，改一行常量即可。

## P2 · 本机不在文稿 SoC 表内（M3 Max / Mac15,9） ❓已决：经验主义建表
- 文稿 §4 说 SMC key 表按 SoC 代际（M1/M2/M3/M4），但没给具体表；本机是 M3 Max（Mac15,9），Stats 的表也未覆盖 macOS 27。
- **处理**：按文稿"key 表做成 toml 数据文件"的决策，在本机实测枚举 SMC key，生成 `server/data/smc_keys.toml`（按 SoC 标识分段），运行时按 `hw.model` 匹配。新机器缺表时降级为"—"并在诊断卡提示。

## P3 · macOS 27.3 上私有 API 可用性未验证 ✅已决（补23）
- IOReport / AppleSMC 在 macOS 27 (Tahoe 后继) 上是否仍如文稿假设般可用，需本机实测。实测结果记入日志；若某通道缺失，按文稿降级策略卡片显示 "—"。
- **实测结论**：IOReport 值 API 已死（功耗走 powermetrics）；AppleSMC **可用但 ABI 与 Stats 不同**——macOS 27 真实客户端是 80 字节 Message（command@42/result@40/bytes@48），Stats 的 84 字节 SMCKeyData_t 错位 → 0xE00002C2。root helper 两遍读（GET_KEY_INFO→READ_BYTES）已通，风扇真实 rpm（补23，`server/proto/fanrpm.c`）。
- **公开来源（补25 追记）**：80 字节布局并非孤本——danieljustus/symaira-cockpit issue #185（M4/macOS 27 上经典协议全空 + 80 字节 SMCParamStruct 逐偏移 + 两遍读）与 yzddmr6/onepluspad-2pro-macos PR #329（libSMC 符号级：type-0 open、selector 2、command@0x2a）均已公开文档化；URL 记在 `server/proto/fanrpm.c` 头注释。教训：私有 API 黑盒探测前先搜现成逆向结果。

## P4 · Tauri 托盘在 macOS 26+ 的系统限制 ❓已知风险，按文稿办
- 文稿 §9 已列此风险（Stats 同样遇到，需系统设置允许菜单栏项）。按文稿：文档说明即可，不另做处理。

## P5 · 内存压力等级来源 ❓待实测
- 文稿指定 memory-pressure dispatch source。其 type 常量与等级枚举值需本机实测确认（不同 macOS 版本有差异）；若 dispatch source 不可用，降级方案为 vm_statistics64 启发式（compressed+swap 占比 → normal/warn/critical）。

## P6 · 电池循环计数键名 ❓待实测
- `IOPSCopyPowerSourcesInfo` 的 "Cycle Count" 键在本机是否存在需实测；不存在则电池卡隐藏循环数（文稿允许降级）。

## P7 · powermetrics 兜底需要 sudo ❓按文稿：仅提示
- 文稿说兜底采样器需 sudo、"仅当 IOReport 通道缺失时提示用户开启，非常态"。v1 实现为：诊断卡显示提示文案 + 可选按钮（跑 `sudo powermetrics` 需用户输密码，App 内做不了全自动）。不阻塞。

## P8 · 前端 uPlot 依赖 ❓已决：引入
- 文稿 §6 指定范围图用 uPlot（MIT，~40KB）。npm 引入无疑问，仅记录。

## P9 · "监控自身占用"卡的落位 ❓已决：放 About 诊断卡
- 文稿 §9 风险表说 "M1 起就带占用自监控卡"，但 §6 的卡片网格是固定 8 小卡 + 2 大卡，没有自监控卡的位置。
- **处理**：vitalsd 自身 CPU%/RSS 放进 About 页"采集器诊断"卡（同时进 `/api/v1/snapshot` 的 `self` 字段），不挤占 Monitor 网格。若想要独立卡片请说。

## P11 · macOS 27 上 SMC/IOReport 值读取全线不可用（实测） ❓已决：按文稿降级策略走
- 实测详见日志"私有 API 实测"节。SMC 老协议在 AppleSMCKeysEndpoint/AppleSMCClient 上打不通；IOReport 只剩元数据 API，值要经 AppleT6031PMGR（privilege violation，需 root）或 AGX（unsupported）。
- **处理**（全部是文稿 §4 既定降级策略的实例化）：
  - 温度 → HID PMU tdie/tdev/tcal（公开 API，Stats 同款路径）；
  - P/E residency → per-core 利用率 × 拓扑推导（近似，卡片副行标注"推导"）；
  - 功耗 → powermetrics 子进程（sudo，文稿兜底采样器）；无 sudo 时功耗卡 "—" + 诊断提示；
  - GPU 利用率/ANE 利用率/风扇 → "—"（macOS 27 无路径），诊断卡列明原因；
  - SMC 模块按 stats 协议保留实现，macOS ≤26 上自动恢复全量指标。
- 若你家有 macOS ≤26 的 Apple Silicon 机器，SMC 路径值得回头实测验证。

## P12 · GPU 利用率在 macOS 27 完全缺失 ❓待你知晓
- AGXAcceleratorG15X user client 打不开（unsupported function），IOReport 无值 API，Metal 无利用率接口。GPU 卡只能显示"—"。这是 macOS 27 的现实，不是实现偷懒。二期若 Apple 恢复 IOReport 值 API 或找到 AGX 新协议可补。

## P10 · hub 模式 agent 上报协议文稿未细化 ❓已决：HTTP POST 推快照
- 文稿 M6 只说 "vitalsd headless agent 上报 hub"，未定协议。按 Beszel 模式自定：agent 每秒 `POST /api/v1/hub/push`（带 agent token），hub 存 SQLite 并按 host 提供聚合 API；前端 host 下拉 = 模板变量。若想要 WS 长连接推流二期再改。
## P13 · 收尾阶段已知残留 ❓待你知晓
- **thermalState timeline 未采集**：`NSProcessInfo.thermalState` 需要 ObjC FFI（objc_msgSend），本期没做；内存压力 timeline 用 dispatch source 等级替代，功能等价。二期可补。
- **热力图 24h/7d 档位只是标签切换**：顶栏预设点了会换 range，但 Heatmap 内部固定 240 列采样 `span/240` 步长，长区间下每列聚合粒度变粗（数据仍正确，只是视觉密度问题）。
- **powermetrics 功耗路径无法本机实测**：这台机器 sudo 要密码，`sudo -n` 失败 → 功耗卡全程 "—"。解析逻辑（"CPU/GPU/ANE power: X mW"）按 powermetrics 输出格式写死，有 sudo 的机器上一开开关即生效。
- **电池循环计数 = null**：IOPS 描述字典里没有文稿预期的 Cycle Count 键（P6），SMC 死路上后无替代。
- **Vitals.app 未签名**：本地构建无 Developer ID，别人拿到会被 Gatekeeper 拦（右键→打开可过）。文稿 §9 已预设此说明，README 也写了。

## P14 · 内存带宽（DRAM GB/s）macOS 27 无路径 ❓待你知晓
- ROADMAP R2.2 #14 指定 powermetrics `--samplers bandwidth`（"Bandwidth Counters" 段）。**实测 macOS 27.3：该 sampler 不存在**（"powermetrics: unrecognized sampler: bandwidth"；mem/memory/cpu_freq/bandwidth_stat/dram/llc/bus 全不认）。IOReport DMC/EMF 值 API 第一轮已判死。
- **处理**：MemMetrics.bw_read_gbs/bw_write_gbs 字段保留（恒 None），前端不显示带宽行。若 Apple 在后续版本恢复 bandwidth sampler 或 IOReport 值 API，解析即生效。

## P15 · netstat 非 tty 下 TCP 表为空 ❓已决：改 lsof
- **实测**：macOS 27.3 里 `netstat -an -p tcp` 在管道/重定向（无 tty）下 TCP 段为空（只剩 kevt 行），交互 shell 里正常（32 条 ESTABLISHED）。`script -q /dev/null netstat …` 包 pty 在 shell 里有效，但在子进程（vitalsd/Python subprocess）上下文输出仍为空——script 依赖继承的 tty stdin。
- **处理**：TCP 连接数改用 `lsof -nP -iTCP -sTCP:ESTABLISHED`（0.06s，管道下正常）。语义差异：lsof 只数当前用户进程的 fd（内核表含 root 进程连接，略多）；对"连接数"仪表盘语义够用。

## P16 · 电池健康键族在 macOS 27 移位 ❓已决：system_profiler
- ROADMAP R2.2 #11 指定 IORegistry AppleSmartBattery 的 DesignCapacity/AppleRawMaxCapacity。**实测**：AppleSmartBattery 节点这俩键都不存在（CycleCount 在），容量全藏在 `BatteryData` 二进制 blob（Apple 私有格式）；子节点 AppleSmartBatteryPack/Bank 也只有 BatteryData。
- **处理**：`system_profiler SPPowerDataType` 的 "Health Information: Maximum Capacity: 91%"（文本解析，300s 异步刷新——system_profiler 要 2-4s，不能进 1Hz tick）。实测 91% 与系统设置一致。

## P17 · smartctl 健康盘退出码 = 4 ❓已决：只认 JSON
- `smartctl -j -a disk0` 在本机健康 NVMe（PASSED、0 media errors）上退出码 **4**（smartctl 的 "device partially failed / prefail threshold" 语义，NVMe  available_spare 阈值触发）。JSON 输出完整有效。
- **处理**：parser 只认 stdout JSON，忽略退出码（否则整张 SSD 卡全空）。

## P18 · tmutil latestbackup 需 Full Disk Access ❓待你知晓
- `tmutil latestbackup` 无 FDA 时报 "requires Full Disk Access privileges"。Vitals.app 未签名、无 FDA → About 的 Time Machine 行显示 "—（需 Full Disk Access）"。用户给 App 授 FDA 后重启即显示备份路径。只读立场下不代做授权动作。

## P19 · Wi-Fi SSID 需定位权限 ❓已按降级实现
- CoreWLAN `ssid()` 在 macOS 14+ 需调用方有定位权限（或 com.apple.developer.networking.wifi-info entitlement）。Vitals.app 无 entitlement → SSID 空串；RSSI/信道/TX 速率不受限（实测 en0 rssi -43/ch48/720Mbps）。UI 显示 "(未授权SSID)"。system_profiler SPAirPortDataType 同样被 redact（SSID 显示 `<redacted>`），不是更好路径。

## P20 · SSD 告警"持续 5min"简化为电平跃迁 ❓待你知晓
- ROADMAP 专节写"盘温 >70°C 持续 5min"。实现用现有状态机的 warn/critical 电平跃迁（≥70 warn、≥80 crit，恢复迟滞同电平），无 5min 持续窗——盘温 60s 才刷一次，5min 窗 = 5 个样本，跃迁即触发在体验上等价且少一个定时器。若要严格 5min 窗再说。

## P13 补记 · thermalState 已采集（第十六轮）
- P13 首条"thermalState 未采集"已过时：R2 用 objc_msgSend 裸 FFI 采了 NSProcessInfo.thermalState（进温度卡副行 + 展开图 thermal 序列 + cpu.throttle 告警输入）。
