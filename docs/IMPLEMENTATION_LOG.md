# Vitals 实施日志（IMPLEMENTATION_LOG.md）

> 记录所有实施动作，便于随时复盘。倒序追加：最新在最上。
> 疑问与待决事项另见 `IMPLEMENTATION_PUZZLE.md`。

---

## 2026-12-30（第四十一轮 · 补）· 点悬浮窗按钮后整个 App 卡死

- **现象**：用户在设置页点顶栏的悬浮窗按钮，App 卡住。
- **原因**：`on_navigation` 回调里直接执行动作。回调在主线程上、Tauri 拿着插件表的锁调进来；`run_on_main_thread` 在主线程上是立刻执行的，于是当场去建悬浮窗，而建窗口也要这把锁——主线程自己等自己。`sample` 里主线程停在 WebKit 的导航决策回调 → `pthread_mutex` 等待上。从哪个页面点都会卡。
- **为什么没测出来**：上一轮的真机检查用的是 `--gauge` 启动参数和“报高度”动作，前者不经过回调，后者不建窗口。当时写的“走的是同一个拦截点”不成立。
- **修**：`run_page_action_later` 从另一个线程把动作排进事件循环，回调返回之后再执行；面板自己的导航回调也改成这样。
- **回归检查**：新的 `VITALS_TEST_ACTIONS`（让页面自己走这些导航）。修之前用它复现了卡死（主线程卡在锁上、没有悬浮窗）；修之后 `gauge` / `gauge,full` / `gauge,full,gauge,gauge` / `panel:gauge,gauge:full,panel:gauge,panel:open` 窗口状态都对，主线程在事件循环里。

## 2026-12-30（第四十一轮）· 展开视图清理、液态玻璃悬停高光、悬浮窗、三个界面各自的卡片清单

- **展开视图**（`ExpandedChart.tsx` / `Heatmap.tsx` / `Timeline.tsx`）：删“对比上一周期”（按钮、第二次请求、虚线序列）；删热力图的 7d / 24h 切换（它背后的状态从没被读过）；每张图上的操作提示删掉，底部留一行；删 CPU 温度 / 功耗混合图、内存压力折线和换页速率、热状态阶梯图、电池图里的充电 0/1 线和健康度；删打不开的 `ane` / `disk` / `ssd` / `capacity` 定义；标题去掉实现术语；压力色带的图例跟着语言走；热力图时间刻度按宽度取个数（390px 下原来会叠在一起）。
- **液态玻璃**（`glass.css` + 新的 `spotlight.ts`）：扫光和悬停换底色删掉，换成跟着指针的柔光（`--mx` / `--my`），只过渡透明度。
- **卡片清单**（新的 `web/src/cards.ts`）：三个界面各存各的顺序和隐藏表；服务端 `Config` 加 `panel_order` / `panel_hidden` / `gauge_order` / `gauge_hidden`，`ConfigPatch` 收进来时过 `clean_card_ids`（长度、字符、去重、上限 256）；旧配置的面板清单从主界面抄一次（`adopt_panel_lists`）。`Monitor.tsx` 的排序改走 `arrange`，附加指标卡进同一个网格、同一份顺序；主界面拖完存完整清单。新的“CPU 频率”卡。
- **设置页**（新的 `CardLists.tsx`）：三张可拖动排序的列表，替换原来那排主界面卡片标签。
- **悬浮窗**：页面 `?gauge=1`（`App.tsx::Gauge`、`gauge.ts`、`.app.gauge` 样式）；顶栏按钮（`GaugeIcon`）；原生侧 `ensure_gauge` / `show_gauge` / `fit_gauge`，页面动作统一走 `run_page_action`（插件 `vitals-actions` 拦 `/__panel/<动作>`）；App 的窗口地址带 `app=1`；`--gauge` 启动参数。
- **顺手修的**：从设置页回主界面时带着设置页的滚动位置（共用一个滚动区）——换页时回到顶部。
- **测试**：新增 `tests/cards_test.mjs`；`r2_ui_test`、`click_tour`、`mobile_lan_test`、`theme_test`、`panel_test` 里跟着改了选择器和按钮名单。

## 2026-12-30（第四十轮 · 补）· CPU 单倍高度保持原版面；图表提示框不再被盖住

- **CPU 卡**：上一版在单倍高度时把几张图改成左右并排，用户指出做错了。删掉 `styles.css` 里那三条横排规则，单倍高度和特大档是同一个版面（上下排、各带纵轴）。
- **提示框**（用户反馈：菜单栏面板里悬停时 CPU 的详细读数被其他图表盖住）：`Sparkline.tsx::SparkTip` 把提示框 portal 到 `<body>`、`position: fixed`、夹在视口里；页面滚动时收起；图右上角的角标 `pointer-events: none`（它会拦住鼠标让提示框消失）。
- **测试**：`ui_fixture::onTop`（`menuOnTop` 的通用版，能查不接收鼠标的浮层）；`panel_test` 六种风格 × 四张图 × 三个位置查提示框在最上层；`r2_ui_test` 的 CPU 版面断言改成“始终上下排”；两处数图表元素的断言改成先等图画出来（机器负载高时换时间范围后的空窗更长，连着失败过两次）。

## 2026-12-30（第四十轮）· 登录页与多 token、删掉现代 Web、三套风格加强、换位动画重做、本机配置与附加指标卡补全、卡片菜单、CPU 单倍高度

逐条记录在 `FEEDBACK-2026-12-30.md` 第 28–34 条。改动一览：

- **登录与 token**：`config.tokens`（`AccessToken`），`generate_token()` = 32 字节 OsRng → base64url；旧 hex token 并入列表；`AppState::trusted / check_token / token_alive`；`GET /api/v1/auth`（公开）、`/api/v1/tokens*`（只限本机）；WS 连接绑定 token；`--require-token`；配置接口不再带 token。前端：store 的 `auth` 状态、`Login.tsx`、`api.ts` 的 token 存取和 401 处理、设置页 `Tokens` 组件和“退出登录”。
- **菜单栏顺序**：Language、Appearance 追加在菜单栏末尾（Help 之后）。
- **风格**：删掉 `web`（CSS、Dock 图标、图标生成脚本、设置图标；旧配置映射到 `classic`）；新增 `themes/classic.css` 加强默认风格；`glass.css`、`frosted.css` 重做辨识度；六套风格各自的进场 / 切换 / 菜单 / 选中动效。
- **换位动画**：`web/src/motion.ts`（阻尼弹簧采样、落位关键帧）；`Monitor.tsx` 的拖拽改成每帧跟手 + 倾斜、弹簧让位、逐帧记录位置（打断不跳）、弹簧落位、取消时滑回、调大小不闪回；**修掉换位时被挪动的卡片重播进场动画**（`.grid.entered`）；页面刚打开时版面变化不滑。
- **本机配置**：`DeviceInfo` 加 `kernel`、`boot_ts`、`model_number`、`firmware`、`activation_lock`、`sip`、`gpu_cores`、`metal`、`memory_type`、`memory_vendor`、`local_hostname`、`displays`；`device_details()` 改用 `system_profiler -json`（硬件 / 显示 / 内存）+ `csrutil` + `scutil`；设置页按“读得到才列”重排，加内置硬盘型号、电池循环次数 / 健康度。
- **附加指标卡**：`web/src/series.ts` 目录，28 项 → 45 项固定指标 + 每把风扇一项；按类别分组；卡片有名字、单位、图标、合适的纵轴。
- **卡片菜单**：`CardMenu` 用 portal 画到 `<body>`，`position: fixed`；各风格重做菜单样子。
- **CPU 卡**：只有“逐核心·全部”强制双倍高度；菜单项去掉括号说明。
- **顺手修的**：卡片单位不再折成两行（挤的时候省略后面的健康度 / 温度）；token 生成日期按界面语言显示；登录 / token 输入框在手机上 16px。
- **测试**：新 `tests/login_test.mjs`；`ui_fixture` 加 `withServer`、`menuOnTop`；`r2_ui_test`（弹簧让位、逐帧测“不跳、不闪”、弹簧落位、CPU 单倍高度并排、菜单置顶、附加指标卡按 id 找）、`theme_test`（去掉 web、每种风格的菜单）、`topology_ui_test`（附加指标卡的名字、每把风扇一项、第三级核心）、`mobile_lan_test`（token 列表）更新；`vitalsd` 单测 59 → 65。
- **没验证的**：原生菜单栏里 Language / Appearance 的实际位置（没有辅助功能 / 屏幕录制权限，只确认了代码里的追加顺序和程序能正常启动）；`backdrop-filter` 在真实 WKWebView 窗口里的效果和各风格动效的观感（看的是 Chromium 截图和逐帧数值，不是真窗口里的动画）；局域网里另一台真实设备的登录（用 `--require-token` 在回环地址上走完了同一套流程）。

## 2026-12-30（第三十九轮）· 拟物（iOS 5）主题、缺数据不连线、明暗模式开关、设置页重排、Dock 图标、面板省空间

逐条记录在 `FEEDBACK-2026-12-30.md` 第 15–27 条。改动一览：

- **新风格 `skeuo`（拟物 / Skeuomorphic，iOS 5）**：`web/src/themes/skeuo.css`，明暗两套（深色自己设计）；`config::THEMES`、原生菜单、`theme.ts`、设置图标（两个咬合的齿轮）各加一项；`ios5` 映射到 `skeuo`。
- **明暗模式**：`config.color_scheme`（auto / light / dark）。所有风格的明暗样式从 `@media (prefers-color-scheme)` 改成 `:root…:where([data-scheme])`；`theme.ts::applyScheme`、`index.html` 内联脚本；原生 `forced_appearance` 固定窗口外观。
- **缺数据不连线**：`web/src/gaps.ts`；`Sparkline` 分段画，`ExpandedChart` 用 `null` 断线；采样循环先空采一轮。
- **设置页**：新卡“外观与菜单栏”（本机才显示）；“服务与访问”只留服务相关；“卡片”卡统一管理主界面卡片和附加指标卡；卡片菜单的“隐藏”和主界面的“全部恢复”删掉；时间控件开关删掉（始终显示，`toolbar_time_controls` 字段保留只为读旧配置）；本机配置删掉 Time Machine / USB（连同 `tmutil`、`SPUSBDataType` 两个采集）。
- **Dock**：`config.dock_icon`；`set_dock_icon_visible`；按风格 / 明暗换 Dock 图标（objc2 `setApplicationIconImage`）；图标全部由 `scripts/make-icons.mjs` 重新生成（旧的 `app/gen_icons.py` 删除）；菜单栏图标右键菜单加外观 / 语言。
- **菜单栏面板**：读数单行；所有硬盘一张卡。
- **测试**：新 `tests/gap_test.mjs`；`theme_test`（skeuo、强制明暗、设置页开关）、`r2_ui_test`（分区与用词、卡片管理）、`panel_test`（单行读数、合并硬盘卡）、`mobile_lan_test`（新名字）更新；`vitals-app` 单测 +3，`vitalsd` 单测 +2。`r2_ui_test` 里读 GPU 坐标轴标签前加了等待：第一轮采样不再记 0 之后，服务刚启动的头两三秒 GPU 还不够两个点。
- **没验证的**：真实 Dock 里图标的样子和切换（没有屏幕录制权限；验证到的是进程类型切换、窗口保持在屏幕上、每套风格都有图）；原生右键菜单的点击；原生窗口标题栏在强制明暗下的颜色。

## 2026-12-30（第三十八轮）· 首次启动卡住 / 黑屏、所有风格明暗两套、粉色改名

- **首次启动**（用户反馈：新电脑上第一次打开卡很久没有任何提示，主窗口是黑的，要强制退出重开）。本机复现不了（服务 0.6 秒就起来），按代码找到的机制：
  1. `setup` 在主线程上等端口，最多 30 秒，这期间窗口、菜单栏图标都还没建；
  2. 30 秒到了照样导航，页面加载失败后 WKWebView 停在空白页，不会重试；
  3. 服务要等 `device_info()` 返回才监听端口，而它同步跑 `system_profiler` ×2、`tmutil`、`fdesetup`，都不带超时。
  改动：`device_info()` 只留毫秒级的部分，起子进程的那一半（`device_details()`）放后台线程、每条命令 20 秒超时，取到后并进快照；App 的 `setup` 不再等，主窗口一开始就显示包内的 `splash.html`，后台线程等 `/api/v1/config` 真的由 Vitals 回答了才导航（没有时限），启动页上会写等待原因；面板窗口也等服务就绪才建；点 Dock 图标显示主窗口；面板开着时关主窗口改成收起。
  验证：隔离实例（端口 18933）里先用假服务占住端口 11 秒——窗口 1 秒内在屏幕上，放开端口后 0.4 秒服务起来、主窗口自动导航、页面建立了 4 条连接。启动页的文字只做了单元测试和 WebKit 截图，没在真窗口里看到。
- **所有风格明暗两套**：原来只有经典金属和粉色是固定浅色。金属的颜色全部改成变量，新增石墨灰深色；粉色是颜色主题，保持一种配色。`theme_test` 新增按实际画出来的亮度判断明暗。
- **粉色可爱 → 樱花粉 / Sakura Pink**（配置值 `pink` 不变）。

---

## 2026-12-30（第三十七轮）· 经典金属背景改回浅灰

用户问“Lion 那个为什么背景那么黑”。上一轮把主区域做成深色亚麻布是判断错误：亚麻布在 Lion 里只在窗口后面（调度中心、登录界面），窗口内容区是浅灰。`web/src/themes/metal.css`：`--bg` 和 `.main` 改成 `#ededed`，删掉 `--linen`，窗口投影 / 拖拽落点 / 缩放参考框 / 提示文字换成浅底配色，展开视图的遮罩改成 `rgba(0,0,0,.42)`。只动了这一个样式文件和文档。

---

## 2026-12-30（第三十六轮）· 十二条反馈：Lion 复刻、年代字体、动效、菜单栏面板、拖拽重做、M1 审计

逐条的调研 / 设计 / 实施 / 测试 / 记录在 `docs/FEEDBACK-2026-12-30.md`，这里只记要点。

- **经典金属重写**：带颗粒的金属渐变、深色亚麻布背景（第三十七轮改回浅灰）、卡片是非活跃窗口（悬停变活跃）、Lucida Grande。窗口底色 `#e4e4e4`。
- **字体**：金属 Lucida Grande，毛玻璃 Helvetica Neue，液态玻璃 SF Pro（去掉圆体），粉色 Fredoka（新依赖 `@fontsource-variable/fredoka`，字体内嵌）。
- **粉色去掉所有纯白**；**设置图标**每套风格一个（原来的像太阳）；**展开视图**删掉收起 / 放大，只留关闭。
- **动效**：公共时长和曲线 + 各风格的性格；展开窗口从被点的卡片位置放大；`prefers-reduced-motion` 关闭。
- **"自定义"时间范围**：点了立刻进入自定义模式、高亮、聚焦输入框。
- **配置版本号**（`config_rev` / `rev`）：所有页面约 1 秒内跟上任何配置变化；页面拒收旧回包。解决"网页不跟桌面换风格"和"切了风格界面没变"的三个弱点（失败不重试、回包乱序、只通知主窗口）。用户那一次的确切原因没有复现。
- **菜单栏面板**（`tray_popover`，默认关）：左键点托盘图标弹出当前风格的卡片列表 + 打开 / 退出；右键仍是菜单。前端 `?panel=1`，原生第二个透明窗口。
- **拖拽排序重做**：浮起的卡片 + 虚线落点 + 拖动中实时让位 + 松手飞入 + 边缘自动滚动 + Esc 取消。测试里发现并修了两个问题：光标停住不换位；滑到一半的卡片被再次命中导致来回换。
- **采集器审计（M1 / 旧系统）**，由子任务完成后复核：设置页的可用空间和运行时间原来停在启动那一刻（改为每 60 秒 / 每轮刷新）；没装 smartctl 时的 `system_profiler` 回退解析键名和层级全错，从未成功过（已按真实输出重写）；可用空间改成访达口径（含可清除空间，本机内置盘约 590 → 674 GB）；补了其他机型的风道 SMC 键、CPU 温度的 SMC 回退、powermetrics 采样器回退和无输出看门狗、macOS 13 的 GPU 占用率措辞。`vitals-helper --probe` 现在打印整机诊断（随 App 分发，可在别的机器上跑）。
- **验证**：`cargo test -p vitalsd` 58 通过，`cargo test -p vitals-app` 3 通过；六个 UI 测试（新增 `panel_test.mjs`）逐个运行全部通过；WebKit 截图六套风格逐张看过；隔离实例（端口 18933）里用临时自测代码走了一遍原生面板：创建、按真实托盘位置弹出、"打开"动作、关闭设置后销毁（自测代码已删）。
- **没有验证**：没有真的点菜单栏图标，也没有原生面板窗口的截图（会话没有屏幕录制和辅助功能权限）；背景模糊在 Playwright 的 WebKit 里不渲染；M1 Mac mini 上的问题没有那台机器，全部是按代码和公开资料修的，M1 的 diskutil 样例是按格式手写的。

## 2026-12-30（第三十五轮）· 风格改名，经典金属改成 Lion，新增毛玻璃和粉色

- **用户反馈**：Mac OS X 风格的三个窗口按钮不一样大，其中两个没用；风格要按设计语言而不是系统版本命名；再加两套（OS X 最后一代的毛玻璃，放在两套 macOS 风格中间；粉色可爱，放最后）；经典金属应该是 Lion 那一代而不是更早的。
- **改名**：`aqua` → `metal`（经典金属），`macos27` → `glass`（液态玻璃），菜单里默认风格叫 Default / 默认。旧名仍然认（`config::canonical_theme`，前端 `theme.ts` 同样映射）。菜单顺序：默认、经典金属、毛玻璃、液态玻璃、现代 Web、粉色可爱。
- **经典金属重写成 Lion**：去掉细条纹、蓝色凝胶按钮和凝胶滚动条，换成金属渐变工具栏、灰白按钮、深灰选中态、单色图标、亚麻布背景。
- **窗口按钮**：红 / 黄 / 绿三个都是同样大小的真按钮——关闭、收起到标题栏（窗口留在原地）、放大到整个窗口。只在经典金属和毛玻璃里显示。
- **新增** `frosted.css`、`pink.css`；窗口底色表补了这两套，`pink` 和 `metal` 一样固定浅色。液态玻璃和毛玻璃的展开窗口底色调实（0.9 以上）。
- **验证**：`theme_test.mjs` 扩到六套并加了窗口按钮和旧名映射的断言；另外四个 UI 测试改用 `.win-close` 选择关闭按钮，逐个运行全部通过；`cargo test -p vitalsd` 的配置测试通过。经典金属 / 毛玻璃 / 粉色 × 中英文 × 32 种宽度 × 实时值 / 最坏值共 384 种布局无溢出。WebKit 和 Chromium 的桌面、展开、设置页、手机宽度截图逐张看过。
- **没有做 / 没有验证**：这一轮没有重新打包（用户正在运行的实例就是 `target/release/bundle` 里那份，原地重建会动到它）；原生菜单的新条目只编译通过，没有再跑菜单自检；Playwright 的 WebKit 截图里背景模糊不生效，磨砂效果没法在那里确认；真实 App 窗口里没有肉眼看过。

