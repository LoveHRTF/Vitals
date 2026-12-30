# Vitals

Mac 硬件监控 Dashboard（Strata 风格）：单个 Rust 二进制 `vitalsd`（axum 服务 + Apple Silicon 采集器）+ root 特权助手 `vitals-helper`（功耗 / 真实风扇转速 / 板级功率）+ Tauri 2 App shell（窗口 / 托盘）+ React 19 前端（单 bundle 内嵌进二进制）。

本文件描述**当前代码的实际行为**（2026-12-29 按代码核对重写）。其余文档都在 [`docs/`](docs/)：设计文稿 [DESIGN.md](docs/DESIGN.md)，实现疑问与决策记录 [IMPLEMENTATION_PUZZLE.md](docs/IMPLEMENTATION_PUZZLE.md)，开发日志 [IMPLEMENTATION_LOG.md](docs/IMPLEMENTATION_LOG.md)。[FEATURE-ROADMAP.md](docs/FEATURE-ROADMAP.md)（R2 实际完成状态）、[TEST-PLAN.md](docs/TEST-PLAN.md)、[TEST-REPORT.md](docs/TEST-REPORT.md) 是历史快照，与代码的差异在其各自开头注明。

**没有告警系统。** 阈值状态机、macOS 原生通知、webhook / Bark / ntfy 推送、告警 WS 流、About 页阈值编辑、静默窗口——全部已在 round 2（commit 681a6db）中删除（原 `server/src/alerts.rs`，265 行）。现在与"事件"沾边的只有注释（annotations）：手动注释（图上 Cmd+click / Cmd+drag）+ 系统注释（启动时 uptime < 1h 写一条重启记录）。旧库里遗留的 `kind='alert'` 注释行不再返回（数据不删）。

## 功能

- **Monitor 页**：统一 4 列卡片网格。默认卡序：CPU / 统一内存 / GPU（三张大卡）+ 功耗 / 温度 / 风扇 / 逐盘卡 / 网络 / 电池 / 进程。
  - 逐盘卡：每块盘（内置 + 外置）一张。标题行 = 卷名 · 型号 · diskX（· 外置）；大数字 = 可用空间 / 总容量，**健康度与温度同行缀在其后**（健康 ≤20% 琥珀、≤5% 红）；副行 = 读写速率 / 已写 TB / 通电 h。"SMART 正常"不显示——只在自检失败（红）或完全没有 SMART 数据时出现。
  - CPU 总利用率与各类集群利用率同行，集群使用较小的灰字。CPU 和 GPU 的功耗、温度以 12px 灰字跟在各自利用率之后。功耗卡突出整机瓦数，旁边用次要文字显示 CPU、GPU、ANE 各自的功耗，没有板级读数时用 SoC 标识分项合计。
  - 温度卡主行与风扇读数均用中点分隔。前、后风道均温与 CPU 和 GPU 温度同行，悬停可看各风道探头。副行显示可用的电池温度及异常热状态。各风扇单独绘制实时、历史曲线，停转显示 0 rpm。
  - 无电池 / 无风扇的机型不显示对应卡，自定义序列卡和 About 的可选序列里也不出现风扇 / 电池项（风扇以 SMC 没有 `FNum` 键或 `FNum=0` 为准，见下文）。
  - 适配 M1 到 M6：核心种类、数量和排列都读系统报告的，不按机型写死（见"机型适配"）。
  - 显示哪些卡片在设置页的“卡片”里选（主界面卡片和附加指标卡是同一排可点选的标签；卡片上没有“隐藏”）。CPU 卡的 ⋯ 菜单只有显示模式切换；整卡拖拽排序（指针事件自实现，WKWebView 兼容）；右下角手柄拖拽切换三档大小（小 / 大 / 特大，FLIP 动画 + 落档占位指导）。全部持久化到 config。
  - About 页可勾选"自定义序列卡"，在网格末尾追加迷你卡（实时值 + sparkline）。
- **CPU 卡四种显示模式**（⋯ 菜单切换，`config.cpu_display_mode` 持久化；旧值 `core` 按 `core-all` 处理）：
  - `total` 总利用率单图（默认）；
  - `type` 每种核心类型一张均值图（P/E/S 按机器实际报告，不写死）；
  - `core-type` 每种类型一张逐核重合图；
  - `core-all` 每核一张细图（卡内可滚动）。
  - 分类型双图模式强制 CPU 卡特大档。纵轴一律固定 0–100%。大数字恒为总利用率。
