#!/bin/bash
# All web resources are embedded by Go. No Android tooling or asset directory.
set -euo pipefail
cd "$(dirname "$0")"
root="$(cd ../../.. && pwd)"
export GOPATH="${GOPATH:-$root/.tools/go}"
dest="${1:-$root/dist/web/Amber Web.app}"
if [[ -e "$dest" ]]; then echo "目标已存在，请指定新的输出路径 $dest" >&2; exit 1; fi
temp="$(mktemp -d)"
trap 'rm -rf "$temp"' EXIT
bundle="$temp/Amber Web.app"
out="$bundle/Contents"
res="$out/Resources"
mkdir -p "$res" "$out/MacOS" "$temp/Amber.iconset"
source ./build-env.sh
(cd ../.. && amber_build_web "$out/MacOS/AmberWeb")
"$out/MacOS/AmberWeb" -version-json > "$temp/version.json"
version=$(plutil -extract version raw "$temp/version.json")
build=$(plutil -extract build raw "$temp/version.json")
(cd ../.. && amber_web_licenses "$res")
cp amber-web.example.toml "$res/"
for px in 16 32 128 256 512; do
    sips -s format png -z "$px" "$px" ../../internal/desktop/ui/amber.svg --out "$temp/Amber.iconset/icon_${px}x${px}.png" >/dev/null
    sips -s format png -z "$((px*2))" "$((px*2))" ../../internal/desktop/ui/amber.svg --out "$temp/Amber.iconset/icon_${px}x${px}@2x.png" >/dev/null
done
iconutil -c icns "$temp/Amber.iconset" -o "$res/Amber.icns"
cat > "$out/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.amber.web.launcher</string>
<key>CFBundleExecutable</key><string>AmberWeb</string>
<key>CFBundleIconFile</key><string>Amber.icns</string>
<key>CFBundleName</key><string>Amber Web</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>$build</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
plutil -lint "$out/Info.plist"
codesign --sign - --force --identifier local.amber.web.launcher "$bundle"
codesign --verify --strict "$bundle"
mkdir -p "$(dirname "$dest")"
mv "$bundle" "$dest"
echo "$dest"
