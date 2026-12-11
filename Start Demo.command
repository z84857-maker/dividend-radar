#!/bin/bash
# Double-click to start Dividend Radar in DEMO mode (synthetic data, stored separately in data/demo). Close this window to stop.
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.bun/bin:$HOME/.nvm/versions/node/$(ls $HOME/.nvm/versions/node 2>/dev/null | tail -1)/bin:$PATH"
export DATA_MODE=demo
PORT=${PORT:-3001}
RUN=""
if command -v node >/dev/null 2>&1; then
  MAJOR=$(node -p 'process.versions.node.split(".")[0]')
  if [ "$MAJOR" -ge 20 ]; then RUN="node"; else echo "Node $(node --version) is too old (need 20+)."; fi
fi
if [ -z "$RUN" ] && command -v bun >/dev/null 2>&1; then RUN="bun"; fi
if [ -z "$RUN" ]; then
  echo "Node.js 20+ is not installed. Opening nodejs.org — install the LTS version, then double-click this file again."
  open "https://nodejs.org/en/download"
  read -p "Press Return to close."
  exit 1
fi
if lsof -i :$PORT >/dev/null 2>&1; then echo "Port $PORT is busy — trying 3002"; PORT=3002; fi
echo "Starting Dividend Radar DEMO with $RUN on http://localhost:$PORT ..."
(sleep 3; open "http://localhost:$PORT") &
PORT=$PORT $RUN src/server.js