- **卡片展开视图**：uPlot 范围图，拖拽 zoom（回写顶栏时间范围）、双击重置、shift+拖拽平移、共享 crosshair、min/max/mean legend、Cmd/Ctrl+click 加点注释、Cmd+drag 加区域注释、"对比上一周期"虚线叠绘、导出 CSV/JSON。CPU 展开含逐核热力图；进程 / 网络 / SSD 展开为表格。
- **时间范围**默认使用滚动的 5m 窗口。可选 15m、1h、6h、24h、7d、30d 或自定义区间。预设下主界面图表每 3 秒刷新，当前读数仍按秒更新。
- **缺数据不连线**：App 没在运行、电脑睡眠、某个传感器那段时间读不到——图上那一段就是空的，不会用一根直线把前后两点连起来。判定：相邻两点的间隔超过正常采样间隔的 3 倍（且至少多 2 秒）算缺口（`web/src/gaps.ts`），卡片小图和展开图都在缺口处断开。服务启动时先空采一轮再开始记，所以每次启动不再多出一个 0。
- **界面语言**默认英语。在 macOS 原生菜单栏打开 **Language**（界面是中文时叫 **语言**），选择 **English** 或 **简体中文**——语言名始终用它自己的文字。选择保存在本机配置中，即时生效。
- **界面风格**六套，按设计语言命名，在原生菜单栏的 **Appearance**（中文界面下叫 **外观**）里切换，即时生效并保存（`config.theme`）。经局域网访问的手机 / 浏览器用的是同一套风格。
  | 菜单项 | `theme` | 样子 |
  |---|---|---|
  | Default / 默认 | `classic` | 原有的深色卡片风格 |
  | Frosted Glass / 毛玻璃 | `frosted` | OS X Yosemite 之后那一代：扁平控件、磨砂工具栏和窗口、半透明卡片压在柔和的彩色底上、Helvetica Neue 细体大数字 |
  | Liquid Glass / 液态玻璃 | `glass` | 整条磨砂玻璃顶栏浮在内容上方，玻璃胶囊控件，半透明大圆角卡片，系统色，系统字体 SF Pro |
  | Classic Metal / 经典金属 | `metal` | OS X Lion 那一代：带细颗粒的金属渐变工具栏和标题栏、灰白小圆角按钮、Lucida Grande；浅灰窗口底色上一张张带标题栏的小窗口（鼠标移上去变成活跃窗口），展开视图是窗口。浅色是 Lion 本来的样子；深色是同一套造型换成石墨灰（Lion 没有深色模式，这一版是自己设计的） |
  | Skeuomorphic / 拟物 | `skeuo` | iOS 5 那一代：带光泽的蓝灰导航栏和白色浮雕字、细条纹底、白色圆角分组卡片配蓝灰小标题条、ON / OFF 滑动开关、有立体边的分段控件、Helvetica Neue 粗体数字；展开视图是从下面滑上来的一页，右上角一个蓝色“完成”。浅色是 iOS 5 本来的样子；深色是同一套造型换成黑色半透明导航栏和深色亚麻布（iOS 5 没有深色模式，这一版是自己设计的） |
  | Modern Web / 现代 Web | `web` | 现代 Web 控制台：近黑 / 纯白中性底、发丝边框、大写小标题、小号数据文字等宽、点阵网格、选中态反色 |
  | Sakura Pink / 樱花粉 | `pink` | 粉色波点底、奶粉色大圆角贴纸卡片（没有纯白）、圆头胖字 Fredoka（随包内嵌）、药丸形控件、糖果色曲线、带回弹的动画。颜色主题，只有这一种配色 |

  菜单里的顺序是：默认、经典金属、毛玻璃、液态玻璃、拟物、现代 Web、樱花粉。除了樱花粉这种颜色主题只有一种配色，其余六套都有明暗两套：默认跟随系统的浅色 / 深色外观，在设置页关掉“明暗跟随系统”后可以固定成浅色或深色（`color_scheme`：`auto` / `light` / `dark`）。字体跟各自的年代走（Lion = Lucida Grande，Yosemite = Helvetica Neue，液态玻璃 = SF Pro）；右上角的设置图标每套风格各画各的（Lion 的实心齿轮、Yosemite 的细齿齿轮、gearshape、粉色是一朵小花）。展开视图在任何风格下都只有关闭按钮，不能最小化或放大。改名前的 `aqua` / `macos27` 仍然认，会存成 `metal` / `glass`；`ios5` 存成 `skeuo`。风格只换样式（`web/src/themes/*.css` + 一组 CSS 变量），布局、卡片尺寸和功能完全相同；图表（canvas / uPlot）的颜色从当前风格的 CSS 变量读。
  网页（局域网里的手机 / 浏览器）上没有换风格的入口，但它始终和桌面一致：配置每次保存都会让版本号 `rev` +1，每秒的快照带着这个版本号（`config_rev`），页面发现不一致就重新取配置，所以桌面菜单一换，开着的网页约 1 秒内跟着换，不用刷新。