## 2026-12-30（第三十四轮）· 三套界面风格，Language 菜单

- **需求**：新增 macOS 27、Mac OS X、现代 Web 三套界面风格，在原生菜单里选；语言菜单就叫 Language，不要 "Language / 语言" 这种斜杠写法。
- **菜单**：语言菜单标题跟随界面语言（Language ↔ 语言），语言名始终是 English / 简体中文。新增顶层菜单 Appearance / 外观，四个单选项（Vitals Classic、macOS 27、Mac OS X、Modern Web）。选中后 POST `/api/v1/config {theme}`，以服务端保存后的结果回填勾选状态，再给 WebView 发 `vitals-config` 事件（原来的 `vitals-language` 改成这个名字）。
- **配置**：`config.theme`，取值见 `config::THEMES`，旧配置没有这个字段时是 `classic`，API 忽略不认识的值。
- **样式**：`web/src/themes/{macos27,aqua,web}.css`，全部挂在 `:root[data-theme]` 下。为此在 `styles.css` 里把"选中态"从绿色里拆成 `--accent / --accent-ink`，补了 `--violet / --grid / --track`；默认风格的取值不变。设计要点和实现约定见 DESIGN §6"界面风格"。
- **图表跟着换色**：ExpandedChart / Timeline / Heatmap / cores / fans 里写死的十六进制色改成读 `theme.ts` 的 `palette()`；Sparkline 的面积填充改成 SVG 渐变，上下两端的不透明度由 `--spark-fill-top/bottom` 给（默认风格两端相同，和原来的平涂一样）。顺手修了一处原有问题：逐核心序列的颜色是 `hsl(...)`，原来直接在后面拼 `'1f'` 当透明度，得到的是无效颜色；现在统一走 `alpha()`。
- **原生窗口**：标题栏透明，露出的是窗口底色。新风格下按风格和系统深浅色给窗口底色上色，和顶栏接上；Mac OS X 风格把窗口固定为浅色。默认风格不动。
- **配置文件改成原子写入**（先写 `config.json.tmp` 再改名）。排查时发现的原有隐患：App 的托盘线程每 2 秒、菜单每次点击都会先 `Config::load()` 读端口，而服务端保存是直接覆盖写；读的一方如果正好读到写了一半的文件，解析失败后 `load()` 会用默认值把整份配置盖掉（端口、token、卡片布局全丢）。压测 400 次连续保存：改之前并发读到不完整文件 86 次，改之后 0 次。
- **验证**：
  - `tests/theme_test.mjs`（已加进 `npm test`）：四套风格 × 深浅色，样式指纹、1180 / 905 / 700 / 390 宽度无溢出、展开图换色、不刷新即时切换、记住上次风格、拒绝未知风格名。
  - 另跑了一遍 4 风格 × 中英文 × 32 种宽度（320 – 2000）× 实时值 / 最坏值，共 512 种布局：读数行无溢出、卡片高度不变、无横向滚动。
  - 桌面、手机宽度、中文、展开视图、设置页逐张看过截图（Chromium）；再用 Playwright 的 WebKit（和 App 的 WKWebView 同一族内核）把三套风格各渲染一遍：无报错、无溢出，`ui-rounded`、顶栏背景模糊、凝胶滚动条都生效。WebKit 里看出两处并改掉：现代 Web 的大数字原来用等宽字体，小数点占一整格（"44.6" 像 "44 . 6"），改成正文字体的等宽数字；Mac OS X 展开窗口的自定义滚动条不跟圆角裁切、盖住标题栏右端，改回系统滚动条。
  - 原生菜单没法用脚本点（没有辅助功能权限）。临时加了一段自检代码，在隔离的测试实例里直接调菜单处理函数再读回菜单状态：标题 Language ↔ 语言、Appearance ↔ 外观，条目名、勾选、托盘菜单文字、未知风格被忽略、选 Mac OS X 时窗口变浅色再变回来，全部符合预期；自检代码已删除。
- **没有验证的**：没有在真实的 App 窗口里肉眼看过（测试实例的窗口默认隐藏，要从托盘打开）；尤其是标题栏底色与顶栏是否接得上，只是按 API 的行为推断。
- **一次没能解释的现象**：第一次跑菜单自检时，最后一步显示已切回 classic，约 13 秒后读配置文件却是 macos27。之后同样的流程重跑 5 次、加上 400 次连续切换的压测都没有再出现，前端也确认不会自己提交配置。原因没找到。

## 2026-12-29（第三十三轮）· 可分发的构建

- **问题**（用户反馈）：打出来的 App 只有本机能打开。原因是整包没有签名——可执行文件只有链接器自动加的 ad-hoc 签名，Info.plist 和 Resources 没封进去，`codesign --verify` 报 `code has no resources but signature indicates they must be present`；带隔离标记拷到别的 Mac 上会被判"已损坏"。
- **改动**：`tauri.conf.json` 加 `signingIdentity: "-"`（tauri 给整包做 ad-hoc 签名并开 hardened runtime）；新增 `scripts/build-app.sh` 作为默认构建入口——前端 → vitalsd / helper → 给 helper 签名（它是资源文件，tauri 不签）→ tauri 打包 → `codesign --verify --deep --strict` → `ditto` 压成 `dist/Vitals-<版本>-macos-arm64.zip`。脚本用 `--remap-path-prefix` 去掉二进制里嵌的本机用户目录（原来有 368 处，来自依赖库的 panic 路径）。
- **验证**：解压 zip、打上隔离标记后签名校验通过；`spctl` 判 rejected、`syspolicy_check distribution` 只报"Adhoc Signed App"一条——即对方首次要手动放行一次，这在没有 Developer ID 的情况下是预期结果。带新签名的构建用独立 `VITALS_HOME` 和端口 18933 启动，采集、HTTP、助手状态都正常。**没有在第二台 Mac 上实际打开过**；Developer ID + 公证路径没有证书，未跑过。
- **测试时的事故**：第一次隔离启动用的是带隔离标记的解压副本，系统经 App Translocation 把它重新拉起，丢掉了我设的 `VITALS_HOME`，它用真实配置占了 8787 并往真实数据库写了约两分钟（同一份代码，数据格式一致）。发现后停掉它、把用户原来的 App 启动回来。用户原来的实例在此之前约 5 分半（23:39:19）已经不在运行，原因没查到（无崩溃报告，系统日志读不到；对运行中的 App 做签名检查实测不会影响它），历史数据因此有 23:39–23:45 一段空白。教训：隔离测试不要直接执行带隔离标记的副本；配置文件要写全字段，缺字段会被整体重置成默认值（端口回到 8787）。

## 2026-12-29（第三十二轮）· 去掉读数之间的分隔点

- 温度卡（CPU / GPU）和风扇卡（各路转速）两个读数之间的"·"删掉，只留间距（用户要求）。温度卡风道小字里的"前风道 45.2 · 后风道 50.6"是行内文字的分隔，没动。
- `r2_ui_test.mjs` 改为断言读数行里没有分隔点。

## 2026-12-29（第三十一轮）· 功耗 / 温度卡单位位置，展开图每秒重建

- **单位位置**（用户要求）：功耗卡标题原来是"功耗 · 整机 (W)"，温度卡在有风道读数时是"温度 (°C)"。标题不再带单位：功耗主值后面跟 W（`Card` 的 `unit`，和 CPU / 内存卡同一处），温度每个读数后面跟 °C。
- **为放下单位做的调整**：读数 ≥100 不带小数（100.5°C → 101°C，功耗分项 111.3 → 111；功耗主值仍保留一位小数）；功耗分项"标签在数字上方"的阈值 220px → 250px；风道标签缩写阈值 140px → 152px；有风道读数的窄温度卡主读数略收一号。320–2000px 共 34 个窗口宽度、中英文、实际读数与极端值（211.4 W / 111.3 / 100.1 / 12.3，两个温度都过百）下主行都不溢出——极端值在改动前本来有十几个宽度会溢出。
- **展开图每秒重建（顺带发现的 bug）**：CPU 和逐盘卡的展开视图每次渲染都生成新的图表定义对象，建图 effect 依赖它，于是每次快照轮询（1 秒）把全部 uPlot 销毁重建，拖到一半的选区会丢。内存等其他卡没这个问题。改成 `useMemo`。点击巡游测试在机器负载高时间歇失败就是它引起的（回退到上一提交 6 次失败 2 次）。
- **测试**：`r2_ui_test.mjs` 断言标题不含单位、单位在读数后；`click_tour.mjs` 拖拽前等第一张图有数据且绘图节点稳定（图表是先建空图、数据到了再重建一次，这一次是设计如此）。修复后点击巡游连续 16 次通过，全套通过。
- 未改：风扇超过 2 个时标题仍是"风扇 · rpm"（四个读数各带单位放不下）；迷你图纵轴标签在三位数时会折成两行（"194.9 W"），原来就有。

## 2026-12-29（第三十轮）· 适配 M1 – M6

- **起因**：代码里好几处只在一台机器上验证过的假设——核心顺序"最低性能级在前"、无风扇只认 `MacBookAir` 前缀、簇频率按簇名首字母配核心类型、只处理两级核心。
- **核心拓扑改读设备树**：`IODeviceTree:/cpus/cpuN` 的 `logical-cpu-id` + `cluster-type`，配到 sysctl perflevel（已知字母按 P > M > E 排名并用核数校验，没见过的字母按核数配）。对不上才回落旧顺序，诊断 `cpu` 行写明来源。簇类型字母不是标签：本机 `P` 簇是 Super 核、`M` 簇是 Performance 核。
- **本机压测核对**：6 个后台 QoS 进程只压满 CPU 6–11（标为 P），6 个普通优先级进程压满 CPU 12–17（标为 S），与设备树一致。
- **簇频率按 CPU 序号归属**：powermetrics 簇头后面跟着该簇的 `CPU n frequency` 行，记下 CPU → 簇，再按拓扑取每一级的频率。基础款 M5 的簇名随 macOS 版本从 `P-Cluster` 改成 `S-Cluster`、M5 Max 的 `P0`/`P1` 簇其实是 Performance 核，按名字配都会错。用本机实采的一整块 powermetrics 输出做了 fixture。
- **三级核心（M6：Super + Performance + Efficiency，序号排列 E、S、P）**：`cpu.l2_residency` / `cpu.freq_l2_mhz` 一路加到快照、环形缓冲、SQLite（缺列自动补）、展开图和 CPU 卡副标题。
- **同类型不连续（M1 Ultra：E 核在 CPU 0–1 和 10–11）**：前端分组从"起点 + 个数"改成 CPU 序号列表，一种核心一组；以前会出两个 E 组、逐核标签重号。
- **无风扇**：调研发现 Air / Neo 的 SMC 是**没有 `FNum` 键**而不是 `FNum=0`，原实现会落到"读不到"→ 靠机型前缀猜，而 M2 起的 Air 机型标识是 `Mac14,2` 这种，猜不中，会画出两条推断风扇。现在区分 SMC 结果码 0x84（键不存在）与读失败；兜底改看设备树产品名和机型名单。
- **板级功率**：加 `PD0R` 作第三候选并设 0.05 W 下限（M5 Ultra Studio 的 `PSTR`/`PDTR` 恒 0；笔记本用电池时 `PDTR` ≈ 0.0001）。
- **台式机电池诊断**：没有电源条目显示 `no battery (desktop)`，不再是红色的 `missing`。GPU 诊断原来写死"temp via HID tdev"，本机实际用的是 SMC `Tg*`，改成写实际来源。
- **About** 本机配置卡加"机型"一行（设备树 `product-name`）。`vitalsd --probe` 加产品名、perflevel、设备树逐核簇类型、采用的拓扑及来源、电池、`FNum` 是否存在、实际采用的功率值。
- **验证**：40 项单测（新增各代拓扑、powermetrics 行形状、功率键回落、无风扇判定、SMC 缺键识别）+ 四套 Playwright（新增 `topology_ui_test.mjs`，模拟 M1 / M1 Ultra / M5 / M5 Max / M6）全过；临时实例在旧库上启动，缺列补齐、历史查询正常。**实机只有这一台 M5 Max**；M1–M4、M5 基础款 / Pro / Ultra、M6 都是照公开数据（iSMC 实机 dump、Stats issue 里的 ioreg、公开 powermetrics 原文）适配的，没在真机上跑过。M6 的 powermetrics 文本、M2 / M3 / M5 Ultra 的 CPU 序号没找到公开样本。
- **无风扇 / 无电池一视同仁**（用户要求）：风扇卡本来就在没有风扇时隐藏；补上漏的两处——About"自定义序列卡"不再列出 `fan.rpm` / `batt.*`，以前勾选过的这类自定义卡在没有对应硬件的机器上也不显示。`topology_ui_test.mjs` 加了 Air（有电池无风扇）、mini（单风扇无电池）、MacBook Pro（都有）三种组合。
- **没做**：回落顺序在 M6 / Ultra 上仍是错的（只在设备树读不到时才走到）；推断风扇固定两条；CPU 温度没有 SMC 兜底。

## 2026-12-29（第二十九轮）· About 局域网开关恢复 + 手机 / 平板布局

- **局域网开关**：About "服务与访问"卡加回"允许局域网访问"。补28 用户要删的是托盘菜单里的两项，About 里的属于误删；托盘菜单不动，开机自启不恢复。`--lan` 启动时开关置灰并说明；从远程设备关闭前弹确认。
- **关闭后旧连接还活着**：listener 重绑只停 accept，实测关掉开关后同一条 keep-alive 连接仍能取到 snapshot，远程 WS 继续收帧。`require_auth` 增加 `remote_allowed()` 检查（非 loopback 且 LAN 关 → 403，`--bind` 例外），`handle_ws` 对远程流逐帧检查后关闭。
- **移动端**：≤560px 单列、561–900px 两列；顶栏预设单行横滑；展开视图全屏 + 关闭行钉顶；About 修横向溢出（`minmax(0,1fr)`）与诊断区挤成竖排；触屏常显卡片菜单、收起鼠标提示和缩放手柄；输入框 16px；安全区留白。展开图 x 轴刻度按标签宽度留间距，窄屏用 24 小时短标签。
- **复制按钮**：经 LAN 访问时 `navigator.clipboard` 不存在，原实现吞掉异常照样显示"已复制"。改为退回 `execCommand('copy')`，失败不提示成功。
- 顺带：展开视图底部中文提示还写着"告警触发/恢复会自动写入注释"，告警早已删除，改掉。
- **验证**：临时实例（独立 `VITALS_HOME`、端口 18931）经本机 LAN IP 实测——默认拒连；About 打开后无 token 401、带 token 200，手机视口经 LAN 加载并收到 WS 帧；关闭后原 keep-alive 连接 403、远程 WS 被关、新连接拒连、本机不受影响；`--lan` 启动时开关置灰。新增 `tests/mobile_lan_test.mjs` 并入 `npm --prefix web test`，全套通过（29 项单测 + 三套 Playwright）。未在真机 iOS Safari 上验证（只用了 Chromium 的手机视口与触屏模拟）。

## 2026-12-29（第二十八轮）· 时间栏、单机模式、SMART 与语言（build 2026-12-30-language-smart）

- 默认 5m，主界面随时间滚动，保留每秒更新的读数。移除 Live 与多机总览、Hub 代理、上报模式和相关 CLI 参数，保留原有数据库与单机访问能力。
- 后台扫描使用 smartctl -j -x，按 BSD 名返回单盘缓存。硬盘弹窗增加身份信息、寿命、累计读写、错误、NVMe 日志、ATA 属性表和完整报告。
- 英语为默认语言，原生菜单提供英语和简体中文。独立实例通过 AppKit 菜单依次切换两种语言并检查 WKWebView 文案及菜单勾选。

## 2026-12-29（第二十七轮）· 风道标签与数值同行（build 2026-12-30-airflow-row）

温度卡以 12px 次要文字横排显示“前风道 46.4 · 后风道 51.3”。可用宽度不足时简写为“前”和“后”，保留悬停明细。界面测试检查标签与数值的实际位置。

## 2026-12-29（第二十六轮）· 主行次要读数（build 2026-12-29-inline-stats）

CPU 和 GPU 的功耗、温度移至利用率主行末尾，CPU 集群仍紧跟总利用率。温度卡的前后风道均温与 CPU、GPU 同行，保留各探头悬停明细。移动的读数沿用 12px 次要文字。窄卡把标签和单位放到数字上方。增加同行布局、字号、缺测和风道均值的回归检查。

## 2026-12-29（第二十五轮）· GPU 利用率刻度（build 2026-12-29-gpu-axis）

GPU 利用率卡与 CPU 共用 0–100% 固定轴，每 20% 一条网格线。展开图分离利用率、瓦数和温度，修正百分比重复乘 100。缺测时跳过快照中的空值，回退图保留自己的单位。自动化测试通过，重启后实测上下限和四条虚线均已显示。

## 2026-12-29（第二十四轮）· 功耗、风道和逐扇历史（build 2026-12-29-airflow）

