#!/bin/zsh
# Installs the Stray Map photo worker (worker.cjs) for the Mac user who runs this:
#
#   tools/stray-map-photo-worker/install.sh <the hub's Railway project id>
#
# 1. Copies worker.cjs to ~/Library/Application Support/StrayMapPhotoWorker (a folder only this user can read).
# 2. Links that folder to the hub's Railway project (production, service eclaw), so the worker can read JWT_SECRET
#    with the Railway CLI that is already signed in on this Mac. Nothing is written but the link.
# 3. Runs one dry round: it lists the photos waiting for the worker and asks MiniMax about them, sending nothing.
# 4. (Re)loads the LaunchAgent tw.aihankapps.stray-map-photo-worker, which keeps the worker running.
#
# STRAY_MAP_API_URL=https://<host> in front of the command: the App API is there instead of at its first address.
#
# Needs node and railway in /opt/homebrew/bin and the MiniMax Code CLI signed in (~/.minimax/bin/mcode-tools).
# To stop it: launchctl bootout gui/$UID/tw.aihankapps.stray-map-photo-worker
set -euo pipefail
project=${1:?usage: install.sh <the hub Railway project id>}
here=${0:A:h}
dest="$HOME/Library/Application Support/StrayMapPhotoWorker"
label=tw.aihankapps.stray-map-photo-worker
plist="$HOME/Library/LaunchAgents/$label.plist"
node=/opt/homebrew/bin/node
export PATH=/opt/homebrew/bin:/usr/bin:/bin

[[ -x $node ]] || { echo "node is not at $node"; exit 1; }
command -v railway >/dev/null || { echo "the Railway CLI is not installed"; exit 1; }
[[ -x $HOME/.minimax/bin/mcode-tools ]] || { echo "the MiniMax Code CLI is not at ~/.minimax/bin/mcode-tools"; exit 1; }

[[ -z ${STRAY_MAP_API_URL:-} || $STRAY_MAP_API_URL =~ '^https://[a-z0-9.-]+$' ]] || { echo "STRAY_MAP_API_URL must be https://<host>"; exit 1; }

mkdir -p "$dest"
chmod 700 "$dest"
install -m 600 "$here/worker.cjs" "$dest/worker.cjs"
(cd "$dest" && railway link --project "$project" --environment production --service eclaw >/dev/null)

echo "dry round (sends nothing):"
(cd "$dest" && "$node" worker.cjs --dry-run)

api_entry=""
[[ -z ${STRAY_MAP_API_URL:-} ]] || api_entry="<key>STRAY_MAP_API_URL</key><string>$STRAY_MAP_API_URL</string>"

cat > "$plist.tmp" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array><string>$node</string><string>$dest/worker.cjs</string></array>
  <key>WorkingDirectory</key><string>$dest</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>/opt/homebrew/bin:/usr/bin:/bin</string>$api_entry</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$dest/launchd.log</string>
  <key>StandardErrorPath</key><string>$dest/launchd.log</string>
</dict>
</plist>
EOF
plutil -lint "$plist.tmp" >/dev/null
mv "$plist.tmp" "$plist"
launchctl bootout "gui/$UID/$label" 2>/dev/null || true
launchctl bootstrap "gui/$UID" "$plist"
echo "running: $label (log: $dest/worker.log, last round: $dest/state.json)"
