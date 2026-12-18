#!/usr/bin/env bash
# Cross-compile from macOS or Linux. No local TOML, credentials or HC binary.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
dest=${1:-"$root/dist/web"}
mkdir -p "$dest"
dest=$(cd "$dest" && pwd)
export COPYFILE_DISABLE=1
temp=$(mktemp -d "$dest/.build-windows.XXXXXX")
trap 'rm -rf "$temp"' EXIT
cd tunnel
source ./cmd/amber-web/build-env.sh
name=amber-web-windows-amd64
out="$temp/$name"
mkdir "$out"
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 amber_build_web "$out/amber-web.exe"
amber_web_licenses "$out/licenses"
cp cmd/amber-web/amber-web.example.toml ../deploy/{windows.ps1,README.md} "$out/"
python3 ../deploy/zip-release.py "$out" "$temp/$name.zip"
mv "$temp/$name.zip" "$dest/"
