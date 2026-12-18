#!/usr/bin/env bash
# Package both supported architectures without running or changing any service.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
dest=${1:-"$root/dist/web"}
mkdir -p "$dest"
dest=$(cd "$dest" && pwd)
export GOPATH="${GOPATH:-$root/.tools/go}"
export COPYFILE_DISABLE=1
temp=$(mktemp -d "$dest/.build-linux.XXXXXX")
trap 'rm -rf "$temp"' EXIT
cd tunnel
source ./cmd/amber-web/build-env.sh
# Never distribute a builder's username, group or extended attributes.
if tar --version | grep -q 'GNU tar'; then
    owners=(--owner=0 --group=0 --numeric-owner --format=gnu)
else
    owners=(--no-xattrs --no-acls --no-fflags --uid 0 --gid 0 --uname root --gname root)
fi
for arch in amd64 arm64; do
    name=amber-web-linux-$arch
    out="$temp/$name"
    mkdir "$out" "$out/licenses"
    CGO_ENABLED=0 GOOS=linux GOARCH=$arch amber_build_web "$out/amber-web"
    cp cmd/amber-web/amber-web.example.toml ../deploy/amber-web.{service,busybox} "$out/"
    amber_web_licenses "$out/licenses"
    tar "${owners[@]}" -C "$temp" -czf "$temp/$name.tar.gz" "$name"
done
cd "$temp"
if command -v sha256sum >/dev/null; then
    sha256sum ./*.tar.gz >SHA256SUMS-linux
else
    shasum -a 256 ./*.tar.gz >SHA256SUMS-linux
fi
cat SHA256SUMS-linux
mv -- ./*.tar.gz SHA256SUMS-linux "$dest/"
