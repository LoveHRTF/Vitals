# Vitals 集成测试计划（用户视角）

> 版本 v0.2 · 2026-12-28（T15 R2 增补） · 配套 DESIGN.md v0.4
> 原则：每个用例都从**用户动作**出发（"我打开 App / 我在另一台电脑上 / 我跑了个 dd"），断言用户能观察到的结果；不测内部函数，测 journeys。

---

## 0. 方法与工具

| 层 | 工具 | 说明 |
|----|------|------|
| Web E2E | Playwright | 打 `vitalsd` 的 SPA：卡片渲染、WS 帧、zoom/tooltip/展开、历史切换、注释 |
| API / 协议 | `curl` + rust 集成测试（起真 server + WS client） | snapshot / history / annotations / metrics / 鉴权 / schema golden |
| 跨设备 | 第二台 Mac 或同机 UTM 虚拟机作 LAN 客户端 | LAN 暴露、mDNS、防火墙、手机浏览器 |
| 数据 fixture | `vitalsd --seed-fixture 30d` 种子生成器 | 合成 30 天分级数据（含缺口、告警事件、DST 边界），驱动历史/compaction/告警用例 |
| 负载脚本 | `tests/load/`：`cpu_spin.sh`、`mem_fill.py`、`disk_io.sh`、`net_pull.sh`、`thermal_sox.sh` | 见 §3 cookbook |
| 平台观测 | `top` / `vm_stat` / `powermetrics`(sudo 对照) / `system_profiler` / `lsof` / `nettop` / `pbpaste` | 交叉验证采集值与用户可见值 |
| 自动化标记 | **A**=脚本自动 · **M**=手动 · **H**=混合（脚本触发+人工观察） | 每个用例标注 |

**环境矩阵**

| 环境 | 用途 |
|------|------|
| 主开发机：Apple Silicon（当前 SoC），macOS 当前版 | 全量用例 |
| UTM 虚拟机（虚拟 Apple Silicon） | 降级路径：IOReport/SMC 通道缺失集合 |
| 第二台物理 Mac（或笔记本作 LAN 客户端） | LAN/mDNS/hub/跨设备 |
| 借测老 SoC（M1/M2 任一）可选 | SMC key 代表际差异 |

---

## T1 首装与启动

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T1-01 | 双击本地构建的 `Vitals.app`（Gatekeeper 右键打开） | ≤3s 出窗口，Monitor 网格完整渲染，无空白/报错 | M |
| T1-02 | 看菜单栏托盘；macOS 26 上按指引允许菜单栏项 | 托盘图标+菜单（打开/退出/LAN 开关）出现 | M |
| T1-03 | 首次启动后打开 About | token 已生成且**脱敏**显示；Keychain 里有对应条目，明文配置文件里没有 | A |
| T1-04 | 另一台机器 `nmap` 扫主开发机端口 | 默认仅 127.0.0.1：LAN 扫不到 8787 | A |
| T1-05 | 终端 `vitalsd --serve` | 无 GUI 正常起服务，打印可访问 URL；行为与 App 内嵌一致 | A |
| T1-06 | 检查磁盘落点 | 数据只在 `~/Library/Application Support/Vitals/`（sqlite、日志），无散落文件 | A |

## T2 实时面板正确性

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T2-01 | 盯 Monitor 页 30s | 所有卡片在合理区间：CPU 0–100%、mem used≤total、温度 20–110 °C、无 NaN/负值 | A |
| T2-02 | 观察 sparkline 推进 | ~1Hz 更新；WS 帧间隔 900–1100ms | A |
| T2-03 | 稳态负载下对比 `top` / `vm_stat` | CPU 卡与 `top` 采样 ±5% 内；内存卡与 `vm_stat` 推算一致 | H |
| T2-04 | hover 卡片 / 点卡片 | tooltip 出时间+值；点击进展开视图 | A |
| T2-05 | 流式观看时 `kill -9` server 再拉起 | 客户端出重连横幅，server 回来后自动续流，无重复帧/空洞误填 | A |
| T2-06 | 系统切换 light/dark；About 里切 Appearance | 主题跟随/覆盖生效且重启后保持 | M |
| T2-07 | 窄窗口 / 200% 缩放 / Retina | 网格重排不溢出、不裁字 | M |