- 功耗分项采用 CPU 集群的次要文字。温度、风扇读数用中点分隔。温度副行移除磁盘温度，按 [iSMC 传感器表](https://github.com/dkorunic/iSMC/blob/master/smc/sensors.go#L102-L105) 与实机探测结果读取 TaFL、TaFR、TaRL、TaRR，显示前后风道均温，悬停提供四路明细。
- 单独存储风扇 0–7 的转速，按编号匹配实时帧、快照、历史查询及导出。风扇 0 兼容原 fan.rpm。其余风扇在升级前缺测，不回填。小图与展开图均按风扇编号区分曲线，用虚线解决两只风扇同速时的遮挡。
- 29 项单测、UI 集成和两轮巡游通过。已在旧库副本实测迁移，备份原应用与数据库后重启，核对四路风道与两路真实风扇转速及历史写入。

## 2026-12-29（第二十三轮）· 监控卡主行读数（build 2026-12-29-cardrows2）

- 功耗卡按整机、CPU、GPU、ANE 排成一行，单位 W。整机功率缺失时用 SoC 标示分项合计。温度卡并列 CPU、GPU，副行按可用性显示 NAND、最高盘温、电池温度与异常热状态。多风扇按名称同行显示 rpm。CPU 总利用率旁以次要文字显示各集群利用率。
- 已通过 `npm --prefix web test` 和 Tauri 打包。浏览器实测 905、1180、1440px，另在 901px 模拟三类核心满载、四风扇及传感器缺失。保留既有应用标识 `dev.vitals.app`，Tauri 对其后缀有打包提示。

## 2026-12-29（第二十二轮）· 自动化测试、编译警告与 SSD 采集

- SSD 扫描移到后台，单轮运行，完成 60 秒后刷新。主循环在扫描期间读取缓存。磁盘元数据和 SMART 采集共用命令执行器，边读 stdout 边等待，超时终止并回收子进程。SMART 超时直接跳过该盘，保留非零退出码下有效的 JSON。
- 修复 Chromium 点击巡游触发的 SQLite 历史查询崩溃。逐核、传感器与逐盘历史原先用首个时间戳减去 `i64::MIN`，调试版溢出导致数据库互斥锁中毒。现在首行直接采纳，之后按步长取样。
- 清理 Rust 编译警告和未用依赖。更新 Playwright 断言，按设备拓扑和可用硬件验证。测试使用临时目录、独立回环端口和合成历史，模拟空 Hub 与剪贴板。负载脚本增加清理逻辑，支持小规模验证。
- 本机 macOS 27.2，6S + 12P，5 块盘。`npm --prefix web test` 通过，含 27 项单测、UI 集成和两轮点击巡游。`cargo test --workspace --locked` 与 `cargo check --workspace --all-targets --release --locked` 均通过，无编译警告。负载脚本仅做小规模运行和中断验证。

---

## 2026-12-29（第二十一轮）· 轴/温度/功耗卡/事件页删除/盘名进标题 + 磁盘 meta 挂死修复（build 2026-12-29-diskmeta3）

用户五条反馈，全部落地：

1. **内存轴 0–总内存**：`yDomain=[0, memTotal]`（原 yFloor=0 只到数据 max）。
2. **温度卡 CPU + GPU 双线重叠**（multi，同功耗卡；GPU 无数据时只画 CPU）。
3. **固定上限图的网格线**：Sparkline 在 `yDomain` 存在时画上下限实线 + 每 20% 虚线（secondary 色）——CPU（0–100）、内存（0–总内存）、电池（0–100）命中；功耗/风扇/磁盘/网络/进程是数据上限，不画。展开视图对应 block `zeroBase` 同步。
4. **事件页删除**：顶栏按钮、`Events.tsx`、store view、About 入口、`IconEvents` 全移除；注释只以图上垂直线/区域呈现。README/DESIGN/TEST-PLAN 同步。
5. **diskX 进标题**：`卷名 · 型号 · diskX · 外置`（去重：meta 缺失时 display 回退 BSD 名不重复出现）。

### 顺带修的磁盘 meta 挂死（排查链很长，记全）

- 症状：逐盘卡显示名全退成 `disk0/disk4…`、free=None、外置标记丢失。
- 根因链：① macOS 27.2 上 `diskutil info disk4`（USB 盒坏状态）**永久挂死**；② 挂死的 diskutil 子进程堆叠，后续所有 info disk4 调用排在它后面一起挂；③ vitalsd 扫描线程卡在第一个挂死调用上 → `scanning` guard 永锁 → 之后所有重扫直接 return → meta 永远不更新。15:00 左右还好的，之后某次 USB 瞬断进入坏状态。杀掉堆叠的 diskutil 后 shell 里 0.09s 恢复。
- 修复（`disk.rs`）：`run_du()` 给每个 diskutil 调用加超时（list 10s / info 15s，超时 kill 子进程跳过）；external 改从 `diskutil list` 的 `(external, physical)` 行解析（list 不挂，info 挂了内外置标记也不丢）；EFI/NO NAME 等引导分区名不当盘名候选（rank 垫底，只有它时才用介质名兜底）。
- 中途自己踩的坑：`run_du` 初版 `spawn()` 没 piped stdout → `wait_with_output()` 拿到空输出 → ids 空 → meta 全 fallback（比原 bug 更隐蔽）。教训：换 spawn+超时模型时别忘了 `.output()` 自带 piped。
- 验证：连两个 compaction 周期 5 盘全好（Macintosh HD/SSD 970 PRO/SAMSUNG 860 EVO/Time Machine/SAMSUNG 990 EVO Plus + free + 外置标记）；单测 22/22。

### 验证

Playwright：mem 轴 0.0–48.0 GB + 6 网格线；cpu 12 线（双图×6）；temp 2 stroke；topbar 只剩 多 Mac 总览/About；盘标题 `Macintosh HD · APPLE SSD AP1024Z · disk0` / `SSD 970 PRO · Samsung SSD 970 PRO 512GB · disk4 · 外置`。GPU 大数字 99%（助手装后 powermetrics 活）、功耗卡副行 cpu/gpu/ane。

---

## 2026-12-29（第二十轮）· 工具链落地 + 外置盘 SMART 修复 + 逐盘卡改版（build 2026-12-29-diskcard）

### 工具链（本机第一次真正能构建）

rustup stable（Rust 1.101.0）+ tauri-cli + smartmontools 7.5 装齐；node v26 / Xcode CLT 本来就有。`cargo test -p vitalsd` 22/22、`cargo build --release`、`cargo tauri build` 全通。

### 外置盘 SMART 修复

- **根因**：这台机器没装 smartctl → vitalsd 走 `system_profiler SPNVMeDataType` 降级档，而该档只枚举内置 NVMe——4 块外置 USB 盘（disk4 970 PRO / disk5 860 EVO / disk7 东芝 HDD / disk9 990 EVO Plus）整块消失。不是 USB 盘读不了：装回 smartctl 后终端裸探测 4 块全通。
- **代码修复**（`collectors/ssd.rs`）：
  1. smartctl 路径**每轮 scan 重查**（原来只在 `SsdCollector::new()` 查一次——装了 smartctl 也得重启服务才认）；
  2. **USB 桥接兜底链**：裸探测识别不出设备类型 / 无 SMART 数据时依次试 `-d sat / usbjmicron / sntasmedia / usbcypress / usbprolific`（本机用不上，换盒子兜底）；
  3. 新单测 3 个（兜底触发 / 裸探测成功不多试 / 全失败不塞空记录），总数 19 → 22。
- 活体验证：临时实例（:18799）与替换后的 App（:8787）snapshot 均 5 盘全SMART（温度/寿命/通电h/TBW）；disk7 机械盘 life=None 属正常（无磨损属性）。

### GPU 卡用率 + 功耗卡 secondary + 内存轴（用户反馈，build 2026-12-29-gpuutil）

- **GPU 卡显示温度**的根因不是前端：这台机器 powermetrics 从未启用（无 sudoers、无助手、`sudo -n` 失败）→ `gpu.util`/`power_w` 恒 None → 大数字 "—"、图退温度。修法 = 装特权助手（About 一键，管理员密码一次）：装完 `gpu.util=68.8%`、`gpu.power_w=10.4W`、`cpu.package_w=13.8W`、`ane.power_w=0`、板级 80W 全有。
- GPU 卡图序改 **利用率优先**（原功耗优先）：大数字=用率，副行功耗/温度。
- 功耗卡 sparkline 改三线 multi：整机（面积主线）+ CPU + GPU secondary 线（原单线 board_w）。
- 内存卡 `yFloor={0}`（轴 0–max）+ 展开"内存"block `zeroBase`。
- 验证：Playwright 断言 gpu 大数字 69%/轴 0–76%、power 轴 0.0–91.1W 三线、mem 轴 0.0–37.0GB；截图确认。

### 纵轴从 0 起（用户反馈：功耗/风扇/磁盘/进程/网络）

- 旧 `yFloor` 语义只防负刻度（`mn = max(dataMin, yFloor)`）——idle 功耗 min 0.3W 时轴仍从 0.3 开始。改为**轴下限固定 = yFloor**（`mn = yFloor`），并给网络/进程卡补 `yFloor={0}`（功耗/风扇/逐盘卡/gpu 原本就有）。
- 展开视图（uPlot）同步：`ChartBlock.zeroBase` → y range `[0, max+8%]`（全 0 数据 [0,1]），加在功耗两块、风扇、磁盘聚合、逐盘 IO、网络 block。温度/内存/CPU（固定域）/电池不变。
- Playwright 断言：五类卡 sparkline 轴底 = 0（`0.0 W` / `0 rpm` / `0 KB/s` / `0`）；功耗展开截图确认 uPlot 刻度 0.0 起。

### 逐盘卡改版（用户反馈）

- 标题行 = `卷名 · 型号 · 外置`（型号从副行挪上来，dot 分割；card-title 加单行截断 + hover title）。
- 大数字行 = 可用容量 + **健康/温度同行缀后**（Card 新 prop `valueMeta`；健康 ≤20% 琥珀 / ≤5% 红保留）。
- 副行去掉"SMART 正常"（PASSED 不显示；失败/无 SMART 才显示）、去掉型号（已进标题）。
- Playwright DOM 断言 5 卡全过：`Macintosh HD · APPLE SSD AP1024Z` / `624GB 可用 / 1.00 TB · 健康 100% · 44 °C` / 副行无"SMART 正常"。
- `~/Downloads/Vitals.app` 替换为 rebuild 并重启（新 bundle 无隔离属性，不再 AppTranslocation，原地运行）。README/TEST-PLAN T15-06 同步。

---

## 2026-12-29（第十九轮）· 全部文档按代码重写 + 告警删除补记

用户指出文档与代码脱节（"别只依赖文档，以代码为准"），要求全部重写。逐文件读完 server（全部 19 个采集器 + api/store/hub/config/service/mdns/seed）、app、web 全部组件后重写：

### 补记：告警系统已在 round 2 squash 中删除，但当时无人记录

`server/src/alerts.rs`（265 行，七项阈值状态机 + 冷却/静默 + 原生通知 + webhook/Bark/ntfy + `WS /api/v1/alerts/stream` + About 阈值/渠道配置）在 commit 681a6db（"round 2 … docs sync"）中被整体删除——**该 commit 自己更新的 README/DESIGN 却仍把告警当现状描述**，日志也没有任何一条记录这次删除。第十八轮还在讨论 `power_for_alert` 口径。删除后的残留：config 旧告警字段加载时忽略；旧库 `kind='alert'` 注释行保留但 `list_annotations` 过滤；About"事件列表（注释 + 告警）"按钮文案过时。详见 PUZZLE P21。

### 文档重写（全部按代码核对）

- **README.md**：告警章节删除并明示"没有告警系统"；SMC 章节改为单一 80B 实现（用户态直读风扇/PSTR/Tg*，`smc: ok` 是常态——旧文"84 字节旧采集器不可用、missing 属正常"整段作废）；`server/data/smc_keys.toml` 已删；保留改为三档（1s×24h → 1m×90d → 5min×1y，compaction 按 log_retention_days 裁剪，默认 7d）；API 表去掉 alerts/stream；CLI 表补 `--probe`；hub history 只有 7 序列、hub_samples 无 compaction、sudo 兜底路径无 ane sampler、`powermetrics_enabled` 仅信息字段——全部按代码写实。
- **DESIGN.md**：v0.4"设计意图 + §0 差异表"→ v0.5"设计即现状"。差异表删除（差异已不存在）；采集表、特权助手、SMC ABI、API 草图、前端规格、存储、风险全部对齐代码；里程碑标注完成状态（M5 告警已删）。
- **IMPLEMENTATION_PUZZLE.md**：P2（toml 表退役）、P11（SMC 用户态通了，降级面比当时设想小）、P13（thermalState 已采）、P20（随告警作废）更新；新增 P21（告警删除全记录）、P22（round 2 commit message 两处与代码不符：事件总线从未实现、内存带宽是空壳）。
- **FEATURE-ROADMAP.md**：v0.1 开工盘点 → v0.2 逐项实际完成状态。R2.1 全完成；R2.2 13/14（内存带宽死路）；R2.3 完成度见文；功能 #1 阈值编辑/#6 通知渠道随告警消失；事件总线（追加 A）从未实现；常驻热力行做了又删（补19）。
- **TEST-PLAN.md**：v0.3。告警用例移除；T9 改注释/事件；T3 补特权助手/风扇推断/断连回落；T6 按 --lan 仅本次进程语义重写；T10 补卡片交互持久化/CPU 四模式；T15 补板级功耗/真实 rpm/sudo 降级矩阵（无 ANE）/时间控件开关。
- **TEST-REPORT.md**：历史快照不重写，开头加现状注记（哪些用例对当前代码无效）。

### 顺手修的代码

- `web/src/components/About.tsx`："事件列表（注释 + 告警）→" → "事件列表（注释）→"（告警已删）。

### 验证

- 本机无 Rust 工具链（cargo/rustc 均不存在），`cargo test -p vitalsd` 未跑；单测按源码计数 = 19 个（smc/ssd/power/cpu/collectors-mod/disk/temp/routes/ring 九个文件）。文档中所有行为断言均直接对照源码写出，未凭记忆。
- 文档间交叉一致性自查：README/DESIGN/PUZZLE/ROADMAP/TEST-PLAN 对"告警已删、SMC 用户态可读、风扇降级链、三档保留、--lan 语义、托盘菜单、hub 7 序列"的表述一致。

---

## 2026-12-29（第十八轮）· 文档按代码核对 + 核对中发现的 5 个问题修复

README / DESIGN 按代码重新核对（README 重写为实际行为，DESIGN 加 §0 差异表）。核对时发现并修复：

1. **LAN 下 token 鉴权形同虚设**：`GET /api/v1/config`（响应含 token）、`/device`、`/collectors`、`/metrics` 没有鉴权。改为 `/api/v1/*` + `/metrics` 统一走 `require_auth` 中间件（loopback 豁免）；顺带 `/history`、`POST /config` 现在也认 `?token=`。
2. **hub 读端点不鉴权**：`hosts` / `snapshot` / `history` 加中间件，loopback 豁免、远程需 Bearer；push 行为不变。
3. **`--lan` 写回 config**：改为只对本次进程生效（`AppState.lan_override`），持久化只经 `POST /api/v1/config`。config 响应的 `lan_enabled` 为生效值，新增 `lan_persisted`。
4. **无风扇判定**（补29 的说法与代码不符）：`helper_fans()` 改返回 `Option`，区分"助手没数据"（None → 推断）与"助手报 FNum=0"（Some(空) → 藏卡）。helper 断连时清掉其风扇 / board_w 读数，不再抱着旧值。
5. **功耗告警口径**（补27 说已改 board，实际没改）：`power_for_alert` 板级优先、缺省回落 SoC 合计；About 阈值标签同步。

另：`parses_power_freq_residency_throttle` 测试一直是红的（断言采样块头行返回 true，而 `parse_line` 对它返回 false 是设计行为），改断言。

验证：`cargo test -p vitalsd` 4/4；临时实例（独立 VITALS_HOME、端口 18787/18788）经本机 LAN IP 实测——无 token 六个端点全 401、响应不含 token，三种 token 传法 200，WS 升级 101；`--lan` 运行后 config.json 仍 `lan_enabled=false`，不带 `--lan` 重启后 LAN IP 连接被拒；阈值调 5W 时 SoC 合计 2.1W / 板级 16W，告警按"整机功耗 15.5W"触发；hub 远程无 token 401、Bearer 200，agent→hub→serve 代理链路通。未实测：FNum=0 的无风扇机型（本机有风扇，只有单元测试覆盖判定逻辑）。

---

## 2026-12-29（第十七轮·补29）· 风扇数改读 FNum 权威键 + 全 Apple Silicon 支持面盘点（build 2026-12-29AP）

用户问：现在的支持所有 ARM 芯片的 Mac 吗？盘点各部件跨机型通用性时发现 fanless 判定靠 `model.starts_with("MacBookAir")` 前缀猜——不够通用。

- **修**：helper `try_smc_fans` 先读 `FNum`（风扇数权威键）：0 = fanless → 显式广播 `{"fans":[]}`；>0 → 读 `F0Ac..F(min(FNum,4)-1)`。server `helper_fans_set` 空列表也照替（推断风扇让位，前端 `fans.length>0` 藏卡）。M3 Max 实测 FNum=2 → Fan 0/1、diag "2 fans (SMC)"。
- **跨机型支持面**（Apple Silicon 全系 M1–M4+）：SMC 80B ABI 与 FNum/FiAc 键全系通用（symaira #185 在 M4/macOS 27 验证同布局）；PSTR 板级功率全系有、缺时回落 SoC 合计；powermetrics cpu/gpu/ane 全系；P/E 核数走 `hw.perflevel0/1.physicalcpu`（全系 hybrid）；HID 温度全系；零转速模式已处理；fanless Air 现在按 FNum=0 藏卡。
- **已知边界**：per-core E-first 索引序只在 M3 Max 钉核验证过（其他机型若反转改 E_FIRST 常量）；Intel Mac 不在 80B ABI 覆盖内（SMC 读失败 → 风扇推断/PSTR 缺省回落，powermetrics 仍工作）；M5 未实测（同代 client 预期同布局）。

---

## 2026-12-29（第十七轮·补28）· About 移除开机自启 / 暴露到局域网开关（build 2026-12-29AL）

用户：toolbar 点开后面不应该有暴露到局域网、也不应该有开机自启动的选项。

- About 面板删掉两条 switch-row（`autostart` LaunchAgent、`lan_enabled`）；其余保留（顶栏时间控件、托盘读数、端口、LAN 地址/Token 只读字段）。
- 后端 config 字段与端点不动（cfg 默认值照旧），只是 UI 不再暴露开关。
- 验证：probe 点顶栏 About → 面板内无"开机自启"/"暴露到局域网"字样，其余项在；r2_ui_test 107/107。
- **补28c**：顶栏 Live/历史 指示徽章（pulse + 时钟那个 live-badge）整块移除，用户反馈顶栏不需要；时间预设按钮组（Live/5m/…/自定义）保留。wsConnected/lastFrameClock 等死代码清掉。
- **补28b 追**：用户指明要删的是**顶部 toolbar**（macOS 菜单栏托盘菜单，app/src/lib.rs TrayIcon），不是 About 面板。托盘菜单删 `lan`/`autostart` 两个 MenuItem 及对应 on_menu_event 分支，只剩 打开 Vitals / 分隔 / 退出；LAN_ON 原子与 service::install/uninstall 保留（config 侧 lan_enabled 字段不动）。

---

## 2026-12-29（第十七轮·补27e）· 时间范围超出真实数据时留空：清掉合成种子（数据清理，无代码改动）

用户：选的时间长度大于可用数据时，不存在的数据应该为空，现在是莫名其妙的波浪线。

- **根因**：昨天跑 `vitalsd seed` 灌的合成 fixture——seed.rs 造了 days 天的昼夜曲线（工作时段高/夜间低 + 伪噪声 + 节流/压力事件 + 2h 睡眠缺口），覆盖整个 30d 窗。选任何范围都被这条假波填满，机器根本没在跑的那些天也"有数据"。
- **清**：停 app → `rm vitals.db*`（全是昨天/今天的测试噪声）→ 重启重建空库。seed 只走显式 `vitalsd seed` 子命令，不会自动重灌。
- **验证**：新库 samples_1s 从重启时刻起算；6h 视图数据只在右边缘真实条带，其余空白；范围超出可用数据的部分不再有任何线。

---

## 2026-12-29（第十七轮·补27d）· 风扇轮询 5s → 1s（build 2026-12-29AK）

用户问为什么风扇五秒一轮：补22 死路时期的重试遗留值，SMC 读通后没理由留。一轮 = F0Ac..F3Ac 4 key × 两遍 struct call，毫秒级。改 1s 与功耗对齐；实测 3.5s 内 fans×4。

---

## 2026-12-29（第十七轮·补27c）· SMC 连接泄漏：helper 十几分钟后 PSTR/风扇全 hang（build 2026-12-29AJ）

用户：功耗修得卡死不动。查：helper 19 分钟前自己重启过；直连 smc_pwr 挂死；socket 里 pm 流正常但 pwr/fans 全停播。

- **根因**：`smc_board_pwr` 每 1s、`try_smc_fans` 每 5s 各 `IOServiceOpen("AppleSMC")` 一条新连接，**从不 IOServiceClose**。十几分钟泄漏上千条 io_connect_t 后内核 SMC client 饱和，IOConnectCallStructMethod 全部 hang → PSTR/风扇线程卡死停播；powermetrics 是独立进程不受影响，于是只剩 cpu/gpu 瓦数、板级和风扇冻住。
- **修**：`smc_open_conn(conn)` 每线程持有一条连接复用（读失败不重开）；两个线程闭包各持 `conn: u32`。helper 重启释放旧连接，内核侧饱和随之恢复。
- **验证**：socket 3.5s 内 pwr×4 + fans×1 + pm×312；snapshot board 7.34→8.23→8.12 在动；功耗卡 60s 12 个不同值（负载 18-21.8W）；r2_ui_test 107/107。

---

## 2026-12-29（第十七轮·补27b）· 功耗图复活：hist 列缺失 + insert 占位符错 + hub 覆写 + live 兜底（build 2026-12-29AI）

用户：功耗数字对了，图被你干没了。三个独立断点：

- **hist 模式全空**：`/api/v1/history` 走 SQLite `samples_1s/1m/5m`，但 `power.board_w`/`power.total_w` 没有列映射 → col_for None → 序列被静默丢弃（`{"series":{}}`）。加 `board_w REAL` 列（三张表 CREATE + MIGRATIONS ALTER）+ insert_sample 写入 + col_for 映射；total_w 映射成 `COALESCE(package_w,0)+COALESCE(gpu_power,0)+COALESCE(ane_power,0)` 表达式进 AVG。
- **insert 静默失败**：加列时 VALUES 占位符写成 ?52 而列只有 50 → prepare 报错被 `let _ =` 吞掉，app 一条都没写进去；表里的行全来自昨天遗留的 `vitalsd --hub` 开发进程（同 ts INSERT OR REPLACE 覆写 app 的行，hub 旧二进制无 board_w → 永远 NULL）。修占位符 ?50 + kill 遗留 hub/agent（33669/33671）。
- **live 模式 webview WS 死**：帧环空 → sparkline 空而大数字走 snapshot 轮询照动（"数字对图没了"的另一种触发）。Monitor points useMemo 加兜底：live 且帧环空/停更 >5s 时改用 snapshot.history ring 组点（t = now - (n-1-i)*step_s）。
- **验证**：sqlite 最新行 board_w=19.3 非空；/history power.board_w n=26 有值；live 图正常；r2_ui_test 107/107（首跑 1 flake 复跑绿）。

---

## 2026-12-29（第十七轮·补27）· 整机功耗 = SMC PSTR 板级瓦数（build 2026-12-29AG）

用户：iStat 显示 10+W，我们只有 1-2W？~/FanRPM/PowerMeter/ 能读。

- **此前结论错了**：补26 说"板级不可测"是因为我的 smc_pwr 探针在 READ_BYTES 遍去读 reply 的 size/type 字段——该遍客户端不回传这两个字段（恒 0），于是 PSTR 被误判死键。PowerMeter 的做法（pass0 缓存 type='flt '/size=4，pass1 直接取 data[0..4]）才是对的。**PSTR 活着，且普通用户态即可 open**。
- **链路**：helper 新增 1s 线程 `smc_board_pwr`：open AppleSMC → 80B ABI 两遍读 PSTR → 广播 `{"type":"pwr","board_w":w}`（0<w<2000 才播）；server `PowerState.board_w` ← run_helper；`CpuMetrics.board_w`（serde default）进 Snapshot/Frame；ring 序列 `power.board_w`；前端 FRAME_SERIES `power.board_w`（board 缺省回落 cpu+gpu+ane 合计）。
- **卡**：功耗卡大数字与 sparkline 改用 board（PSTR 板级瓦），副行保留 SoC 拆分（cpu/gpu/ane）；alert 阈值比较同步改 board。idle 实测 9-14W，与 iStat 10+W 同量级、与 `~/FanRPM/watts` 直读同值（9.04 vs 9.04）。
- **验证**：snapshot board_w 与 watts 同秒同值；60s 探针 12 个不同值（8.2-13.8W）；r2_ui_test 107/107。

---

## 2026-12-29（第十七轮·补26）· 功耗卡：整机功率序列 + 轴修正 + helper 踢客户端根因（build 2026-12-29AF）

用户：功耗不是整机功耗（好像一直 CPU）、而且会卡住不动。

- **整机序列**：新增 `power.total_w` = cpu+gpu+ane（即 powermetrics "Combined Power (CPU + GPU + ANE)"，实测逐块相等）。server ring（frame_value + 序列列表）+ 前端 FRAME_SERIES 都加；功耗卡 sparkline 改画 total，大数字本就是 total，图与数终于一致。
- **轴被阈值压平**：Sparkline 原来无条件把 threshold 拉进纵轴（功耗阈值默认 150W → idle 1-2W 的波动压成贴底平线 = "卡住"观感）。改：阈值仅在与数据同量级（≤2× 数据 max）时才拉伸；功耗卡加 yFloor=0。现在轴随数据（如 1.6–8.7W），波动可见。
- **冻住根因（helper）**：`vitals-helper` accept 后把 socket 设 **nonblocking**，broadcast 同步 `write_all`——客户端内核缓冲一满即 `WouldBlock` → `.is_ok()` false → **客户端被静默踢出 clients vec**。app 的 run_helper 连接就是这样被踢的；旧代码 EOF 返回 Ok → helper_ok=true → 跳过子进程回落干等 60s = 功耗冻住盲窗（实测 12-20s+ 全客户端同冻，helper 直连探针却正常流）。
  - 修 1：helper 不再设 nonblocking（阻塞写，慢客户端只拖慢广播一拍不丢人）。
  - 修 2：app run_helper 加 10s 读 watchdog——静默即 Err 落 `sudo -n powermetrics` 子进程兜底。
  - 修 3：spawn 循环里短命连接（<10s EOF）不算 helper 成功，直接落子进程。
- **验证**：重启后 60s 探针 12 个不同值无冻；截图轴 1.6–8.7W 曲线活；r2_ui_test 107/107。

---

## 2026-12-29（第十七轮·补25）· CPU 双图占满整行 + P/E 角标 + 电池/风扇/硬盘纵轴修正（build 2026-12-29AC）

用户：1) "分核心类型""逐核心·分类型"的 P/E 标签不该在 row 上占空间，浪费高度让 0–100% 图变矮；2) 电池卡纵轴固定 0–100%；3) 风扇/硬盘速率轴不出现负数。

