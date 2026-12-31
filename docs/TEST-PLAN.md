# Vitals 集成测试计划（用户视角）

> 版本 v0.3 · 2026-12-29（按代码核对重写：告警相关用例随 alerts.rs 删除移除；补22–补29 的特权助手/SMC/板级功率/卡片交互用例转正）· 配套 DESIGN.md v0.5
> 原则：每个用例都从**用户动作**出发，断言用户能观察到的结果；不测内部函数，测 journeys。
> 现状提示：**没有告警可测**（PUZZLE P21）。事件 = 手动注释 + 系统（重启）注释。

---

## 0. 方法与工具

在仓库根目录运行 `npm --prefix web test`，安装步骤见 README。两套浏览器脚本分别启动临时实例，验证真实采集和 WebSocket、语言切换和单盘报告。跨设备、提权与负载场景单独验证。

| 层 | 工具 | 说明 |
|----|------|------|
| Web E2E | Playwright（`tests/r2_ui_test.mjs`、`tests/click_tour.mjs`） | 打 `vitalsd` 的 SPA：卡片渲染、WS 帧、卡片交互、历史切换、注释、导出 |
| Rust 单测 | `cargo test -p vitalsd` | SMC 解码 / SSD JSON 与后台扫描 / 命令超时 / 历史降采样 / powermetrics 行解析 / 核心拓扑 / fanless 判定 / query_param / ring 序列 |
| API / 协议 | `curl` | snapshot / history / export / annotations / config / metrics / 鉴权矩阵 |
| 跨设备 | 第二台 Mac 或同机 UTM 虚拟机 | LAN 暴露、mDNS |
| 数据 fixture | `vitalsd --seed-fixture Nd` | 合成 N 天分级数据（昼夜曲线、节流/压力事件、2h 睡眠缺口、注释） |
| 负载脚本 | `tests/load/`：cpu_spin.sh、mem_fill.py、disk_io.sh、net_pull.sh、thermal_sox.sh | 见 §1 cookbook |
| 平台观测 | `top` / `vm_stat` / `powermetrics`(sudo 对照) / `system_profiler` / `lsof` / `smartctl -j` / `diskutil list` | 交叉验证采集值 |
| 自动化标记 | **A**=脚本自动 · **M**=手动 · **H**=混合 | |

**环境矩阵**：主开发机（Apple Silicon，全量）· UTM 虚拟机（降级路径）· 第二台物理 Mac（LAN/mDNS）。

---

## T1 首装与启动

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T1-01 | 双击本地构建的 `Vitals.app`（Gatekeeper 右键打开） | 窗口从托盘"打开 Vitals"显示（初始隐藏），Monitor 网格完整渲染；首包 device_info 慢（6-12s）时 shell 等端口就绪再导航，不白屏 | M |
| T1-02 | 看菜单栏托盘 | 托盘图标 + 菜单只有 **打开 Vitals / 退出**（无 LAN/自启项，补28）；`tray_readout` 开时显示 "CPU x% · MEM xG"（2s 刷新） | M |
| T1-03 | 首次启动后查 `~/Library/Application Support/Vitals/config.json` | token 已生成（12 字节 hex），**明文**存 config.json（0600），无 Keychain 条目 | A |
| T1-04 | 另一台机器 `nmap` 扫主开发机端口 | 默认仅 127.0.0.1：LAN 扫不到 8787 | A |
| T1-05 | 终端 `vitalsd --serve` | 无 GUI 正常起服务；行为与 App 内嵌一致 | A |
| T1-06 | 检查磁盘落点 | 数据只在 `~/Library/Application Support/Vitals/`（config.json、vitals.db、client-errors.log），无散落文件 | A |

## T2 实时面板正确性

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T2-01 | 盯 Monitor 页 30s | 所有卡片在合理区间：CPU 0–100%、mem used≤total、温度 20–110 °C、无 NaN/负值；大数字随 WS 帧秒级动 | A |
| T2-02 | 观察 sparkline 推进 | ~1Hz 更新；WS 帧间隔 900–1100ms | A |
| T2-03 | 稳态负载下对比 `top` / `vm_stat` | CPU 卡与 `top` ±5% 内；内存卡与 vm_statistics64 口径一致 | H |
| T2-04 | hover 卡片 / 点卡片 | tooltip 出时间+值；点击进展开视图 | A |
| T2-05 | 流式观看时 `kill -9` server 再拉起 | 客户端指数退避重连；WS 断 >15s 且 API 活 → watchdog 自动 reload（≤3 次/10min）；帧环空时图回退 snapshot.history ring 不留白 | A |
| T2-06 | 历史窗口下观察大数字 | 大数字仍随 WS 帧秒级刷新（帧停更 >3s 才回退当前快照），不冻住 | A |
| T2-07 | 窄窗口 / 200% 缩放 | 网格重排不溢出、不裁字 | M |

