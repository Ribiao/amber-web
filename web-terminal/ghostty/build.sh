#!/bin/bash
# Rebuild only the inline WASM. Production Go builds use the committed bundle.
set -euo pipefail
archives="${1:-}"
if [[ -n "$archives" ]]; then archives=$(cd "$archives" && pwd); fi
cd "$(dirname "$0")"
source_dir=$PWD
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
if [[ $(zig version) != 0.15.2 ]]; then echo 'Requires Zig 0.15.2' >&2; exit 1; fi
unpack() {
    if [[ -n "$archives" ]]; then
        cp "$archives/$1.tar.gz" "$work/$1.tar.gz"
    else
        curl -fsSL --proto '=https' --proto-redir '=https' \
            "https://codeload.github.com/$2" -o "$work/$1.tar.gz"
    fi
    (cd "$work" && echo "$3  $1.tar.gz" | shasum -a 256 -c -)
    mkdir "$work/$1"
    tar -xzf "$work/$1.tar.gz" --strip-components=1 -C "$work/$1"
}
unpack ghostty-web coder/ghostty-web/tar.gz/refs/tags/v0.4.0 \
    67c1f752cab0e100de31878bbcede03c898d831eed6cb88ea0f2bac68015e161
unpack ghostty ghostty-org/ghostty/tar.gz/5714ed07a1012573261b7b7e3ed2add9c1504496 \
    55cee28558945de6e984bc183cd51f28eefdbf805544da2e70d4635476178790
(
    cd "$work/ghostty"
    git apply --whitespace=nowarn ../ghostty-web/patches/ghostty-wasm-api.patch
    cat "$source_dir/links.zig" >> src/terminal/c/terminal.zig
    zig build lib-vt -Dtarget=wasm32-freestanding -Doptimize=ReleaseSmall
)
bundle=../../tunnel/internal/desktop/ui/ghostty-web.js
node - "$bundle" "$work/ghostty/zig-out/bin/ghostty-vt.wasm" <<'JS'
const fs = require('node:fs'), crypto = require('node:crypto');
const file = process.argv[2], source = fs.readFileSync(file, 'utf8');
const payload = /(?<=base64,)[A-Za-z0-9+/=]{4096,}/g;
const chunks = source.match(payload);
if (chunks?.length !== 1 || crypto.createHash('sha256').update(source.replace(payload, '')).digest('hex')
    !== '32c99fe7a46f1db2a214d2ca3279ff11a6c2cf69ac79be80143e790f42c44c3f')
    throw Error('Expected the pinned ghostty-web 0.4.0 UMD wrapper');
const wasm = fs.readFileSync(process.argv[3]);
const names = data => WebAssembly.Module.exports(new WebAssembly.Module(data)).map(e => e.name);
const required = [...names(Buffer.from(chunks[0], 'base64')), 'amber_link_at', 'amber_row_continues'];
const actual = names(wasm);
if (!required.every(name => actual.includes(name))) throw Error('Missing terminal exports');
fs.writeFileSync(file, source.replace(payload, wasm.toString('base64')));
JS
shasum -a 256 "$bundle"
