#!/bin/sh
# 一条命令打出能拷到别的 Mac 上用的 Vitals.app，并压成 zip。
#
#   scripts/build-app.sh
#
# 产物：
#   target/release/bundle/macos/Vitals.app      整包签名、校验通过的 App
#   dist/Vitals-<版本>-macos-arm64.zip          发给别人的就是这个文件
#
# 为什么需要这个脚本：只跑 cargo build 得到的可执行文件带的是链接器自动加的临时签名，
# 没有把 Info.plist 和 Resources 封进去；这样的 .app 在本机能跑，拷到别的 Mac 上（带隔离
# 标记）会被 Gatekeeper 判为"已损坏，无法打开"。这里把助手和整个 bundle 都签好再打包。
#
# 环境变量（都可不设）：
#   VITALS_BUILD_ID        显示在 About 里的构建号；默认 日期-提交短哈希
#   VITALS_SIGN_IDENTITY   签名身份。默认 "-"（ad-hoc，不需要开发者账号）。
#                          有 Developer ID 证书时填证书名，例如
#                          "Developer ID Application: Your Name (TEAMID)"
#   APPLE_ID / APPLE_PASSWORD / APPLE_TEAM_ID
#                          与 Developer ID 一起设置时，tauri 会顺带做公证（notarization）
set -eu

cd "$(dirname "$0")/.."
ROOT=$(pwd)
IDENTITY=${VITALS_SIGN_IDENTITY:--}
APP="$ROOT/target/release/bundle/macos/Vitals.app"
HELPER="$ROOT/target/release/vitals-helper"

if [ "$(uname -s)" != "Darwin" ] || [ "$(uname -m)" != "arm64" ]; then
  echo "只能在 Apple Silicon Mac 上构建" >&2
  exit 1
fi
command -v cargo >/dev/null || { echo "缺少 cargo（Rust）" >&2; exit 1; }
command -v npm >/dev/null || { echo "缺少 npm（Node）" >&2; exit 1; }
cargo tauri --version >/dev/null 2>&1 || { echo "缺少 tauri-cli：cargo install tauri-cli" >&2; exit 1; }

if [ -z "${VITALS_BUILD_ID:-}" ]; then
  VITALS_BUILD_ID="$(date +%Y-%m-%d)-$(git rev-parse --short HEAD 2>/dev/null || echo local)"
fi
export VITALS_BUILD_ID

# 二进制里会嵌进依赖库源文件的绝对路径（panic 信息用），其中带着本机用户名。
# 发给别人的包里不留这个。
export RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=$HOME=~"

echo "==> 前端"
[ -d web/node_modules ] || npm ci --prefix web
npm run build --prefix web

echo "==> vitalsd + vitals-helper"
cargo build --locked -p vitalsd --release

# 助手是作为资源拷进 bundle 的，tauri 不会给它签名，所以在打包之前先签。
echo "==> 签名 vitals-helper，身份 ${IDENTITY}"
if [ "$IDENTITY" = "-" ]; then
  codesign --force --sign - --identifier dev.vitals.helper "$HELPER"
else
  codesign --force --sign "$IDENTITY" --identifier dev.vitals.helper --options runtime --timestamp "$HELPER"
  export APPLE_SIGNING_IDENTITY="$IDENTITY"
fi

echo "==> Vitals.app"
(cd app && cargo tauri build)

echo "==> 校验签名"
codesign --verify --deep --strict "$APP"
codesign --verify --strict "$APP/Contents/Resources/_up_/target/release/vitals-helper"
if strings -a "$APP/Contents/MacOS/Vitals" | grep -q "$HOME/"; then
  echo "警告：可执行文件里仍含本机路径 ${HOME}" >&2
fi

VERSION=$(plutil -extract CFBundleShortVersionString raw "$APP/Contents/Info.plist")
ZIP="$ROOT/dist/Vitals-$VERSION-macos-arm64.zip"
mkdir -p "$ROOT/dist"
rm -f "$ZIP"
# ditto 保留签名需要的扩展属性；用 Finder 的"压缩"也可以，不要用 zip -r。
ditto -c -k --keepParent "$APP" "$ZIP"

echo
echo "完成  build ${VITALS_BUILD_ID}"
echo "  App   $APP"
echo "  发布  $ZIP"
echo "  大小  $(du -h "$ZIP" | cut -f1)    sha256 $(shasum -a 256 "$ZIP" | cut -d' ' -f1)"
if [ "$IDENTITY" = "-" ]; then
  cat <<'EOF'

这是 ad-hoc 签名（没有 Apple 开发者证书）。对方解压后第一次打开会被系统拦一次：
  macOS 15 及以上：双击 → 提示无法验证 → 系统设置 › 隐私与安全性 › 最下方"仍要打开"
  macOS 14：       在 App 上点右键 › 打开 › 打开
  或者在终端执行： xattr -dr com.apple.quarantine /Applications/Vitals.app
之后就能正常双击。想让对方直接双击打开，需要 Developer ID 证书 + 公证（见脚本开头）。
EOF
fi