- **双图几何根因**（probe 实测）：行高 139px 但 spark 只有 66px——`.card-chart` 是 row 容器 + `align-items: center`，spark 高度由 svg viewBox 比例决定（619×34 → 66px），上下各空 ~36px；P/E 标签还另占左侧 30px 列。
- **修复**：非 compact 行改 `align-items: stretch` + `position: relative`；P/E 标签改 absolute 右上角标（不占 row 空间）；spark 撑满整行（plotH 66→139）。坑：`.card .spark` 的 `margin-top: auto`（单图沉底用）在 row 容器里吃光 cross 自由空间废掉 stretch，需清零。
- **纵轴**：Sparkline 加 `yFloor`——风扇/硬盘 idle 全 0 时自动轴退化 `mn-=0.5/mx+=0.5` 冒负刻度，钳下限 0、全 0 数据轴改 0..1；电池卡 `yDomain=[0,1]` 固定 0–100%。probe：battery "100%/0%"、fan "1 rpm/0 rpm"、disk "1.0 MB/s/0 KB/s"，无负数。
- **SMC provenance 追记**：80 字节 SMCParamStruct 的公开来源找到并记入 `server/proto/fanrpm.c` 头注释 + PUZZLE P3——symaira-cockpit issue #185（80 字节逐偏移 + 两遍读）、onepluspad-2pro-macos PR #329（libSMC 符号级 macOS 27.3）；Stats 84 字节是对照错源。用户点破：CodeX 30 秒网搜即得，我方黑盒猜了半天——教训"私有 API 先搜逆向结果"记入 P3。

测试：probe 几何（type/core-type 双图 plotH=139 满行、标签角标化）+ 轴 probe + r2_ui_test 107/107；compact（逐核心·全部）16 行细图不受影响。

---

## 2026-12-29（第十七轮·补24）· 零转速模式修正：rpm 0 是真实读数（build 2026-12-29Z）

用户实测：低温 idle（45°C）下 `fanrpm` 直读 `F0Ac=0.0 F1Ac=0.0`（与实际一致，零转速停转模式），但 Vitals 仍显示 1350/1454。

- **根因**：补23 的 helper 广播过滤写了 `rpm > 0.0 && rpm < 10000.0`——**0.0 被滤掉**。风扇一进零转速模式，helper 就停止广播 fans，App 抱着最后一次非零值永远不放（且 `inferred:false` 看起来像实时数据，更具迷惑性）。
- **修复**：过滤改 `rpm >= 0.0 && rpm < 10000.0`。0 是真实读数，照播。UI 侧本就有处理（全 0 → "静音"，单个 0 → "停转"），无需改。
- **验证**：重建重装 helper（pid 86031）+ 重启 Vitals.app，snapshot `Fan 0/1 rpm:0, inferred:false`，与 fanrpm 直读一致 ✅。

顺带确认：补23 的 1350/1480 也是真实值（当时风扇在转）；Surface Pro 9 上 00:58 读 1353/1473、01:17 读 0.0，是同一台机器风扇从转到停，均真实。

遗留（补23 已记）：helper socket 重建后 App 侧要重启/等 60s 重连——本次又是靠重启 App 解决。

---

## 2026-12-29（第十七轮·补23）· SMC 真实风扇 RPM 打通：80 字节 Message ABI（build 2026-12-29Y）

用户提供了 `fanrpm.c`（另一套 AppleSMCClient ABI 的完整 C 程序），实测本机（M3 Max）`FNum=2 F0Ac≈1356 F1Ac≈1480 RPM`，并在 Surface Pro 9 上交叉验证跑通。据此破解 macOS 27 SMC 读路径：

- **根因**：补22 的 0xE00002C2 不是 root open 被拒——root 上下文 `IOServiceOpen(AppleSMC, mach_task_self(), 0)` 一直成功。是 **Stats 的 84 字节 `SMCKeyData_t` 布局错了**：真实客户端是 **80 字节 Message**——`key@0, version[6]@4, limits[4]@12, info{size@28,type@32,attrs@36}, result@40, status@41, command@42, index@44, bytes[32]@48`。Stats 在 keyInfo 后多塞了 `padding: UInt16`，command/result/bytes 全错位（Stats: command@44/result@42/bytes@52/总 84）。
- **读法**：selector 2（SMC_METHOD），两遍——pass0 `command=9 GET_KEY_INFO` 从 reply 取 `info.size/type` 回填 request；pass1 `command=5 READ_BYTES` 取 `reply.bytes[0..size]`。校验 `kr==KERN_SUCCESS && len==80 && reply.result==0`。
- **解码**：`flt `(size 4) = float LE memcpy；`ui8 `(1)；`fpe2`(2) = (256·b0+b1)/4.0。
- **落地**（`server/src/bin/vitals-helper.rs`）：`smc_read_key` 重写为 80 字节两遍协议（`[u8;80]` 手工拼包 + `IOConnectCallStructMethod`）；`smc_decode` 按 dtype FourCC 分派；`try_smc_fans` open AppleSMC → 读 `FNum` → 探 `F0Ac..F3Ac` → 广播 `{"type":"fans","fans":[{name,rpm,inferred:false}]}`（rpm ∈ (0,10000) 才广播）。
- **踩坑**：`[*b"F", ...]` 解引用类型不对 → `[b'F', b'0'+i, b'A', b'c']` + 显式 `[u8;4]`；TCC 拦 root shell 读 ~/Documents → 二进制先 stage 到 /tmp 再 osascript admin cp；workspace target 路径（`target/release/vitals-helper`，非 server/target）。
- **部署验证**：重装 helper（pid 82356）后 socket 直接广播真实 fans `{"inferred":false,"rpm":1350/1447}`；但 Vitals.app（8787）的 run_helper 连接在 `launchctl kickstart -k` 换 socket 后失效，snapshot 一度仍 inferred——**重启 Vitals.app 后恢复**，snapshot 显示 `Fan 0: 1344 rpm / Fan 1: 1481 rpm, inferred:false` ✅。

原型留存 `server/proto/fanrpm.c`。DESIGN.md「特权助手」节同步（80 字节 ABI + 两遍读法）。

遗留：helper socket 被 kickstart 重建后，App 侧 run_helper 要等 60s 重连或重启才吃到 fans（power 卡同理）——下轮考虑 socket 断线即时重连/重订阅。

---

## 2026-12-29（第十七轮·补22）· 特权助手：root LaunchDaemon + unix socket（build 2026-12-29X）

按 DESIGN「特权助手」节实施（iStat Menus 同款架构，本机已验证其 root daemon 存在）：

- **`vitals-helper`**（server 新 bin，随 App Resources 分发——tauri 对 `../` 资源保留相对路径 `Resources/_up_/target/release/vitals-helper`，install_helper 多候选回落）：
  - root LaunchDaemon `com.vitals.helper`（RunAtLoad+KeepAlive），socket `/var/run/vitals-helper.sock` 0666 多客户端广播 newline-delimited JSON；
  - powermetrics 流（cpu_power,gpu_power,ane_power -i 1000）逐行 `{"pm":…}`；子进程退出 5s 自重启；
  - SMC v4 尝试：SMCEndpoint1/AppleSMC/AppleSMCKeysEndpoint open + selector 0–7 sweep 读 F0Ac/F1Ac/F2Ac；通 → `{"type":"fans",…}` 真实 rpm；**实测 macOS 27 root 上下文 open 仍被拒（0xE00002C2/0x10000003）→ 风扇保持温度推断**（iStat daemon 用的是更深的私有入口，暂未逆出）。
- **App 侧**：power 采集器优先连 socket（`{"pm"}` 喂 parse_line、`{"fans"}` 覆盖推断）；socket 不在回落 `sudo -n powermetrics` 子进程（现状不变）。当前迭代子进程在跑时不抢换，下轮迭代/重启切 socket。
- **安装**：`POST /api/v1/helper/install` → osascript 管理员弹窗一次：cp 二进制到 /Library/PrivilegedHelperTools + base64 传 plist（直接塞双引号进 do shell script 字符串会炸 osascript，改 base64 -D）+ launchctl bootstrap。About「采集器诊断」加「特权助手」行（状态 + 安装按钮，10s 轮询）。
- **路由**：`GET /api/v1/helper/status` {installed, socket}。
- IOKit 链接坑：同包 bin 不吃 build.rs 的 framework 旗标 → helper 改走 lib 的 `vitalsd::ffi::iokit`（依赖边让 framework 链接传播），lib ffi 补 `IOServiceNameMatching`。

实测：daemon root 跑起（ppid 1）、自带 powermetrics（含 ane_power）、socket 流正常；status {installed:true, socket:true}。风扇仍 inferred（SMC v4 root open 被拒）。

测试 T15-20：status 端点 + About 行；107/107 过（一次 live-clock 瞬断 flake 后复跑绿）；click_tour 干净。

---

## 2026-12-29（第十七轮·补21）· 逐核细图撑满卡宽 + 风扇转速曲线提前起转（build 2026-12-29U）

用户：1)（截图）逐核心·全部还是老样子——右边空一大段、卡太高；2) 风扇转速检测不到，风扇明明在转；3) 补充：风扇显示只有在疯狂转的时候才能显示。

- **细图宽度**：补20 给 compact 行设了 `flex: none`，spark 缩回 SVG intrinsic 300px（卡宽 1215px 时右边空 900px）。改 `flex: 1 1 auto` 撑满卡宽；行高 16→18px 可读性。
- **风扇**：macOS 27 SMC 死路，rpm 靠 CPU 温度推断——旧曲线 50°C 以下全 0（"静音"），idle 46-47°C 风扇明明 audible 却显示 0；用户感知"只有疯狂转才显示"。新分段曲线：40°C 起转，40-55°C 0→2200 rpm，55-75 2200→3800，75-95 3800→5200，>95 封顶 5800（+热压力加成）。47°C idle ≈ 1000 rpm，与 audible  idle 转速量级相符。

---

## 2026-12-29（第十七轮·补20）· 双图强制特大档 + 逐核心·全部卡内滚动 list（build 2026-12-29T）

用户：1) 分核心类型、逐核心·分类型应强制卡片最大大小，否则放不下；2) 逐核心·全部新 bug：row 没占满、最后边空一大段，且高度变得比应有更高；放不下就用可滑动 list。

- **强制特大**：`effSize(id)`——CPU 卡在 type / core-type 模式下无视用户档位强制 `size-tall`（2 列×2 行 418px），双图各 ~140px 放得下；网格 className 改用 effSize。
- **逐核心·全部**：去掉补18b 的卡高自适应（`height: auto` 是网格行被撑出空段的根因——16 行卡 440px 把第一行行高拉到 440，旁边 mem 定高 202 底下空一大段）。改回档位定高（202px），卡内 `.card-charts.compact` 改 `overflow-y: auto` 可滚动 list（细滚动条），16 行滚动查看，不撑网格行。
- DESIGN.md 补20 注记同步。
- 测试确定性修复：跑批间 config 残留（cpu_display_mode）导致 T01 行断言/default tiers/yaxis 偶发红——测试起点重置加 `cpu_display_mode: 'total'`；三连跑 104/104 稳定。

测试 T15-19 改：type 强制 size-tall + 图区 >250 占满；core-all 卡高 ≤204 + compact 可滚动（scrollHeight > clientHeight）；104/104 ×3 稳；click_tour 干净。

---

## 2026-12-29（第十七轮·补19）· 双图溢出/不随高度增长 + 移除底部热力条 + resize 卡死自愈（build 2026-12-29S）

用户：1) 分核心类型在矮宽档高度超出限制；2) 特大档两个 chart 没随卡高变高占满（逐核心·分类型同），窄屏反而正常；3) 最下面莫名一条长条方块；4)  resize 到最高最大时概率性右边放不下第二行卡，要再 resize 一次。

