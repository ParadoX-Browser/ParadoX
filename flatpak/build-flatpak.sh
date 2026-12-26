#!/bin/sh
# Build the Flatpak bundle from dist/linux-unpacked
# (run `npm run dist:dir` first, or use `npm run dist:flatpak`).
# Requires flatpak + flatpak-builder and the Flathub remote for
# the runtime / Electron base app:
#   flatpak remote-add --user --if-not-exists flathub \
#     https://dl.flathub.org/repo/flathub.flatpakrepo
set -eu
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")
ARCH=$(uname -m)
BUNDLE="dist/ParadoX-${VERSION}-${ARCH}.flatpak"
RUNTIME_VERSION=25.08

# Stamp every bundle with a unique build id. The display version
# stays the same across rebuilds (e.g. 1.0.1), but Flatpak refuses
# to install a bundle whose OSTree commit is already deployed
# ("This version of org.paradox.browser is already installed").
# Embedding a fresh build stamp in the app files changes the
# commit on every rebuild, so a new bundle installs as an update
# over the existing one instead of being rejected.
BUILD_ID="$(date -u +%Y%m%dT%H%M%SZ)"
printf '{"version": "%s", "build": "%s"}\n' "$VERSION" "$BUILD_ID" \
  > flatpak/build-info.json
echo "Flatpak build id: ${BUILD_ID}"

bundle() {
  flatpak build-bundle \
    --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo \
    dist/flatpak-repo \
    "$BUNDLE" \
    org.paradox.browser
  echo "$BUNDLE"
}

if flatpak-builder --user --force-clean --disable-rofiles-fuse \
    --install-deps-from=flathub \
    --repo=dist/flatpak-repo \
    dist/flatpak-build \
    flatpak/org.paradox.browser.yml; then
  bundle
  exit 0
fi

# Fallback for environments where flatpak-builder's build sandbox
# cannot run (e.g. bubblewrap cannot set up its loopback interface
# inside a container/VM): assemble the same app directory by hand
# from the installed Electron base app + dist/linux-unpacked, then
# finish/export/bundle it with the flatpak CLI. The resulting
# bundle has the same contents and permissions as the manifest.
echo "flatpak-builder failed; assembling the bundle manually" >&2
flatpak install --user -y flathub \
  "org.freedesktop.Platform//${RUNTIME_VERSION}" \
  "org.freedesktop.Sdk//${RUNTIME_VERSION}" \
  "org.electronjs.Electron2.BaseApp//${RUNTIME_VERSION}"
rm -rf dist/flatpak-build dist/flatpak-repo
flatpak build-init --arch="$ARCH" \
  --base=org.electronjs.Electron2.BaseApp \
  --base-version="$RUNTIME_VERSION" \
  dist/flatpak-build org.paradox.browser \
  org.freedesktop.Sdk org.freedesktop.Platform "$RUNTIME_VERSION"
mkdir -p dist/flatpak-build/files/lib/org.paradox.browser
cp -a dist/linux-unpacked/. \
  dist/flatpak-build/files/lib/org.paradox.browser/
install -Dm755 flatpak/electron-wrapper \
  dist/flatpak-build/files/bin/paradox
install -Dm644 flatpak/org.paradox.browser.desktop \
  dist/flatpak-build/files/share/applications/org.paradox.browser.desktop
install -Dm644 flatpak/org.paradox.browser.metainfo.xml \
  dist/flatpak-build/files/share/metainfo/org.paradox.browser.metainfo.xml
install -Dm644 flatpak/build-info.json \
  dist/flatpak-build/files/share/paradox/build-info.json
for size in 16 24 32 48 64 128 256 512; do
  install -Dm644 "build/icons/${size}x${size}.png" \
    "dist/flatpak-build/files/share/icons/hicolor/${size}x${size}/apps/org.paradox.browser.png"
done
flatpak build-finish \
  --command=paradox \
  --share=ipc \
  --socket=wayland \
  --socket=fallback-x11 \
  --nosocket=x11 \
  --device=dri \
  --socket=pulseaudio \
  --share=network \
  --filesystem=xdg-download \
  dist/flatpak-build
flatpak build-export --disable-sandbox dist/flatpak-repo dist/flatpak-build
bundle
