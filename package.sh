#!/bin/sh
# Builds Helm for Windows into dist/, on Linux, Mac or Windows. Needs Node, Rust and, away from Windows, mingw-w64.
set -e
cd "$(dirname "$0")"
target=x86_64-pc-windows-gnu
(cd native && cargo build --release --target $target)
rm -rf dist/native && mkdir -p dist/native
cp native/target/$target/release/helm-native.exe dist/native/
npx electron-packager . Helm --platform=win32 --arch=x64 --out=dist --overwrite --no-asar \
  --ignore='^/(native|e2e|test|shots|dist|docs|package\.sh|node_modules)' --extra-resource=dist/native
cp README.md LICENSES.txt "dist/Helm-win32-x64/"
printf '@echo off\r\nrem Gives the taskbar and the sign-in back to explorer.exe.\r\ntaskkill /im Helm.exe /f >nul 2>nul\r\n"%%~dp0resources\\native\\helm-native.exe" restore\r\n' > "dist/Helm-win32-x64/Back to Windows.cmd"