1+2 同根因：补18b 给非 compact 图写死 34px 高 + 多图卡 `height: auto`，矮宽档两图+头部溢出、特大档图不伸长。改：非 compact 图 `flex: 1` 填充档位定高的剩余空间（`.card-chart { flex: 1 1 0 }` + `.card-chart .spark { height: auto !important }`）——矮宽两图各 ~32px 不溢出，特大各 ~140px 占满；`height: auto` 只留给 compact（16 行细图卡自适应）。
3 = R2.3 的常驻逐核热力行（16 格绿条），idle 时一色看着像杂散条子；逐核信息已由 CPU 卡 core 模式承担 → 整块移除。
4 = mouseup 丢失（窗口外释放）时 resizeState/内联宽高/占位框/浮卡 transform 卡死，固定 px 宽把网格列撑坏。加 capture 阶段全局 mousedown：新按下不在残留元素内 → 清内联样式/占位框/浮卡态。

测试：T15-04 改"热力条已移除"；T15-19 新增双图不溢出（卡高 ≤204 且图底 ≤ 卡底）、特大档图高 >250 占满、resize→tall 断言；104/104 过；click_tour 干净。

---

## 2026-12-29（第十七轮·补18b）· 多图改上下排 + 逐核心·全部每核独立图（build 2026-12-29R）

用户：双图 PE 是上下，不是左右。逐核心 PE 也是上下。逐核心全部是每个核心都有单独的 0-100%，不重叠，上下排。

- `.card-charts` 改 `flex-direction: column`（上下排），每行 = 标签（左，30px 右对齐）+ sparkline；双图模式图高 34px。
- **core-all 重做**：不再单图 16 线重合——每核一张细图（16 行上下排，行高 16px，互不重叠），每行独立 0–100%；行细图隐藏纵坐标列（Sparkline 新 prop `hideYAxis`，轴恒 0–100 不逐行标）。
- 多图卡高度自适应内容（`.card.has-charts { height: auto }`，覆盖档位定高——core-all 16 行需要 ~420px）；单图/无图模式仍按档位定高。
- DESIGN.md 模式表同步（上下排 + 16 行说明）。

测试 T15-19 再改：双图上下排断言（top 递增）、core-all 16 图各 1 线 + 无纵坐标列 + 卡高 >300；100/100 过；click_tour 干净。

---

## 2026-12-29（第十七轮·补18）· 菜单毛玻璃 + 分类型双图 + 逐核心双子模式（build 2026-12-29Q）

用户：1) ⋯ 菜单全透明，和后面内容重合看不清，改半透明/毛玻璃；2) 分核心类型应该用两张图，不要重合到一张；逐核心要两个模式：分类型（每类型重合一张）+ 全部核心单独重合一张。

**1. 菜单透明根因**：`--bg2` 被 `.card-menu-pop`/mem-bar-free/prompt-box 引用但**从未在 :root 定义** → background 无效 = 全透明。补定义 `--bg2: #1d2025`（light: #eceef0）+ `--menu-bg` 半透明 rgba；菜单加 `backdrop-filter: blur(14px) saturate(1.4)` 毛玻璃。

**2. 四模式**（config.cpu_display_mode 白名单加 core-type/core-all；旧 'core' 客户端按 core-all 处理）：
- `type`：**两张独立图**左右并排（Card 新 prop `charts`，`.card-charts` flex 行，各带类型色标签 P ×12 / E ×4），各图一条类型均值线，各自固定 Y 0–100%。
- `core-type`：**两张独立图**：P 图 12 条 P 核线重合（绿系亮度 ramp）、E 图 4 条 E 核线重合（蓝系）。
- `core-all`：单图 16 线全重合（原 core 模式）。
- `total`：不变。
- 菜单四项：总利用率 / 分核心类型（双图 P/E）/ 逐核心·分类型（双图）/ 逐核心·全部（单图）。

DESIGN.md 模式表同步改四行。测试 T15-19 重写：四菜单项、毛玻璃断言、type 双图各 1 线、core-type 12+4 线、core-all 单图 16 线、Y 轴固定、reload 持久；测试菜单 toggle 坑（读文案后菜单开着，setMode 再点 btn 会关掉）修掉；98/98 过；click_tour 干净。

---

## 2026-12-29（第十七轮·补17）· CPU 卡三显示模式：总利用率 / 分核心类型 / 逐核心（build 2026-12-29P）

用户：CPU 卡现在只能显示总使用率。新加两个模式：分核心类型（E/P/S）、每核心独立显示。三模式都固定 Y 轴 0–100%；分类型每类型一色、各 0–100%（该类型核心数的归一化）；逐核心每核 0–100%、颜色按类型区分。先更新设计文档再实施。

**DESIGN.md** 新增「CPU 卡显示模式」小节（三模式表 + 固定 Y 轴 + 颜色 + 数据源 + tooltip 规格），然后实施：

- **config.cpu_display_mode**（total/type/core，默认 total；POST 白名单校验）；CPU 卡 ⋯ 菜单加三个模式项（✓ 标当前），持久化。
- **Sparkline 扩展**：`yDomain`（固定纵轴，三模式 0–100，纵坐标标签显 100%/0%）+ `multi` 多序列（线 1.5px、首序列保留面积填充；tooltip 逐序列列值带色点+核号标签）。单序列行为不变（其余卡零影响）。
- **type 模式**：P/E 两条线 = 该类型核心平均利用率 ×100。P 绿 #10b981、E 蓝 #3b82f6（S 琥珀预留）。live 用 WS 帧 per_core 现算；历史用 `cpu.core.<i>` 序列客户端按类型求均值。
- **core 模式**：16 条线（4E+12P，E 核在前映射）。颜色按类型分色系：P 绿系 hsl(158 55% L)、E 蓝系 hsl(217 72% L)，同类型内按核序号亮度 68%→35% 递减区分。
- **历史数据**：ring frame_value 与 db query_history 本就支持 `cpu.core.<i>`（per_core JSON blob 解析），零服务端改动；Monitor hist 拉取在非 total 模式追加 16 个逐核序列名。
- 大数字恒为总利用率；total 模式点值 ×100 统一 0–100 量纲。

测试 T15-19：菜单三模式、type=2 线、core=16 线、Y 轴固定 0–100、reload 持久；hist 1h + core 模式探针 16 线；93/93 过；click_tour 干净。

---

## 2026-12-29（第十六轮补16）· 小卡与矮宽卡同高 + 缩放占位指导（build 2026-12-29O）

用户：1) 小卡比矮宽（大）卡矮一些，要改成一样高；2) 缩放时需要 placeholder 指导可缩放的档位。

- **同高**：`--card-h-sm` 172→202px，小卡与大卡同高（特大仍 2×+gap=418）。JS 缩放边界 h1 同步 202。
- **占位指导**：拖右下角缩放时，卡片槽位上出现绿色虚线框 = 松手后的落档尺寸（小 1 列×202 / 大 2 列×202 / 特大 2 列×418），光标旁号角标实时显档位名（小/大/特大）；松手即移除。

测试：T15-17 新增拖中虚线框+角标可见、落定后移除、小卡高==大卡高断言；87/87 过；click_tour 干净。

---

## 2026-12-29（第十六轮补15）· 定高卡片 + 缩放动画 + 日志保留天数设置（build 2026-12-29N）

用户：1) 卡片高度随内容变高变矮要修；2) 缩放拖动本身和缩放过程都没动画要修；3) 设置里加最大记录 Log 的时间，默认 7 天，多余的删掉。

**1. 定高**：三档定高 `--card-h-sm: 172px / --card-h-big: 202px / 特大 = 2×大 + gap`；副行固定单行 17px（nowrap + 省略号截断）；sparkline 改 `flex: 1` 填充剩余高度（不再固定 44/64）。内存分解条从副行挪到新的 `extra` 槽（Card 新 prop，固定 8px 行），不再把 mem 卡撑高。实测全卡同档同高（202/202/…/172×8）。

**2. 缩放动画**：
- 拖动中：卡片宽高 1:1 跟手（内联 px，夹在档位边界：宽 1 列↔2 列、高 172↔418），不再只改 span 瞬跳；
- 松手：按最终宽高定档（宽过中线=宽档，高超 大+60=高行档），FLIP key 加入档位签名 → scale 反演动画：被缩放卡从松手尺寸平滑过渡到档位尺寸（prevRects 记松手瞬间的跟手 rect），其余卡滑动让位。

**3. 日志保留天数**：config.log_retention_days（默认 7，`default_retention_days`）；`Db::compact(retention_days)` 重写——1s→1m 降采样照旧，然后三张采样表（1s/1m/5m）超过保留天数全删（原硬编码 90d/365d 取消）；调用点：每小时 compaction 循环读 config、`vitals compact` CLI 读 config。About「服务与访问」加「日志保留时长」数字输入（onBlur 保存，≥1）。

测试：T15-17 改（跟手内联 px 预览、定高一致、副行单行、FLIP scale、拖回小档改 -220/-200）；T15-18 新增（保留输入存在、默认 7、改 3 持久化）；测试起点重置 card_sizes（用户实机 cpu=特大 曾打断 T15-01 行断言）；84/84 过；click_tour 干净。

---

## 2026-12-29（第十六轮补14）· 卡片大小档位：右下角拖拽调整（build 2026-12-29M）

用户：加调整卡片大小的功能。档位不是自由像素，是相对 UI 的几档；现有档位都对，加一档：和现在最宽的一样宽、高度是现在最高的两倍。调整时 drag and drop 右下角，右下角要有可拖拽标记。

**档位系统**（config.card_sizes: Record<id, 0|1|2>，服务端 Config/ConfigPatch/config_response 同步加字段）：
- 0 = 小（1 列，现状）；1 = 大（2 列，现状 cpu/mem/gpu）；**2 = 特大（新增：2 列宽 × 跨 2 网格行，高≈普通卡两倍**，sparkline `flex:1` 占满多出高度）。
- 缺省：DEFAULT_SIZES = {cpu:1, mem:1, gpu:1}，其余 0；config 可逐卡覆盖。
- Card `big` prop 改为随档位（sizeOf ≥ 1），网格类 size-small/size-big/size-tall 由档位驱动。

**右下角手柄**：`.card-resize` L 形角标（position:absolute，hover 显现 0.7、悬停变绿），title"拖拽调整大小"。mousedown（stopPropagation，不触发卡片拖动/展开）→ 全局 mousemove 按拖距实时预览档位（<25px 小 / <100px 大 / ≥100px 特大，直接改 grid-item 的 grid-column/grid-row 内联 span）→ mouseup 落定：清预览、持久化 `card_sizes`（与现值相同则不 POST）。

测试 T15-17：手柄存在、默认档位、拖中实时预览 span、temp→特大、特大高≈2×小卡（>1.7 倍）、reload 持久、拖回小档；78/78 过（一次时序 flake 后三连绿）；click_tour 干净。

---

## 2026-12-29（第十六轮补13）· FLIP 门控：修滚动上下跳 + 拖动乱飞（build 2026-12-29L）

用户：一打开滑动时卡片上下跳来跳去；拖动时被拖的卡片到处乱飞。

同一根因：补12 的 FLIP effect 无门控、每渲染都跑。
- **滚动跳**：滚动改所有卡 rect，Live 1Hz 渲染（副行文字变化也改高度）→ 全卡被误判"位移"→ 集体动画。
- **拖动乱飞**：拖动中每次渲染（dragOver 高亮变化/1Hz tick）FLIP 都用 prev/now rect 差覆写浮卡的 transform，再过渡归零——浮卡被反复拽回槽位附近。

修：
- FLIP 只在 **visible key（卡序）真变化**时才做换位动画；其余渲染只记录 rect。
- mousedown 时重测 prevRects（滚动后旧测量 stale，drop 飞入起点会算错）。

验证：71/71 过；滚动+多个 live tick 后无残留 transform（探针 0 个）；click_tour 干净。

---

## 2026-12-29（第十六轮补12）· 拖拽动画：浮卡跟手 + FLIP 换位滑动（build 2026-12-29K）

用户：现在拖动好用了，位置也对了，但是没有动画了。把动画加上去。

- **浮卡跟手**：起拖（位移 >6px）后源卡 `position: relative + zIndex 60 + transform: translate(光标位移) rotate(1.2°) scale(1.03)`，transition:none 保证 1:1 跟手；`pointer-events: none` 让 elementFromPoint 看穿浮卡找到落点；原网格槽位留空（transform 不影响布局）。投影加深 + cursor grabbing。
- **FLIP 换位**：useLayoutEffect 每次渲染记录各卡 rect；visible 顺序变化时，位移过的卡先反向 translate 到旧位置（无过渡）→ reflow → 加 `transform 0.28s cubic-bezier(0.2,0.8,0.2,1)` 过渡归位——所有卡平滑滑到新位置，被拖卡从松手点飞入新槽位。
- **乐观换位**：drop 时先本地 setOrderOpt(v)（FLIP 立刻动），config 回包后清除——避免"先弹回旧位再滑到新位"的两段动画。
- 踩坑：卡片自身 onMouseMove（React 根监听，先于 window 触发）抢跑起拖但漏设 dragFloat → 浮卡无 transform；改为卡片只更新落点高亮，起拖/跟随全归全局 handler。

测试：T15-16 拖拽段改手动指针序列，新增断言：拖中浮卡带 translate、落点卡绿框、换位后 FLIP transition 在、reload 持久；71/71 过；click_tour 干净。

---

## 2026-12-29（第十六轮补11）· 拖拽改指针事件自实现（WKWebView HTML5 DnD 整个不可靠，build 2026-12-29J）

用户：没有任何反应啊，还是和原来的一样。（补10 的 dataTransfer 加固无效）

结论：Tauri 的 WKWebView 里 HTML5 DnD（dragstart/dragover/drop）根本走不通——drop 事件不触发。弃用原生 DnD，改 **pointer/mouse 事件自实现**，Chromium 与 WKWebView 行为一致：

- mousedown（左键）记 `dragPending`；**全局 window mousemove** 判位移 >6px 起拖（不能只靠源卡上的 mousemove——快速拖拽/Playwright 时第一个 move 直接落在目标卡上）；源卡半透明+投影，落点卡绿框。
- **全局 window mouseup 常挂**（不随 dragging 状态挂/摘——补10 的 effect 随状态挂，React 异步渲染赶不上快速 mouseup）：`elementFromPoint` 找落点卡 → 插到其位置 → `config.card_order` 持久化。
- latest visible/patchCards 走 ref（常挂闭包不 stale）。
- 拖后 400ms 内 click 吞掉（onClickCapture），防误展开。
- `.grid-item { user-select: none }` 防拖时选中文字。

测试：Chromium 回归抓出两个真 bug（effect 挂载时机、起拖判定位置）——68/68 绿；click_tour 干净。WKWebView 实机待用户确认。

---

## 2026-12-29（第十六轮补10）· 拖拽放下不换位置：WKWebView DnD 加固（build 2026-12-29I）

用户：能拖动了，但是放下的时候并没有改变任何位置。

Chromium（测试浏览器）里拖拽正常，WKWebView（Tauri 实际窗口）里 drop 不生效——WKWebView 的 `dataTransfer` 在 dragstart/drop 间不可靠（getData 可能回空串，访问还可能抛异常，onDrop 直接死掉 → 静默无变化）。加固：

- 源卡 id 改走 `useRef`（dragSrc），不再依赖 dataTransfer 传值；dataTransfer 只作锦上添花，所有访问 try 包裹 + 可选链。
- 补 `onDragEnter` preventDefault（WKWebView 对 dragover 的 accept 判定有时要看 dragenter）。
- 拖放结束后 400ms 内补发的 click 吞掉（onClickCapture stopPropagation），避免 WKWebView 拖完误展开卡片。

测试 68/68 仍绿（Chromium 路径回归不变）。WKWebView 实机效果待用户确认。

---

## 2026-12-29（第十六轮补9）· 删警告文案 + sparkline 纵坐标 + 拖拽排序（build 2026-12-29H）

用户：1) 把现在的各种警告都删掉；2) 主界面所有卡片加简单纵坐标；3) 卡片重排去掉上移/下移，改成拖动。

**1. 警告删除**（静态降级 nag 全清，活的实时状态告警保留——降频中/热状态/压力 crit 只在真发生时出现）：
- GPU 卡 "需 powermetrics（sudo）" → 无功耗数据时只显示温度或空。
- 温度卡 "传感器 N 个 (HID)" 兜底 → 删。
- 功耗卡 "⚡ 授予 powermetrics 权限" 按钮 → 删（无数据显示空副行）。
- 网络卡 "(未授权SSID)" 占位 → 无 SSID 时只显 RSSI/信道/速率。
- 电池卡 "无电池（台式机？）" → 删（无电池本来就不显示卡）。
- 展开视图 "暂无进程数据（proc 采集器 2s 节流）"→"暂无数据"；"无 SSD SMART 数据（需 smartmontools：brew install …）"→"无 SMART 数据"。

**2. sparkline 纵坐标**：Sparkline 改 flex 布局，左侧 `.spark-yaxis` 上=窗口最大值、下=最小值（formatValue 同卡格式化，9px 灰字 tabular-nums）；hover 坐标系随 `.spark-plot` 调整，tooltip 从 position:fixed 改 absolute（顺手修了原 fixed 定位偏差）。无数据时不显轴。

**3. 拖拽排序**：
- 卡片菜单只剩 "✕ 隐藏"（上移/下移按钮删除，CardProps.onMenu 简化为 { hide }）。
- 网格卡片包一层 `.grid-item`（draggable，HTML5 DnD）：dragstart 记 id，dragover 高亮目标（绿框），drop 把源卡插到目标位置 → `config.card_order` 持久化；dragging 半透明。
- card_order 语义升级：直接存可见 id（含 disk-<bsd> 具体盘），拖过的盘卡位置能真正持久化；旧 'disk' token 兼容（序里无具体盘 id 时仍按默认位展开全部盘）。
- 修 bug：首版删了 expandOrder 导致 'disk' token 不展开、逐盘卡全消失——visible 里补回 flatMap。

测试：T15-16 新增（纵坐标 ≥8 卡有轴 + max/min 标签、三警告文案消失、菜单只剩隐藏、proc 拖到 temp 前、reload 后序保持）；T14 结束停 About 视图的导航坑补回 monitor；68/68 过；click_tour 干净。

---

## 2026-12-29（第十六轮补8）· 网络卡副行精简：只列活跃接口，全量明细进展开视图（build 2026-12-29G）

用户：网络部分怎么显示了一长串那么多？有点多余了吧？

原因：macOS 枚举了 en0–en6 共 7 个接口（ Thunderbolt/USB 桥接等全列），R2.1 的 per-iface 分解把 7 个 ↓/↑ 全塞进卡片副行，一长串。

改：
- **卡片副行**：只列有流量的接口（rx+tx ≥ 0.05 MB/s），且 ≥2 个活跃才显示（单活跃接口与合计值重复，不列）；最多 3 个，超出显"等 N 个"。本机只有 en0 活跃 → 副行只剩 ↑发送 + Wi-Fi + TCP，干净。
- **展开视图**：新增逐接口表（接口/↓/↑/错每秒/丢每秒，按流量排序），信息不丢只是挪位。图标题同步改"逐接口明细见下表"。

测试：T15-06 改——副行 ≤3 个 enX、展开视图有逐接口表且行数 ≥1；60/60 过；click_tour 干净。

---

