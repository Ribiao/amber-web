#!/usr/bin/env bash
# Sourced by every packager from the Go module root.
amber_build_web() {
    local flags="-s -w" package=amber/internal/desktop
    local version=${AMBER_VERSION:-} build=${AMBER_BUILD:-} commit=${AMBER_COMMIT:-}
    if [[ -n $version ]]; then
        version=${version#v}
        if ! [[ $version =~ ^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$ ]]; then
            echo 'AMBER_VERSION 需要三段数字，例如 v1.2.3' >&2
            return 2
        fi
        flags+=" -X $package.releaseVersion=$version"
    fi
    if [[ -n $build ]]; then
        if ! [[ $build =~ ^[1-9][0-9]{0,8}$ ]]; then
            echo 'AMBER_BUILD 需要 1 至 9 位正整数' >&2
            return 2
        fi
        flags+=" -X $package.releaseBuild=$build"
    fi
    if [[ -n $commit ]]; then
        if ! [[ $commit =~ ^([0-9a-fA-F]{7,40}|[0-9a-fA-F]{64})$ ]]; then
            echo 'AMBER_COMMIT 需要十六进制提交标识' >&2
            return 2
        fi
        flags+=" -X $package.releaseCommit=${commit:0:12}"
    fi
    go build -mod=readonly -buildvcs=false -trimpath -ldflags="$flags" -o "$1" ./cmd/amber-web
}

amber_web_licenses() {
    local dir=$1 goroot license
    mkdir -p "$dir"
    cp ../LICENSE "$dir/LICENSE-amber"
    cp internal/desktop/ui/LICENSE-{ghostty,ghostty-web,preview,qrcode,zstd} "$dir/"
    goroot=$(go env GOROOT)
    license="$goroot/LICENSE"
    # Homebrew keeps the toolchain in libexec and the license one level up.
    if [[ ! -f "$license" && -f "$goroot/../LICENSE" ]]; then license="$goroot/../LICENSE"; fi
    grep -q 'The Go Authors' "$license" || { echo 'Go LICENSE not found' >&2; return 1; }
    cp "$license" "$dir/LICENSE-go"
    cp "$(go list -m -f '{{.Dir}}' github.com/klauspost/compress)/LICENSE" "$dir/LICENSE-klauspost-compress"
    cp "$(go list -m -f '{{.Dir}}' github.com/coder/websocket)/LICENSE.txt" "$dir/LICENSE-websocket.txt"
    cp "$(go list -m -f '{{.Dir}}' github.com/BurntSushi/toml)/COPYING" "$dir/LICENSE-toml"
    cp "$(go list -m -f '{{.Dir}}' golang.org/x/sys)/LICENSE" "$dir/LICENSE-x-sys"
}