- **动效**：展开卡片时窗口从被点的卡片位置放大出来，关闭时缩回；页面切换、菜单、开关、按钮、时间输入框都有过渡，每套风格的节奏不同（现代 Web 最快，粉色带回弹）。系统开了"减少动态效果"时全部关闭。
- **拖拽排序**：按住卡片拖动，卡片浮起来跟着光标，原位留下虚线落点；光标移到哪张卡片上，其他卡片立刻滑开让位；松手后卡片飞进落点。拖到窗口上下边缘自动滚动，Esc 取消。
- **硬盘详情**点击硬盘卡片查看该盘的 SMART 状态、型号、序列号、固件、磨损、错误与累计读写、NVMe 健康日志或 ATA 属性表。底部可展开完整 JSON 报告。实际字段由设备、驱动和转接盒决定。
- **历史保留**（`store/db.rs`）：三档 SQLite 宽表——raw 1s×24h → 降采样 1min×90d → 5min×1y。compaction 每小时跑一次：>24h 的 1s 折进 1m，再按 `log_retention_days`（About 页可改，**默认 7 天**）把三张表的过期数据全删。因此默认配置下 30d 预设只有最近 7 天有数据；保留时长调到 90 天以上才会用到 5min 档。`step=auto` 查询目标 ~600 点/序列，档位选择同时看范围长度与窗口新旧。
- **注释**：手动注释（展开视图 Cmd+click 加点 / Cmd+drag 加区域）与系统注释（启动时 uptime < 1h 写一条重启记录）以图上垂直线 / 区域阴影呈现。**事件页已删**（用户反馈没用：顶栏按钮、Events 视图、About 入口全部移除）；旧库 `kind='alert'` 行保留但不返回。
- **纵轴约定**：功耗 / 风扇 / 磁盘 / 网络 / 进程从 0 起；内存 0–总内存；CPU / GPU 利用率固定 0–100%；电池 0–100%。有固定上限的图（CPU / GPU 利用率 / 内存 / 电池）画上下限实线 + 每 20% 虚线网格（secondary 色）。温度卡 CPU + GPU 双线重叠；功耗卡整机面积主线 + CPU / GPU secondary 线；GPU 卡大数字 = 利用率。
- **设置页**（五卡）：本机配置（名称/芯片/机型/核心/内存/存储/显示器/系统/序列号/运行时间/刷新率/FileVault）；外观与菜单栏（明暗跟随系统、Dock 图标、菜单栏读数、菜单栏面板；只在这台 Mac 上打开时显示，从别的设备访问时没有这一卡）；服务与访问（日志保留时长、**局域网访问开关**、端口、可复制的 LAN 地址与 token、mDNS 名）；卡片（主界面卡片 + 附加指标卡，点一下显示 / 不显示）；采集器诊断（每个 collector 状态、vitalsd 自身 CPU/RSS、特权助手状态与安装按钮、powermetrics 授权按钮）。开关的名字都是名词（“局域网访问”“菜单栏面板”），macOS 顶上那一条统一叫“菜单栏 / Menu bar”。**没有阈值编辑、没有通知渠道配置**——告警已删。
- **菜单栏图标**：右键菜单是 打开 Vitals / 外观 / 语言 / 退出（外观和语言在这里也有一份，因为关掉 Dock 图标后 App 没有自己的菜单栏菜单）。菜单栏文字读数 "CPU 42% · MEM 18G"（2s 刷新）**默认关闭**，在设置页打开（`tray_readout`）。
- **Dock 图标**：每套界面风格一张（明暗各一张，樱花粉一张），换风格、换明暗时 Dock 里的图标跟着换；和菜单栏图标是同一条心电线，只是材质不同。全部由 `node scripts/make-icons.mjs` 生成。设置页可以关掉 Dock 图标（`dock_icon`，默认开）：关掉后 App 只留在菜单栏，关主窗口只是收起，从菜单栏图标重新打开。App 内嵌的 server 出错会在 2s 后自动重启。
- **菜单栏面板**（`tray_popover`，默认关，在设置页“菜单栏面板”打开）：开启后左键点菜单栏图标弹出一个小面板，用当前界面风格把所有卡片排成一列（只看，不能拖、不展开）。为了省纵向空间，一行放得下的读数都排在一行（CPU 的 S / P / W / °C 跟在大数字后面），所有硬盘合成一张“硬盘”卡、一块盘两行；底部是"打开 Vitals"和"退出"；右键仍是原来的菜单。点到面板外面就收起。
- **前端健壮性**：ErrorBoundary 兜底 + JS 错误遥测（`POST /api/v1/client-log` → `client-errors.log`，512KB 轮转）；WS 断连 watchdog（断 >15s 且 snapshot API 活着 → 自动刷新页面，10 分钟内最多 3 次）；WS 指数退避重连。

- **局域网访问**：About 页"服务与访问"卡里的"允许局域网访问"开关，即时生效并持久化。打开后同卡显示 LAN 地址、token 和 mDNS 名；关闭后已经连着的远程设备也立刻断开。托盘菜单里没有这一项。"开机自启"在界面上没有开关，只能通过命令行或 API 设置，见下文。
- **手机 / 平板访问**：打开局域网访问后，用手机浏览器打开 `http://<LAN 地址>/?token=<token>`。≤560px 单列、561–900px 两列；顶栏时间预设单行横向滑动；展开视图占满整屏、关闭按钮钉在顶部；About 页单列。触屏上卡片菜单常显，拖拽排序和大小调整只在鼠标设备上提供（布局在 Mac 上调好，手机沿用）。

## 构建

依赖：Rust、Node、Xcode Command Line Tools。打包 `.app` 另需 `cargo install tauri-cli`。可选运行时依赖：`smartctl`（`brew install smartmontools`，用于 SSD 温度与健康；vitalsd 按候选路径找它，不依赖 PATH——从 Finder/LaunchAgent 启动的进程 PATH 里没有 Homebrew）。App 最低系统版本 macOS 14；只支持 Apple Silicon。

```sh
scripts/build-app.sh
```

这一条命令依次构建前端、`vitalsd` 和 `vitals-helper`，给助手和整个 App 签名、校验，最后打包：

| 产物 | 用途 |
|---|---|
| `dist/Vitals-<版本>-macos-arm64.zip` | **发给别的电脑用的就是这个文件**。对方解压后把 `Vitals.app` 拖进"应用程序" |
| `target/release/bundle/macos/Vitals.app` | 同一个 App，未压缩，本机直接用 |

不要把 `target/release/Vitals` 或 `target/release/vitalsd` 这两个裸可执行文件发给别人：前者离开 `.app` 包就没有图标、Info.plist 和特权助手；后者只是命令行服务。也不要用 `zip -r` 压 `.app`，会丢签名用的扩展属性；用这个脚本生成的 zip 或 Finder 的"压缩"。