## T3 降级与平台差异

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T3-01 | 注入 fixture：SMC 温度 key 缺失 | 温度卡显示 "—"，其余卡正常；诊断卡列出 missing 项 | A |
| T3-02 | 无风扇机型（Mac mini 类 fixture/真机） | 风扇卡**隐藏**而非报错 | H |
| T3-03 | 台式无电池 | 电池卡隐藏 | H |
| T3-04 | UTM 虚拟机里跑 | IOReport 部分通道缺失 → 降级集合渲染，不崩、诊断卡可见差异 | A |
| T3-05 | ANE 空闲 | ANE 卡显示 0% 而非 missing | A |
| T3-06 | 旧 build 跑在新 macOS 上（如有条件） | 走降级路径，不崩 | M |

## T4 负载响应（用户"弄脏"机器）

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T4-01 | `cpu_spin.sh` 打满 N 核 | 2s 内 CPU 卡 ≈100%±5；逐核热力图对应格点亮；package_w 上升；温度趋势上行 | A |
| T4-02 | 重线程集中跑（P 核偏置负载） | P/E residency 比例明显偏移（P 升 E 降） | H |
| T4-03 | `mem_fill.py` 逐级吃到 warn→critical 再释放 | 压力卡/state timeline 变色随级；释放后回落 normal | A |
| T4-04 | `dd` 写 2GB / 读 2GB | 磁盘卡读/写 MB/s 与实测 ±30% 内，方向不反 | A |
| T4-05 | 从 LAN 对端拉 500MB | 网络卡 rx 与实测 ±30% 内 | A |
| T4-06 | 拔电源 / 插回 | 电池卡 charging 状态与电量方向正确 | M |
| T4-07 | 笔记本持续满载 15min（薄机身优先） | thermalState 变化在 UI 可见；若越阈值触发 T9 告警链 | M |

## T5 生命周期

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T5-01 | 合盖睡 10min 再唤醒 | 不崩；sparkline 是**缺口**而非伪造数据；ts 单调 | M |
| T5-02 | 锁屏 / 快速用户切换后回来 | 采集持续（用户会话内 LaunchAgent），数值连续合理 | M |
| T5-03 | 托盘退出 App | 窗口与内嵌 server 停；不影响独立 headless 实例 | M |
| T5-04 | 开机自启开 → 重启登录 | 不打开 App，服务 ≤30s 内已在跑、LAN 可达 | M |
| T5-05 | headless 下 `kill -9` vitalsd | KeepAlive ≤10s 拉起 | A |
| T5-06 | 同机起第二个实例占同端口 | 明确报错（UI/日志），第一实例不受影响 | A |
| T5-07 | 替换二进制升级版本 | SQLite schema 迁移、历史不丢、About 版本号更新 | A |

## T6 LAN 暴露与远程访问

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T6-01 | App 里开 "暴露到 LAN"，第二台机器访问 `http://<ip>:8787` | 带 token 出 SPA；无 token 401 | A |
| T6-02 | 关掉开关 | LAN 重新关闭；localhost 仍活 | A |
| T6-03 | 局域网内访问 `vitals.local` | mDNS 解析成功；About 显示该地址 | M |
| T6-04 | 10 个浏览器客户端同时连 WS | 全部稳定 1Hz，无断流（与 T13-02 共用） | A |
| T6-05 | 开着 LAN 改端口 | 监听迁移，旧端口关闭 | A |
| T6-06 | 开 macOS 应用防火墙 + 未签名 app | 行为与文档一致（提示/放行后 LAN 通） | M |
| T6-07 | 换网络 / DHCP 换 IP | About 地址更新或明确标 stale 可重复制；mDNS 跟随 | M |

## T7 headless 服务形态

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T7-01 | 第二台 Mac 上 `vitalsd --install-service` | plist 写入、KeepAlive 生效、重启后自启 | M |
| T7-02 | 纯 SSH 无 GUI 机器全流程 | 安装/启停/看日志全命令行可完成 | M |
| T7-03 | 同机 App(127.0.0.1) + headless(0.0.0.0:别端口) 并存 | 双形态互不干扰，数据各自独立库 | A |

## T8 历史查看

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T8-01 | 种子 30d 后切 24h / 7d 预设 | 范围图渲染；step 自动 ≈1min / ≈5min；每序列 ~600 点 | A |
| T8-02 | 展开图拖拽选区 zoom | 全局时间栏同步收窄，全卡片跟随；双击回退；拖 x 轴平移 | A |
| T8-03 | 从历史范围点回 Live | WS 恢复推流，sparkline 从当下续接 | A |
| T8-04 | 看逐核热力图 24h | 渲染正确；种子缺口显示空白带而非假数据 | A |
| T8-05 | 看压力/热状态 timeline | 色带与种子值一致 | A |
| T8-06 | 跑 compaction 后查旧数据 | >24h 只剩 1min 档、>90d 被裁；查询无感 | A |
| T8-07 | LAN 无 token 打 history API | 401；带 token 200 | A |
| T8-08 | 选未来时间范围 | 空序列 + "no data"，不崩 | A |
| T8-09 | 跨 DST 的一周范围 | x 轴标签/刻度正确 | A |
| T8-10 | （stretch）负载下看 processes top 表 | 顺序与 `top` 一致 | H |

