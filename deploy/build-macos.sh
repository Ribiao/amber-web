#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
dest=${1:-"$root/dist/web"}
mkdir -p "$dest"
dest=$(cd "$dest" && pwd)
temp=$(mktemp -d "$dest/.build-macos.XXXXXX")
trap 'rm -rf "$temp"' EXIT
export COPYFILE_DISABLE=1
arch=$(go env GOARCH)
name=amber-web-darwin-$arch
tunnel/cmd/amber-web/build.sh "$temp/Amber Web.app"
python3 deploy/zip-release.py "$temp/Amber Web.app" "$temp/$name.zip"
mv "$temp/$name.zip" "$dest/"