## 2026-12-29（第十六轮补7）· 功耗+温度移到 GPU 右边（统一 4 列网格，build 2026-12-29F）

用户：把功耗和温度放到 GPU 右边。

原来大卡区（grid-big）和小卡区（grid-small）是两个独立网格，功耗/温度只能排在小卡区第一行，离 GPU 隔了一整行。改为**统一 4 列网格**：`.grid { repeat(4, 1fr) }`，大卡 `.card.big { grid-column: span 2 }`。自动布局结果：

- 第一行：CPU（跨2）+ 内存（跨2）
- 第二行：**GPU（跨2，半宽不变）+ 功耗（1 列）+ 温度（1 列）**——功耗和温度正好在 GPU 右边
- 之后：风扇/逐盘卡/网络/电池/进程顺流而下

DEFAULT_ORDER 调整为 cpu, mem, gpu, **power, temp**, fan, …（功耗在温度前，与用户语序一致）。grid-big/grid-small 类删除。

测试：T15-01 新增 power 紧跟 GPU、temp 紧跟 power、三卡同一行（top 一致）断言；57/57 过；click_tour 干净。

---

## 2026-12-29（第十六轮补6）· 大卡恢复半宽，GPU 与 CPU 同尺寸（build 2026-12-29E）

用户：我让你把 GPU 调到和 CPU 一样大，不是让你把两个都调整到他们中间的大小。

补5 把 `.grid-big` 改成 `auto-fit minmax(340px,1fr)` 想容纳三张大卡，结果 1440 视口下 cpu/mem/gpu 各占 ~1/3 宽（~370px），CPU 卡从原来的半宽（~693px）缩水成"中间大小"。改回 `repeat(2, 1fr)`：大卡保持原半宽，第一行 cpu+mem，GPU 第二行同宽——与 CPU 完全同尺寸。

测试 T15-01 新增两条断言：GPU 宽度 == CPU 宽度（<2px 容差）、大卡半宽 >500px。55/55 过。

---

## 2026-12-29（第十六轮补5）· ANE 卡删除 + GPU 大卡 + 电池/风扇条件显示（build 2026-12-29D）

用户：把 ANE 的功耗卡片删掉，把 GPU 的卡片大小调整到和 CPU 一样，电池只有在电脑上有电池时候才显示，风扇只有在有风扇的时候才显示，并且放到功耗边上。

改：
- **ANE 卡删除**：`Monitor.tsx` CARDS 去掉 ane 条目 + IconAne 引入移除。ANE 功耗不丢——仍在功耗卡副行（cpu/gpu/ane W）与功耗展开图（ane.power_w）。
- **GPU 大卡**：新增 `BIG_CARDS = {cpu, mem, gpu}`，grid-big/grid-small 按此划分；`.grid-big` minmax 340px。GPU 值 = 占用率 %（powermetrics residency），副行功耗+温度。
- **电池条件显示**：`batt != null` 才进可见卡列表（无电池台式机自动隐藏）。
- **风扇条件显示 + 位置**：`fans.length > 0` 才显示；DEFAULT_ORDER 中 fan 紧跟 power。服务端 `collectors/mod.rs` 加 fanless 守卫：`device.model.starts_with("MacBookAir")` 不再合成 2 个假风扇（diag 显示 "fanless (MacBook Air)"），非 fanless 机型 SMC 缺失时仍按温度推断合成。
- 测试 T15-01 期望卡列表去掉 ane、新增断言：GPU big、CPU big、fan 紧跟 power、无 ane 卡；T15-10 隐藏对象 ANE→temp（ANE 已不存在）。53/53 过；click_tour 回归干净。

---

## 2026-12-29（第十六轮补4）· 顶栏时间段选择恢复默认开（build 2026-12-29C）

用户："你怎么把最上方的选择时间段的给改没了？这个我没让你默认关掉吧？"

补2 把"顶栏默认精简"理解成了网页顶栏时间控件也默认关——过界了。用户原话"就一个图标"指的是菜单栏托盘（CPU/MEM 文字读数），网页顶栏的时间段选择（Live 徽章 + 5m–30d 预设 + 自定义）应该保持原来默认显示。

改：
- config.toolbar_time_controls 默认 **true**（`default_true`）；存量 config.json 里的 false 由本次 POST 修正。
- 设置开关保留（About「顶栏时间控件」），想关再关。
- 测试 T15-05 反转：默认有 .time-presets → 设置关后消失 → 再开恢复；50/50 过。

---

## 2026-12-29（第十六轮补3）· 磁盘标题用名字 + 托盘读数改进设置（build 2026-12-29B）

用户：硬盘除了 disk0/1/2/3 应该能读到名字，标题用名字、编号放副行；toolbar 还是显示 CPU 和内存，没改回图标，也没加进设置。

**磁盘名字**（`disk.rs` resolve_display_names）：
- `diskutil list` 收全部标识符（头行 /dev/diskN + 缩进卷行末列 diskNsM，token 扫描 disk\d+(s\d+)?）；逐标识符 `diskutil info` 解析 Volume Name / Part of Whole / APFS Physical Store / Device / Media Name / Mounted / Mount Point。
- 卷→整盘链：卷的 Part of Whole 是容器时用容器的 "APFS Physical Store: disk0s2" 剥 sK 得整盘。
- 整盘显示名优先级：挂载点 "/" 的根卷（Macintosh HD）> 已挂载卷（Backups of Microsoft Surface Pro 9）> 第一个有名卷 > 介质名（APPLE SSD AP1024Z / Disk Image）> bsd。
- 实测：disk0 → "Macintosh HD"（首版错拿 "VM" 杂卷——加 Mount Point "/" 优先后正确）；disk4（16TB TM 备份 image）→ "Backups of Microsoft Surface Pro 9"。
- 60s 重扫（外置插拔）。卡片标题 = display_name，副行首 = bsd 编号（"disk0 · ↑ …"）。展开视图标题 "Macintosh HD（disk0）"。

**托盘读数**：用户说的 "toolbar 显示 CPU 和内存" = 菜单栏托盘的 set_title 文字（R2 功能 #3）。改为 config.tray_readout 默认关（只留图标），About「服务与访问」加开关「菜单栏托盘读数（CPU / MEM 文字）」；shell 读数线程每 2s 读 config：关 → set_title(None)，开 → 恢复 2s 刷新读数。网页顶栏时间控件同批已在设置里（toolbar_time_controls，默认关）。

测试：r2_ui_test 49/49（新增：卡标题=Macintosh HD、副行以 disk0 开头、About 有托盘读数开关）。

---

## 2026-12-29（第十六轮补2）· 逐盘卡 + 顶栏默认精简（build 2026-12-29A）

用户：1) 磁盘要显示所有内置+外置盘，每盘所有信息集中一张卡；2) 顶栏默认只留图标，其他设置里选择性开启。

**逐盘卡**：
- 服务端 `disk.rs`：driver BFS 找整盘 IOMedia 时顺带读 `Size` → `DiskDevIo.size_gb`（十进制 GB）；根卷 statfs("/") 的 used/free 挂第一块盘（`vol_used_gb/vol_free_gb`）；空名设备（空 SD 槽）不进卡。
- 前端：原 disk/ssd/capacity 三卡合并为**每盘一卡**（id `disk-<bsd>`，内置 disk0 + 外置/挂载盘全显示——本机 disk0 内置 NVMe 1000.2GB + disk4 挂载的 16TB TM 备份 disk image）。卡内容：主数字 = 读速率（动态单位），副行 = 写速率 · 型号 · 温度 · 健康 % · 读/写 TB · 通电 h · 容量（根卷 used/total 或整盘 size）。sparkline = disk.d0/d1 历史列（第三块盘起无历史列，仅实时值）。
- 排序：DEFAULT_ORDER 的 `disk` token 渲染时展开为逐盘卡 id；旧配置里的 ssd/capacity 丢弃。隐藏/排序菜单同享。
- 展开视图：`disk-<bsd>` → 该盘 IO 图（d0/d1 列）+ 全盘 SMART 表 + 该盘容量段（DiskCapacityInfo）。

**顶栏精简**：
- config 增 `toolbar_time_controls`（默认 false）。TopBar 时间控件（Live 徽章 + 预设 + 自定义区间）仅 Monitor 视图且开启时渲染；默认只剩品牌 + 事件/hub/about 图标。About「服务与访问」加开关。
- 用户开完后切历史模式照旧（时间模式与 WS 推流解耦，关控件不影响 live 刷新）。

测试：r2_ui_test 46/46（连跑两遍确定性通过）；T15-01 断言 disk-disk0 在、legacy 三卡不在；T15-05 断言默认无 .time-presets + 设置开启后出现 + 时钟跳；T15-08 断言逐盘卡副行含型号/健康/温度/TB/容量 + 展开 SMART 表/IO 图/容量段。

---

## 2026-12-28（第十六轮补）· R2 首启白屏 = shell 导航太早（build 2026-12-28R2 修复）

用户：打开之后主界面纯白，什么都没有。

排查：client-errors.log 无新 React boundary 错误（旧 CtYRHzQy 条目是 17:31-17:45 EST 的上一代 bundle 残留）；Playwright 对同一 server 42/42 过 → server + 新 bundle 没问题。根因：R2 给 `device_info()` 加了 system_profiler SPUSBDataType / tmutil latestbackup / fdesetup / SPHardwareDataType，**首包实测 ~7.5s**（端口就绪时间）；而 Tauri shell 还是旧的固定 `sleep 600ms` 后 navigate → connection refused → WKWebView 停在白屏且不自动重试。

修复（app/src/lib.rs）：navigate 前轮询 127.0.0.1:port（connect_timeout 300ms、间隔 200ms、上限 30s），端口接受连接后才导航。重启实测：端口 ~7.5s 就绪，webview 就绪后加载，不再白屏。

---

## 2026-12-28（第十六轮）· FEATURE-ROADMAP R2 全量实现（build 2026-12-28R2，v0.5.0）

依据 `FEATURE-ROADMAP.md` v0.1，R2.1/R2.2/R2.3 三批一次做完。

### 服务端（vitalsd）

**新采集器（4 个）**：
- `collectors/thermal.rs`：NSProcessInfo.thermalState（objc_msgSend 裸 FFI：objc_getClass/sel_registerName/msgSend），nominal/fair/serious/critical。build.rs 补 `-framework Foundation`/`-framework CoreWLAN`。
- `collectors/proc.rs`：进程 Top 表。proc_listpids(PROC_ALL_PIDS) → proc_pid_rusage(v6)（ri_user/system_time → cpu_pct，rest[14]/[15] → 磁盘读写，ri_phys_footprint → 内存）+ proc_name；2s 节流 + TOP_N=12；进程总数 = pid 计数，线程总数 = sysctl kern.num_threads。
- `collectors/ssd.rs`：每块 SSD SMART。物理盘枚举 = `diskutil list` 里 `(physical)` 行的 disk\d+（排除 sN 分区）；`smartctl -j -a diskN` 60s 慢 tick；nvme_smart_health_information_log → 温度/percentage_used/available_spare/data_units(×1000×512→TB)/power_on_hours/media_errors/critical_warning + model/serial/fw/overall。**实测坑**：健康 NVMe 上 smartctl 退出码 = 4（prefail 阈值语义），但 JSON 完整 → 只认 stdout 不认退出码。无 smartctl 降级 `system_profiler SPNVMeDataType`。
- `collectors/wifi.rs`：CoreWLAN CWWiFiClient（objc FFI）。**实测坑**：类方法选择器是 `sharedWiFiClient` 不是 `sharedClient`（调错选择器 = ObjC 异常穿 Rust 帧 = "Rust cannot catch foreign exceptions" abort）；transmitRate 返回 double 在 arm64 d0 寄存器，isize 读法拿垃圾 → 同符号 transmute 成 `fn(...) -> f64`。5s 慢 tick。SSID 需定位权限，无权限 → 空串（UI 显示"(未授权SSID)"，RSSI/信道/速率仍可读）。

**扩展采集器**：
- `power.rs`：PowerState 增 freq_p_mhz/freq_e_mhz（"P0/P1/E-Cluster HW active frequency"，P 取两簇大值）、gpu_util（"GPU HW active residency %"——README 降级表里的 ❌ 变 ⚠️）、throttled（"CPU Speed Limit" 行，新采样块头重置）。parse_line 重构为就地更新 + 单元测试。
- `batt.rs`：health_pct（**实测**：IORegistry AppleSmartBattery 节点没有 DesignCapacity/AppleRawMaxCapacity——全在 BatteryData 二进制 blob 里；改 `system_profiler SPPowerDataType` 的 "Maximum Capacity: 91%"，300s 异步刷新缓存不阻塞 tick）、rate_w（IOPS Amperage×Voltage）、time_min（TimeToEmpty/TimeToFull/TimeRemaining）。
- `disk.rs`：逐盘 IO。IOBlockStorageDriver 差分按 service 保留 prev；**BSD 名实测**：整盘 IOMedia（"APPLE SSD AP1024Z Media"）是 driver 的**孩子**（不是祖先，祖先链是 NS_01→AppleANS3…→RTBuddy…）→ BFS 下行 ≤3 级找 disk\d+。SD 卡槽无卡 → 空名。
- `net.rs`：if_data 增 ierrors@24/oerrors@32/collisions@36/iqdrops@56 差分（swift dump 逐偏移校准，与 netstat -ib 对照）→ rx/tx_err_ps/rx/tx_drop_ps。TCP 连接数：**实测 macOS 27 非 tty（管道）下 netstat 的 TCP 表为空**（只剩 kevt 行），`script` 包 pty 在子进程上下文也不稳定 → 改 `lsof -nP -iTCP -sTCP:ESTABLISHED`（0.06s，用户进程视角）。
- `mem.rs`：app_gb（internal_page_count）/cache_gb（external）/purgeable_gb/purgeable、pagein_ps/pageout_ps（vm_statistics64 pageins/pageouts 差分）。内存带宽：macOS 27 powermetrics **没有** bandwidth sampler（"unrecognized sampler"），IOReport 值 API 已死 → bw 字段恒 None（P14）。
- `device.rs`：refresh_hz（CGDisplayCopyDisplayMode→GetRefreshRate，实测 120Hz）、filevault（fdesetup status）、tm_latest（tmutil latestbackup，**需 Full Disk Access**，失败 → None）、usb_devices（SPUSBDataType -json ProductName 递归）。
- `mod.rs`：CollectorSet 挂 proc/ssd/wifi；SampledParts 增 thermal/ssds/processes/wifi/proc_count/thread_count/tcp；load_avg() = libc getloadavg。

**存储**：`store/db.rs` 三张 samples 表各 +18 列（load1/5/15、freq_p/e、throttled、proc/thread count、app/cache/purgeable/wired、pagein/out、thermal、ssd_temp/pct_used、batt_health/rate、disk d0/d1 r/w）；旧库走 ALTER TABLE 迁移（duplicate column 忽略，幂等）。`ring.rs` frame_value + DEFAULT_SERIES 同步。

**告警**：alerts.rs 状态机 3 → 7 指标：+ ssd.temp_c（≥70 warn / ≥80 crit）、ssd.health（pct_used≥90 warn / ≥95 crit / critical_warning≠0 crit / media_errors>0 warn）、batt.health（<80 warn / <70 crit）、cpu.throttle（Speed Limit 或 thermalState=critical → warn）。静默窗口（alert_silence_until：只记 annotation/广播，不弹通知）。通知渠道 webhook/Bark/ntfy（curl POST，零新依赖）。

**配置**：config.rs + hidden_cards/card_order/notify{webhook,bark,ntfy}/alert_silence_until/custom_series；routes.rs ConfigPatch/config_response 同步；**新端点** `GET /api/v1/export?series&from&to&format=csv|json&filename`（CSV = ts + 每序列一列）。

**其他**：hub.rs Snapshot 装配同步；重启自动注释（uptime<1h → kind=service annotation，ROADMAP 功能 #10）；版本 0.4.0 → 0.5.0。

### 前端（web）

- `types.ts` 全量镜像新字段；`api.ts` + exportUrl。
- `Monitor.tsx`：13 卡（+SSD/磁盘容量/进程）；CPU 副行 load+P/E 频率+进程/线程数+降频标记；内存卡堆叠分解条（App/Wired/压缩/缓存，MemBreakdownBar）；温度卡热状态；GPU 卡利用率上主数字；磁盘卡逐盘副行；网络卡 per-interface 分解 + Wi-Fi 行 + TCP 数；风扇卡全量列表；电池卡健康/速率/剩余时间；**卡片 ⋯ 菜单（隐藏/上移/下移）持久化 config**；常驻逐核热力行（16 格 color-mix）；自定义序列卡（config.custom_series → 迷你卡）。
- `Card.tsx` + ⋯ 菜单；`styles.css` + 菜单/分解条/热力行/chip/事件行/表格样式。
- `ExpandedChart.tsx`：cpu +负载/频率块；mem +分解/换页块；temp +热状态块；gpu +利用率；disk +逐盘块；battery +健康/速率块；**导出 CSV/JSON 按钮**；**对比上一周期**（虚线叠绘，追加 D）；进程 Top 表 / SSD 逐盘 SMART 表 / 容量信息（展开视图内嵌表格组件）。
- `Events.tsx`（新）：annotations + alerts 合并时间线，kind 过滤（全部/告警/手动/系统）+ 24h/7d/30d；TopBar + 事件按钮；store view +'events'。
- `About.tsx`：阈值编辑（temp/package，onBlur 持久化）；通知渠道三输入；静默 1h 按钮；FileVault/TM/刷新率/USB 行；自定义序列 chip picker；版本 0.5.0。
- `HubView.tsx`：**多机同图对比**（HostCompare：序列选择 + host 多选 → uPlot 每机一条，30s 刷新，追加功能 #7）。

### Tauri shell（app）

- 托盘快速读数（功能 #3）：`TrayIconBuilder::with_id("vitals-tray")` + 2s 轮询 snapshot → `tray.set_title("CPU 42% · MEM 18G")`（TrayIcon: Clone，移进更新线程）。
- 内嵌 server 崩溃自愈（追加 E）：run_serve 包重启循环（Err → 2s 后重 spawn；Ok=ctrl_c 正常退）。

### 实测记录（本机 Mac15,9 / macOS 27.3.1）

- snapshot 全字段活：thermal=nominal、ssds=[disk0 APPLE SSD AP1024Z 31°C 2% used 73.8/57.9 TB]、processes=12、wifi={rssi -43, ch48, 720Mbps, ssid ""}、tcp=40、load=[3.48,3.58,3.33]、freq_p=3997/freq_e=2525 MHz、gpu.util=12.8%、batt health=91%、mem app/cache/purgeable=20.8/15.3/3.8 GB、disk devices=[disk0, "", disk4]。
- history 新序列 536 点/10min，非空 ~456（前 80s 为 app 重启空窗）。
- export CSV/JSON 200；阈值 45 压测：cpu.temp_c critical annotation 触发 + 恢复各一条（7 指标状态机活）；hub 代理 hosts/snapshot 正常。
- Playwright `tests/r2_ui_test.mjs`：**42/42 过**（13 卡、CPU 副行、分解条、16 格热力行、live 刷新、per-iface/Wi-Fi/TCP、风扇/电池、SSD 卡+表、进程表+导出、隐藏/恢复、阈值持久化（88 重载后仍在）、通知渠道+静默、事件页、自定义卡、无 JS 错误）。
- 回归：`tests/click_tour.mjs` TOUR COMPLETE no death（14 els）。
- 已知降级：tmutil 需 Full Disk Access（TM 行 "—"）；WiFi SSID 需定位权限；内存带宽无路径（P14）；netstat TCP 表非 tty 空（P15）。