### 为什么不能直接拷 `cargo build` 的产物

`cargo build` 出来的可执行文件只带链接器自动加的临时签名，没有把 Info.plist 和 Resources 封进去（`codesign --verify` 报 `code has no resources but signature indicates they must be present`）。这样的 `.app` 在构建它的机器上能跑，拷到别的 Mac 上会被系统判为"已损坏，无法打开"。现在 `tauri.conf.json` 里设了 `signingIdentity: "-"`，`cargo tauri build` 会给整个包做 ad-hoc 签名；脚本另外给作为资源打进包里的 `vitals-helper` 签名（tauri 不签资源文件），并去掉二进制里嵌着的本机用户目录路径。

### 对方第一次打开

默认是 ad-hoc 签名，不需要 Apple 开发者账号，但系统不认识这个开发者，第一次打开会拦一次：

- macOS 15 及以上：双击 → 提示无法验证 → 系统设置 › 隐私与安全性 › 最下方点"仍要打开"。
- macOS 14：在 App 上点右键 › 打开 › 打开。
- 或者在终端执行 `xattr -dr com.apple.quarantine /Applications/Vitals.app`。

放行一次之后就能正常双击。对方需要 Apple Silicon Mac、macOS 14 或更新。

想让对方直接双击打开、完全不提示，需要付费的 Apple Developer 账号：用 Developer ID 证书签名并公证。脚本支持（`VITALS_SIGN_IDENTITY="Developer ID Application: …"`，加上 `APPLE_ID` / `APPLE_PASSWORD` / `APPLE_TEAM_ID` 时 tauri 会顺带公证），但这条路径没有实际跑过——本机没有证书。

### 分步构建（开发时）

```sh
# 1. 前端（产物 web/dist，被 rust-embed 嵌进 vitalsd）
cd web && npm install && npm run build && cd ..

# 2. vitalsd + vitals-helper（两个 bin 同一个包）
cargo build -p vitalsd --release

# 3. 完整 .app（target/release/bundle/macos/Vitals.app）
cd app && cargo tauri build
```

顺序有要求：`tauri.conf.json` 没有配置前置构建命令，并且把 `target/release/vitals-helper` 作为资源打进 bundle，所以第 1、2 步必须先完成。分步构建出来的包里助手没有单独签名，只适合本机用；要发给别人用上面的脚本。

构建号：环境变量 `VITALS_BUILD_ID` 会显示在 About 页的版本行，并作为 App 窗口 URL 的缓存粉碎参数（`?v=`）。脚本默认用"日期-提交短哈希"，分步构建不设则为 `dev`。

## 运行

```sh
# 内嵌服务（默认 127.0.0.1:8787），浏览器打开即 dashboard；不带参数等同 --serve
./target/release/vitalsd --serve

# 暴露到局域网（绑定 0.0.0.0，并广播 mDNS）
./target/release/vitalsd --serve --lan

# 开机自启（LaunchAgent dev.vitals.server；加 --lan 则自启时也暴露）
./target/release/vitalsd --install-service
./target/release/vitalsd --uninstall-service

# 打印当前 token
./target/release/vitalsd --token
```

其他参数：

| 参数 | 作用 |
|---|---|
| `--port P` | 监听端口（默认 8787） |
| `--bind ADDR` | 未开 LAN 时的绑定地址（形如 `127.0.0.1:8787`） |
| `--token-value T` | 把 token 设为指定值并写入 config |
| `--compact` | 立即执行一次 compaction 后退出 |
| `--seed-fixture Nd` | 向 `vitals.db` 灌入 N 天合成历史数据（测试用，会污染真实数据） |
| `--probe` | 打印机型/核心拓扑/HID 温度传感器/SMC 诊断（不需要 root） |
| `--probe-hid` | 打印 HID 服务列表及 SMC / IOReport 风扇探测结果（调试用） |

`--lan` 只对本次进程生效，不写回 config.json；下次不带 `--lan` 启动（包括 Vitals.app，App 内嵌 serve 固定 `lan: false`）就只绑定 127.0.0.1。`--port` 和 `--token-value` 会写回 config.json。

想让暴露状态持久化（不依赖启动参数），在 About 页打开"允许局域网访问"，或用 API 设置 `lan_enabled`（两者是同一个字段），同样用它关闭：

```sh
curl -X POST http://127.0.0.1:8787/api/v1/config \
  -H 'Content-Type: application/json' -d '{"lan_enabled": true}'
```

`GET /api/v1/config` 返回的 `lan_enabled` 是实际生效值（持久化配置或 `--lan`），`lan_persisted` 是 config.json 里的值。本次进程带了 `--lan` 时，About 的开关显示为打开且不可操作（去掉参数重启才能关）。

关闭局域网访问后，listener 重新绑定到 127.0.0.1；此前已建立的远程 keep-alive 连接收到 403，远程 WebSocket 在下一帧被服务端关闭（`AppState::remote_allowed`）。用 `--bind` 指定了监听地址时不做这层限制。从远程设备上关闭开关会先弹确认框——关掉后只能回到 Mac 上重新打开。

LAN 与端口的变化在运行期生效（listener 每秒检查并重新绑定；bind 失败睡 1s 重试，不会变僵尸），无需重启。

