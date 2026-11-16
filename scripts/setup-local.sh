#!/usr/bin/env bash
# 把 Node 与 pnpm 安装到项目内的 .local/，不触碰系统环境。
#
#   bash scripts/setup-local.sh
#   export PATH="$PWD/.local/bin:$PATH"
#   pnpm install
#
# 版本通过环境变量覆盖：NODE_VERSION、PNPM_VERSION。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOCAL="$ROOT/.local"
NODE_VERSION="${NODE_VERSION:-24.9.0}"
PNPM_VERSION="${PNPM_VERSION:-11.28.5}"

case "$(uname -s)" in
  Linux) OS="linux" ;;
  Darwin) OS="darwin" ;;
  *) echo "unsupported OS: $(uname -s)" >&2; exit 1 ;;
esac

case "$(uname -m)" in
  x86_64 | amd64) ARCH="x64" ;;
  arm64 | aarch64) ARCH="arm64" ;;
  *) echo "unsupported arch: $(uname -m)" >&2; exit 1 ;;
esac

download() {
  local url="$1" dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fL --retry 3 -o "$dest" "$url"
  else
    wget -q -O "$dest" "$url"
  fi
}

install_node() {
  if [ -x "$LOCAL/node/bin/node" ] \
    && [ "$("$LOCAL/node/bin/node" --version)" = "v$NODE_VERSION" ]; then
    echo "node v$NODE_VERSION already present"
    return
  fi

  local name="node-v$NODE_VERSION-$OS-$ARCH"
  local tarball="$LOCAL/$name.tar.xz"
  mkdir -p "$LOCAL"
  if [ ! -f "$tarball" ]; then
    echo "downloading $name"
    download "https://nodejs.org/dist/v$NODE_VERSION/$name.tar.xz" "$tarball" \
      || download "https://cdn.npmmirror.com/binaries/node/v$NODE_VERSION/$name.tar.xz" "$tarball"
  fi

  rm -rf "$LOCAL/node" "$LOCAL/$name"
  tar -xJf "$tarball" -C "$LOCAL"
  mv "$LOCAL/$name" "$LOCAL/node"
  rm -f "$tarball"
}

install_pnpm() {
  if [ -f "$LOCAL/pnpm/node_modules/pnpm/bin/pnpm.cjs" ]; then
    echo "pnpm already present"
    return
  fi
  echo "installing pnpm@$PNPM_VERSION"
  mkdir -p "$LOCAL/pnpm"
  "$LOCAL/node/bin/npm" install --prefix "$LOCAL/pnpm" \
    --no-audit --no-fund --loglevel=error "pnpm@$PNPM_VERSION"
}

write_wrappers() {
  mkdir -p "$LOCAL/bin"

  cat > "$LOCAL/bin/node" <<EOF
#!/bin/sh
exec "$LOCAL/node/bin/node" "\$@"
EOF

  cat > "$LOCAL/bin/npm" <<EOF
#!/bin/sh
exec "$LOCAL/node/bin/node" "$LOCAL/node/lib/node_modules/npm/bin/npm-cli.js" "\$@"
EOF

  cat > "$LOCAL/bin/npx" <<EOF
#!/bin/sh
exec "$LOCAL/node/bin/node" "$LOCAL/node/lib/node_modules/npm/bin/npx-cli.js" "\$@"
EOF

  cat > "$LOCAL/bin/pnpm" <<EOF
#!/bin/sh
export PATH="$LOCAL/bin:$LOCAL/node/bin:\$PATH"
exec "$LOCAL/node/bin/node" "$LOCAL/pnpm/node_modules/pnpm/bin/pnpm.cjs" "\$@"
EOF

  chmod +x "$LOCAL/bin/node" "$LOCAL/bin/npm" "$LOCAL/bin/npx" "$LOCAL/bin/pnpm"
  ln -sfn "$ROOT/dsh" "$LOCAL/bin/dsh"
}

install_node
install_pnpm
write_wrappers

cat <<EOF

local toolchain ready:
  node $("$LOCAL/bin/node" --version)
  pnpm $("$LOCAL/bin/pnpm" --version)

use it in this shell:
  export PATH="$ROOT/.local/bin:\$PATH"
  pnpm install
EOF