## T9 注释与告警

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T9-01 | 负载把温度推过阈值 | ≤5s 出 macOS 原生通知；图上出告警垂直线+图标 | A+M |
| T9-02 | 负载在阈值附近抖动 | 冷却机制生效：通知 ≤1 条/冷却窗口，不风暴 | A |
| T9-03 | 负载撤除 | 恢复注释出现，状态回落 | A |
| T9-04 | Cmd+click 加手动注释 | 刷新后、换设备后仍在 | A |
| T9-05 | Cmd+drag 加区域注释 | 阴影区域渲染，hover 出描述 | M |
| T9-06 | 托盘态（无窗口）时触发告警 | 通知仍送达 | M |
| T9-07 | 服务启停 / 重启 | 对应自动注释（启停线、重启标记）出现 | A |

## T10 About 与设置

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T10-01 | 对照 `system_profiler` / `sysctl` | 芯片型号、P/E 核数、RAM、macOS 版本全对 | A |
| T10-02 | 点 LAN 地址 / token 复制按钮 | `pbpaste` 取到的内容与屏幕一致 | H |
| T10-03 | 对照注入的降级 fixture | 诊断卡 missing/degraded 列表与实际一致 | A |
| T10-04 | 改自定义阈值 → 重启 | 持久化生效 | A |
| T10-05 | hide/show 卡片 → 重启 | 持久化，网格不裂 | A |

## T11 多 Mac hub

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T11-01 | 两台 agent 上报 hub | hub 页按 host repeat 卡片网格；host 下拉切换 | A |
| T11-02 | 关掉一台 agent 5min | 该 host 标 stale，其余正常 | A |
| T11-03 | 错误 agent token 上报 | 被拒，hub 不脏数据 | A |
| T11-04 | 手机浏览器经 mDNS 打开 hub | 渲染可用（响应式底线） | M |

## T12 API 消费者

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T12-01 | `curl /metrics`（或真 Prometheus 抓） | 格式合法；值与 snapshot 一致 | A |
| T12-02 | snapshot/WS 帧 schema golden 测试 | 字段稳定，只允许增量 | A |
| T12-03 | history `series=` 传未知名/注入串 | 400 白名单拒绝，非 500；无注入面 | A |
| T12-04 | 无 token 的 LAN snapshot | 401 | A |

## T13 并发、soak、自占用

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T13-01 | 24h soak（含客户端连断 churn） | RSS 平稳 ±10%、fd 数平稳、无 WS 僵尸连接 | A |
| T13-02 | 10 WS 客户端 + compaction + history 查询并发 | 无 SQLite busy（WAL）；帧延迟 p99 <200ms | A |
| T13-03 | 空闲 10min 量自占用 | vitalsd CPU <2% 单核当量、RSS <100MB（含 App shell） | A |

## T14 安全姿态

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T14-01 | `nettop`/pf 观察空闲 10min | 零外联（mDNS 仅本地组播）；本地优先成立 | A |
| T14-02 | 翻配置目录 | token 只在 Keychain，无明文 | A |
| T14-03 | `lsof -i` 看绑定 | 默认仅 127.0.0.1；开关后 0.0.0.0 | A |
| T14-04 | 看 SPA 响应头 |  sane CSP，无 inline-eval | A |

---

## T15 R2 面板与功能（FEATURE-ROADMAP v0.1，2026-12-28 增补）