## T3 降级与平台差异

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T3-01 | 无提权（未装助手、无 sudoers）冷启动 | 功耗/GPU 利用率/频率 "—"；风扇走温度推断（`inferred:true`，40°C 起转）；板级功率缺省 → 功耗卡显 SoC 合计；其余卡正常；诊断卡列明 | A |
| T3-02 | 装特权助手（About 一键，弹一次密码） | 助手 socket 起；风扇真实 rpm（`inferred:false`）；板级功率 PSTR 非空；powermetrics 三 sampler 全有（含 ANE） | H |
| T3-03 | 助手运行中 `launchctl bootout` 杀掉 | ≤10s 落 `sudo -n` 兜底（无 sudo 则功耗 "—"）；助手给的风扇/board_w 读数被清掉，不抱旧值 | A |
| T3-04 | 无风扇机型（SMC 没有 `FNum` 键或 FNum=0；SMC 读不到时按产品名 / 机型名单） | 风扇卡**隐藏**而非报错；自定义序列卡与 About 可选序列里也没有风扇项；对任何机型生效 | H（判定逻辑 A：`fanless_*` / `missing_key_*` 单测；界面 A：`topology_ui_test.mjs`） |
| T3-08 | 各代核心拓扑：M1–M4（E 在前）、M1 Ultra（E 分两段）、M5（S+E）、M5 Pro/Max（P 在前、S 在后）、M6（E/S/P 三级） | 类型、数量、逐核标签、类型利用率、簇频率都对；设备树对不上 sysctl 时回落并在诊断里标明 | A（`device_tree_topology_*`、`line_shapes_across_chips_and_macos_versions`、`topology_ui_test.mjs`）；实机只有 M5 Max |
| T3-09 | 板级功率键：PSTR 为 0（M5 Ultra Studio）、用电池时 PDTR ≈ 0 | 落到 PD0R；不把 0.0001 W 当整机功率 | A（`board_power_falls_through_dead_keys`） |
| T3-10 | 在未验证机型上跑 `vitalsd --probe` | 输出机型 / 产品名 / perflevel / 设备树簇类型 / 采用的拓扑及来源 / 电池 / HID 分组 / SMC 风扇与功率键 | H |
| T3-05 | 台式无电池 | 电池卡隐藏 | H |
| T3-06 | 卸 smartmontools | SSD 数字字段 "—"，逐盘卡 model/容量仍在（system_profiler 档），诊断卡提示安装 | M |
| T3-07 | UTM 虚拟机 | HID 温度/SMC 缺失 → 对应卡 "—"，不崩，诊断卡可见差异 | A |

## T4 负载响应

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T4-01 | `cpu_spin.sh` 打满 N 核 | 2s 内 CPU 卡 ≈100%±5；逐核图对应核点亮；package_w/板级功耗上升；温度趋势上行 | A |
| T4-02 | P 核偏置负载 | type 模式下 P/E 均值图明显分离；residency 推导值偏移 | H |
| T4-03 | `mem_fill.py` 吃到 warn→critical | 压力卡/state 变色随级；释放后回落 normal | A |
| T4-04 | `dd` 写/读 2GB | 磁盘卡与逐盘卡读/写 MB/s 与实测 ±30% 内，方向不反；外置盘插拔后新盘卡出现（按 BSD 名不串盘） | A |
| T4-05 | 从 LAN 对端拉 500MB | 网络卡 rx 与实测 ±30% 内；per-iface 分解正确 | A |
| T4-06 | 拔电源 / 插回 | 电池卡 charging 状态与速率 W 方向正确 | M |
| T4-07 | 笔记本持续满载 15min | thermalState 变化在温度卡副行可见；有提权时节流标志"降频中"出现 | M |