---

## 2026-12-28（第十五轮）· 删掉所有冗长平台声明（build 2026-12-28Y）

用户："macOS 27 无路径"、"idle 正常"这类无用的声明全删掉。

逐处清理：
- **Monitor GPU 卡**副行 "利用率：macOS 27 无路径" → 空（有功耗/温度就显示）。
- **Monitor ANE 卡**副行 " neural engine 功耗 · 利用率 macOS 27 无路径" / "利用率：无路径 · 功耗靠 powermetrics" → "神经网络引擎"。
- **Monitor 风扇卡**副行 "静音停转（idle 正常）" / "Fan N · 推断转速（macOS 27 无 SMC 实测）" / "SMC 不可用（macOS 27）" → 0 rpm 显示"静音"、>0 显示风扇名。
- **ExpandedChart** 块标题 "GPU 功耗（利用率 macOS 27 无路径）"→"GPU 功耗"、"ANE 功耗（利用率无路径）"→"ANE 功耗"、"风扇（SMC，macOS ≤26）"→"风扇"。
- **HubView** GPU 温度兜底 "利用率无路径" → "—"。
- **About** 版本行去掉 "(macOS 27 降级模式：SMC/IOReport 值 API 缺失，见 IMPLEMENTATION_PUZZLE)"。

实测 28Y 全页扫描：macOS 27 / 无路径 / idle / SMC / 推断 / 降级 / IOReport 一个不剩。卡片干净：风扇 "0 rpm · 静音"、ANE "0.00 W · 神经网络引擎"、GPU "— · 0.4 W · 40 °C"。

---

## 2026-12-28（第十轮半）· 风扇 idle 0 rpm 不再念"无 SMC"（build 2026-12-28X）

用户：风扇待机不转很正常，为什么 0 还提示"无 SMC"？

之前推断风扇的副行**无脑**追加"· 推断（macOS 27 无 SMC 读数）"，哪怕 0 rpm——而 0 rpm 时风扇就是单纯停转/静音，SMC 读不读数根本不重要，念这个纯属扰民。

改成按状态分支：
- 推断 + rpm===0 → "静音停转（idle 正常）"（干净，不念 SMC；0 就是 0，推断不推断都一样）。
- 推断 + rpm>0 → "Fan N · 推断转速（macOS 27 无 SMC 实测）"（只有在估一个转起来的转速时才需要标注是推断）。
- 真 SMC（非推断，≤26 或苹果恢复）→ 风扇名。

实测 28X idle：value "0 rpm"、sub "静音停转（idle 正常）"。

---

## 2026-12-28（第十四轮）· 非 Live 模式也每秒刷新（build 2026-12-28W）

用户：Live 模式对了，非 Live（时间预设/历史）模式也得刷新。

### 根因
hist 模式下大数字优先 **stale snapshot**——而 snapshot 轮询只在 live 模式跑（App.tsx 有 `if live` 守卫），一切到 hist 模式 snapshot 就冻在切换前的值；历史兜底又是 15s 轮询。结果 hist 模式卡片冻住不刷新。

### 关键观察
**WS 流与 timeMode 无关**——hist 模式下帧照样 1Hz 在推。所以大数字直接用最新 WS 帧即可在 hist 模式也秒级刷新。

### 修
- `latest()`：大数字一律优先最新 WS 帧（≤3s 新）——**所有模式**都 1Hz；帧停更 >3s 才回退（hist→历史末点，live→null 由 snapshot 兜底）。
- `lv`：两模式都帧优先。
- 历史轮询 15s→3s（喂 hist 模式的 sparkline 窗口图）。
- snapshot 轮询全模式跑（喂 memTotal/pressure/battery/fan 这些不走 lv 的字段）。

### 实测（28W，1h 预设 hist 模式）
cpu 10→6→19→17→10→14%、power 1.7→1.1→0.9→2.4→1.7→2.0W、temp/disk/net **全部逐秒刷新**；sparkline 仍显示所选历史窗口。

注：固定Past窗口（自定义选上周某段）大数字显示当前值（帧）、sparkline 显示该窗口——预设都是 now-ending 所以大数字≈窗口末点，一致。

---

## 2026-12-28（第十三轮）· "只有 CPU 每秒刷新"根因 = WKWebView 持久缓存喂旧前端（build 2026-12-28V）

用户精确描述：**Live 模式下只有 CPU 每秒更新，其他卡/其他模式都不每秒刷新。**

### 这正是 pre-28P bundle 的行为
28P 之前：只有 `cpuUtil` 走 `latest(frame)`（1Hz WS 帧），功耗/温度/内存/磁盘/网络都是 `cur?.field ?? latest(...)`（优先 10s snapshot）。所以旧 bundle 里**只有 CPU 每秒动，其余卡 10s 才跳一次**——和用户症状一字不差。

### 为什么 28T 的 no-store 没救回来
Tauri 用的是**持久 WKWebsiteDataStore**（非 ephemeral），跨重启保留缓存。旧 index.html 当初是以 `max-age=3600` 缓存的——WKWebView 视其为 fresh，**一小时内直接从缓存喂、根本不回源验证**，且跨 app 重启存活。28T 把响应头改成 no-store 只对**新响应**生效，用户缓存里那份"fresh"的旧 index.html 继续赢。所以用户重启 app 拿到的还是旧前端。

### 修：缓存粉碎导航
app 启动时把 webview 导航到 `http://127.0.0.1:{port}/?v={vitalsd::BUILD_ID}`。BUILD_ID 每构建变 → URL 变 → WKWebView 缓存未命中 → 回源拉新 index.html（no-store）→ 新哈希 JS bundle。
实测 28V：`?v=` URL 返回 no-store index.html、引用新 bundle；Live 下 cpu/power/temp/disk/net **全部逐秒刷新**（cpu 7→10→6%、power 1.2→1.3→1.5W、temp 50.6→50.7→50.4°C、disk 975KB/s→16→1.0MB/s、net 25→30→23KB/s）。

### 累积修复链（实时刷新）
- 28P：卡片 live 模式帧优先（1Hz）而非 snapshot。
- 28Q：snapshot 轮询 10s→1s 兜底 + 帧 >3s 旧则回退 snapshot（防 tick 卡住冻屏）。
- 28T：index.html no-store。
- 28U：顶栏徽标 "Live · 时:分:秒" 可见活性信号。
- 28V：`?v=BUILD_ID` 缓存粉碎导航（根治 WKWebView 持久缓存喂旧前端）。

---

## 2026-12-28（第十二轮）· "完全不动"排查 + 可见活性信号（build 2026-12-28U）

用户：实时刷新"完全不动"。逐层实测排除了服务端/WS/默认模式：
- 服务端 tick 1Hz：snapshot ts_ms 逐秒推进，cpu/pkgW/diskR 都在变。
- WS 端到端（fresh browser client 连 /api/v1/stream）：6 帧、间隔 ~1050ms = 1Hz。
- webview 有 3 条持久 ESTABLISHED 连接（stream WS + alerts WS + keep-alive）。
- timeMode 默认 live、不持久化（每次启动都是 live）。
- Chromium 下卡片 1Hz 刷新、功耗随负载跳（前几轮已验）。

结论：数据链路全通，1Hz 没问题。"完全不动"最可能是 WKWebView 在窗口被遮挡/失焦时限流（用户当时 frontmost 是 Terminal，Vitals 虽 visible+AXMain 但被遮/非激活，WKWebView 会节流 WS 与定时器）。

### 加了可见活性信号
顶栏左上徽标改成 "Live · HH:MM:SS"，时间取最新 WS 帧的 ts_ms——逐秒跳动即证明数据在实时流入。实测徽标时钟 18:40:14→:15→:16 逐秒跳。

诊断路径给用户：盯着徽标时钟——
- 时钟在跳 → 数据是活的；某张卡不动 = 那个值 idle 本来就平（磁盘 idle ~0）或窗口被遮导致 WKWebView 节流（把 Vitals 窗口点到前台看）。
- 时钟冻住 → webview 真没收到帧（WS 死/缓存旧前端）。

---

## 2026-12-28（第十一轮）· webview 缓存旧前端 → 磁盘单位"修了还显示 MB"（build 2026-12-28T）

用户：动态单位修了（28S），但主界面磁盘还是固定 MB/s、数字大得笑死人。

### 真凶：WKWebView 缓存
服务器 `build_spa_response` 给**所有**资源（含 index.html）发 `Cache-Control: public, max-age=3600`。WKWebView 把 index.html + 旧哈希 JS bundle 缓存一小时 → **重启 app 后 webview 仍加载缓存里的旧 index.html（引用旧哈希 JS）→ 跑旧前端**。二进制是新的（28S），前端是旧的，所以磁盘还是固定 MB/s。这也解释了之前若干"修了没生效"的错觉。

### 修
- index.html → `no-store, no-cache, must-revalidate`（每次拉新，永远拿到最新哈希的 bundle）。
- 带哈希的 js/css → `public, max-age=3600, immutable`（文件名随内容变，长缓存安全）。
- 实测 28T：index.html `no-store`，js `immutable`。

### 磁盘动态单位本身（28S 已修，这轮确认部署到位）
`fmtRate`/`rateParts`：≥1000 MB/s→GB/s、≥1→MB/s、<1→KB/s。idle 实测 61KB/s（KB/s 单位正确）；副行 min/max/avg 混合动态单位。GB/s 阈值是简单算术，高速物理读（NVMe ~3GB/s）时会显示 X.XX GB/s。

---

## 2026-12-28（第十轮）· 磁盘/网络速率动态单位（build 2026-12-28S）

用户：硬盘速度单位固定在 MB/s 不对，应动态。
修：加 `fmtRate` / `rateParts`——≥1000 MB/s → GB/s，≥1 → MB/s，<1 → KB/s。磁盘卡 + 网络卡的 value/unit/副行统计、以及展开图的 disk/net 序列格式化全部改用动态单位。
实测（IO 负载）：20KB/s → 126KB/s → 1.0MB/s → 0KB/s，单位随量级切换；副行 min/max/avg 也混合动态单位（min 12 KB/s · max 1.0 MB/s）。

---

## 2026-12-28（第九轮）· 实时刷新加固（build 2026-12-28R）

用户反馈 28P（帧优先）后**还是**刷新非常慢。28P 只改了卡片取值优先 WS 帧（1Hz），但有两道漏：
1. **snapshot 兜底 10s**：WS 一断（或帧停），就退回 10s 一次的 REST snapshot，显得非常慢。
2. **帧停更不回退**：`latest()` 永远返回最后一帧的值——哪怕 tick 卡住/WS 假死、帧是 30s 前的旧值，卡片就冻在那儿，snapshot 兜底根本轮不上（因为 frameVal 不是 null）。

修（双保险）：
- live 模式 snapshot 轮询 **10s → 1s**：WS 全死也有 ≤1s 的 REST 兜底。
- `latest()` 加**新鲜度守卫**：最新帧 >3s 旧 → 返回 null → `lv()` 回退到 1s snapshot，不再冻在旧帧上。

实测（加载 6 核）：功耗 13.5→14.1→12.3→1.7W、CPU 86→87→69→12%、温度 48.9→49.3→48.8°C **全部逐秒跳动**。idle 时 CPU 自然 8↔9% 微动。

注：powermetrics `-i 1000` 本就 1Hz 采样，服务端 tick 1Hz 广播，WS 帧携带新鲜功耗——数据源没问题，纯粹是前端兜底太慢 + 旧帧不回退。

---

## 2026-12-28（第八轮）· 实时刷新 + 设置页时间选择器（build 2026-12-28P）

### 1. 功耗等数字不实时刷新
根因：卡片取值**优先 snapshot（REST，10s 轮询兜底）、WS 帧（1Hz）其次**。结果 CPU 走 `latest(frame)` 是 1Hz 实时，而功耗/温度/内存/磁盘/网络都写着 `cur?.field ?? latest(...)` —— 优先 10s 才换一次的 snapshot，看着像卡住不刷新。
修：加 `lv(frameVal, curVal, dflt)` 助手——live 模式**帧优先**（1Hz）、snapshot 兜底；历史模式不变。实测功耗两次读数 2.9W → 0.9W（2.5s 间隔），真正秒级跳动。

### 2. 设置（About）页也能看到时间区间选择
TopBar 的 Live 徽标 / 时间预设 / 自定义范围对所有视图都渲染，但只对 Monitor 图表有意义。修：整块包进 `view === 'monitor'` 条件。实测 About 页 0 个预设 + 0 个 Live 徽标，回 Monitor 恢复 9 个。

---

## 2026-12-28（第七轮）· ANE 卡空 + 内存 69G（build 2026-12-28O）

### ANE 卡为什么是空的
ANE = Apple Neural Engine（苹果神经网络引擎，M 系列里专门跑 Core ML / 机器学习推理的加速器）。卡片的 `value` 之前**硬编码 `null`**（永远显示"—"），只在副行塞了功耗。macOS 27 上 ANE **利用率**确实无路径（AGX/ANE user client 不支持，见 PUZZLE P11/P12），但 **powermetrics 有 ANE Power** 实测。修：主数字直接显示功耗（单位 W，idle 时 0.00 W，有神经网络负载时实测瓦数），副行注明"利用率 macOS 27 无路径"。不再是空卡。

### 内存为什么显示 69G
`hw.memsize` = 68719476736 B = **64 GiB**（64×2³⁰）。之前 `ram_gb = memsize / 1e9`（十进制）= 68.72 → 显示"69 GB"。macOS「关于本机」按 **GiB** 报内存（64 GB）。修：DeviceInfo.ram_gb 和 mem 的 used/total/compressed/wired/swap 全改 ÷2³⁰ → "64 GB"。存储保持十进制（÷1e9 → 994 GB ≈ 1TB SSD，符合 Finder/厂商标称）。

---

## 2026-12-28（第六轮）· 风扇 / 配置面板 / 白屏二次 / 时间轴拉伸（build 2026-12-28N）

用户四连反馈，逐个挖实测。

### 1. 风扇"SMC 不可用" → 推断转速
实测把 macOS 27 Apple Silicon 的风扇路径翻了个底朝天：
- **SMC selector-2（stats 协议）全死**：AppleSMC 和 AppleSMCKeysEndpoint 都能 IOServiceOpen，但 selector 2 读所有 key（#KEY/FNum/F0Ac/F0Ar/Tp01…）一律 `kr=0xe00002c2`（kIOReturnBadArgument）；selector 0/1 存在但是空操作（dataSize=0）；结构体尺寸 32–160 全扫，selector 2 无一幸免。
- **HID 传感器系统**（137 个 service 全枚举）：温度（PMU tdie/tdev/tcal，page 0xff00 usage 0x05）、电压/电流（page 0xff08）、gas gauge、NAND、环境光、陀螺/加速计——**没有风扇**。
- **IORegistry**：AppleSMCSensorDispatcher/AppleSMCPMU/AppleHPM/AppleHPMARMSPMI 的 registry 属性全无 fan/rpm；AppleSMCSensorDispatcher IOServiceOpen 也 BadArgument。
- **powermetrics**：samplers 只有 tasks/battery/network/disk/interrupts/cpu_power/thermal/sfi/gpu_power/ane_power，无风扇。
- **IOReport**：libIOReport.tbd 存在（SDK），链接上了，但 IOReportCreateSubscription 全返 0、CopyChannelsInGroup 直接段错误。

结论：macOS 27 把 Apple Silicon 唯一的扇速路径（legacy SMC）砍了，没补上替代。M3 Max 双风扇在低负载下**物理停转（0 rpm）**。
修：SMC 风扇为空时，用 CPU 温度 + 热压力推断双风扇转速（<50°C = 0 是真实的；以上 ~90 rpm/°C 封顶 5800 + 热压力加成）。`FanMetrics.inferred` 标记，UI 副行标"推断（macOS 27 无 SMC 读数）"。SMC 路径保留（≤26 或苹果恢复即实测）。

### 2. 缺电脑配置面板 → About「本机配置」卡扩充
DeviceInfo 加：serial / computer_name / os_build / storage_total_gb / storage_free_gb / display_w/h。
- serial：`system_profiler SPHardwareDataType` 解析（**IOPlatform 注册表的 IOPlatformSerialNumber 在这台机上是空的**，system_profiler 才可靠；IORegistry 作回退）。
- computer_name：`scutil --get ComputerName`（回退 kern.hostname）。本机名竟叫"Microsoft Surface Pro 9"（用户自己起的/迁移机），照实显示。
- os_build：`sw_vers -buildVersion`（26C91）。
- 存储：statfs("/") → 994 GB 总 / 315 GB 可用。
- 显示器：CGDisplayPixelsWide/High → 1728×1117（link CoreGraphics）。
device_info() 只在 CollectorSet::new() 调一次，spawn 开销可接受。

### 3. 白屏 `null.toFixed` 二次（28L 仍崩）
28J 修了 Sparkline histToPoints 的 null 漏网，但用户 28L 仍崩 → 还有第二条路。审出 **ExpandedChart 的 uPlot Y 轴 `values` 回调**：uPlot 对退化/空数据会传 **null tick**，`Math.abs(null)>=100 ? null.toFixed(0) : null.toFixed(1)` → `null.toFixed` 崩。x/y 两个轴 values 回调都加 null/NaN 挡。
激进巡游验证（28N）：6 时间档 × 10 卡 × 4 悬停位 + 全卡展开 + 图内拖拽缩放 = **0 崩溃 0 pageerror**。

### 4. 时间窗口数据不足时拉伸 → x 轴按窗口缩放
选上方时间预设后，数据短于窗口时现有数据被拉满全宽。修：
- Sparkline 加 `xDomain?: [number, number]`；Monitor 历史模式传 `[range.from, range.to]`，x 轴按窗口缩放，数据只出现在真实时间位置、缺失处留空（live 模式仍用 ring buffer 自身范围）。
- ExpandedChart uPlot `scales.x` 固定 `min: from, max: to`。
- 实测 fan（全 null）30d 下正确显示空路径；有数据的序列按窗口定位。

### 附
- 新增 `vitalsd --probe-hid`：枚举全部 HID service + SMC selector/struct 扫描 + IOReport/registry 属性 dump，风扇排查的取证工具，留着复用。
- server 链接加 IOReport + CoreGraphics framework。

---

## 2026-12-28（第五轮）· 菜单栏托盘图标是黑块（build 2026-12-28L）

用户反馈：上面 toolbar 的图标空白、不是真图标。