**App shell**：直接打开 `target/release/bundle/macos/Vitals.app`。本地构建无签名，首次被 Gatekeeper 拦截时右键 → 打开。App 进程内嵌同一个 vitalsd serve（端口取自 config，默认 8787），打开 App 窗口马上出现（开机自启带 `--serve` 启动时不弹窗口，只留菜单栏图标）：先是包内的启动页（`web/public/splash.html`，不依赖服务），后台等服务能回答请求了再切到界面，没有时限；等得久了启动页会写明原因（服务还在启动 / 端口被别的程序占用 / 启动报错）。要起子进程才拿得到的设备信息（序列号、FileVault、时间机器、USB，`system_profiler` / `tmutil` / `fdesetup`）在后台线程取、每条命令最多等 20 秒，不再挡在服务监听端口之前。点 Dock 图标会把主窗口叫出来；菜单栏面板开着时关主窗口只是收起。

**LaunchAgent**：plist 在 `~/Library/LaunchAgents/dev.vitals.server.plist`（KeepAlive，Nice 1），日志在 `~/Library/Logs/vitalsd.out.log` 与 `vitalsd.err.log`。

## 特权助手与功耗权限

macOS 27 上功耗、频率、GPU 利用率和 ANE 功率在普通用户态拿不到（IOReport 值 API 已死、PMGR user client 需 root），有两条提权路径，都在 About 页"采集器诊断"里：

1. **特权助手（推荐）**：点"安装"，弹一次管理员密码。它把 `vitals-helper` 拷到 `/Library/PrivilegedHelperTools/`，写入 root LaunchDaemon `com.vitals.helper`（RunAtLoad + KeepAlive）。助手以 root 跑 `powermetrics --samplers cpu_power,gpu_power,ane_power -i 1000`（**这条路径有 ANE**），并每秒读 SMC 的板级功率（`PSTR`，缺省回落 `PDTR`）和风扇转速（`FNum` + `F0Ac…`），通过 unix socket `/var/run/vitals-helper.sock`（权限 0666，阻塞写广播）推送 newline-delimited JSON。
2. **免密 powermetrics**：功耗采集器不可用时点"授予权限"，弹一次管理员密码，写入 `/etc/sudoers.d/vitals-powermetrics`（当前用户 NOPASSWD `/usr/bin/powermetrics`）。vitalsd 随后以 `sudo -n powermetrics --samplers cpu_power,gpu_power`（**这条路径没有 ANE sampler**，`ane_w` 恒 None）子进程采集。也没有板级功率和真实风扇转速。

vitalsd 的功耗管理器优先连助手 socket：连接建立后**至少存活 10s 才算数**（短命连接/EOF 一律视为失败，立刻落 `sudo -n` 子进程兜底；读 watchdog 10s 静默判死）。两条路径都没有时，功耗 / 频率 / GPU 利用率显示 "—"，风扇转速按 CPU 温度推断（见下文），板级功率缺省时前端回落 cpu+gpu+ane 合计。每 60s（或收到 poke，如刚装好 sudoers/助手）重试。

注意：用户态 SMC 本身是通的（见下文指标表）——风扇和板级功率**不需要**助手也能读到；助手的价值在 powermetrics（功耗/频率/GPU 利用率/ANE）和 root 上下文的 SMC 冗余。

卸载助手需手动执行：

```sh
sudo launchctl bootout system/com.vitals.helper
sudo rm /Library/LaunchDaemons/com.vitals.helper.plist /Library/PrivilegedHelperTools/vitals-helper
```

`config.powermetrics_enabled` 只是信息字段（装 sudoers 时置 true），采集逻辑不读它。

## 配置与数据

- 目录：`~/Library/Application Support/Vitals/`（环境变量 `VITALS_HOME` 可覆盖）。
  - `config.json`（权限 0600）：`port`、`lan_enabled`、`language`、`token`、`powermetrics_enabled`、`autostart`（信息字段）、`hidden_cards`、`card_order`、`card_sizes`、`custom_series`、`tray_readout`（默认 false）、`tray_popover`（默认 false）、`color_scheme`（默认 `auto`）、`dock_icon`（默认 true）、`log_retention_days`（默认 7）、`cpu_display_mode`（默认 `total`）、`theme`（默认 `classic`；另有 `metal` / `frosted` / `glass` / `skeuo` / `web` / `pink`，其他值被忽略）。旧配置里的 `toolbar_time_controls` 不再起作用（时间预设始终显示）。旧 config 里的告警字段（thresholds/notify/silence）加载时被忽略，下次保存即消失。
  - `vitals.db`：serve 模式的采样（三档宽表 + per_core/temps/disks JSON blob）与注释。
  - `client-errors.log`：前端 JS 错误遥测（512KB 轮转为 `.log.1`）。
- token：首次启动随机生成 12 字节 hex，**明文存在 `config.json`，不进 Keychain**（代码里没有任何 Keychain 调用）。把 token 置空等于关闭鉴权。

## API