## T5 生命周期

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T5-01 | 合盖睡 10min 再唤醒 | 不崩；sparkline 是**缺口**而非伪造数据；ts 单调 | M |
| T5-02 | 重启后启动（uptime < 1h） | annotations 出现一条 kind=service 重启注释（图上垂直线；事件页已删） | A |
| T5-03 | 托盘退出 App | 窗口与内嵌 server 停；不影响独立 headless 实例 | M |
| T5-04 | `--install-service` → 重启登录 | 不打开 App，服务 KeepAlive 拉起；日志在 ~/Library/Logs/vitalsd.*.log | M |
| T5-05 | headless 下 `kill -9` vitalsd | KeepAlive ≤10s 拉起 | A |
| T5-06 | 同机起第二个实例占同端口 | bind 失败睡 1s 重试（不变僵尸）；第一实例服务死后第二实例自动接管 | A |
| T5-07 | 替换二进制升级 | SQLite 旧库 ALTER 迁移幂等、历史不丢；About 版本号/build 更新；特权助手需"重新安装"换新二进制 | A |
| T5-08 | App 内嵌 server 崩溃 | 2s 后自动重启，不留死端口 | M |

## T6 LAN 暴露与远程访问

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T6-01 | `--lan` 启动（或 POST config lan_enabled=true），第二台机器访问 `http://<ip>:8787` | 带 token 出 SPA；无 token 401（snapshot/device/history/collectors/config/metrics 全验） | A |
| T6-02 | `--lan` 只对本次进程生效：不带 `--lan` 重启 | 只绑 127.0.0.1；config.json 的 lan_enabled 未被 `--lan` 写回；GET config 的 lan_persisted=false | A |
| T6-03 | 持久化 lan_enabled 后局域网访问 `vitals.local` | mDNS 解析成功；About 显示该地址 | M |
| T6-04 | 10 个浏览器客户端同时连 WS | 全部稳定 1Hz，无断流 | A |
| T6-05 | 开着 LAN 改端口（POST config） | listener 运行期重绑，旧端口关闭，mDNS 跟随 | A |
| T6-06 | token 三种传法（?token= / Bearer / X-Vitals-Token）；错的 token；一个 token 都没有 | 三种都 200；错的 401；列表为空时带不带 token 都 401（不是关闭鉴权） | A（`login_test.mjs`） |
| T6-12 | 没登录的设备打开页面 | 只有登录页：没有卡片、没发任何数据请求、没连数据流；登录页的风格和语言与桌面一致 | A（`login_test.mjs`，服务带 `--require-token`） |
| T6-13 | 输入错的 token / 对的 token | 错的：报错、留在登录页；对的：进入主界面，地址栏没有 token；刷新后仍然登录（勾了保持登录）或回到登录页（没勾、关了标签页） | A |
| T6-14 | 在 Mac 的设置页生成、显示、复制、轮换、删除 token | 新 token 是 43 个 base64url 字符；列表里默认打码，点“显示”才露出；轮换 / 删除要点两次；轮换后旧值 401、新值 200 | A |
| T6-15 | 第二台设备用登录链接进来，然后在 Mac 上轮换它的 token | 那台设备约一秒内回到登录页并提示 token 已失效；别的设备不受影响 | A |
| T6-16 | 远程设备调 `/api/v1/tokens*` | 带着有效 token 也是 403；`/api/v1/config` 的响应里没有 token | A |
| T6-17 | 登录页在六种风格 × 明暗 × 1180 / 390 宽度 | 卡片和控件都在视口内、不横向滚动、输入框可读、手机上字号 ≥ 16px | A |
| T6-07 | About 页打开"允许局域网访问" | 开关即时生效并持久化；同卡出现 LAN 地址 / mDNS 与未加密提示，token 列表在下面；局域网 IP 无 token 401、带 token 200 | H（界面状态 A：`mobile_lan_test.mjs`；真实绑定 M） |
| T6-08 | 远程设备开着页面时，在 Mac 上关闭开关 | 原 keep-alive 连接 403，远程 WS 被服务端关闭，新连接拒连；本机页面不受影响 | M |
| T6-09 | 带 `--lan` 启动后看 About | 开关显示打开且置灰，提示由启动参数打开 | A |
| T6-10 | 从远程设备点关闭开关 | 先弹确认框；取消则配置不变 | M |
| T6-11 | 手机竖屏（390 / 320）、横屏（844×390）、平板（768）打开 | 单列 / 两列；无横向溢出；展开视图全屏且关闭按钮常在；About 单列可读；卡片菜单可点；输入框 ≥16px | A（Chromium 触屏模拟）；真机 iOS Safari M |

