#!/bin/bash
# Production Go builds embed the checked-in module. No compiler runs at install.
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
    git apply "$source_dir/history.patch"
    cat "$source_dir/links.zig" >> src/terminal/c/terminal.zig
    # The upstream strip option covers native libraries only. Strip this
    # specific WASM target too, including local paths in DWARF sections.
    node <<'JS'
const fs = require('node:fs'), file = 'src/build/GhosttyLibVt.zig';
const code = fs.readFileSync(file, 'utf8');
const marker = 'exe.entry = .disabled;';
if (code.split(marker).length !== 2) throw Error('Unexpected Ghostty WASM target');
fs.writeFileSync(file, code.replace(marker, marker + '\n    exe.root_module.strip = true;'));
JS
    # Ghostty relies on zeroed screen pages. WASM reuses linear memory
    # without mmap's zero-fill guarantee. ReleaseSafe enables the upstream
    # PageList initialization on creation and capacity changes.
    zig build lib-vt -Dtarget=wasm32-freestanding -Doptimize=ReleaseSafe
)
ui=../../tunnel/internal/desktop/ui
node - "$ui" "$work/ghostty/zig-out/bin/ghostty-vt.wasm" <<'JS'
const fs = require('node:fs'), crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const file = process.argv[2] + '/ghostty-vt.wasm';
const source = fs.readFileSync(process.argv[2] + '/ghostty-web.js');
if (crypto.createHash('sha256').update(source).digest('hex')
    !== '340773aebdd00941c53fc22cd6ba4287cb5de794f6f41714b559d405f38a653f')
    throw Error('Expected the pinned ghostty-web 0.4.0 UMD wrapper with Amber key lifetime fix');
const wasm = fs.readFileSync(process.argv[3]);
const vt = new WebAssembly.Module(wasm);
const names = mod => WebAssembly.Module.exports(mod).map(e => e.name + ':' + e.kind);
const required = names(new WebAssembly.Module(fs.readFileSync(file)));
const actual = names(vt);
if (!required.every(name => actual.includes(name))) throw Error('Missing terminal exports');
const inputs = WebAssembly.Module.imports(vt);
if (inputs.length !== 1 || inputs[0].module !== 'env' || inputs[0].name !== 'log' || inputs[0].kind !== 'function')
    throw Error('Unexpected terminal imports');
for (const section of ['.debug_info', '.debug_line', '.debug_str', 'name'])
    if (WebAssembly.Module.customSections(vt, section).length) throw Error('Unstripped terminal WASM');
execFileSync(process.execPath, ['page-reuse.cjs', process.argv[3]], {timeout:10000,killSignal:'SIGKILL'});
fs.writeFileSync(file, wasm);
JS
shasum -a 256 "$ui/ghostty-vt.wasm"