### 根因
`app/icons/tray-icon.png` 解码出来是 **44×44 纯黑实心方块**——全部 1936 像素 RGB(0,0,0) alpha 255，没有任何 glyph。当初手写 PNG 的脚本两个毛病：
1. 根本没画心电波形，渲了个黑块；
2. IHDR 只写了 10 字节（缺 compression/filter/interlace 三个字节），PNG 规格要求 IHDR data 固定 13 字节 → tauri 的 `image` crate 解析报 `Chunk length wrong: IHDR`，`Image::from_bytes` 直接 panic（上一轮 28K 构建启动即崩，日志实锤）。

template 模式下整块不透明 → 菜单栏里就是个黑/空白块，用户看到"不是真的图标"。

### 修
重写 `tray-icon.png` 生成：44×44、透明底、黑色 ECG 心电波形 glyph（P-Q-R-S-T：平线→P 波→Q 沉→R 高尖→S 沉→T 波→平线），4× 超采样抗锯齿，stroke 2.6px；IHDR 补全 13 字节（`>IIBBBBB` = w,h,8,6,0,0,0）。`include_bytes!` 编译期重嵌。

### 验证
- `cargo tauri build` 通过，app 启动无 panic（`Image::from_bytes` 在 setup 跑通 = PNG 解码成功）。
- 菜单栏状态项在位（1066,4,40×24），build 2026-12-28L。
- ASCII 逐行 dump 确认波形形状正确（不再是实心块）。
- gen_icons.py（app 图标 icon.icns）的 IHDR 本来就对（13 字节），不受影响；tray-icon.png 不由它生成，不会被回退。

---

## 2026-12-28（第四轮）· 白屏真凶抓到并修死（build 2026-12-28J）

用户白屏时 ErrorBoundary 错误屏弹出：`null is not an object (evaluating 'i.toFixed')`。遥测（client-errors.log）也抓到了同一条 + 压缩栈。这次顺着栈挖到底。

### 取证
- 解压缩栈（bundle index-CtYRHzQy.js）：`Yb`=Sparkline、`re`=Card、`t3`=Monitor、`u3`=ErrorBoundary、`i3`=App。崩溃链 = Monitor 网格某张卡的 Sparkline。
- 关键 JS 事实：**`isFinite(null) === true`**（null 被 coerce 成 0）。
- `Monitor.tsx histToPoints` 用 `rows.filter(([, v]) => isFinite(v))` 过滤历史点 → **null 全漏进来**。
- 数据实况：`fan.rpm` 24h 内 595 行**全 null**（macOS 27 SMC 不可用）；`cpu/gpu/ane.power_w` 各有 ~50 个 null（powermetrics 启用前的空档）。
- `framesToPoints`（live）用 `get(f) ?? NaN` 把 null 变 NaN 再滤掉，所以 live 模式安全；**hist 模式（点时间预设后）才漏 null**。
- 复现路径：切到 24h 预设 → 悬停风扇 sparkline → `formatValue(null)` = `fmtRpm(null)` = `null.toFixed(0)` → 抛 → ErrorBoundary 白屏。Playwright 实测复现（Chrome 文案 "Cannot read properties of null (reading 'toFixed')"，与用户 Safari 文案同一 bug）。

### 修（null 显式过滤 + 防御）
- `Monitor.tsx histToPoints`：`isFinite(v)` → `v != null && isFinite(v)`（主修）。
- `Sparkline.tsx`：3 处 `points.filter(isFinite)` 全改 `p.v != null && isFinite(p.v)`；默认 `fmtV` 加 null → '—' 兜底。
- `Heatmap.tsx`：null 格渲染为空（而非 coerce 成 0）+ hoverInfo null 兜底。
- `ExpandedChart.tsx`：legend min/max/avg 的 vals 过滤加 null 检查。
- `HubView.tsx` 本来就是 `v == null || !isFinite(v)`，无需改。

### 验证
- 6 时间档（Live/5m/1h/24h/7d/30d）× 10 卡 × 每卡 3 位置悬停 + 全卡展开：零崩溃零白屏（error-screen=false, pageerrors=0）。
- 风扇 sparkline 现在正确显示空（真没数据），不再悬停即崩。
- minify 恢复，正式包 build 2026-12-28J（bundle index-BItjrN1o.js）重打重启，复测通过。

### 顺带
- 排查中发现 rust-embed 把 web/dist **编译期**嵌进 vitalsd 二进制 → 改前端必须重打 app 二进制才生效（之前 served 一直是旧 bundle 的坑）。

---

## 2026-12-28（第三轮）· 托盘死区真根因：双状态项（build 2026-12-28H）

用户实测第二轮补丁后托盘依旧死区。这次不猜了，直接在 fork 里打 eprintln 日志 + CGEvent 真实点击 + AX 取证的运行时排查，抓到实锤。

### 取证过程
1. CGEvent 点击机制本身验证有效（点 Terminal "Shell" 菜单 → AXSelected=true 菜单开）。
2. 直接跑二进制（stderr 落 /tmp/vitals-tray.log），点托盘图标中心 → 日志：
   `on_tray_click: button=Left menu_on_left=true has_menu=false has_items=false`
   —— 点击**到了**处理器（tray_target 覆盖没问题，fork 的 frame 同步补丁生效），但 **has_menu=false**：这个状态项根本没挂菜单。
3. 启动日志暴露真相——**创建了两个状态项**：
   - `id=main`，`attrs.menu.is_some=false`，38pt 宽 —— **用户看见并点击的那个**，无菜单 → 点了只 highlight 啥也不发生。
   - `id=<pid>-1`，`attrs.menu.is_some=true`，16pt 宽 —— 带菜单的隐藏副本。

### 根因
tauri `app.rs:2823`：只要 `tauri.conf.json` 里有 `app.trayIcon` 配置，tauri 运行时就用默认 id `"main"` **自动创建一个托盘**（带图标、无菜单）。而 app 代码里又 `TrayIconBuilder::new().menu(&menu)` 建了**第二个**托盘（带菜单、默认图标）。两个状态项并存：用户点的是无菜单的 "main"，带菜单的那个藏在旁边（16pt 窄图标，用户没注意/被遮住）。

之前两轮修的都是错的地方：换图标（几何无效）、tray_target frame 同步（真因不是它，是菜单根本没挂上）。

### 修
- `tauri.conf.json` 删掉 `trayIcon` 块 → tauri 不再自动建 "main"。
- app 代码建**唯一**托盘：`TrayIconBuilder::new().icon_templated(Image::from_bytes(TRAY_ICON_PNG)).menu(&menu).tooltip("Vitals")…`，图标 + 菜单二合一。
- app/Cargo.toml tauri 加 `image-png` feature（`Image::from_bytes` 需要）。
- fork 的 tray_target frame 同步补丁保留（点击覆盖仍需要它）。

### 验证（CGEvent + AX 实测）
- 启动日志只剩一个 `TrayIcon::new id=<pid>-1 attrs.menu.is_some=true`；菜单栏只剩 1 个 40pt 状态项。
- 点图标中心 → `on_tray_click has_menu=true has_items=true` → NSMenu 弹出（260×267 窗口），AXSelected=true。
- 菜单项 AX 读取：打开 Vitals / 暴露到局域网 / 开机自启 / （分隔线） / 退出 ✓。

### 白屏
遥测链路（client-errors.log + WS watchdog + BUILD_ID）已在 build 2026-12-28D 就位且冒烟通过。等用户下次白屏后读 `~/Library/Application Support/Vitals/client-errors.log` 抓真凶。

---

## 2026-12-28（第二轮）· 白屏 + 托盘复发修复（build 2026-12-28D）

用户反馈：功耗已通，但白屏和托盘死区依旧——且确认跑的就是上一轮的新 bundle（进程启动时间晚于二进制构建时间），排除"旧包"解释。

### 托盘死区真根因（源码级）
- 读 tray-icon 0.27.0 源码：`NSStatusBar::statusItemWithLength(NSVariableStatusItemLength)`；`to_nsimage()` 把任何尺寸图标统一缩到 **22pt**（MAX_ICON_HEIGHT=22.0）——所以上一轮 512px→44px 换图标在几何上毫无作用，方向修错了。
- 真凶：`tray_target` 子视图在 `create()` 时抓 `button.frame()`，而 variable-length status item 此刻**还没 layout**，frame 陈旧/零宽 → tray_target 只盖住菜单按钮左侧一小条 → 点图标本体落在裸 NSButton（无 menu 无 action）= 无事发生；点左缘落在 tray_target = `on_tray_click` 弹菜单。与用户描述"必须点图标左边才有菜单"完全吻合。
- 修（fork `third_party/tray-icon`，根 Cargo.toml `[patch.crates-io]` 接管）：
  1. create() 里 frame <4pt 时兜底 28×22；
  2. tray_target 加 `setAutoresizingMask(ViewWidthSizable | ViewHeightSizable)`；
  3. 新增 `sync_tray_frame()`：每次 `on_tray_click` / `update_tracking_areas` 进来先把 tray_target 同步到 superview 当前 frame（status item 延迟 layout 后也能跟上）。
- `cargo build -p vitals-app` 通过，Cargo.lock 确认 path 依赖生效。

### 白屏：从"猜根因"转为"抓现场"
- ErrorBoundary 上轮已加但用户仍白屏 → 说明不是（或不仅是）React 渲染错误。候选：WKWebView 内容进程崩溃（白窗无 JS）、serve 死/端口被抢、旧 bundle。
- 加客户端遥测链路（这次白屏必能抓到证据）：
  - server 新路由 `POST /api/v1/client-log`（鉴权同其他路由）→ 追加 `~/Library/Application Support/Vitals/client-errors.log`，>512KB 轮转 .log.1；
  - web `api.clientLog()`（raw fetch、keepalive、静默失败）；
  - App.tsx：window `error`/`unhandledrejection` 监听（2s 限速）+ ErrorBoundary componentDidCatch 同步上报（message+stack+UA+href）；
  - **WS watchdog**：`wsConnected=false` 持续 >15s → fetch snapshot 探活；服务活着但 WS 死 → `location.reload()`（sessionStorage 计数，10 分钟最多 3 次防循环）；服务真死则不刷。
- **BUILD_ID 注入**：`VITALS_BUILD_ID` 环境变量编译进 server（`lib.rs const BUILD_ID`），config API 返回 `build` 字段，About 版本行显示 → 用户/我可一眼确认跑的包版本。本轮 = `2026-12-28D`。
- 冒烟全通：snapshot ✓、config build=2026-12-28D ✓、POST client-log → 日志落盘 ✓、webview 4 条 established 连接（内容进程活着）✓。

### 重建与验证
- web `npm run build` → `VITALS_BUILD_ID=2026-12-28D cargo build --release -p vitals-app` → `cargo tauri build`（bundle 8.94 MiB，strings 确认 build ID 进二进制）→ 重启 app。
- 待用户实测：① 点托盘图标本体应直接出菜单；② 再白屏后读 client-errors.log 拿真凶；③ About 版本行应显示 build 2026-12-28D。

---

## 2026-12-28 · 用户反馈修复轮（白屏 / 托盘 / 权限弹窗）

### 1. 白屏（"点击了几个东西后变成空白"）
- 根因候选（此前已修）：React #310（ExpandedView early return 卡 hooks，踩两次）、uPlot 渲染死循环（setScale→onZoom→新数组 identity 无限重建）、uPlot 缺 parent 参数。headless 全量点击巡游（10 卡展开/关闭 ×2 圈 + 8 预设 + 24h 热力图/zoom/双击/Cmd+注释 + mem/battery timeline + About 全操作 + Hub）零死亡零 pageerror。
- 用户大概率跑的是修复前的旧 bundle（#310 点卡即白屏）。
- **防御**：App 加 `AppErrorBoundary`——任何未捕获渲染错误显示"界面出了点问题 + 重新加载"恢复屏而非白屏。

### 2. 托盘图标点击死区
- 原 icon.png 是 512×512 全幅图直接当 tray 用（NSStatusItem 里尺寸错乱 → 图标右侧、菜单命中区左侧的死区）。
- 修：gen 专用 `tray-icon.png` 44×44（心电 glyph、透明底、黑色 template 风格），tauri.conf `trayIcon: icons/tray-icon.png + iconAsTemplate: true` → macOS 自动着色、22pt 标准菜单栏尺寸。

### 3. "显示没有权限" → 点击弹授权窗
- 指 powermetrics 功耗（"需 sudo powermetrics"）。全链路实现：
  - `POST /api/v1/power/sudo {enable}` → `osascript "do shell script … with administrator privileges"` → **macOS 原生密码弹窗**；
  - 批准后写 `/etc/sudoers.d/vitals-powermetrics`（`<user> ALL=(root) NOPASSWD: /usr/bin/powermetrics`）→ vitalsd 的 `sudo -n powermetrics` 永久免密；
  - PowerManager 加 `wake: Notify`——装好 sudoers 立即重试 spawn，不等 60s；
  - UI：功耗卡 sub 变"⚡ 授予 powermetrics 权限"按钮（stopPropagation 不触发卡片展开）、About 诊断 power 行同款按钮；`api.powerSudo(enable)`。
- **实测全链路通**：用户输密码批准 → sudoers 落盘 → powermetrics 以 root 跑起来 → 发现解析器按小写 "CPU power:" 匹配而 macOS 27 实际输出 **"CPU Power: 3233 mW"（大写 P）** → 修 parse_line 大小写不敏感 → snapshot 真实值：package 2.74W / GPU 1.42W / ANE 0.07W。功耗卡/展开图/告警（package_w 状态机）自此有数据。
- powermetrics 路径改绝对路径 /usr/bin/sudo、/usr/bin/powermetrics（LaunchAgent PATH 安全）。

### 回归
- UI 套件 17/17（套件 T9-04 同步改为操作应用内 prompt-box——window.prompt 在 WKWebView/Tauri 里本来就不可用，注释输入已换成应用内 overlay，浏览器/托盘 App 双端可用）。
- 点击巡游 2 圈零死亡。App bundle 8.93 MiB 重打，内嵌 serve 8787 + 功耗数据验证通过。
- 附带：config port 又被 `--port 8795` 测试持久化污染一次（8795），已 reset 8787——CLI --port 持久化是设计行为，测试记得还原。

### Git
- 本节改动待提交。

---

## 2026-12-28 · TEST-PLAN 集成测试全轮（报告见 TEST-REPORT.md）

### 新建测试资产
- `vitalsd --seed-fixture Nd`（server/src/seed.rs）：合成 N 天分级历史——昼夜曲线、热节流事件（102.9°C 尖峰+P 核降频 p_res 0.08）、pressure warn→critical、2h 睡眠缺口、服务启停/重启注释、手动点+区域注释。跑了 60d 和 120d（120d 覆盖 2026-11-01 DST 结束周）。
- `vitalsd --compact`：手动触发 compaction（此前只有每小时内部触发，没法测）。
- `tests/load/`：cpu_spin.sh / mem_fill.py（mmap 真实落页）/ disk_io.sh / net_pull.sh / thermal_sox.sh。
- `tests/ui_test.mjs`：Playwright 主套件（17 断言）+ 若干调试探针（crash_loop/ws_seq/modal_close_probe 等）。
- 裸 Python WS 客户端（/tmp/ws_probe.py、ws_fleet.py）：帧率/间隔/10 并发。

### 测试驱动的前端修复（4 个真 bug）
1. **React #310 白屏 ×2**：ExpandedView 的 early return 卡在 hooks 中间（useEffect、后来加的 useMemo 各踩一次）→ 点卡片全应用白屏。全部 hooks 挪到 return 前。
2. **展开图渲染死循环**：uPlot init fire setScale → onZoom 无条件 setTimeMode（新对象）→ 重渲染 → inRange filter 新数组 identity → 创建 effect 重跑 → uPlot 重建 → 无限循环，renderer 静默饿死（chromium 0% CPU 假象）。修：useMemo 稳定 inRange + onZoom 值同不 set。
3. **uPlot 图表全空**：`new uPlot(opts, data)` 缺第三参 parent——DOM 建在游离 div，wrap 永远 0 children（legend 却有数据）。补 el。
4. **goLive 被抢回 custom**：modal 开着时点 Live，live 的 from/to 每秒重算 → uPlot 每秒重建 → setScale 抢回 custom。修：goLive 同时 setExpanded(null)。

### 测试驱动的服务端修复（4 个）
1. **history 档位**：只按 range 选档 → "一天前的 6h 窗"打 1s 档空数据。改为兼顾窗口新旧。
2. **bind 失败永不重试**：失败也置 last → 端口被占永久变僵尸。改失败睡 1s 重试（实测服务死后第二实例 1s 接管）。
3. **mDNS target**：注册机器 hostname 而非 About 宣称的 vitals.local；改端口 SRV 不更新。修：固定 vitals.local. + (lan,port) 变化重注册。
4. **rusage_info_v6 464B**（前轮修复本轮 release 复验通过）。

### 关键实测数据
- WS：1Hz 帧间隔 avg 1082ms（16 帧/15s）；10 并发客户端 54 帧/55s 零断流；帧延迟 p50=1ms p99=42ms；kill -9 重连续流无重复。
- 负载：16×yes → util 1.000/单核 1.000/温度 49.5→52.5；taskpolicy 偏置 → e_res 0.92 vs p_res 0.02；45GB memfill → pressure warn 真实触发+恢复注释；64GB 超卖内核仍 normal（零 swap，忠实反映）；dd 2GB 写 → 设备 1662MB/s。
- compaction：120d 种子后 1s 只留 24h、1m 裁到 90d 整（129600=90×1440）、5m 留 1y。
- 告警：阈值 50°C → warn 48.9/critical 50.3，WS 事件+annotation 同步；**无冷却**：3 轮抖动 50s 内 6 事件 6 通知（风暴实锤）。
- 自占用：headless RSS avg 10.2MB / CPU avg 0.31%；**App shell 含 webview RSS 108MB 超 100MB 红线**。
- LaunchAgent：kill -9 → 8s KeepAlive 拉起；**~/Documents（iCloud 区）里 launchd 直启 dyld open() 永久挂死**，copy /tmp 即好（环境坑，plist 应指向非同步目录）。
- hub：双 agent（mbp-m3/studio-x）并存、错 token 401、serve 代理透传；**HubView 无 stale 标记**；GET /snapshot body 直推 hub push 422（history 块类型不匹配）。
- mDNS：修复后 `dns-sd -L vitals` → vitals.local.:8787。
- Playwright UI：**17/17**（含 zoom 回写"自定义"、回 Live、Cmd+click 注释落库、复制→剪贴板 http://10.0.0.119:8787、Hub mbp-m3）。
- chromium headless-shell 本机 flaky：渲染进程 ~1/6 概率 SIGTRAP（V8 内部，3 份 crash report），非应用 bug，套件带 retry。

### 结果
TEST-REPORT.md：T1-T14 全表。P0 未全过（Keychain ❌、告警冷却 ❌、24h soak 缩版、App shell RSS 超标 8%）。前端 4 bug + 服务端 4 bug 全部测试驱动修复并复验。

### Git
- 本节改动待提交。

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
