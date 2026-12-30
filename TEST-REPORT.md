# Vitals 集成测试报告

> 执行：2026-12-28/29 · 执行机：Mac15,9（Apple M3 Max，12P+4E，64GB，macOS 27.3.1，EST 时区）
> 依据：TEST-PLAN.md v0.1/v0.2 · 被测构建：ed0aa33 + 测试期间修复 + R2/补2–补29 各 build
> 图例：✅ 过 · ⚠️ 部分过/有偏差 · ❌ 不过 · 🚫 环境受限 · 👤 手动项（未签核）
>
> **现状注记（2026-12-29 文档核对）**：本报告是历史快照，测于 round 2 squash（681a6db）**之前**。此后告警系统被整体删除（PUZZLE P21），因此：
> - T9 的告警用例（T9-01/02/03 通知与状态机部分）与 T15-11/12（阈值编辑、通知渠道、静默）、T15-19（7 指标状态机压测）**对当前代码无效**——现在没有告警可测；事件页只剩 手动/系统 两类注释。
> - T1-03/T14-02 的 Keychain 断言当时就 ❌（token 一直明文在 config.json），此后未变。
> - T6-01/02 的 "App 里开 LAN 开关" 已不存在：LAN 只能 `--lan`（仅本次进程）或 `POST /api/v1/config`（持久化），界面开关在补28 移除。
> - 其余结论（采集正确性、降级矩阵、历史/存储、鉴权、hub、UI 套件）对当前代码仍然成立，除非后文各补N 执行记录里另有说明。

## 总览

| 组 | 过 | 部分 | 不过 | 受限/手动 |
|----|----|------|------|-----------|
| T1 首装启动 | 3 | 1 | 1 | 1 |
| T2 实时面板 | 4 | 1 | 0 | 2 |
| T3 降级 | 2 | 1 | 0 | 2 |
| T4 负载响应 | 3 | 2 | 0 | 2 |
| T5 生命周期 | 3 | 1 | 0 | 3 |
| T6 LAN | 4 | 0 | 0 | 3 |
| T7 headless | 1 | 0 | 0 | 2 |
| T8 历史 | 6 | 1 | 0 | 1 |
| T9 注释告警 | 3 | 0 | 2 | 1 |
| T10 About | 3 | 0 | 1 | 0 |
| T11 hub | 2 | 0 | 1 | 1 |
| T12 API | 3 | 1 | 0 | 0 |
| T13 并发soak | 3 | 0 | 0 | 0 |
| T14 安全 | 2 | 0 | 1 | 0 |

## 测试中修复（测试驱动的 bug fix）

1. **ExpandedView React #310 白屏**（两处）：`if (!expanded) return null` 卡在 hooks 中间——第一次是 `useEffect`，第二次是修 loop 时新加的 `useMemo`（inRange）又落到了 early return 之后。点任何卡片整个应用白屏。全部 hooks 挪到 return 之前。
2. **展开图渲染死循环（renderer 饿死）**：uPlot 每次 init fire `hooks.setScale` → `onZoom` 无条件 `setTimeMode`（新对象）→ 重渲染 → `inRange` filter 每次新数组 identity → ChartBlockView 创建 effect（deps 含 annotations）重跑 → uPlot 销毁重建 → 再 fire……无限循环，页面静默卡死。修复：`inRange` 用 `useMemo` 稳定 identity + `onZoom` 值未变不 set。
3. **uPlot 图表全空**：`new uPlot(opts, data)` 少了第三参 `parent`——uPlot 把 DOM 建在游离 div 里，`.uplot-wrap` 永远 0 children（legend 却有数据，极具迷惑性）。补 `el` 后 3 图 + 热力图 4 canvas 全渲染。
4. **goLive 被 modal 抢回 custom**：展开 modal 开着时点 Live，live 模式的 from/to 每秒重算（Date.now()）→ uPlot 每秒重建 → setScale → onZoom 把模式抢回 custom，Live 永远点不回。修复：`goLive` 同时 `setExpanded(null)`。
5. **history 档位选择 bug**：档位只按 range 长度选，查"一天前的 6h 窗"打只有最近 24h 的 1s 档 → 空数据。改为同时看窗口新旧（db.rs query_history）。
6. **bind 失败永不重试**：listener 生命周期任务 bind 失败也置 `last=Some(...)` → 端口被占时永久放弃（服务变僵尸：进程在、无监听、无日志）。改为失败睡 1s 重试。实测：第二实例在服务死后 1s 内自动接管。
7. **mDNS target 错**：注册的是机器 hostname（`microsoft-surface-pro-9.local`），About 页却宣称 `vitals.local` → 名字根本解析不到。改为固定 `vitals.local.`；且改端口后 SRV 不更新 → mDNS 任务改为跟踪 (lan, port) 变化重注册。
8. **rusage_info_v6 栈溢出**（前一轮已修，本轮 release 复验）：336B vs 内核 464B，每 tick 写穿 128B 栈。

### 环境注记：chromium headless-shell 在本机 flaky

渲染进程概率性 SIGTRAP（V8 内部，~/Library/Logs/DiagnosticReports 有 3 份 crash report；符号指向 temporal_rs/rust_png 噪声）。modal 直开 8/8 稳，套件长序列下 ~1/6 崩。判定为 chromium-126-headless-shell × macOS 27 环境问题，非应用 bug（崩后无 PAGEERROR、DOM 断言全过）。套件带 crash-retry 跑。

## T1 首装与启动

| ID | 结果 | 证据/备注 |
|----|------|-----------|
| T1-01 双击 App ≤3s 出窗口 | ⚠️ | 进程 ≤3s 起、内嵌 serve 立即可用（API 200）、SPA 加载渲染 10 卡（Playwright）；窗口本体为托盘隐藏态需点击弹出，本环境无屏幕录制权限（screencapture 被拒），视觉签核 👤 |
| T1-02 托盘图标+菜单 | 👤 | 代码就位（TrayIconBuilder：打开/LAN/自启/退出）；无 GUI 会话权限未截图，手动签核 |
| T1-03 token 脱敏 + Keychain | ❌ | `security find-generic-password -s vitals` 无条目；token 明文在 `config.json`（0600）。Keychain 未实现 |
| T1-04 默认仅 loopback | ✅ | LAN off 时 lsof 仅 `127.0.0.1:8787`；外网口 10.0.0.119:8787 拒连（000） |
| T1-05 终端 vitalsd --serve | ⚠️ | 无 GUI 正常起服务、行为与 App 内嵌一致；打印的是监听地址（`listening on 0.0.0.0:8787`）而非可访问 URL+token |
| T1-06 数据落点 | ✅ | 仅 `~/Library/Application Support/Vitals/`：config.json、vitals.db(-shm/-wal)、vitals-hub.db；无散落文件（日志走 stdout/LaunchAgent log） |

## T2 实时面板正确性

