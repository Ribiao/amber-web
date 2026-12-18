#!/bin/bash
# Rebuild the embedded decoder only when upgrading zstd or changing decoder.c.
# Normal Amber builds use the committed WASM and require neither Zig nor a network.
set -euo pipefail
cd "$(dirname "$0")"
ui=../../tunnel/internal/desktop/ui
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
version=1.5.7
sha=eb33e51f49a15e023950cd7825ca74a4a2b43db8354825ac24fc1b7ee09e6fa3
archive="zstd-$version.tar.gz"
if [[ -n "${1:-}" ]]; then
    cp "$1" "$work/$archive"
else
    curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
        "https://github.com/facebook/zstd/releases/download/v$version/$archive" -o "$work/$archive"
fi
(cd "$work" && echo "$sha  $archive" | shasum -a 256 -c -)
tar -xzf "$work/$archive" -C "$work"
source_dir="$work/zstd-$version"
zig cc -target wasm32-wasi -std=c11 -Os -flto -DNDEBUG -mbulk-memory -fno-stack-protector \
    -I "$source_dir/build/single_file_libs" -I "$source_dir/lib" -c decoder.c -o "$work/decoder.o"
zig wasm-ld --no-entry --export-memory --strip-all --max-memory=655360 -z stack-size=65536 \
    "$work/decoder.o" -o "$work/zstd.wasm"
node - "$work/zstd.wasm" <<'JS'
const m=new WebAssembly.Module(require('node:fs').readFileSync(process.argv[2]));
const z=new WebAssembly.Instance(m).exports;
if(WebAssembly.Module.imports(m).length||z.memory.buffer.byteLength>655360||!z.reset())
  throw Error('unexpected zstd decoder build');
JS
install -m 644 "$work/zstd.wasm" "$ui/zstd.wasm"
install -m 644 "$source_dir/LICENSE" "$ui/LICENSE-zstd"
shasum -a 256 "$ui/zstd.wasm"