## T7 headless 服务形态

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T7-01 | 第二台 Mac `vitalsd --install-service` | plist 写入、KeepAlive 生效、重启后自启 | M |
| T7-02 | 纯 SSH 无 GUI 机器全流程 | 安装/启停/看日志全命令行可完成 | M |
| T7-03 | 同机 App(127.0.0.1) + headless(别端口) 并存 | 互不干扰，数据各自独立库 | A |

## T8 历史查看

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T8-01 | 种子 30d 后切 24h / 7d 预设 | 范围图渲染；step auto ≈ range/600；档位同时看范围与窗口新旧（查"一天前的 6h 窗"不为空） | A |
| T8-02 | 展开图拖拽 zoom / 双击 / shift+拖拽 | zoom 回写顶栏时间范围、全卡片跟随；双击重置；平移正常 | A |
| T8-03 | 切回 5m | 主界面范围持续滚动，展开图和导出默认窗口为 300 秒 | A |
| T8-04 | 看逐核热力图（CPU 展开） | 渲染正确；种子缺口显示空白带 | A |
| T8-05 | 历史模式逐核序列（cpu.core.<i> blob） | 非 total CPU 模式下逐核图有数据 | A |
| T8-06 | `--compact` 后查旧数据 | >24h 只剩 1m 档、超保留天数（默认 7d）被裁；查询无感 | A |
| T8-07 | 保留时长改 3 天 → 等 compaction | 过期采样删除；About 输入持久化 | A |
| T8-08 | LAN 无 token 打 history API | 401；带 token 200 | A |
| T8-09 | 选未来时间范围 / 超出真实数据的范围 | 空序列，不崩，**不留合成波浪线**（种子灌过就要清库） | A |
| T8-10 | 逐盘序列 disk.\<bsd\>.read_mbs（第三块盘） | 每块盘都有图（以前只有序号 0/1） | A |

## T9 注释与事件（无告警）

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T9-01 | 展开视图 Cmd+click 加点注释 | 图上垂直线出现；刷新后、换设备后仍在（SQLite） | A |
| T9-02 | Cmd+drag 加区域注释 | 阴影区域渲染 | M |
| T9-03 | 顶栏 / 注释呈现 | 顶栏**无事件按钮**（事件页已删：按钮/视图/About 入口全移除）；Cmd+click 的注释以图上垂直线呈现，刷新后仍在 | A |
| T9-04 | 旧库含 kind='alert' 行 | list_annotations 不返回它们（数据保留） | A |
| T9-05 | POST /annotations 远程无 token（body 带 token） | 200；body 无 token 401 | A |

## T10 About 与设置

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T10-01 | 对照 `system_profiler` / `sysctl` | 芯片/核心（core_types 不写死 P/E）/RAM/macOS/序列号/刷新率全对 | A |
| T10-02 | 点 LAN 地址 / token 复制按钮 | `pbpaste` 取到的内容与屏幕一致 | H |
| T10-03 | 对照诊断卡 | collector ok/degraded/missing 与实际一致；vitalsd 自身 CPU/RSS 可见 | A |
| T10-04 | 设置页“卡片”里取消某张卡 / 拖拽排序 / 拖右下角调大小 → 重启 | 全部持久化（hidden_cards/card_order/card_sizes）；新插盘接在最后磁盘卡后 | A |
| T10-05 | CPU 卡 ⋯ 菜单切四模式 → 重启 | cpu_display_mode 持久化；type/core-type 强制特大档；旧值 core 按 core-all | A |
| T10-06 | 菜单栏读数开关；时间预设 | 读数开关持久化、默认关；时间预设始终显示（没有开关） | A |
| T10-07 | 自定义序列卡勾选 cpu.load1 | 网格追加迷你卡；取消勾即消失 | A |
| T10-08 | 特权助手行 | 状态（未安装/已安装·socket 未起/运行中·零弹窗）准确；安装/重新安装按钮走一次管理员弹窗 | H |