> 自动化脚本：`tests/r2_ui_test.mjs`（Playwright，T15-01…14）+ curl 服务端断言（T15-15…20）。
> 交叉验证源：`smartctl -j -a disk0`、`system_profiler SPPowerDataType`、`top -l 2`、`powermetrics --samplers cpu_power,gpu_power`、`lsof -iTCP -sTCP:ESTABLISHED`、`diskutil list`。

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T15-01 | 打开 Monitor | 卡全渲染：cpu/mem/gpu/temp/power/fan/**disk-\<bsd\>（逐盘，内置+外置全显示）**/net/battery/proc；legacy disk/ssd/capacity 三卡已并入逐盘卡；**补5：ane 卡已删（GPU 升大卡）；battery/fan 仅在有电池/有风扇时显示；补7：统一 4 列网格，功耗+温度在 GPU 右边同一行** | A |
| T15-02 | 看 CPU 卡副行 | load 1/5/15 + P/E 集群频率（GHz）+ 进程/线程总数；降频时出"降频中" | A |
| T15-03 | 看内存卡 | 堆叠分解条（App/Wired/压缩/缓存）段数 ≥3；副行压力/swap/page-in | A |
| T15-04 | 看网格底部 | 常驻逐核热力行 = 核数格（本机 16），颜色随利用率 | A |
| T15-05 | Live 观察 3s + 顶栏默认 | 顶栏默认只有图标（无 .time-presets）；About 开启"顶栏时间控件"后 Live 徽章+预设出现；CPU 大数字与 Live 时钟逐秒动（回归 T2-05） | A |
| T15-06 | 看网络卡副行 | 精简副行（↑发送 + Wi-Fi + TCP；仅 ≥2 个活跃接口时列分解，≤3 个）+ 展开视图逐接口表（↓/↑/错/丢，按流量排序） | A |
| T15-07 | 看风扇/电池卡 | 风扇全量列表（或"静音"）；电池健康 %（对照系统设置）+ 充放电 W + 剩余时间 | A |
| T15-08 | 点逐盘卡（disk0） | 卡副行含 型号/温度/健康/读写 TB/通电 h/容量；展开 = 该盘 IO 图 + 全盘 SMART 表 + 容量段；数值与 `smartctl -j` 一致 | A+H |
| T15-09 | 点进程卡展开 | 进程 Top 表（PID/名称/CPU/内存/读写）；与 `top -l 2` 头部进程量级一致 | A+H |
| T15-10 | 卡片 ⋯ 菜单 → 隐藏任一小卡（补5 起用 temp，ANE 卡已删）→ 全部恢复 | 该卡消失再回来；刷新后保持（config 持久化）。补9：菜单只剩"隐藏"，排序改为整卡拖拽（T15-16） | A |
| T15-16 | 补9：看 sparkline 纵坐标 / 拖卡片换位置 / 找警告文案 | 有数据的卡左侧有 max/min 纵坐标标签；拖 proc 到 temp 前→序变且 reload 保持；无 "需 powermetrics"/"未授权SSID"/"台式机" 字样 | A |
| T15-17 | 补14：拖卡片右下角手柄调大小 | 手柄=L 形角标（hover 显现）；拖距 <25px 小档 / <100px 大档 / ≥100px 特大档（2 列×2 行，高≈2×）；拖中实时预览；落定持久化（reload 保持）；可拖回小档 | A |
| T15-11 | About 改温度阈值 88 → 重载 | 阈值持久化 = 88；告警按新阈值触发（配合 T15-19） | A |
| T15-12 | About 通知渠道/静默 | webhook/Bark/ntfy 三输入可存；"静默 1 小时"按钮切换状态 | A |
| T15-13 | 顶栏事件按钮 | 事件页：annotations+alerts 合并时间线，kind 过滤（告警/手动/系统）+ 时间档 | A |
| T15-14 | About 勾自定义序列 cpu.load1 | Monitor 网格追加迷你卡（实时值+sparkline）；取消勾即消失 | A |
| T15-15 | `curl /api/v1/history?series=cpu.load1,cpu.freq_p_mhz,mem.app_gb,mem.wired_gb,ssd.temp_c,thermal,disk.d0_read_mbs,batt.health_pct,gpu.util` | 每序列有点、末值非 null、量纲合理（load≈核数量级、freq_p 1000-4100、health≤100） | A |
| T15-16 | `curl /api/v1/export?series=cpu.util,cpu.load1&format=csv` / `format=json` | CSV 头 = ts+序列名、行带数据；JSON 200 | A |
| T15-17 | GPU 利用率对照 | snapshot gpu.util ≈ powermetrics "GPU HW active residency"（±5%）；无 sudo 时 = null 且卡显"—" | A+H |
| T15-18 | SSD 数值对照 | snapshot ssds[0] 的 temp/pct_used/tb_read/tb_written/poh 与 `smartctl -j -a disk0` 同次采样一致 | A |
| T15-19 | 阈值调低 + `cpu_spin.sh 16 100` | annotations 出现 cpu.temp_c critical → 恢复阈值后出现"恢复"；7 指标状态机不互相干扰 | A |
| T15-20 | hub 多机同图对比 | HubView HostCompare：选序列+勾主机 → 每机一条线；数据来自 /api/v1/hub/history | A+H |
| T15-21 | 托盘读数 | 菜单栏 Vitals 项显示 "CPU x% · MEM xG"，2s 刷新，与 snapshot 一致 | M（无屏幕录制权限时人工签核） |
| T15-22 | sudo 降级矩阵 | 关 powermetrics sudo：功耗卡"—"、GPU 利用率"—"、频率"—"；其余卡（SSD/进程/Wi-Fi/电池健康）不受影响 | A |
| T15-23 | 无 smartctl 降级 | 卸 smartmontools 重启 vitalsd：SSD 卡 model/自评仍在（system_profiler 档），数字字段"—"，诊断卡提示安装 | M |
| T15-24 | 时间位移对比 | 展开视图"对比上一周期"→ 每序列多一条虚线（上一同长窗口）；关 toggle 消失 | A |
| T15-25 | 挂载外置盘/disk image | 逐盘卡出现该盘（如 disk4 = 16TB TM 备份 image）：IO/容量显示，SMART 无则 "—" | M |
| T15-26 | SMC 真实风扇 RPM（补23） | helper 装好后 snapshot `fans[].inferred==false` 且 rpm 在合理区间（800–6000，idle 量级）；与 `server/proto/fanrpm` 直读值同量级（±15%）；风扇卡 UI 显示真实 rpm 非温度推断 | A |
| T15-29 | 板级功耗（补27） | snapshot `cpu.board_w` 非空且与 `~/FanRPM/watts --once` 同秒同值（±0.5W）；功耗卡大数字=board、副行=SoC 拆分；helper 未装时回落 SoC 合计不断图 | A |
| T15-28 | 功耗卡活体（补26） | 60s 内大数字 ≥6 个不同值（不冻）；sparkline 画 cpu+gpu+ane 合计且轴随数据（idle 非贴底平线）；helper 客户端被踢后 ≤10s 落子进程兜底恢复 | A |
| T15-27 | 双图占满 + 轴修正（补25） | type/core-type 双图：P/E 标签为右上角标不占 row 空间，spark plotH == 行高（±2px）；电池轴固定 100%/0%；风扇/硬盘 idle 全 0 时轴无负刻度（底 ≥0）；compact 16 行细图不受影响 | A |