| 端点 | 说明 |
|---|---|
| `GET /api/v1/smart/{bsd}` | 单盘扩展报告缓存，如 `disk0`，无数据时返回 null |
| `GET /api/v1/snapshot` | 当前全量 + 最近 5 分钟 ring 历史（默认序列 + 逐盘序列） |
| `GET /api/v1/device` | 设备静态信息 |
| `GET /api/v1/history` | 范围查询（`series` `from` `to` `step=auto\|N`；blob 序列：`cpu.core.<i>`、`temp.<名>`、`disk.<bsd>.read_mbs/write_mbs`） |
| `GET /api/v1/export` | 导出 CSV / JSON（`format` `filename`） |
| `GET/POST /api/v1/annotations` | 注释读写（POST 的 token 可放 JSON body；写入 kind 恒为 `manual`） |
| `GET/POST /api/v1/config` | 读取 / 修改配置（响应含 token；patch 字段见上文） |
| `GET /api/v1/collectors` | 采集器诊断（snapshot 的 collectors 字段） |
| `WS /api/v1/stream` | 1Hz 帧推流（轻量 Frame，无 device/history） |
| `POST /api/v1/power/sudo` | 安装 / 撤销免密 powermetrics（`{"enable": bool}`） |
| `POST /api/v1/helper/install`、`GET /api/v1/helper/status` | 特权助手安装与状态 |
| `POST /api/v1/client-log` | 前端错误上报（text/plain JSON body） |
| `GET /metrics` | Prometheus 文本（cpu_util / cpu_temp_c / package_w / gpu_power_w / mem_used_bytes / mem_pressure / disk_r+w / net_rx+tx / battery_pct / self_cpu_pct / self_rss_mb） |
| `GET /` 及静态资源 | SPA（不鉴权，页面本身不含数据；index.html no-store，带哈希资产长缓存） |

**鉴权**：`/api/v1/*` 和 `/metrics` 全部经过同一个中间件（`require_auth`，`server/src/api/routes.rs`）。来自 loopback 的请求免鉴权；其余请求必须带 token，三种传法都可以：查询参数 `?token=`、`Authorization: Bearer <token>`、`X-Vitals-Token: <token>`。例外：`POST /api/v1/annotations` 中间件放行（读不到 body），由 handler 自查 body 里的 `token` 字段。


通信是明文 HTTP，token 在局域网内可被嗅探，LAN 暴露仍只适合可信网络。

## 指标路径与降级（macOS 27 / Apple Silicon）

| 指标 | 路径 | 状态 |
|---|---|---|
| CPU 利用率 / 逐核 | mach `host_statistics64` / `host_processor_info` 差分 | ✅ 首帧逐核为 0（差分需第二轮） |
| P/E（或 S/P）residency | 逐核利用率按 perflevel 拓扑推导（近似值） | ✅ 核心类型的名字和数量读 `hw.nperflevels`/`hw.perflevelN.name`，不写死 P/E；哪个 CPU 序号属于哪一级读设备树 `IODeviceTree:/cpus` 的 `cluster-type`，对不上 sysctl 才回落"最低性能级在前"（诊断卡 `cpu` 行会写明来源） |
| 负载平均 / 进程数 / 线程数 | `getloadavg` / `proc_listpids` | ✅ |
| 温度 | HID AppleVendor 传感器（page 0xff00 usage 0x05；tdie/pACC/eACC→CPU、名字含 GPU→GPU、tdev 仅在没有明确 GPU 传感器时归 GPU） | ✅ |
| 热状态 | `NSProcessInfo.thermalState`（objc 裸 msgSend） | ✅ |
| 内存 / 压力 / swap / 分解 | `vm_statistics64` + dispatch memory pressure source + `vm.swapusage`；pressure 无事件时启发式兜底（压缩占比 >8% 或 swap >4GB → warn） | ✅ |
| 内存带宽 | 无（macOS 27 powermetrics 无 bandwidth sampler，IOReport 值 API 已死） | ❌ 字段保留，恒 None |
| 磁盘 IO（逐盘）/ 容量 | `IOBlockStorageDriver` 差分（按 BSD 名记，5s 重新枚举）；元数据 `diskutil list/info`（60s 后台） | ✅ |
| 网络（逐接口 + errors/drops） | `getifaddrs` + if_data 差分（32 位计数器 wrapping 差分） | ✅ |
| TCP 连接数 | `lsof -nP -iTCP -sTCP:ESTABLISHED`（10s；netstat 非 tty 下 TCP 表为空，P15） | ✅ 只数当前用户进程 |
| Wi-Fi 链路 | CoreWLAN `sharedWiFiClient`（5s） | ⚠️ SSID 需定位权限（无权限 → 空串）；RSSI / 信道 / 速率不受限 |
| 电池电量 / 状态 / 速率 / 剩余时间 | `IOPSCopyPowerSourcesInfo`（Amperage×Voltage、TimeToEmpty/Full） | ✅ 循环计数键本机缺失 → null；台式机没有电源条目，诊断显示 `no battery (desktop)`，不算故障 |
| 电池健康 | `system_profiler SPPowerDataType`（300s 异步刷新；IORegistry 容量键已移位进 BatteryData blob，P16） | ✅ |
| SSD 温度 / 健康 / TBW | `smartctl -j -x`（60s；退出码 4 忽略只认 JSON，P17；裸探测识别不出设备类型时按 `-d sat / usbjmicron / sntasmedia / usbcypress / usbprolific` 桥接链兜底） | ✅ 无需 sudo，外置 USB 盘同样读取；smartctl 路径每轮重查（启动后装 smartmontools 不用重启服务）；没装时降级 `system_profiler SPNVMeDataType`（只有内置盘，外置盘整个消失） |
| 进程 Top 表 | `proc_listpids` + `proc_pid_rusage(v6)`（2s 节流，top 12） | ✅ |
| CPU / GPU / ANE 功耗、簇频率、GPU 利用率、节流标志 | powermetrics | ⚠️ 需特权助手（含 ANE）或免密 sudo（无 ANE）；都没有 → "—"。簇频率按簇头后面的 `CPU n` 行归到核心类型，不靠簇名（M5 Max 上 `P0`/`P1` 簇是 Performance 核、`S` 簇是 Super 核） |
| 整机板级功耗 | SMC `PSTR` → `PDTR` → `PD0R`，取第一个有读数（> 0.05 W）的——用户态直读，助手广播作后备 | ⚠️ 读不到时前端回落 cpu+gpu+ane 合计。`PD0R` 是为 Mac Studio (M5 Ultra) 加的：公开 dump 里它的前两个键恒为 0 |
| 风扇转速 | SMC `FNum` + `F0Ac…`——**用户态直读即可**（80 字节 Message ABI），助手每秒广播作后备 | ✅ 见下文风扇降级链 |
| ANE 利用率 | 无 | ❌ 恒 None |
| vitalsd 自身 CPU/RSS | `proc_pid_rusage`（About 诊断卡） | ✅ |