## T11 界面语言和单机模式

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T11-01 | 无语言配置启动 | 默认英文，时间栏选中 5m，单机界面无主机选择或多机入口 | A |
| T11-02 | 从 macOS 原生菜单 Language 选择简体中文，再从"语言"选 English | 菜单标题跟随界面语言（Language ↔ 语言，没有斜杠写法），语言名始终是 English / 简体中文；勾选状态、托盘、外观菜单的条目名与 WebView 同步更新，重启保留语言 | M |
| T11-04 | 原生菜单 Appearance / 外观里依次选七套风格 | 界面不刷新即换风格，勾选跟着走，标题栏底色与顶栏接上，Dock 图标换成该风格的；选樱花粉时系统是深色也显示浅色，其余六套跟着系统深浅色换；重启后保留 | M |
| T11-05 | 七套风格 × 深浅色 × 1180 / 905 / 700 / 390 宽度 | 除樱花粉外，深色下页面和卡片的底是深的、数字是浅的，浅色下反过来（按实际画出来的颜色亮度判断）；样式和字体确实不同（金属 Lucida Grande、毛玻璃 Helvetica Neue、液态玻璃 SF Pro、粉色 Fredoka），卡片不溢出、无横向滚动；展开图的序列色跟随风格；每套风格的设置图标各不相同且都是完整的齿轮 / 小花；展开视图的标题栏只有关闭按钮；粉色风格里没有纯白的底色和文字；不认识的风格名不写入配置，旧名 aqua / macos27 映射到新名（`tests/theme_test.mjs`） | A |
| T11-06 | 页面开着，用 API 改风格（不刷新、不发事件）；再伪造一个版本号更小的旧配置回包 | 5 秒内页面换成新风格；旧回包不生效，界面从头到尾没变成过旧风格；保存后 `rev` 递增（`tests/theme_test.mjs`） | A |
| T11-07 | 点时间栏的"自定义"，改起始时间，再点 5m | 点了立刻高亮"自定义"（只有它高亮），输入框出现并拥有焦点；改时间后仍高亮；点 5m 后输入框消失（`tests/r2_ui_test.mjs`） | A |
| T11-08 | 拖一张卡片到另一张上，松手；再拖起来按 Esc | 卡片浮起跟着光标、原位留下虚线落点；没松手顺序就变了，被挤的卡片滑动让位；松手后飞入落点并保存顺序；Esc 后顺序退回且不保存（`tests/r2_ui_test.mjs`） | A |
| T11-09 | 设置页打开“菜单栏面板”，访问 `/?panel=1` | 开关写入 `tray_popover`；七套风格下面板单列、不溢出、CPU 的 S / P / W / °C 与大数字同一行、所有硬盘在一张卡里（一盘一行，没有逐盘卡）、底部"打开 Vitals / 退出"在视口内、卡片不能拖也不展开、两个按钮发出 open / quit（`tests/panel_test.mjs`） | A |
| T11-10 | 打开面板设置后左键点菜单栏图标；点面板外；右键点图标；点面板里的"打开""退出" | 面板贴在图标正下方、不出屏幕，是当前风格的卡片列表；点外面收起；右键仍是"打开 / 退出"菜单；"打开"显示主窗口，"退出"退出 App；关掉设置后左键恢复成菜单 | M |
| T11-11 | 设置 → 卡片的三张列表（`tests/cards_test.mjs`） | 主界面 / 菜单栏面板 / 悬浮窗各一张；默认：主界面除频率卡外全开、一块盘一行，面板和悬浮窗的硬盘是一行，悬浮窗只开功耗 / 频率 / 温度 / CPU；拖一行或在把手上按方向键改顺序，开关管显示；改一张只写那一张的两个字段，另两张不动 | A |
| T11-12 | 主界面列表 ↔ 主界面 | 列表里拖一行 → 主界面卡片顺序跟着变；主界面上拖卡片 → 列表顺序跟着变，没显示的卡留在原位、仍然不显示 | A |
| T11-13 | 附加指标卡、频率卡 | 选中的附加指标进三张列表（主界面、面板开，悬浮窗关），在主界面上是普通格子、能排到第一张；频率卡打开后显示各核心类型 GHz，点开是 CPU 展开视图 | A |
| T11-14 | 悬浮窗页面 `/?gauge=1` | 六套风格下：按悬浮窗自己的清单和顺序排成一列，卡片 100–130px 高，标题和读数同一行不重叠、图在下面，无横向溢出；没有卡片菜单、调大小手柄、底部按钮；点卡片不展开；顶上有概况和“完整界面” | A |
| T11-15 | 顶栏的悬浮窗按钮 | 在设置按钮左边紧挨着；浏览器里开 `/?gauge=1` 小窗；带 `app=1` 时改为导航到 `/__panel/gauge`，悬浮窗页面上报 `/__panel/size/<内容高度>`，“完整界面”导航到 `/__panel/full`，页面都留在原地 | A |
| T11-16 | App 里点顶栏的悬浮窗按钮；拖动、调大小；点“完整界面”；在设置里增减悬浮窗的卡片；切换风格 | 主窗口收起，右上角出现小窗，盖在别的 App 窗口上面、切桌面还在；高度跟着卡片数变；标题栏颜色跟着风格；“完整界面”回到主窗口 | M |
| T11-18 | 隔离实例带 `VITALS_TEST_ACTIONS=gauge,full,gauge,gauge`、以及开着菜单栏面板时 `panel:gauge,gauge:full,panel:gauge,panel:open` 启动，过后查窗口列表并 `sample` 主线程 | 每个动作之后窗口状态都对（悬浮窗在屏幕上 ↔ 主窗口在屏幕上）；主线程在事件循环里，没有卡在锁上。**这是点按钮那条路的回归检查**：第一次切到悬浮窗要在导航回调之后建窗口，当场建会死锁 | A（脚本 + 系统窗口列表） |
| T11-17 | 液态玻璃：鼠标在卡片上移动、移开 | 一团很柔的亮跟着指针，靠近指针一侧的边更亮；亮起和暗下都是渐变的，没有扫光、没有突然换底色；不盖过数字和图 | M |
| T11-11 | 在另一台 Mac（尤其是 M1、旧系统）上运行 `Vitals.app/Contents/Resources/_up_/target/release/vitals-helper --probe` | 打印机型、系统版本、HID 温度传感器、SMC 键和风扇、每块盘的 diskutil 与访达口径可用空间、powermetrics 采样器；硬盘卡和设置页的可用空间与访达一致 | M |
| T11-12 | 端口被别的程序占着时打开 App，过一会儿放开端口 | 1 秒内主窗口出现（启动页），几秒后启动页写明端口被占用；端口空出来后自动进入界面，不需要重启 App。日志有一行 `service ready after …s, main window tauri://localhost/splash.html -> http://127.0.0.1:…` | M |
| T11-13 | 全新的 Mac / 全新的数据目录第一次打开 App | 窗口马上出现，不需要强制退出重开；设置页的序列号、FileVault 几秒内补上 | M |
| T11-14 | 明暗模式：`color_scheme` 设为 light / dark / auto，系统外观分别是深色 / 浅色 | 六套非颜色风格下，设成浅色 / 深色时不管系统是什么都用设定的那套（按画出来的底色、字色亮度判断），auto 跟随系统；樱花粉不变；设置页关掉“明暗跟随系统”保持当前所见并出现 浅色 / 深色，点了不刷新就换（`tests/theme_test.mjs`）；原生窗口标题栏跟着换 | A（页面）/ M（标题栏） |
| T11-15 | 设置页关掉 / 打开“Dock 图标” | 2 秒内 Dock 图标消失 / 出现（进程类型 UIElement ↔ Foreground），主窗口留在屏幕上；关着时启动也不出现；菜单栏图标右键菜单里有外观、语言；关主窗口后能从菜单栏图标重新打开 | S（进程类型、窗口：隔离实例 + `lsappinfo`）/ M（看 Dock、点菜单） |
| T11-16 | 换风格、换明暗 | Dock 图标换成对应风格 / 明暗的那张；菜单栏图标是同一条心电线 | A（每套风格都有图：`cargo test -p vitals-app`）/ M（看 Dock） |
| T11-17 | 历史数据中间缺一段（App 没开 / 睡眠） | 卡片小图在缺口处断成两段，没有横跨缺口的线和填充；展开图缺口处一个像素都不画（`tests/gap_test.mjs`）；服务刚启动不多出一个 0 | A |
| T11-03 | 逐一展开硬盘卡 | 只显示所选盘详情，NVMe 日志、ATA 属性、完整 JSON 与采集一致，缺测不标故障 | A |

