#!/bin/sh
# Builds a Vitals.app that runs on other Macs, and zips it.
#
#   scripts/build-app.sh             a local build: signed, not notarized
#   scripts/build-app.sh --release   a release: signed and notarized by Apple, so the package
#                                    opens on another Mac with a double-click
#
# Output:
#   target/<profile>/bundle/macos/Vitals.app    the signed and verified app
#   dist/Vitals-<version>-macos-arm64.zip       the file to distribute
# The profile is `release` for --release and `local` otherwise: an optimized build that keeps the
# debug assertions and is never notarized.
#
# One-time setup on the build Mac for releases:
#   1. Install a "Developer ID Application" certificate in the keychain.
#   2. xcrun notarytool store-credentials vitals-notary --apple-id <Apple ID> --team-id <Team ID>
# The script finds the certificate by itself. Without one it falls back to an ad-hoc signature:
# a plain cargo build does not seal Info.plist and Resources, and Gatekeeper on another Mac reports
# such an app as "damaged", so the bundle is always signed before it is packed.
#
# Environment variables (all optional):
#   VITALS_BUILD_ID        build id shown in About; the default is <date>-<short commit hash>
#   VITALS_SIGN_IDENTITY   signing identity; the default is the first Developer ID Application
#                          certificate in the keychain. "-" forces an ad-hoc signature.
#   VITALS_NOTARY_PROFILE  notarytool keychain profile for --release; the default is vitals-notary
set -eu

cd "$(dirname "$0")/.."
ROOT=$(pwd)
IDENTITY=${VITALS_SIGN_IDENTITY:-}
if [ -z "$IDENTITY" ]; then
  IDENTITY=$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(Developer ID Application: .*\)"$/\1/p' | head -1)
  [ -n "$IDENTITY" ] || IDENTITY=-
fi
NOTARY_PROFILE=${VITALS_NOTARY_PROFILE:-vitals-notary}
RELEASE=no
case "${1:-}" in
  --release) RELEASE=yes ;;
  "") ;;
  *) echo "用法: scripts/build-app.sh [--release]" >&2; exit 1 ;;
esac
if [ "$RELEASE" = "yes" ] && [ "$IDENTITY" = "-" ]; then
  echo "--release 需要钥匙串里有 Developer ID Application 证书" >&2
  exit 1
fi
PROFILE=release
[ "$RELEASE" = "yes" ] || PROFILE=local
APP="$ROOT/target/$PROFILE/bundle/macos/Vitals.app"
# tauri.conf.json lists the helper by a fixed path, so it is always built with the release profile.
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

# The binary embeds the absolute source paths of its dependencies (for panic messages), and those
# contain the local user name. Remap them so the distributed package does not carry it.
export RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=$HOME=~"

echo "==> 前端"
[ -d web/node_modules ] || npm ci --prefix web
npm run build --prefix web

echo "==> vitalsd + vitals-helper"
if [ "$PROFILE" = "release" ]; then
  cargo build --locked -p vitalsd --release
else
  cargo build --locked -p vitalsd --profile local
  cargo build --locked -p vitalsd --release --bin vitals-helper
fi

# The helper is copied into the bundle as a resource and tauri does not sign it, so sign it first.
echo "==> 签名 vitals-helper，身份 ${IDENTITY}"
if [ "$IDENTITY" = "-" ]; then
  codesign --force --sign - --identifier dev.vitals.helper "$HELPER"
else
  codesign --force --sign "$IDENTITY" --identifier dev.vitals.helper --options runtime --timestamp "$HELPER"
  export APPLE_SIGNING_IDENTITY="$IDENTITY"
fi

echo "==> Vitals.app"
if [ "$PROFILE" = "release" ]; then
  (cd app && cargo tauri build)
else
  # tauri-cli reads --profile from the arguments after `--`, and then does not add --release.
  (cd app && cargo tauri build -- --profile local)
fi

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

NOTARIZED=no
if [ "$RELEASE" = "yes" ]; then
  echo "==> 公证（等待 Apple 返回结果）"
  ditto -c -k --keepParent "$APP" "$ZIP"
  xcrun notarytool submit "$ZIP" --keychain-profile "$NOTARY_PROFILE" --wait
  # The ticket is stapled to the app, so Gatekeeper accepts it without a network connection.
  xcrun stapler staple "$APP"
  spctl --assess --type execute --verbose "$APP"
  rm -f "$ZIP"
  NOTARIZED=yes
fi
# ditto keeps the extended attributes that the signature needs. Finder's "Compress" also works; `zip -r` does not.
ditto -c -k --keepParent "$APP" "$ZIP"

echo
echo "完成  build ${VITALS_BUILD_ID}"
echo "  App   $APP"
echo "  发布  $ZIP"
echo "  大小  $(du -h "$ZIP" | cut -f1)    sha256 $(shasum -a 256 "$ZIP" | cut -d' ' -f1)"
if [ "$IDENTITY" = "-" ]; then
  cat <<'EOF'

这是 ad-hoc 签名（钥匙串里没有 Developer ID Application 证书）。对方解压后第一次打开会被系统拦一次：
  macOS 15 及以上：双击 → 提示无法验证 → 系统设置 › 隐私与安全性 › 最下方"仍要打开"
  macOS 14：       在 App 上点右键 › 打开 › 打开
  或者在终端执行： xattr -dr com.apple.quarantine /Applications/Vitals.app
之后就能正常双击。想让对方直接双击打开，需要 Developer ID 证书 + 公证（见脚本开头）。
EOF
elif [ "$NOTARIZED" = "yes" ]; then
  echo
  echo "已用 Developer ID 签名并公证：对方解压后双击即可打开。"
else
  echo
  echo "本机构建：已用 Developer ID 签名，没有公证。要发给别人，用 scripts/build-app.sh --release。"
fi