---

## 1. 负载 cookbook（`tests/load/`）

```bash
# cpu_spin.sh — 打满 N 核（默认=核数）
for i in $(seq $(sysctl -n hw.ncpu)); do yes >/dev/null & done

# mem_fill.py — 逐级吃 X GB（默认吃到 80% 总内存触发 warn/critical）
#   python3 mem_fill.py --gb 24 --hold 120

# disk_io.sh — 2GB 写 + 读回
dd if=/dev/zero of=/tmp/vitals-test bs=1m count=2048
dd if=/tmp/vitals-test of=/dev/null bs=1m

# net_pull.sh — 从 LAN 对端拉 500MB
curl -o /dev/null http://<peer>:8000/big.bin

# thermal_sox.sh — 持续满载 15min 逼热节流（笔记本）
caffeinate -i sh -c 'for i in $(seq $(sysctl -n hw.ncpu)); do yes >/dev/null & done; sleep 900'
```

## 2. fixture 种子生成器

`vitalsd --seed-fixture 30d` 生成合成 30 天数据，必须包含：正常昼夜曲线、一次热节流事件（温度尖峰+降频）、一次 pressure warn/critical、缺口 2h（睡眠）、DST 切换周、服务启停与重启事件、手动+区域注释各一条。T8/T9 全部依赖它，不依赖真机等 30 天。

## 3. 准出标准（v1）

- P0 用例（T1 全部、T2-01/02/05、T4-01、T5-01/04/05、T6-01/02、T8-01/02/03、T9-01、T12-01、T13-01/03、T14-01/03）**全过**；
- 24h soak 通过；
- 降级矩阵（T3）在 UTM VM 上零崩溃；
- 手动用例（M）全部有签核记录。

## 4. 已知限制

- UTM VM 无真实 SMC/热传感器：降级路径可测，**数值真实性**只能在真机测；
- 热节流/风扇行为受机身与室温影响，T4-07/T5-01 类用例以"UI 可见变化"为准，不卡绝对数值；
- 老 SoC key 表代表际覆盖依赖借测机器，无机器时以 key 表数据文件的单测兜底。| T15-18 | 补15：设置→日志保留时长 | About 有"日志保留时长"输入（默认 7 天）；改 3 天持久化；过期采样由 compact 删除 | A |
| T15-19 | 补17：CPU 卡 ⋯ 菜单切显示模式 | 三模式（总利用率/分核心类型 P/E/逐核心）；type=2 线、core=16 线；Y 轴固定 0–100%；reload 持久；历史窗口逐核序列可用 | A |