## T12 API 消费者

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T12-01 | `curl /metrics` | 格式合法；值与 snapshot 一致 | A |
| T12-02 | snapshot/WS 帧 schema | 字段稳定（新增字段都 serde default） | A |
| T12-03 | history `series=` 传未知名 | 空序列不 500；注入串无害（参数化 SQL） | A |
| T12-04 | export CSV/JSON | CSV 头 = ts+序列名（按名排序）、行带数据；JSON 200 | A |
| T12-05 | POST /config 各 patch 字段 | 逐个生效并持久化；autostart 触发 LaunchAgent 装/卸 | A |

## T13 并发、soak、自占用

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T13-01 | 24h soak（含客户端连断 churn） | RSS 平稳、fd 平稳、无 WS 僵尸连接；SMC 连接不泄漏（补27c：每线程长期持有一条） | A |
| T13-02 | 10 WS 客户端 + compaction + history 并发 | 无 SQLite busy（WAL）；帧延迟 p99 <200ms | A |
| T13-03 | 空闲 10min 量自占用 | vitalsd CPU <2% 单核当量、RSS <100MB（About 自监控行读数为准） | A |
| T13-04 | 功耗卡活体（有提权） | 60s 内大数字 ≥6 个不同值（不冻）；helper 被踢 ≤10s 落子进程兜底恢复 | A |

