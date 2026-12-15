#!/bin/sh
# Installs Conclave. One line each:
#
#   curl -fsSL https://raw.githubusercontent.com/Rakshit-gen/conclave/main/install.sh | sh
#   curl -fsSL https://raw.githubusercontent.com/Rakshit-gen/conclave/main/install.sh | sh -s web
#
# The first installs the `conclave` command (server, worker, CLI) with the
# Postgres driver. It uses uv if you have it, then pipx, then a virtualenv
# made with python3 (3.11 or newer). With none of those, it installs uv
# from astral.sh first, which brings its own Python.
#
# The second installs the site and operator console as `conclave-web`. It
# needs Node 20.9 or newer and builds the app once, which takes a minute.
#
#   CONCLAVE_REF        git branch, tag or commit to install (default: main)
#   CONCLAVE_BIN_DIR    where the commands go (default: $HOME/.local/bin)
#   CONCLAVE_HOME       where the console's files go
#                       (default: ${XDG_DATA_HOME:-$HOME/.local/share}/conclave)
set -eu

REPO="Rakshit-gen/conclave"
REF="${CONCLAVE_REF:-main}"
BIN_DIR="${CONCLAVE_BIN_DIR:-$HOME/.local/bin}"
HOME_DIR="${CONCLAVE_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/conclave}"
WHAT="${1:-cli}"

die() { printf 'error: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

py_ok() {
  have python3 && python3 -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null
}

on_path_note() {
  case ":$PATH:" in
    *":$BIN_DIR:"*) ;;
    *) printf '\n%s is not on your PATH. Add this to your shell profile:\n  export PATH="%s:$PATH"\n' "$BIN_DIR" "$BIN_DIR" ;;
  esac
}

install_cli() {
  spec="conclave[postgres] @ git+https://github.com/$REPO@$REF"
  mkdir -p "$BIN_DIR"
  if ! have uv && ! have pipx && ! py_ok; then
    echo "no uv, pipx or Python 3.11+ found; installing uv from https://astral.sh/uv"
    curl -fsSL https://astral.sh/uv/install.sh | env UV_NO_MODIFY_PATH=1 sh >/dev/null
    PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
    have uv || die "uv didn't install; see https://docs.astral.sh/uv/"
  fi
  if have uv; then
    echo "installing conclave@$REF with uv"
    UV_TOOL_BIN_DIR="$BIN_DIR" uv tool install --force --python '>=3.11' "$spec"
  elif have pipx; then
    echo "installing conclave@$REF with pipx"
    PIPX_BIN_DIR="$BIN_DIR" pipx install --force "$spec"
  else
    echo "installing conclave@$REF into $HOME_DIR/venv"
    python3 -m venv "$HOME_DIR/venv"
    "$HOME_DIR/venv/bin/pip" install --quiet --upgrade "$spec"
    ln -sf "$HOME_DIR/venv/bin/conclave" "$BIN_DIR/conclave"
  fi
  echo
  echo "installed: $BIN_DIR/conclave"
  echo "next: conclave keys create --name me --role owner && conclave server"
  on_path_note
}

install_web() {
  have node || die "the console needs Node 20.9 or newer (https://nodejs.org)"
  node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>20||(a===20&&b>=9)?0:1)' \
    || die "the console needs Node 20.9 or newer; you have $(node -v)"
  have npm || die "the console needs npm"
  have tar || die "needs tar"

  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  echo "downloading $REPO@$REF"
  curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$REF" | tar -xz -C "$tmp"
  src=$(find "$tmp" -mindepth 1 -maxdepth 1 -type d | head -n 1)
  [ -d "$src/web" ] || die "no web/ in $REPO@$REF"

  # the site reads ../bench/results.jsonl at build time, so keep both
  mkdir -p "$HOME_DIR"
  rm -rf "$HOME_DIR/web.new"
  mkdir -p "$HOME_DIR/web.new"
  cp -R "$src/web" "$HOME_DIR/web.new/web"
  cp -R "$src/bench" "$HOME_DIR/web.new/bench"

  echo "installing packages and building (about a minute)"
  (cd "$HOME_DIR/web.new/web" && npm ci --no-audit --no-fund --loglevel=error && npm run build >/dev/null) \
    || die "build failed; nothing was replaced"
  rm -rf "$HOME_DIR/web.old"
  [ -d "$HOME_DIR/app" ] && mv "$HOME_DIR/app" "$HOME_DIR/web.old"
  mv "$HOME_DIR/web.new" "$HOME_DIR/app"
  rm -rf "$HOME_DIR/web.old"

  mkdir -p "$BIN_DIR"
  cat > "$BIN_DIR/conclave-web" <<EOF
#!/bin/sh
# Serves the Conclave site and console. CONCLAVE_API_URL is the server it
# talks to (default http://localhost:8233); PORT defaults to 3000.
cd "$HOME_DIR/app/web" && exec ./node_modules/.bin/next start -p "\${PORT:-3000}"
EOF
  chmod +x "$BIN_DIR/conclave-web"
  echo
  echo "installed: $BIN_DIR/conclave-web"
  echo "next: conclave-web, then open http://localhost:3000/console"
  on_path_note
}

case "$WHAT" in
  cli) install_cli ;;
  web) install_web ;;
  *) die "unknown target $WHAT (use: sh, or sh -s web)" ;;
esac