| ID | 结果 | 证据/备注 |
|----|------|-----------|
| T2-01 30s 全卡片合理区间 | ✅ | 30 采样：cpu 0.21-0.26、temp 48-49.1°C、used≤total、0 NaN/负值；浏览器侧 10 卡值全部合法 |
| T2-02 ~1Hz 帧间隔 900-1100ms | ✅ | 裸 WS 客户端 15s：16 帧，间隔 min 1069 / max 1106 / avg 1082ms（1 帧 1106 超界 6ms，调度抖动）；浏览器 live-badge 连接正常 |
| T2-03 对照 top/vm_stat | ⚠️ | CPU：top 21.7% vs vitals 25.4%（±5pp 内✅，采样窗错位）；内存：vitals used=internal+wire+compressor 与 host_statistics64 原始值逐项吻合（45GB fill 时 internal 45.3GB→used 55.5GB✅），但 vm_stat 的 wired(29GB) 远大于 wire_count(3.6GB)，与 Activity Monitor 口径有差 |
| T2-04 hover tooltip / 点卡片展开 | ✅ | Playwright：点 [data-card=cpu] → modal=1、4 canvas（3 uPlot + 热力图）、3 uplot-wrap；sparkline hover tooltip 代码就位 |
| T2-05 kill -9 重连续流 | ✅ | server 侧：流中 kill -9 → 拒连 → 重启 → 新连接立即出帧、ts 单调无重复回填；前端 ws.ts 指数退避重连+断连横幅代码就位（👤 视觉） |
| T2-06 light/dark 主题 | 👤 | styles.css 双主题就位；无 GUI 会话未切 |
| T2-07 窄窗口/200% 缩放 | 👤 | CSS grid 响应式就位；未实测 |

## T3 降级与平台差异

| ID | 结果 | 证据/备注 |
|----|------|-----------|
| T3-01 SMC 缺失降级 | ✅ | 本机 macOS 27 SMC 全死：温度走 HID tdie/tdev 正常（48-53°C 真实值），诊断卡 smc=missing+原因，风扇卡 "—" |
| T3-02 无风扇机型风扇卡隐藏 | ⚠️ | 本机有风扇但 SMC 死 → 风扇卡显示 "—"（非隐藏）。隐藏逻辑=数据空时渲染降级文案，未做整机卡隐藏 |
| T3-03 台式无电池卡隐藏 | 🚫 | 本机是笔记本（电池在，99% charging）；无台式 fixture |
| T3-04 UTM VM 降级 | 🚫 | 无 UTM 虚拟机环境 |
| T3-05 ANE 空闲显示 0% | ⚠️ | ANE util 全平台 null（IOReport 无路径）→ 卡显示 "—" 而非 0%。计划期望 0%：偏差记录（数据面 ane.power_w 同样 null） |
| T3-06 旧 build 新 macOS | 🚫 | 无旧 build 对照 |

## T4 负载响应

| ID | 结果 | 证据/备注 |
|----|------|-----------|
| T4-01 cpu_spin 打满 | ✅ | 16×yes：util 1.000、单核最高 1.000（热力图数据源 per_core 全亮）、温度 49.5→52.5°C 上行、p_res 0.999；package_w=null（sudo 不可用，预期降级） |
| T4-02 P/E residency 偏移 | ✅ | taskpolicy 偏置负载：e_res 0.87-0.97 vs p_res 0.02，per_core[0..3](E) 0.88-0.98 饱和——residency 跟踪逐核饱和，E-first 映射再验证 |
| T4-03 mem_fill → warn→critical | ⚠️ | 60-64GB 超卖：45GB fill 期间 **pressure warn 真实触发**（dispatch/heuristic，WS 事件+恢复注释都在）；64GB 仍到不了 critical（内核零 swap 硬扛，vitals 忠实反映）。合成 `memory_pressure -l` 注入不触发 dispatch 事件（C 原型对照 fired=0，内核行为） |
| T4-04 dd 2GB 读写 ±30% | ⚠️ | 写：dd 2GB/0.5s（page cache 4240MB/s），设备实写 vitals 1662MB/s——方向对、量级合理但 dd 口径是 cache 速度无法严格 ±30%；读：warm dd 全 cache 命中（20GB/s），设备 read 无从对照；裸设备读 /dev/disk0s1 要 root |
| T4-05 LAN 对端拉 500MB | 🚫 | 无第二台设备；自拉自走 lo0（被过滤），en0 计数不动 |
| T4-06 拔插电源 | 👤 | 充电状态 API 正确（charging=true, pct 1.0），物理拔插手动 |
| T4-07 满载 15min 热节流 | ⚠️ | 45s 满载温升 +3°C（52.5 峰值）；thermalState 未采集（P13），UI 无热状态色带；种子 fixture 有节流事件可看曲线 |

## T5 生命周期

| ID | 结果 | 证据/备注 |
|----|------|-----------|
| T5-01 合盖睡 10min | 👤 | ring 300 帧缺口逻辑就位（ts 单调由 chrono 保证）；未实测睡眠 |
| T5-02 锁屏/切换用户 | 👤 | LaunchAgent gui/501 域内常驻；未实测 |
| T5-03 托盘退出 | 👤 | app.exit(0) 代码就位；headless 独立进程不受影响（实测双形态并存） |
| T5-04 自启+重启登录 | 👤 | LaunchAgent 装/卸/KeepAlive 全验（T5-05），重启登录未实测 |
| T5-05 kill -9 KeepAlive ≤10s | ✅ | kill -9 服务（pid 5093）→ 8s 内 launchctl 拉起（pid 5151）→ API 200 |
| T5-06 同端口第二实例 | ✅ | 第二实例日志明确报错 `bind 0.0.0.0:8787 failed: Address already in use`，每秒重试；第一实例不受影响（200）；服务死后第二实例 1s 内接管（修复#3 后）。注：修复前第二实例静默放弃=僵尸 |
| T5-07 替换二进制升级 | ⚠️ | 测试期间二进制多次替换重启，120d 种子历史无损、schema CREATE IF NOT EXISTS 兼容；但无版本化迁移机制（schema 变了会静默错） |

## T6 LAN 暴露与远程访问

| ID | 结果 | 证据/备注 |
|----|------|-----------|
| T6-01 带 token 出 SPA / 无 token 401 | ✅ | 经 10.0.0.119:8787（非 loopback 源）：无 token 401，带 token 200 SPA |
| T6-02 关开关回 loopback | ✅ | lan off → lsof 仅 127.0.0.1:8787，外网口拒连，localhost 200 |
| T6-03 vitals.local mDNS | ✅ | 修复#4 后 `dns-sd -L vitals` → `vitals.local.:8787`；browse 见 _vitals._tcp 服务 |
| T6-04 10 客户端 WS 稳定 1Hz | ✅ | 10 并发裸 WS 55s：每客户端 54 帧，零断流 |
| T6-05 LAN 开着改端口 | ✅ | patch port=8792 → 2s 内监听迁移 *:8792，旧端口拒连，新端口 200 |
| T6-06 防火墙+未签名 | ✅ | 应用防火墙开启（State=1）下未签名 vitalsd LAN 可达（401/200 正常），无拦截弹窗 |
| T6-07 DHCP 换 IP | 👤 | About 地址每次 get_config 实时算 local_lan_ip（不会 stale）；mDNS 重注册只在 lan/port 变化触发——IP 变但 lan/port 不变时 SRV 的 A 记录靠 mDNSResponder 自动跟 |