## T14 安全姿态

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T14-01 | `nettop`/pf 观察空闲 10min | 零外联（mDNS 仅本地组播）；本地优先成立 | A |
| T14-02 | 翻配置目录 | 访问 token 明文在 config.json（0600）——**这就是现状**，无 Keychain；目录外无泄漏；`/api/v1/auth`（不鉴权）只回六个字段 | A |
| T14-03 | `lsof -i` 看绑定 | 默认仅 127.0.0.1；--lan/持久化后 0.0.0.0 | A |
| T14-04 | 特权助手 socket | /var/run/vitals-helper.sock 0666——本机任意用户可读广播（含 token 无关的功耗/风扇数据），已知接受 | A |
| T14-05 | SPA 响应头 | index.html no-store；带哈希资产 immutable；CSP 未设（tauri.conf csp:null，WKWebView 本地源） | A |

## T15 R2 面板专项（Playwright `tests/r2_ui_test.mjs` + curl）

| ID | 用户动作 / 场景 | 期望结果 | 自动化 |
|----|-----------------|----------|--------|
| T15-01 | 打开 Monitor | 卡全渲染：cpu/mem/gpu/temp/power/fan/**disk-\<bsd\>（逐盘）**/net/battery/proc；无 legacy disk/ssd/capacity/ane 卡；battery/fan 条件显示；4 列网格 | A |
| T15-02 | 看 CPU 卡 | 总利用率与各类型集群占用率同行，集群读数为次要文字。CPU 和 GPU 卡主行末尾以 12px 次要文字显示功耗和温度。CPU 副行 load + 各类型频率（有数据时） + 进程/线程数；降频时"降频中" | A |
| T15-03 | 看内存卡 | 分解条 ≥3 段；副行压力/swap/压缩/page-in | A |
| T15-04 | 看网络卡副行 | ↑发送 + 活跃接口分解（≥2 个才列，≤3 个）+ Wi-Fi + TCP；展开逐接口表（↓/↑/错/丢） | A |
| T15-05 | 看风扇/电池卡 | 各风扇转速以中点分隔，逐扇核对曲线、展开图图例及导出（停转为 0 rpm）；电池健康 %（对照系统设置）+ 充放电 W + 剩余时间；纵轴 0–100% | A |
| T15-06 | 点逐盘卡 | 标题行 = 卷名 · 型号 · BSD 名（· 外置）；大数字行 = 可用容量 + 健康/温度同行；副行 = 读写/已写 TB/通电 h；"SMART 正常"不显示（失败/无 SMART 才显示）；展开 = 该盘 IO 图 + SMART 表 + 容量段；数值与 `smartctl -j` 一致 | A+H |
| T15-07 | 点进程卡展开 | Top 表与 `top -l 2` 量级一致 | A+H |
| T15-08 | 卡片拖拽排序 / 设置页取消再勾回 / 右下角调大小 | 序变且 reload 保持；卡片上没有“隐藏”，主界面没有“全部恢复”；三档落定持久化；拖放后 400ms 内 click 不误展开 | A |
| T15-09 | CPU 四模式切换 | type=每类型一图、core-type=每类型逐核重合、core-all=每核细图可滚动；Y 轴恒 0–100；reload 持久 | A |
| T15-10 | 展开视图：注释/导出 | Cmd+click 点注释、Cmd+drag 区域；CSV/JSON 下载；没有“对比上一周期”和热力图的 7d / 24h 切换，操作提示只有底部一行 | A |
| T15-11 | `curl /api/v1/history` 全序列 | cpu.load1/freq_p/app_gb/wired_gb/ssd.temp_c/thermal/disk.d0_*/batt.health_pct/gpu.util/power.board_w 每序列有点、量纲合理 | A |
| T15-12 | GPU 利用率对照 | snapshot gpu.util ≈ powermetrics "GPU HW active residency"（±5%）；卡片和展开图纵轴 0–100%，每 20% 画网格；无提权 = null 且卡显 "—"，回退功耗或温度时不用百分比轴 | A+H |
| T15-13 | 板级功耗对照 | cpu.board_w 非空（有 SMC）且与 `smartctl`/外部功率计同量级；助手未装回落 SoC 合计不断图 | A+H |
| T15-14 | 真实风扇 rpm（SMC 用户态或助手） | fans[].inferred==false 且 rpm 合理（idle 量级，0 是停转真值）；与 `server/proto/fanrpm` 直读同量级 | A |
| T15-15 | sudo 降级矩阵 | 关提权：功耗/GPU 利用率/频率 "—"、ANE 消失（sudo 路径无 ane sampler）；SSD/进程/Wi-Fi/电池健康不受影响 | A |
| T15-16 | 设置页分区与用词 | “外观与菜单栏”独立一卡（明暗跟随系统 / Dock 图标 / 菜单栏读数 / 菜单栏面板），“服务与访问”只有局域网访问一个开关；没有“顶栏 / 工具栏 / 托盘 / 时间控件”字样；本机配置里没有 Time Machine 和 USB | A |
| T15-17 | 检查功耗和温度读数 | 整机功耗旁用次要文字显示 CPU、GPU、ANE，板级缺失标 SoC，缺值为破折号。CPU 和 GPU 温度以中点分隔；主行末尾以 12px 次要文字显示可用的风道温度，不重复磁盘温度 | A |
| T15-18 | 窄窗口测试 | 901px 宽度模拟三类核心满载的小卡、四风扇和缺失传感器，不换行、不越界 | A |