### SMC 与风扇降级链

`server/src/collectors/smc.rs` 是**单一共享实现**：macOS 27 真实客户端 ABI 是 80 字节 Message（不是 exelban/stats 的 84 字节 `SMCKeyData_t`——那个布局返回 0xE00002C2）。读法：selector 2，两遍 struct call（`GET_KEY_INFO` 取 size/type → `READ_BYTES`）；连接长期持有复用（每 tick 重开会泄漏内核 SMC client 导致全 hang，补27c 教训）。主进程用户态直接读，`vitals-helper` 复用同一份代码以 root 再读一遍。诊断里 `smc: ok` 是常态，`smc: missing` 才是要查的。

风扇数据来源按优先级：

1. 用户态 SMC `FNum` + `F{i}Ac`（真实转速，`inferred: false`）；
2. 助手广播的 fans（同上，root 冗余）；
3. SMC 明确回答没有 `FNum` 这个键（MacBook Air / Neo 实际是这种情况），或 `FNum=0` → 无风扇机型，**任何机型**都藏风扇卡；
4. 都没有 → 按 CPU 温度推断两条风扇（`inferred: true`）：40°C 起转 0→2200rpm，55–75°C →3800，75–95°C →5200，>95°C 封顶 5800，内存压力 fair/serious/critical 各 +700/+2000/+3500，上限 6000；
5. SMC 整个读不到时，按设备树产品名（含 `MacBook Air` / `MacBook Neo`）和已知无风扇机型标识名单（`MacBookAir10,1`、`Mac14,2`、`Mac14,15`、`Mac15,12`、`Mac15,13`、`Mac16,12`、`Mac16,13`、`Mac17,3`、`Mac17,4`、`Mac17,5`）当 fanless 藏卡；SMC 读得到时一律以第 3 条为准。

助手连接断开时，它给的风扇与板级功率读数会被清掉，回落到用户态 SMC / 推断 / SoC 合计。

GPU 温度优先级：HID 里名字明确带 GPU 的传感器（只有基础款 M1 有）> SMC `Tg*` 键（按前缀枚举，各代键名都不同，不维护键表）> HID tdev。诊断卡 `gpu` 行写明实际用的是哪一个。

任一采集器失败只影响对应卡片（显示 "—"），不影响其他指标。Intel Mac 不支持。

## 机型适配（M1 – M6）

原则：不按机型查表，读系统自己报告的。核心的名字和数量来自 sysctl，哪个 CPU 序号是哪种核心来自设备树，簇频率按 powermetrics 里簇头后面的 `CPU n` 行归属，风扇数来自 SMC，温度键按前缀枚举。机型名单只在 SMC 读不到时给无风扇判断兜底。

| 芯片 | 核心（sysctl 名） | CPU 序号排列 | 依据 | 状态 |
|---|---|---|---|---|
| M1 / M2 / M3 / M4（基础款、Pro、Max） | Performance + Efficiency | E 在前、P 在后 | iSMC 实机数据、公开 powermetrics 原文 | 按公开资料适配，未实机验证 |
| M1 Ultra / M2 Ultra | Performance + Efficiency | 每个 die 各一段 E：M1 Ultra 是 CPU 0–1、10–11 为 E | iSMC 实机数据（M1 Ultra）；M2 / M3 Ultra 的具体序号没找到公开资料 | 同上；设备树读得到就按设备树 |
| M5（基础款） | Super + Efficiency（macOS 26.3.1 之前叫 Performance） | E 在前 | 公开 sysctl / powermetrics 原文 | 按公开资料适配，未实机验证 |
| M5 Pro / M5 Max | Super + Performance，**没有 E 核** | Performance 在前、Super 在后 | **本机实测（Mac17,14，M5 Max，macOS 27.2）**；M5 Pro 有公开 powermetrics 原文 | ✅ M5 Max 已验证 |
| M5 Ultra | Super ×12 + Performance ×24 | 未知 | 只有 Apple 新闻稿；SMC `PSTR`/`PDTR` 恒 0 有公开 dump | 未验证；板级功率走 `PD0R` |
| M6 | **三级**：Super ×2 + Performance ×4 + Efficiency ×6 | E 0–5、S 6–7、P 8–11（不按性能排） | Stats issue 里贴的 ioreg、iSMC 实机数据；powermetrics 文本没有公开样本 | 按公开资料适配，未实机验证 |