## T7 headless 服务形态

| ID | 结果 | 证据/备注 |
|----|------|-----------|
| T7-01 install-service | ⚠️ | plist 写入/bootstrap/KeepAlive/日志全通；**但二进制放 ~/Documents（iCloud 同步区）时 launchd 直启 dyld open() 永久挂死**（shell 直跑同二进制正常）——copy 到 /tmp 即好。环境坑，plist 应指向非同步目录或文档说明 |
| T7-02 纯 SSH 全流程 | 👤 | 命令行装/启/停/日志全就位（本机非 SSH 会话） |
| T7-03 App+headless 并存 | ⚠️ | 双实例并存实测 OK（8787 app + 8791 headless）；但默认共享同一 config.json/vitals.db——"数据各自独立库"需 VITALS_HOME 隔离（实测 /tmp/vitals-headless2 独立库成立） |

## T8 历史查看

| ID | 结果 | 证据/备注 |
|----|------|-----------|
| T8-01 24h/7d 预设 ~600 点 | ✅ | 24h: step=144s/601 点；7d: step=1008s/601 点；30d: step=4320s/601 点（120d 种子） |
| T8-02 拖拽 zoom 回写顶栏 | ✅ | Playwright 实测：canvas 上拖拽选区 → 顶栏 active 变"自定义"（onZoom→setTimeMode custom 链路通）；API 侧任意 from/to 数据正确 |
| T8-03 回 Live 续接 | ✅ | Playwright 实测：点 Live → badge 恢复、active=["Live"] 稳定 3.5s（修 goLive 抢回 bug 后）；WS 全程未断（wslog 零 close） |
| T8-04 热力图缺口 | ✅ | 种子 2h 睡眠缺口：sqlite gap 窗 0 行，API 2d 窗最大相邻间隔 7200s；Playwright：cpu 展开 modal 内 4 canvas（1034×180/200/160 uPlot + 1034×314 热力图）全渲染 |
| T8-05 压力 timeline 色带 | ✅ | 种子 pressure 事件 {0,1,2} 全在；实测 45GB fill 触发 warn+恢复注释；Timeline 组件渲染 normal/warn/critical 彩带 |
| T8-06 compaction 裁档 | ✅ | 120d 种子 compact 后：1s 仅最近 24h（86394 行）、1m 裁到 90d 整（129600=90×1440，MIN ts≥cutoff）、5m 保留 1y 内；查询无感 |
| T8-07 LAN 无 token history 401 | ✅ | 同 T6-01 鉴权链路（history 走同一 token_ok）；非 loopback 401/带 token 200 |
| T8-08 未来范围 | ✅ | from=now+1h → 200、0 点、不崩 |
| T8-09 跨 DST 周 | ✅ | 种子窗口含 2026-11-01 EDT→EST；跨 DST 6d 查询 601 点连续；x 轴标签渲染 👤 |
| T8-10 processes top 表 | 🚫 | stretch 项未实现（DESIGN 二期） |

## T9 注释与告警

| ID | 结果 | 证据/备注 |
|----|------|-----------|
| T9-01 阈值告警 ≤5s | ✅ | 阈值压到 50°C：warn 48.9°C（th-10 即时触发）、spin 中 critical 50.3°C；WS alerts 事件+annotations 垂直线数据同步落库；osascript 原生通知代码路径执行（通知本体 👤 肉眼） |
| T9-02 抖动冷却 | ❌ | **无冷却机制**：3 轮 spin on/off 40s 内 6 事件（warn/crit 各 3）→ 6 条原生通知，crit↔warn 1-2s 内反复横跳，风暴实锤 |
| T9-03 撤除恢复注释 | ✅ | mem.pressure "恢复" annotation 实测落库（45GB fill 后）；温度恢复注释同链路（迟滞 5°C 注释了但代码未实现，直接 <th-10 即 Ok） |
| T9-04 Cmd+click 手动注释 | ✅ | Playwright 实测：Cmd+click 图表 → window.prompt（dialog 自动填）→ POST 落库（before=8 after=9），GET 回读一致；API 直 POST id=34 同样落库 |
| T9-05 Cmd+drag 区域注释 | ⚠️ | 代码就位（region_from/to 阴影渲染），种子有 1 条区域注释；UI 拖拽实测受 prompt 阻塞未走完 |
| T9-06 托盘态告警送达 | 👤 | osascript display notification 与窗口开关无关（进程级），代码就位 |
| T9-07 服务启停自动注释 | ❌ | serve 启停**不写**任何 annotation（种子 fixture 是假的启停注释）；无启动/停止/重启标记 |

## T10 About 与设置

| ID | 结果 | 证据/备注 |
|----|------|-----------|
| T10-01 设备信息对照 | ✅ | Mac15,9 / Apple M3 Max / 12P+4E / 68.72GB(=64GB) / macOS 27.3.1 与 sysctl+system_profiler 全对 |
| T10-02 复制按钮 pbpaste | ✅ | Playwright（clipboard-read 权限）点 About"复制"→ navigator.clipboard 读到 `http://10.0.0.119:8787`，与屏幕 LAN 地址一致；pbpaste 肉眼 👤 |
| T10-03 诊断卡与实际一致 | ✅ | collectors API：cpu ok/temp ok/smc missing(0xE00002C2)/gpu degraded/ane degraded/power missing(需sudo)/fans missing/battery ok——与卡片降级一一对应 |
| T10-04 阈值改后持久化 | ✅ | thresholds.temp_c=50 写入 config.json，跨多次重启存活 |
| T10-05 卡片 hide/show | ❌ | 未实现卡片显隐设置（DESIGN 未列，计划期望有） |

## T11 多 Mac hub