---

## 1. 负载 cookbook（`tests/load/`）

```bash
# 从仓库根目录按需执行。CPU、热负载与内存测试会占用大量系统资源。
tests/load/cpu_spin.sh 2 10       # 2 核，10 秒
tests/load/mem_fill.py --gb 1 --hold 10
tests/load/disk_io.sh 64          # 64 MiB，默认 2048 MiB
tests/load/net_pull.sh "$PEER_IP" 8000  # 对端需要提供 /big.bin
tests/load/thermal_sox.sh 15      # 全核 15 分钟
```

## 2. fixture 种子生成器

`vitalsd --seed-fixture Nd`：合成 N 天数据——昼夜曲线、一次热节流事件（温度尖峰+P 核降频）、一次 pressure warn→critical、2h 睡眠缺口、服务启停/重启注释、手动点注释+区域注释各一条。DST：种子窗口 ≥60d 覆盖 2026-11-01（America/New_York 夏令时结束）。手动测试时先用 `export VITALS_HOME="$(mktemp -d)"` 隔离数据，在同一终端启动测试实例并指定独立端口。结束后只清理这个临时目录。

## 3. 准出标准（v1）

- P0 用例（T1 全部、T2-01/02/05、T4-01、T5-01/04/05、T6-01/02、T8-01/02/03、T9-01、T12-01、T13-01/03、T14-01/03）**全过**；
- 24h soak 通过；
- 降级矩阵（T3）在 UTM VM 上零崩溃；
- 手动用例（M）全部有签核记录。

## 4. 已知限制

- UTM VM 无真实 SMC/热传感器：降级路径可测，数值真实性只能真机；
- 热节流/风扇行为受机身与室温影响，以"UI 可见变化"为准，不卡绝对数值；
- 核心索引序 E-first 只在 M3 Max 钉核验证，其他机型待第二机验证；
- hub_samples 无 compaction，soak 用例需盯 hub 库增长。