**只有 M5 Max 这一台是实机验证过的**，其余各行是照公开的实机数据写的测试用例（`cargo test` 里的 `device_tree_topology_*`、`line_shapes_across_chips_and_macos_versions`，以及 `tests/topology_ui_test.mjs`）。几个容易想当然的地方：

- 设备树的 `cluster-type` 字母不能直接当标签：M1–M4 上 `P` = Performance，M5 / M6 上 `P` = Super、`M` = Performance。
- powermetrics 的簇名也不能直接当标签：M5 Max 上 `P0`/`P1` 簇是 Performance 核、`S` 簇是 Super 核；基础款 M5 在 macOS 26.0 报 `P-Cluster`、26.4 报 `S-Cluster`，是同一批核。
- 无风扇机型不是 `FNum=0`，而是没有 `FNum` 这个键。
- 历史序列名是历史遗留：`cpu.p_residency` / `cpu.freq_p_mhz` = 性能最高的一级，`cpu.e_residency` / `cpu.freq_e_mhz` = 第二级，`cpu.l2_residency` / `cpu.freq_l2_mhz` = 第三级（只有 M6 有值）。

没处理的：设备树读不到时回落的"最低一级在前"顺序在 M6 和 Ultra 上是错的（诊断卡 `cpu` 行会显示 `index order from assumed order`）；SMC 读不到时推断风扇固定画两条，单风扇机型（Mac mini、14 英寸 MacBook Pro 基础款）会多一条；CPU 温度只走 HID `tdie` 传感器，没有 SMC `Tp*`/`Te*` 兜底。

**在别的机型上核对**：跑 `vitalsd --probe`，它会打印机型、产品名、sysctl 核心级别、设备树逐核簇类型、最终采用的拓扑及来源、电池、HID 传感器分组、SMC 风扇与功率键。出问题时把整段输出贴回来。

## 目录

```
server/            vitalsd：ffi（mach / IOKit / CF / dispatch，全手写无 bindgen）
                   + collectors（cpu/mem/disk/net/temp/batt/smc/ssd/proc/wifi/power/thermal/selfmon/device）
                   + store（ring 300 帧 / SQLite 三档）+ api + mdns + service + seed
server/src/bin/    vitals-helper（root 特权助手）
server/proto/      私有 API 的 C 原型（SMC / 风扇转速 fanrpm.c；`build.sh` 编译，产物不入库）
app/               Tauri 2 shell（窗口、托盘、内嵌 serve、崩溃自愈）；图标由 `scripts/make-icons.mjs` 生成
web/               React 19 + Vite + TS + zustand + uPlot 前端
scripts/           build-app.sh：一条命令构建、签名并打包可分发的 App
tests/             Playwright UI 脚本（r2_ui_test.mjs、click_tour.mjs、mobile_lan_test.mjs、topology_ui_test.mjs、theme_test.mjs、panel_test.mjs）与负载脚本（load/）
third_party/       打过补丁的 tray-icon crate（经 [patch.crates-io] 引用）
docs/              设计文稿、实施日志、疑问记录、路线图、测试计划与报告
```

## 测试

从仓库根目录运行 `npm --prefix web test`。首次运行前用 `npm ci --prefix web` 安装依赖，并在 `web/` 下执行 `npx playwright install chromium`。测试命令构建前端和调试版服务，运行 Rust 单测与两套 Playwright 脚本。每套脚本使用临时 `VITALS_HOME` 和随机回环端口，自动生成一天历史数据，结束后清理。负载脚本需单独运行。

- Rust 单元测试（`cargo test -p vitalsd`）：后台扫描、命令超时、历史降采样、SMC 解码、SSD JSON 解析、powermetrics 行解析（含簇名/单位变体）、核心拓扑构建、无风扇判定、磁盘名、HID 传感器分类、query_param、ring 序列提取。
- Playwright：`tests/r2_ui_test.mjs`（卡片渲染/交互/持久化断言）、`tests/click_tour.mjs`（两轮点击巡游，验证卡片、缩放、注释与页面切换）、`tests/mobile_lan_test.mjs`（About 局域网开关的三种状态；390 / 320 竖屏、844 横屏、768 平板下的列数、无横向溢出、全屏展开视图、触屏入口）。`tests/topology_ui_test.mjs`（把快照里的核心拓扑换成 M1、M1 Ultra、M5、M5 Max、M6 的排列，核对 CPU 卡的类型汇总、分类型图、逐核标签和 About 的核心数）。`tests/theme_test.mjs`（六套界面风格逐个切换：样式和字体确实变了、深浅色、1180 / 905 / 700 / 390 四种宽度下卡片不溢出、展开图换色、每套风格自己的设置图标、展开视图只有关闭按钮、粉色里没有纯白、不刷新不发事件也能跟上桌面换的风格、晚到的旧配置不会把界面带回去、记住上次的风格、拒绝不认识的风格名）。`tests/panel_test.mjs`（菜单栏面板：设置开关、六套风格下单列不溢出、只看不动、打开 / 退出两个动作）。测试实例只绑回环地址，局域网开关的请求在浏览器侧拦截；真实的开 / 关链路需按 TEST-PLAN 手动跑。
- `tests/load/`：cpu_spin / mem_fill / disk_io / net_pull / thermal_sox 负载脚本。
- 合成历史（仅在独立测试目录中运行）：`VITALS_HOME="$(mktemp -d)" vitalsd --seed-fixture 30d`（昼夜曲线 + 节流/压力事件 + 2h 睡眠缺口 + 注释）。