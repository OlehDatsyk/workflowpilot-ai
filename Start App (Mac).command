#!/bin/bash
cd "$(dirname "$0")" || exit 1

fail() {
  echo
  echo "$1"
  [ -t 0 ] && read -r -p "Press Return to close."
  exit 1
}

command -v node >/dev/null || fail "Node.js is not installed. Get version 24 LTS from https://nodejs.org, then start this file again."
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=19)?0:1)" ||
  fail "This app needs Node.js 22.19 or newer (installed: $(node -v)). Get version 24 LTS from https://nodejs.org."

# Install again only when the lock file has changed since the last install.
if ! cmp -s package-lock.json node_modules/.installed-lock; then
  echo "Installing components. This takes a few minutes the first time..."
  npm ci --no-audit --no-fund || fail "The installation failed. Close other windows of this app, check the internet connection and the messages above."
  cp package-lock.json node_modules/.installed-lock
fi

npm run app -- --open || fail "WorkflowPilot AI has stopped because of a problem. The messages above say why."
