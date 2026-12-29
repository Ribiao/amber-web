#!/bin/bash
# Verify the versioned resources a browser will actually request.
set -euo pipefail
cd "$(dirname "$0")/../../.."
if [[ $# -gt 0 ]]; then
  [[ "$1" =~ ^[0-9]+$ ]] || exit 2
  base="http://127.0.0.1:$1"
else
  bin="${AMBER_WEB_BIN:-$HOME/Applications/Amber Web.app/Contents/MacOS/AmberWeb}"
  if [[ ! -x "$bin" ]]; then bin="$(command -v amber-web)"; fi
  base=$("$bin" -check-config | python3 -c 'import json,sys
local=json.load(sys.stdin).get("local")
if not local: sys.exit("配置未启用本机入口")
print(local["url"].rstrip("/"))')
fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fetch() {
  curl --noproxy '*' --compressed --max-time 5 -fsS "$base/$1" -o "$tmp/live"
}
fetch ""
version=$(grep -Eo 'app\.js\?v=[0-9a-f]{32}' "$tmp/live" | cut -d '?' -f2)
test -n "$version"
fetch version.json
python3 - "$tmp/live" "${version#v=}" <<'PY'
import json, sys
from pathlib import Path
build = json.loads(Path(sys.argv[1]).read_text())
if build.get("assets") != sys.argv[2]:
    sys.exit("服务端版本信息与页面资源标识不一致")
print("Amber Web {version} (build {build}) {os}/{arch}".format(**build))
PY
for file in tunnel/internal/desktop/ui/*; do
  name=${file##*/}
  case "$name" in
    index.html)
      fetch ""
      for ref in "core.css?$version" "core.js?$version" "app.js?$version" "extras.js?$version"; do
        grep -Fq "$ref" "$tmp/live" || { echo "首页缺少预期资源引用 $ref" >&2; exit 1; }
      done
      continue
      ;;
    surface.html)
      fetch "surface?$version"
      grep -Fq "surface-core.js?$version" "$tmp/live" || { echo "终端页缺少预期资源引用 surface-core.js?$version" >&2; exit 1; }
      continue
      ;;
    *) route="$name?$version" ;;
  esac
  fetch "$route"
  if [[ "$name" == *.html ]]; then
    sed "s/?$version//g" "$tmp/live" > "$tmp/plain"
    mv "$tmp/plain" "$tmp/live"
  fi
  if ! cmp -s "$file" "$tmp/live"; then
    echo "本机入口资源与源码不一致，请检查进程版本 $file" >&2
    exit 1
  fi
done
for bundle in core.css core.js extras.js surface-core.js vt-worker-bundle.js; do
  fetch "$bundle?$version"
  test -s "$tmp/live"
done
echo "$base 已核对工作区与终端资源 $version"
