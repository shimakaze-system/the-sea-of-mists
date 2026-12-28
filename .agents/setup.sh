#!/usr/bin/env bash
set -euo pipefail

TYPST_VERSION="0.15.1"
JJ_VERSION="0.48.0"

# Ensure non-interactive bash shells load ~/.bashrc exports and ~/.local/bin is on PATH.
if [ -f "$HOME/.bashrc" ]; then
  sed -i '/case \$- in/,/esac/d' "$HOME/.bashrc" 2>/dev/null || true
fi
touch "$HOME/.bashrc"
grep -qxF 'export PATH="$HOME/.local/bin:$PATH"' "$HOME/.bashrc" || \
  echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$HOME/.bashrc"
export PATH="$HOME/.local/bin:$PATH"
mkdir -p "$HOME/.local/bin"

# Determine target architecture for prebuilt musl releases.
case "$(uname -m)" in
  x86_64)  ARCH="x86_64" ;;
  aarch64|arm64) ARCH="aarch64" ;;
  *)
    echo "Unsupported architecture: $(uname -m)" >&2
    exit 1
    ;;
esac

# Install required fonts (Noto CJK + Fira Code) and xz-utils via apt if missing.
MISSING_PKGS=()
for pkg in fonts-noto-cjk fonts-firacode xz-utils; do
  if ! dpkg -s "$pkg" >/dev/null 2>&1; then
    MISSING_PKGS+=("$pkg")
  fi
done

if [ "${#MISSING_PKGS[@]}" -gt 0 ]; then
  sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "${MISSING_PKGS[@]}"
  fc-cache -f >/dev/null 2>&1 || true
fi

TMP_DIR=""
cleanup() {
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

ensure_tmp_dir() {
  if [ -z "$TMP_DIR" ]; then
    TMP_DIR="$(mktemp -d)"
  fi
}

# Install Typst (pinned to match docs/rules/template.typ).
if ! command -v typst >/dev/null 2>&1 || [ "$(typst --version | awk '{print $2}')" != "$TYPST_VERSION" ]; then
  ensure_tmp_dir
  curl -fsSL "https://github.com/typst/typst/releases/download/v${TYPST_VERSION}/typst-${ARCH}-unknown-linux-musl.tar.xz" \
    -o "$TMP_DIR/typst.tar.xz"
  tar -xf "$TMP_DIR/typst.tar.xz" -C "$TMP_DIR"
  install -m 0755 "$TMP_DIR/typst-${ARCH}-unknown-linux-musl/typst" "$HOME/.local/bin/typst"
fi

# Install Jujutsu (jj).
if ! command -v jj >/dev/null 2>&1 || ! jj --version | grep -q "^jj ${JJ_VERSION}"; then
  ensure_tmp_dir
  curl -fsSL "https://github.com/jj-vcs/jj/releases/download/v${JJ_VERSION}/jj-v${JJ_VERSION}-${ARCH}-unknown-linux-musl.tar.gz" \
    -o "$TMP_DIR/jj.tar.gz"
  tar -xzf "$TMP_DIR/jj.tar.gz" -C "$TMP_DIR"
  install -m 0755 "$TMP_DIR/jj" "$HOME/.local/bin/jj"
fi

# Install wasm32 target & wasm-pack for Cloudflare Worker / browser Wasm builds.
if command -v rustup >/dev/null 2>&1; then
  rustup target list --installed | grep -qx 'wasm32-unknown-unknown' || rustup target add wasm32-unknown-unknown
fi
if ! command -v wasm-pack >/dev/null 2>&1; then
  WP_VERSION="0.15.2"
  ensure_tmp_dir
  curl -fsSL "https://github.com/rustwasm/wasm-pack/releases/download/v${WP_VERSION}/wasm-pack-v${WP_VERSION}-${ARCH}-unknown-linux-musl.tar.gz" \
    -o "$TMP_DIR/wp.tar.gz"
  tar -xzf "$TMP_DIR/wp.tar.gz" -C "$TMP_DIR"
  install -m 0755 "$TMP_DIR/wasm-pack-v${WP_VERSION}-${ARCH}-unknown-linux-musl/wasm-pack" "$HOME/.local/bin/wasm-pack"
fi

# Mirror git user identity into jj config if not already configured.
if [ -z "$(jj config get user.name 2>/dev/null || true)" ]; then
  GIT_NAME="$(git config user.name 2>/dev/null || true)"
  if [ -n "$GIT_NAME" ]; then
    jj config set --user user.name "$GIT_NAME"
  fi
fi

if [ -z "$(jj config get user.email 2>/dev/null || true)" ]; then
  GIT_EMAIL="$(git config user.email 2>/dev/null || true)"
  if [ -n "$GIT_EMAIL" ]; then
    jj config set --user user.email "$GIT_EMAIL"
  fi
fi

# Initialize a colocated Jujutsu repository when run inside a Git checkout.
if [ -d .git ] && [ ! -d .jj ]; then
  jj git init --colocate
fi