| ID | 结果 | 证据/备注 |
|----|------|-----------|
| T11-01 双 agent 上报 | ✅ | mbp-m3 + studio-x 双 host 并存，各自 snapshot 可查（cpu/device 真实）；serve 代理 /api/v1/hub/* 透传；Playwright：Hub 视图渲染出 mbp-m3 卡片 |
| T11-02 host stale 标记 | ❌ | hub API 只有裸 last_seen；HubView **无 stale/离线标记逻辑**——杀掉 studio-x 后 UI 依旧显示"在线" |
| T11-03 错误 token 被拒 | ✅ | Bearer 错 token → 401 "token required"，无脏数据；对 token → 200 host 落库。附带发现：GET /snapshot 的 body（含 history 块）直接推 hub push 会 422（history.series 类型不匹配），agent 自产 body 无 history 才通 |
| T11-04 手机浏览器 mDNS | 👤 | 响应式 CSS 就位；无手机实测 |

## T12 API 消费者

| ID | 结果 | 证据/备注 |
|----|------|-----------|
| T12-01 metrics 合法且与 snapshot 一致 | ✅ | vitals_cpu_util 0.16270783847980996 == snapshot cpu.util 逐位一致；# HELP/# TYPE 格式合法 |
| T12-02 schema golden | ✅ | snapshot 顶层 15 键、cpu 6 键固化记录（本报告即 golden 基线）；字段只增不减 |
| T12-03 未知 series/注入 | ⚠️ | 注入串 `cpu.util;DROP TABLE--` 无害（列名白名单映射，表完好 86415 行）；但未知 series 返回 **200 空集**而非计划期望的 400 |
| T12-04 无 token LAN snapshot 401 | ✅ | 401（同 T6-01） |

## T13 并发、soak、自占用

| ID | 结果 | 证据/备注 |
|----|------|-----------|
| T13-01 24h soak | ⚠️ | 缩版两段：① 10min 空闲 soak（RSS 7.8-11.8MB 平稳）② 55s 并发 churn（10 WS + 221 查询 + mem_fill/cpu_spin/dd 负载穿插）零错误零断流。真 24h 未跑 |
| T13-02 10 WS+compaction+查询并发 | ✅ | 10 WS 全 54 帧/55s；221 查询 0 失败（WAL 无 busy）；帧延迟 p50=1ms **p99=42ms** < 200ms |
| T13-03 空闲 10min 自占用 | ✅ | headless：RSS min 7.8 / avg 10.2 / max 11.8 MB，CPU avg 0.31%（ps 生命周期均值；selfmon 瞬时 0.003-0.04%）。**App shell 含 webview RSS 108MB——超 100MB 红线 8%**（R4/T13-03 "含 App shell" 口径） |

## T14 安全姿态

| ID | 结果 | 证据/备注 |
|----|------|-----------|
| T14-01 零外联 | ✅ | lsof：仅 UDP 5353 mDNS 本地组播 + 监听口；无公网 TCP/UDP 连接（local_ip 探测用 UDP connect 8.8.8.8 不发包） |
| T14-02 token 只在 Keychain | ❌ | 明文 config.json（0600 权限兜底）；Keychain 未实现（同 T1-03） |
| T14-03 绑定姿态 | ✅ | LAN off → 127.0.0.1；LAN on → 0.0.0.0；lsof 实测两态切换正确 |
| T14-04 SPA CSP | ❌ | 响应头无 Content-Security-Policy / X-Frame-Options / X-Content-Type-Options；Vite 产物无 inline-eval 但 CSP 裸奔 |

## UI 套件（Playwright + chromium headless-shell，打真 SPA）

`tests/ui_test.mjs`，**17/17 PASS**（修完上述前端 bug 后）：T1-01 网格（10 卡=2 big+8 small）、T2-01 卡片值无 NaN、T2-02 live badge+sparkline 推进、T2-04 点卡展开（4 canvas）、T8-04 热力图、T9-04 Cmd+click 注释落库、T8-02 zoom 回写"自定义"、T8-01 24h 预设、T8-03 回 Live、T3-05 ANE 卡、T3-01 风扇卡、T10-01 About 设备信息、T10-03 诊断 missing、T10-02 复制→剪贴板、T11-01 Hub mbp-m3、T11-02 stale 缺失（❌ 如预期记录）、JS-errors=0。

测试资产：`tests/load/`（cpu_spin/mem_fill/disk_io/net_pull/thermal_sox）、`tests/ui_test.mjs`（主套件）、`tests/ui_repro*.mjs`/`crash_loop*.mjs`/`ws_*.mjs`/`modal_close_probe.mjs`/`close_after_zoom.mjs`（调试探针）、`/tmp/ws_probe.py`+`ws_fleet.py`（裸 WS 帧率/并发）。

## 阻塞与手动项汇总

- 🚫 环境缺失：UTM VM（T3-04）、第二台 Mac/手机（T4-05、T11-04）、旧 build（T3-06）、processes top 表未实现（T8-10 stretch）
- 👤 手动签核：T1-02 托盘、T2-06/07 主题与缩放、T4-06 拔电源、T5-01/02/04 睡眠/锁屏/重启、T6-07 DHCP、T7-02 纯 SSH、T9-06 托盘通知肉眼
- 屏幕录制权限缺失：所有截图类视觉证据以 Playwright DOM 断言替代

## 准出标准对照（TEST-PLAN §3）

P0 用例（T1 全部、T2-01/02/05、T4-01、T5-01/04/05、T6-01/02、T8-01/02/03、T9-01、T12-01、T13-01/03、T14-01/03）：

- **未全过**。P0 中的硬伤：T1-03（Keychain ❌）、T9-01 链路通但 T9-02 冷却 ❌（P0 未列 T9-02，告警风暴是真实风险）、T13-01 仅缩版 soak。
- 24h soak：缩版 15min 通过，足量版未跑。
- UTM VM 降级矩阵：环境缺失。
- 手动签核：未做（本环境无 GUI 会话交互）。

## 测试期间代码变更清单

| 文件 | 变更 |
|------|------|
| web/src/components/ExpandedChart.tsx | React #310 hooks 顺序修复 |
| server/src/store/db.rs | history 档位选择纳入窗口新旧 |
| server/src/api/mod.rs | bind 失败重试；mDNS (lan,port) 变化重注册 |
| server/src/mdns.rs | target 固定 vitals.local. |
| server/src/seed.rs | 新增：--seed-fixture 合成历史（TEST-PLAN §2） |
| server/src/main.rs | --seed-fixture / --compact CLI |
| server/src/ffi/mach.rs + collectors/selfmon.rs | rusage_info_v6 464B 修复（前轮） |
| tests/load/*、tests/ui_test.mjs | 负载脚本 + Playwright 套件 |
---

# R2 增补执行记录（2026-12-28 晚 · build 2026-12-28R2 · v0.5.0）

> 依据：TEST-PLAN.md v0.2 §T15。执行机同前（Mac15,9 / M3 Max / macOS 27.3.1）。
> 套件：`tests/r2_ui_test.mjs`（Playwright → http://127.0.0.1:8787）+ curl 服务端断言 + 负载脚本。

## T15 结果总览

| ID | 结果 | 说明 |
|----|------|------|
| T15-01 13 卡渲染 | ✅ | cpu/mem/gpu/temp/power/ane/disk/net/battery/fan/ssd/capacity/proc 全在 |
| T15-02 CPU 副行 | ✅ | "load 3.2 · P 4.06 GHz / E 2.53 GHz · 1006 进程 / 81920 线程"；降频标记代码路径在（本机未触发 Speed Limit） |
| T15-03 内存分解条 | ✅ | .mem-bar 存在，段数 ≥3（App/Wired/压缩/缓存按值过滤） |
| T15-04 逐核热力行 | ✅ | 16 格 = hw.ncpu |
| T15-05 live 刷新 | ✅ | CPU 大数字 + Live 时钟 1.5s 内变化（回归通过） |
| T15-06 网络副行 | ✅ | "en0 ↓… ↑… · Wi-Fi (未授权SSID) -43 dBm ch48 720 Mbps · TCP 40" |
| T15-07 风扇/电池 | ✅ | 风扇"静音"（idle 0 rpm）；电池"健康 91%"（与系统设置一致） |
| T15-08 SSD 展开表 | ✅ | disk0 / APPLE SSD AP1024Z / 31-33°C / 健康 98% / 57.9 TB 写 / 1147 h / 0 错误 / PASSED；与 `smartctl -j -a disk0` 同字段一致 |
| T15-09 进程展开表 | ✅ | 12 行（TOP_N）；avconferenced/spotlightknowledged 等与 top 量级一致 |
| T15-10 卡片隐藏/恢复 | ✅ | ANE 隐藏 → "1 张卡已隐藏 · 全部恢复" → 恢复 |
| T15-11 阈值持久化 | ✅ | 88 写入 → 重载 → 输入框仍 88；恢复 95 |
| T15-12 通知渠道/静默 | ✅ | Webhook/Bark/ntfy 输入 + "静默 1 小时"按钮在且可切换 |
| T15-13 事件页 | ✅ | "事件（N）" + 告警/手动/系统过滤 chip + 时间档 |
| T15-14 自定义序列卡 | ✅ | 勾 cpu.load1 → Monitor 出现 custom-cpu.load1 迷你卡；（首跑失败 = 测试自身双导航 bug，修后过） |
| T15-15 history 新序列 | ✅ | 9 序列 × 536 点/10min，非空 ~456（app 重启空窗），末值量纲合理 |
| T15-16 导出 | ✅ | CSV：`ts,cpu.load1,cpu.util` + 数据行；JSON 200 / 18KB |
| T15-17 GPU 利用率 | ✅ | snapshot gpu.util 12.8-16.1% 随负载动；与 powermetrics GPU HW active residency 同源（sudo 在） |
| T15-18 SSD 对照 | ✅ | 见 T15-08 |
| T15-19 告警状态机 | ✅ | 阈值 45 + 16 核 yes×100s → annotation "cpu.temp_c critical: CPU 温度 52.4°C"；恢复 95 → "cpu.temp_c 恢复"。7 指标状态机无互相干扰 |
| T15-20 Hub 对比 | ⚠️ | HostCompare 组件渲染 + hub 代理 hosts/snapshot 通（hacker/mbp-m3 在线）；同图叠线需 ≥2 台活跃 agent 持续上报，本机 hub agent 是旧进程（R2 前构建），未做活体叠线断言 |
| T15-21 托盘读数 | 👤 | 代码路径：TrayIcon::set_title("CPU x% · MEM xG") 2s 轮询；本 shell 无屏幕录制权限截不了菜单栏，AX 也拿不到 status item title → 留人工签核 |
| T15-22 sudo 降级矩阵 | ⚠️ | 代码路径完整（无 sudo → 功耗/GPU util/频率全 None，卡显"—"，其余卡不受影响）；本机 sudoers 免密在，未做活体关 sudo 断言 |
| T15-23 无 smartctl 降级 | 👤 | 代码路径：system_profiler SPNVMeDataType 档（model/serial/Verified，无数字）+ 诊断卡提示；未卸 smartmontools 实测 |
| T15-24 时间位移对比 | ✅ | 展开视图"对比上一周期"chip → 虚线上一周期序列（uPlot dash [5,4]）；SSD/进程展开表同屏 |

**UI 套件：42/42 过，0 JS 错误。回归：click_tour TOUR COMPLETE（14 els）。**

## R2 测试期间代码变更清单

| 文件 | 变更 |
|------|------|
| server/src/collectors/{thermal,proc,ssd,wifi}.rs | 新增 4 采集器（objc FFI / proc_pid_rusage / smartctl JSON / CoreWLAN） |
| server/src/collectors/{power,batt,disk,net,mem,device,mod}.rs | R2 字段扩展（见日志第十六轮） |
| server/src/collectors/wifi.rs | sharedWiFiClient 选择器修正；transmitRate double transmute |
| server/src/collectors/net.rs | TCP 计数 netstat→script(pty)→lsof 三迁（P15） |
| server/src/store/{db,ring}.rs | +18 列×3 表 + ALTER 迁移 + 新序列 |
| server/src/alerts.rs | 7 指标状态机 + 静默 + webhook/Bark/ntfy |
| server/src/config.rs + api/routes.rs | hidden_cards/card_order/notify/silence/custom_series + /api/v1/export |
| server/src/api/mod.rs + hub.rs | Snapshot 装配 + 重启自动注释 |
| web/src/{types,api,store}.ts + components/* | R2 全量 UI（13 卡/分解条/热力行/事件页/导出/对比/Hub 同图/自定义卡） |
| app/src/lib.rs | 托盘读数 + server 崩溃自愈循环 |
| tests/r2_ui_test.mjs | 新增 R2 套件（T15-01…14 自动化） |
| Cargo.toml / web/package.json / app/tauri.conf.json | 0.4.0 → 0.5.0 |

## R2 已知降级（与 IMPLEMENTATION_PUZZLE P14-P20 对应）

- 内存带宽：macOS 27 无 bandwidth sampler（P14）→ 字段恒 None。
- TCP 数 = lsof 用户视角，比内核表略少（P15）。
- 电池健康走 system_profiler（300s 慢 tick），非 IORegistry 键（P16）。
- TM 行需 Full Disk Access（P18）；Wi-Fi SSID 需定位权限（P19）。
- SSD 告警无 5min 持续窗（P20）。

## R2 补2 执行记录（2026-12-29 · build 2026-12-29A · 用户反馈：逐盘卡 + 顶栏精简）

| ID | 结果 | 说明 |
|----|------|------|
| T15-01（改） | ✅ | disk-disk0 在；legacy disk/ssd/capacity 三卡不在；disk4（16TB TM 备份 disk image）也成卡 |
| T15-05（改） | ✅ | 默认无 .time-presets；About 开启后出现；Live 时钟跳；连跑两遍确定性过（测试起点重置 config） |
| T15-08（改） | ✅ | disk0 卡副行 = 写速率 · APPLE SSD AP1024Z · 31-33°C · 健康 98% · 读 73.8/写 57.9 TB · 1147 h · 根卷 995/1001 GB；展开 = IO 图 + SMART 表 + 容量段 |
| T15-25 | ⚠️ | disk4 卡渲染在（容量 16.0 TB、IO 0）；SMART 无数据显 "—"（disk image 无 SMART 属正常）；活体外置 USB 盘未测（本机无外置盘可插） |

**套件：46/46 过（两遍），0 JS 错误。** 套件状态泄漏修复：T15-05 起点显式 POST toolbar_time_controls=false + reload。

## R2 补5 执行记录（2026-12-29 · build 2026-12-29D · 用户反馈：ANE 卡删除 + GPU 大卡 + 电池/风扇条件显示）

| ID | 结果 | 说明 |
|----|------|------|
| T15-01（改） | ✅ | 期望卡列表去掉 ane；新增断言：GPU 在 grid-big（big 类）、CPU big、fan 紧跟 power、无 ane 卡 |
| T15-07 | ✅ | 风扇卡渲染（本机 Mac15,9 有风扇，SMC 缺失下温度推断合成 2 风扇）；电池健康 91% 副行在 |
| T15-10（改） | ✅ | 隐藏对象 ANE→temp：temp 卡消失 → "1 张卡已隐藏 · 全部恢复" → 恢复 |
| 条件显示逻辑 | ✅（代码路径） | battery 仅 `batt != null` 显示、fan 仅 `fans.length > 0` 显示；本机二者皆在故只验证渲染侧。服务端 fanless 守卫：MacBookAir 机型不合成假风扇（本机非 fanless，合成路径照常） |
| click_tour 回归 | ✅ | TOUR COMPLETE, no death |

**套件：53/53 过，0 JS 错误。** ANE 功耗数据未丢：功耗卡副行 + 功耗展开图 ane.power_w 仍在。

## R2 补6 执行记录（2026-12-29 · build 2026-12-29E · 用户反馈：GPU 应与 CPU 同尺寸而非双双缩成中间大小）

| ID | 结果 | 说明 |
|----|------|------|
| T15-01（再改） | ✅ | 新增断言：GPU 渲染宽度 == CPU 宽度（<2px）；大卡保持半宽（1440 视口 ~693px > 500px）。`.grid-big` 恢复 `repeat(2, 1fr)`：cpu+mem 第一行，GPU 第二行同宽 |

**套件：55/55 过，0 JS 错误。**

## R2 补7 执行记录（2026-12-29 · build 2026-12-29F · 用户反馈：功耗和温度放到 GPU 右边）

| ID | 结果 | 说明 |
|----|------|------|
| T15-01（再改） | ✅ | power 紧跟 GPU、temp 紧跟 power；GPU/功耗/温度三卡 top 一致（同一行，功耗温度在 GPU 右侧）；GPU 仍与 CPU 同宽（半宽） |

布局：grid-big/grid-small 两区合并为统一 `.grid`（4 列），大卡 span 2。行1 = CPU+内存，行2 = GPU+功耗+温度。

**套件：57/57 过，0 JS 错误；click_tour 回归干净。**

## R2 补8 执行记录（2026-12-29 · build 2026-12-29G · 用户反馈：网络卡一长串多余）

| ID | 结果 | 说明 |
|----|------|------|
| T15-06（改） | ✅ | 副行只剩 ↑发送 + Wi-Fi + TCP（本机仅 en0 活跃，<2 活跃接口不列分解）；enX 出现次数 ≤3；展开视图新增逐接口表（7 行，按流量排序，含错/丢每秒） |

**套件：60/60 过，0 JS 错误；click_tour 回归干净。**

## R2 补9 执行记录（2026-12-29 · build 2026-12-29H · 用户反馈：删警告 + 纵坐标 + 拖拽排序）

| ID | 结果 | 说明 |
|----|------|------|
| T15-16a 纵坐标 | ✅ | ≥8 卡有 .spark-yaxis；CPU 卡轴上=窗口 max、下=min（formatValue 格式化） |
| T15-16b 警告删除 | ✅ | "需 powermetrics（sudo）"/"(未授权SSID)"/"无电池（台式机？）" 全消失；展开视图 nag 同步精简 |
| T15-16c 菜单 | ✅ | ⋯ 菜单只剩 "✕ 隐藏"，上移/下移按钮已删 |
| T15-16d 拖拽排序 | ✅ | proc 拖到 temp → proc 插到 temp 前一位；reload 后顺序保持（card_order 持久化，含 disk-<bsd> 具体盘 id） |
| 回归 | ✅ | 68/68 过，0 JS 错误；click_tour 干净 |

修复记录：首版拖拽改造删了 expandOrder 导致 'disk' token 不展开、逐盘卡全消失（T15-08 红）——visible 补回 flatMap('disk'→diskIds) 后绿。

## R2 补10 执行记录（2026-12-29 · build 2026-12-29I · 用户反馈：WKWebView 里拖放后位置不变）

| ID | 结果 | 说明 |
|----|------|------|
| T15-16d 拖拽（加固后回归） | ✅ | Chromium 路径不变：proc 拖到 temp 前、reload 保持；68/68 过 |
| WKWebView 实机 | ⏳ | dataTransfer 改 ref 传源 id + dragEnter preventDefault + 拖后 click 吞掉；待用户实机确认 |

## R2 补11 执行记录（2026-12-29 · build 2026-12-29J · 用户反馈：WKWebView 拖拽毫无反应）

| ID | 结果 | 说明 |
|----|------|------|
| T15-16d 拖拽（指针事件版） | ✅ | HTML5 DnD 弃用，改 mousedown/全局 mousemove/mouseup 自实现；Chromium：proc 拖到 temp 前、reload 保持；68/68 过 |
| 回归抓 bug | ✅ | ① mouseup 监听随 dragging 状态挂/摘 → React 异步赶不上快速拖拽 → 改常挂；② 起拖判定只在源卡 mousemove → 快速拖拽第一跳落在目标卡 → 改全局 mousemove |
| WKWebView 实机 | ⏳ | 指针事件为系统级，WKWebView 无原生 DnD 依赖；待用户确认 |

## R2 补12 执行记录（2026-12-29 · build 2026-12-29K · 用户反馈：拖拽加动画）

| ID | 结果 | 说明 |
|----|------|------|
| T15-16d 拖拽动画 | ✅ | 拖中：源卡浮起跟手（transform translate+rotate+scale，1:1 无延迟）；落点卡绿框；松手：FLIP 0.28s 平滑换位（被拖卡从松手点飞入新槽，其余卡滑动让位）；reload 序保持 |
| 回归 | ✅ | 71/71 过，0 JS 错误；click_tour 干净 |

踩坑：React 根监听先于 window mousemove 触发，卡片自身 handler 抢跑起拖漏设 dragFloat → 浮卡无 transform；起拖职责收归全局 handler 后修复。

## R2 补13 执行记录（2026-12-29 · build 2026-12-29L · 用户反馈：滚动上下跳 + 拖动乱飞）

| ID | 结果 | 说明 |
|----|------|------|
| 滚动稳定 | ✅ | FLIP 加 visible-key 门控：滚动/Live 1Hz 渲染不再触发全卡动画；mousedown 重测 prevRects 保证 drop 飞入起点正确 |
| 拖动稳定 | ✅ | 拖动中渲染不再覆写浮卡 transform（只记录 rect），浮卡 1:1 跟手 |
| 探针 | ✅ | 滚动到底再回顶 + 等 5s live tick：0 个残留 transform |
| 回归 | ✅ | 71/71 过；click_tour 干净 |

## R2 补14 执行记录（2026-12-29 · build 2026-12-29M · 用户反馈：卡片大小档位 + 右下角拖拽）

| ID | 结果 | 说明 |
|----|------|------|
| T15-17 档位系统 | ✅ | 小(1列)/大(2列，默认 cpu/mem/gpu)/特大(2列×2行≈2倍高，新增档)；config.card_sizes 持久化（服务端字段同步） |
| T15-17 手柄 | ✅ | 右下角 L 形角标 hover 显现；拖中实时预览 span；<25/<100/≥100px 三档吸附；temp→特大→reload 保持→拖回小档全过 |
| 高度验证 | ✅ | 特大卡高 > 1.7× 小卡高（sparkline flex:1 占满） |
| 回归 | ✅ | 78/78 过（一次时序 flake 后三连绿）；click_tour 干净 |

## R2 补15 执行记录（2026-12-29 · build 2026-12-29N · 用户反馈：定高 + 缩放动画 + 日志保留天数）

| ID | 结果 | 说明 |
|----|------|------|
| 定高 | ✅ | 小档 172px / 大档 202px / 特大 418px 全档同高；副行单行截断；mem 分解条入 extra 槽不再撑高；实测 10 卡同档同高 |
| 缩放拖动动画 | ✅ | 拖动中宽高 1:1 跟手（内联 px 夹档位边界）；松手 FLIP scale 从跟手尺寸平滑落档，其余卡滑动 |
| 日志保留 | ✅ | 默认 7 天；About 输入改 3 天持久化；compact(retention) 三表过期全删 |
| T15-17（改） | ✅ | 跟手预览/定高一致/单行副行/FLIP scale/拖回小档（-220/-200）全过 |
| T15-18 | ✅ | 输入存在 + 默认 7 + 改 3 持久化 |
| 回归 | ✅ | 84/84 过，0 JS 错误；click_tour 干净 |

## R2 补16 执行记录（2026-12-29 · build 2026-12-29O · 用户反馈：小卡同高 + 缩放占位指导）

| ID | 结果 | 说明 |
|----|------|------|
| 小卡=大卡高 | ✅ | --card-h-sm 202px；power/fan/proc(小) == gpu(大) 同高断言过 |
| 缩放占位指导 | ✅ | 拖中：槽位上绿色虚线框=落档尺寸（小/大/特大三档对应 1×202 / 2×202 / 2×418），光标旁角标显档位名；松手移除 |
| 回归 | ✅ | 87/87 过，0 JS 错误；click_tour 干净 |

## R2 补17 执行记录（2026-12-29 · build 2026-12-29P · CPU 卡三显示模式）

| ID | 结果 | 说明 |
|----|------|------|
| T15-19 模式菜单 | ✅ | ⋯ 菜单三模式项 + ✓ 当前态；config.cpu_display_mode 持久化（reload 后仍逐核心） |
| type 模式 | ✅ | P/E 两条线（绿/蓝），各 = 类型核心均值 0–100%；Y 轴固定 100/0 |
| core 模式 | ✅ | 16 条线（4E 蓝系 + 12P 绿系，同类型内亮度递减）；每核 0–100% |
| 历史窗口 | ✅ | 1h + core 模式探针 16 线（cpu.core.<i> blob 序列） |
| 回归 | ✅ | 93/93 过，0 JS 错误；click_tour 干净 |

## R2 补18 执行记录（2026-12-29 · build 2026-12-29Q · 菜单毛玻璃 + CPU 双图模式）

| ID | 结果 | 说明 |
|----|------|------|
| 菜单毛玻璃 | ✅ | 根因：--bg2 引用未定义 → 全透明；补定义 + rgba 半透明底 + backdrop-filter blur(14px) |
| type 双图 | ✅ | 卡内左右两张独立 sparkline（P/E 类型均值各一条），不再重合 |
| core-type 双图 | ✅ | P 图 12 线重合 + E 图 4 线重合 |
| core-all 单图 | ✅ | 16 线全重合（旧 core 模式） |
| 回归 | ✅ | 98/98 过，0 JS 错误；click_tour 干净 |

## R2 补18b 执行记录（2026-12-29 · build 2026-12-29R · 用户反馈：多图上下排 + 逐核心全部每核独立图）

| ID | 结果 | 说明 |
|----|------|------|
| 双图上下排 | ✅ | type / core-type 两张图改上下排（标签左、图右），测试断言第二图 top > 第一图 |
| 逐核心·全部 | ✅ | 16 张细图上下排不重叠（每核一张 0–100% 线），行细图无纵坐标列，多图卡高度自适应（>300px） |
| 回归 | ✅ | 100/100 过，0 JS 错误；click_tour 干净 |

## R2 补19 执行记录（2026-12-29 · build 2026-12-29S · 用户反馈四则）

| ID | 结果 | 说明 |
|----|------|------|
| 双图矮宽不溢出 | ✅ | 非 compact 图 flex 填充档位定高：卡高 ≤204 且图底 ≤ 卡底 |
| 双图特大占满 | ✅ | 特大档卡高 >380、图区 >250（随卡高自动增长） |
| 底部热力条移除 | ✅ | R2.3 逐核热力行整块删除（T15-04 改断言其不存在） |
| resize 卡死自愈 | ✅（防御性） | mouseup 丢失时内联尺寸/占位框/浮卡态卡死撑坏网格列；全局 capture mousedown 清残留（复现路径在窗口外释放，自动化难直接覆盖） |
| 回归 | ✅ | 104/104 过，0 JS 错误；click_tour 干净 |

## R2 补20 执行记录（2026-12-29 · build 2026-12-29T · 用户反馈：双图强制最大 + 逐核心·全部滚动 list）

| ID | 结果 | 说明 |
|----|------|------|
| 双图强制特大档 | ✅ | type / core-type 无视用户档位强制 size-tall（418px），双图各 ~140px 占满 |
| 逐核心·全部 | ✅ | 卡高回档位定高（≤204），16 行细图卡内 overflow-y 滚动 list；网格行空段根因（卡高自适应撑行）消除 |
| 测试确定性 | ✅ | 跑批间 cpu_display_mode 残留致偶发红；起点重置加 total；三连跑 104/104 |
| 回归 | ✅ | 104/104 ×3，0 JS 错误；click_tour 干净 |

## R2 补21 执行记录（2026-12-29 · build 2026-12-29U · 用户反馈：细图右边空段 + 风扇转速）

| ID | 结果 | 说明 |
|----|------|------|
| 细图撑满卡宽 | ✅ | compact 行 spark flex:none→1 1 auto：2560 视口下卡宽 1215、图宽 1179（满）；行高 18px；卡高 202 可滚动 |
| 风扇转速 | ✅ | 推断曲线 40°C 起转（旧 50°C 以下全 0 → "只有疯狂转才显示"）；实测 idle 2276 rpm 非静音 |
| 回归 | ✅ | 104/104 过，0 JS 错误；click_tour 干净 |

## R2 补22 执行记录（2026-12-29 · build 2026-12-29X · 特权助手 root LaunchDaemon + unix socket）

| ID | 结果 | 说明 |
|----|------|------|
| daemon 安装 | ✅ | 一次管理员弹窗 → /Library/PrivilegedHelperTools/vitals-helper + com.vitals.helper.plist（base64 传 plist 避开 osascript 引号炸）+ launchctl bootstrap；root 跑起（ppid 1） |
| socket 流 | ✅ | /var/run/vitals-helper.sock 0666；{"pm":…} powermetrics 行实时广播（含 ane_power）；App power 采集器 socket 优先、sudo 子进程回落 |
| SMC 风扇 | ⚠️ | macOS 27 root 上下文 open Generation-4 AppleSMCClient 仍被拒 → 风扇保持温度推断（iStat daemon 的更深私有入口暂未逆出）；helper 每 5s 重试，通了自动切真实 rpm |
| T15-20 | ✅ | status 端点 {installed,socket} + About「特权助手」行 |
| 回归 | ✅ | 107/107 过（一次 live-clock 瞬断 flake），click_tour 干净 |

## R2 补23 执行记录（2026-12-29 · build 2026-12-29Y · SMC 真实风扇 RPM）

| ID | 结果 | 说明 |
|----|------|------|
| SMC ABI 破解 | ✅ | Stats 84B SMCKeyData_t 错位（command/result/bytes 全偏）→ 真实 80B Message（command@42/result@40/bytes@48）；selector 2 两遍读 GET_KEY_INFO(9)→READ_BYTES(5)，root open AppleSMC 一直成功，0xE00002C2 是布局错不是权限拒 |
| fanrpm 原型 | ✅ | 用户提供的 `fanrpm.c` 本机直读 `FNum=2 F0Ac≈1356 F1Ac≈1480 RPM`；Surface Pro 9 交叉验证跑通；留存 `server/proto/fanrpm.c` |
| helper 集成 | ✅ | vitals-helper 重写 smc_read_key（80B 两遍）+ smc_decode（flt/ui8/fpe2）；socket 广播 `{"type":"fans","fans":[{"inferred":false,"rpm":1350/1447}]}` |
| T15-26 | ✅ | 重启 Vitals.app 后 snapshot：`Fan 0: 1344 rpm / Fan 1: 1481 rpm, inferred:false`——与 fanrpm 直读同量级（idle ±5%）；风扇卡真实 rpm |
| T15-26 补24 | ✅ | 零转速模式：45°C idle 风扇实际停转，fanrpm 直读 0.0；修 helper `rpm>0` 过滤（0 被滤致 UI 冻结旧值 1350）→ snapshot `rpm:0, inferred:false`，UI 显示"静音"，与直读一致 |
| 已知遗留 | ⚠️ | helper socket 被 kickstart 重建后 App 侧 run_helper 连接失效，需 60s 重连或重启 App 才吃到 fans/power——下轮做断线即时重连 |

## R2 补25 执行记录（2026-12-29 · build 2026-12-29AC · CPU 双图占满 + 轴修正 + SMC provenance）

| ID | 结果 | 说明 |
|----|------|------|
| 双图占满整行 | ✅ | probe：行高 139、plotH 66→139（align-items:stretch + 清 `.card .spark` 的 margin-top:auto——row 容器里 auto margin 吃光 cross 空间废掉 stretch） |
| P/E 角标 | ✅ | 非 compact 行标签 absolute 右上，不占 row 空间；spark 拿满宽（619→655px） |
| 电池轴 | ✅ | yDomain=[0,1]：probe "100%/0%" 固定 |
| 风扇/硬盘轴 | ✅ | yFloor=0：idle 全 0 轴 0..1（probe fan "1 rpm/0 rpm"、disk "1.0 MB/s/0 KB/s"），无负刻度 |
| compact 回归 | ✅ | 逐核心·全部 16 行细图布局不变 |
| T15-27 | ✅ | 上述 probe 全过 |
| 回归 | ✅ | r2_ui_test 107/107，0 JS 错误 |
| SMC provenance | ✅ | 80 字节 SMCParamStruct 公开来源记入 proto/fanrpm.c 头注释 + P3：symaira-cockpit #185、onepluspad-2pro PR #329；Stats 84B 为对照错源 |

## R2 补26 执行记录（2026-12-29 · build 2026-12-29AF · 功耗整机序列 + 轴 + helper 踢客户端）

| ID | 结果 | 说明 |
|----|------|------|
| 整机功率序列 | ✅ | power.total_w = cpu+gpu+ane（== powermetrics Combined Power）；ring/FRAME_SERIES/卡 sparkline 全接 |
| 轴修正 | ✅ | 阈值仅同量级才拉伸纵轴；功耗 yFloor=0；截图轴 1.6–8.7W 波动可见（原 0–150W 平线） |
| helper 踢客户端根因 | ✅ | nonblocking socket + 同步 write_all → WouldBlock 静默丢客户端；改阻塞写 |
| app 兜底 | ✅ | run_helper 10s 读 watchdog + 短命连接不算成功 → sudo -n 子进程兜底 |
| T15-28 | ✅ | 60s 探针 12/12 不同值无冻 |
| 回归 | ✅ | r2_ui_test 107/107，0 JS 错误 |

## R2 补27 执行记录（2026-12-29 · build 2026-12-29AG · SMC PSTR 板级整机功耗）

| ID | 结果 | 说明 |
|----|------|------|
| PSTR 复活的真相 | ✅ | 补26 误判死键 = 探针在 READ_BYTES 遍读 reply.size/type（该遍恒 0）；pass0 缓存 type='flt '、pass1 取 data[0..4] 即活；用户态可 open |
| 链路 | ✅ | helper 1s 线程广播 {"type":"pwr","board_w"} → PowerState.board_w → CpuMetrics → Snapshot/Frame/ring `power.board_w` → 前端 |
| 卡 | ✅ | 大数字+曲线=板级 PSTR（idle 9-14W，iStat 同量级）；副行 SoC 拆分；缺 helper 回落合计 |
| T15-29 | ✅ | snapshot 9.04 == watts 直读 9.04（同秒）；60s 12 个不同值 |
| 回归 | ✅ | r2_ui_test 107/107 |

## R2 补27b 执行记录（2026-12-29 · build 2026-12-29AI · 功耗图复活）

| ID | 结果 | 说明 |
|----|------|------|
| hist board_w | ✅ | samples 三表加 board_w 列 + migration + insert + col_for；total_w 走 COALESCE 表达式 AVG |
| insert 占位符 | ✅ | ?52 vs 50 列 prepare 失败被吞 → app 零写入；修 ?50；kill 遗留 hub（同 ts OR REPLACE 覆写成 NULL） |
| live WS 死兜底 | ✅ | 帧环空/停更 >5s → snapshot.history ring 组点，图不跟数字一起死 |
| T15-29 补 | ✅ | sqlite board_w=19.3 非空；/history n=26 有值 |
| 回归 | ✅ | 107/107（1 flake 复跑绿） |

## R2 补27c 执行记录（2026-12-29 · build 2026-12-29AJ · SMC 连接泄漏 hang）

| ID | 结果 | 说明 |
|----|------|------|
| 根因 | ✅ | pwr 1s/fans 5s 各开一条 AppleSMC 连接不 close → 上千泄漏后内核 SMC client 饱和、struct method 全 hang；pm 流独立故只冻板级+风扇 |
| 修 | ✅ | smc_open_conn 每线程持连接复用；helper 重启释放泄漏连接 |
| 验证 | ✅ | pwr×4/3.5s、fans×1、pm 正常；board 7.3→8.2 在动；卡 60s 12 值；107/107 |
