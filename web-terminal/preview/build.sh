#!/bin/bash
# Builds only in disposable upstream and npm directories. No runtime CDN.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
ui="$here/../../tunnel/internal/desktop/ui"
work=$(mktemp -d)
cd "$work"
git init -q eda
git -C eda fetch --quiet --depth=1 https://github.com/easyeda/easyeda-viewer.git 6afb7258e8e46bd636240e8113a48a883f9488f8
git -C eda checkout --quiet 6afb7258e8e46bd636240e8113a48a883f9488f8
(cd eda && npm ci --ignore-scripts --no-audit --no-fund)
mkdir model
(cd model && npm install --ignore-scripts --no-audit --no-fund --save-exact three@0.180.0)
cp "$here/eda.js" eda/src/main.ts
(cd eda && npm run build:only)
cp eda/dist/index.html "$ui/preview-eda.html"
cp "$here/model.js" model/
eda/node_modules/.bin/esbuild model/model.js --bundle --minify --target=es2021 --outfile=model.js
{
  echo '<!doctype html><meta charset="utf-8"><title>GLB</title><style>body{margin:0;overflow:hidden}nav{position:fixed;bottom:12px;left:50%;transform:translateX(-50%);background:#242830ed;display:flex;border-radius:10px;padding:3px}button{border:0;background:none;padding:9px;color:white;white-space:nowrap;cursor:pointer}button:hover{background:#ffffff26;border-radius:8px}</style><nav></nav><script>'
  cat model.js
  echo '</script>'
} > "$ui/preview-model.html"
{
  echo "EasyEDA Viewer 0.7.17 (https://github.com/easyeda/easyeda-viewer) with custom Amber entry point"
  cat eda/LICENSE
  for pkg in eda/node_modules/{leafer-ui,fflate,lucide-static} model/node_modules/three; do
    echo; echo "----- $(basename "$pkg") -----"; cat "$pkg/LICENSE"
  done
} > "$ui/LICENSE-preview"
