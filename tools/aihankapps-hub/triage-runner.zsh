#!/bin/zsh
# AiHankApps 管理中樞：警示處理排程（Hank 2026-11-13「確保排程可以自主處理判斷所有的警示問題 如果需要人為介入就讓排程發一個警示把詳情打上去
# 讓我看到需要我怎麼幫忙 我全程只盯管理中樞 不會盯排程的每次結果 所以不要pending在排程的每個session中」）。
#
# Installed as ~/.local/bin/aihankapps-hub-triage, started every 15 minutes by ~/Library/LaunchAgents/tw.aihankapps.hub-triage.plist.
#   1. Fetches triage.js, TRIAGE.md and the railway transport from EClaw's main branch (public); keeps the previous copy
#      when GitHub cannot be reached.
#   2. `triage.js pull`: imports 拾光AI雲端相簿's App and LINE problem reports into the hub (no model, no tokens).
#   3. `triage.js sync` → `decide` → `card` (2026-12-15, alert cards phase 1): board states are written back into
#      alert notes, the mechanical rules judge what they can, and EClaw/詐騙帝國/作品集內測 bug & feature reports
#      become board cards — all without a model. state/cards-off turns sync and card off; state/decide-off
#      turns decide off (the model then judges everything, as before).
#   4. `triage.js pending`: what is left. Nothing pending → done. Otherwise one headless Claude run (Sonnet)
#      judges the rest by TRIAGE.md (only what the rules cannot judge and needs this Mac). It may only run triage.js and read a few log
#      files: no other shell command, no file writes, no web, no MCP servers, no user settings (--setting-sources project).
#   5. If the model cannot finish three runs in a row, this script itself raises a "needs you" alert in the hub, so a stuck
#      schedule is seen where Hank looks, never only in this log.
#   6. A model run that fails because this Mac's Claude CLI is signed out ("OAuth session expired…", 2026-11-20: two
#      days without a judgement) is not "stuck": the run leaves handoff.json for a schedule that runs inside the desktop
#      app (it uses the app's own sign-in and judges with the same triage.js), and after a day asks for the one thing
#      only the owner can do: sign the CLI in. Both are taken back as soon as a model run works again.
# Logs: ~/Library/Logs/aihankapps-hub-triage/triage-YYYYMMDD.log (two weeks kept).
# Stop: launchctl bootout gui/$(id -u)/tw.aihankapps.hub-triage     Run now: launchctl kickstart gui/$(id -u)/tw.aihankapps.hub-triage
set -u
umask 077
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$HOME/.local/bin"
WORK="$HOME/.local/share/aihankapps-hub-triage"
LOGS="$HOME/Library/Logs/aihankapps-hub-triage"
STATE="$WORK/state"
RAW="https://raw.githubusercontent.com/HankHuang0516/EClaw/main"
FILES=(tools/aihankapps-hub/triage.js tools/aihankapps-hub/alert-cards.js tools/aihankapps-hub/TRIAGE.md tools/aihankapps-gifts/lib/adapters/transport.js)
MODEL="${AIHANKAPPS_TRIAGE_MODEL:-sonnet}"
CLAUDE_SECONDS=1500

mkdir -p "$STATE" "$WORK/run" "$LOGS"
exec >> "$LOGS/triage-$(date +%Y%m%d).log" 2>&1
find "$LOGS" -name 'triage-*.log' -mtime +14 -delete 2>/dev/null

# One run at a time; a lock left by a crash expires after 40 minutes (longer than one model run).
find "$WORK/.lock" -maxdepth 0 -mmin +40 -exec rmdir {} \; 2>/dev/null
if ! mkdir "$WORK/.lock" 2>/dev/null; then exit 0; fi
trap 'rmdir "$WORK/.lock" 2>/dev/null' EXIT
log() { echo "$(date '+%F %T') $*"; }

# --- 1. code from main (a local checkout can be tested with AIHANKAPPS_TRIAGE_CODE=/path/to/EClaw)
if [[ -n "${AIHANKAPPS_TRIAGE_CODE:-}" ]]; then
  CODE="$AIHANKAPPS_TRIAGE_CODE"
else
  CODE="$WORK/code"; NEXT="$WORK/code.next"; rm -rf "$NEXT"; ok=1
  for f in $FILES; do
    mkdir -p "$NEXT/${f:h}"
    curl -fsS -m 60 --retry 2 -o "$NEXT/$f" "$RAW/$f" && [[ -s "$NEXT/$f" ]] || { ok=0; log "download failed: $f"; }
  done
  if [[ $ok = 1 ]] && node --check "$NEXT/tools/aihankapps-hub/triage.js" && node --check "$NEXT/tools/aihankapps-hub/alert-cards.js"; then rm -rf "$CODE" && mv "$NEXT" "$CODE"; else rm -rf "$NEXT"; fi
fi
TOOL="$CODE/tools/aihankapps-hub/triage.js"
if [[ ! -f "$TOOL" || ! -f "$CODE/tools/aihankapps-hub/TRIAGE.md" ]]; then log "no copy of the triage tool yet"; exit 1; fi
num() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const v=JSON.parse(s);console.log(v.success?(v[process.argv[1]]??""):"")}catch{console.log("")}})' "$1"; }

# --- 2. 拾光 reports
# `pull` is the one call here that talks to 拾光's server directly instead of going through the deployment channel. The
# operator's line has reset connections to single addresses of the hosting network (2026-11-27: that server could not be
# reached from this Mac for a day while it answered everywhere else). When the Mac has a route pin installed, node
# loads it for this call (as a flag, not through the environment, so nothing else inherits it); it only changes which
# address the server's name resolves to. Without it: plain DNS.
ROUTE_PIN="$HOME/.local/share/timehut-route/pin.cjs"
ROUTE=(); [[ -r "$ROUTE_PIN" ]] && ROUTE=(--require "$ROUTE_PIN")
log "pull: $(node "${ROUTE[@]}" "$TOOL" pull | tr -d '\n' | cut -c1-300)"

# --- 2b. signed out earlier? `claude auth status` is local and free: once the owner has signed in again, the handoff
#         and the request are taken back on this very tick, whether or not an alert is waiting for a model run.
if [[ -f "$STATE/signed-out-since" ]] && claude auth status 2>/dev/null | grep -q '"loggedIn": *true'; then
  rm -f "$WORK/handoff.json" "$STATE/signed-out-since" "$STATE/last-fp"
  if [[ -f "$STATE/raised-login" ]]; then node "$TOOL" resolve human-claude-cli-login --note "Claude CLI 已重新登入（$(TZ=Asia/Taipei date '+%m/%d %H:%M') 確認）。警示判斷恢復為每 15 分鐘由排程自己做。" >/dev/null && rm -f "$STATE/raised-login"; fi
  log "the Claude CLI is signed in again: handoff released"
fi

# --- 3. sync board cards back, judge by rule, open cards (no model); cards-off stops sync and card only
if [[ -f "$STATE/cards-off" ]]; then
  log "cards-off: sync and card skipped"
else
  log "sync: $(node "$TOOL" sync | tr -d '\n' | cut -c1-300)"
fi
if [[ -f "$STATE/decide-off" ]]; then
  log "decide-off: decide skipped"
else
  log "decide: $(node "$TOOL" decide | tr -d '\n' | cut -c1-300)"
fi
if [[ ! -f "$STATE/cards-off" ]]; then
  log "card: $(node "$TOOL" card | tr -d '\n' | cut -c1-300)"
fi

# --- 3b. what is left for a model
PENDING="$(node "$TOOL" pending)"
count="$(print -r -- "$PENDING" | num pending)"
if [[ -z "$count" ]]; then
  fails=$(( $(cat "$STATE/hub-failures" 2>/dev/null || echo 0) + 1 )); echo $fails > "$STATE/hub-failures"
  log "pending failed ($fails in a row): $(print -r -- "$PENDING" | cut -c1-300)"
  exit 1
fi
echo 0 > "$STATE/hub-failures"
if [[ "$count" = 0 ]]; then log "nothing pending"; echo 0 > "$STATE/model-failures"; rm -f "$WORK/handoff.json"; exit 0; fi

# The same list as last time, within the hour: the last run is still being retried on the next tick, not every 15 minutes.
fp="$(print -r -- "$PENDING" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s);console.log(require("crypto").createHash("sha256").update(v.alerts.map(a=>a.id+" "+a.reason).sort().join("\n")).digest("hex"))})')"
if [[ "$fp" = "$(cat "$STATE/last-fp" 2>/dev/null)" && -n "$(find "$STATE/last-fp" -mmin -60 2>/dev/null)" ]]; then log "$count pending, same as the last run under an hour ago; waiting"; exit 0; fi
echo "$fp" > "$STATE/last-fp"

# --- 4. one model run
log "$count pending → $MODEL"
PROMPT="$(sed "s#TRIAGE_TOOL#$TOOL#g" "$CODE/tools/aihankapps-hub/TRIAGE.md")

## 這次的資料

- 現在時間：$(TZ=Asia/Taipei date '+%F %H:%M')（台北）
- 工具：node $TOOL
- 待處理的警示（pending 的輸出）：

\`\`\`json
$PENDING
\`\`\`"
cd "$WORK/run"
ALLOWED=("Bash(node $TOOL:*)"
  "Read(/$HOME/Library/Logs/aihankapps-hub-collector/**)" "Read(/$HOME/Library/Logs/aihankapps-report-watchdog/**)" "Read(/$HOME/Library/Logs/aihankapps-hub-triage/**)" "Read(/$HOME/Library/Logs/timehut-route/**)"
  "Read(/$HOME/.local/share/AiHankApps/analytics/daily-report-latest.json)" "Read(//Volumes/codex_2T/codex_project/Wishlist/fb-manual-pipeline-20261021/runs/claude/**)")
perl -e 'alarm shift; exec @ARGV' "$CLAUDE_SECONDS" claude -p "$PROMPT" --model "$MODEL" --setting-sources project --strict-mcp-config --permission-mode default \
  --allowedTools "${ALLOWED[@]}" --disallowedTools Write Edit NotebookEdit WebFetch WebSearch Task Agent --no-session-persistence < /dev/null 2>&1 | tail -5 > "$WORK/run/last-output.txt"
code=${pipestatus[1]}
cat "$WORK/run/last-output.txt"
log "model run exit $code"
# Signed out is its own case: nothing here can fix it, and retrying every hour is not "stuck".
signed_out=0
if [[ $code -ne 0 ]] && grep -q -i -E 'Failed to authenticate|OAuth session expired|OAuth token has expired|authentication_error|Invalid API key|Please run /login|Not logged in' "$WORK/run/last-output.txt"; then signed_out=1; fi

# --- 5. did it finish?
AFTER="$(node "$TOOL" pending)"
# Every pending alert counts, not only new ones: when the weekly quota ran out (2026-12-09, 12-12) the pending
# list was rechecks and countermeasures, and counting only "new" logged success for hours without
# ever raising the stuck notice.
left="$(print -r -- "$AFTER" | num pending)"
if [[ $signed_out = 0 && $code -eq 0 ]]; then
  # The CLI works again: the stand-in schedule is released and the request to sign in is taken back.
  rm -f "$WORK/handoff.json" "$STATE/signed-out-since"
  if [[ -f "$STATE/raised-login" ]]; then node "$TOOL" resolve human-claude-cli-login --note "Claude CLI 已恢復登入：$(TZ=Asia/Taipei date '+%m/%d %H:%M') 警示排程自己跑完一輪判斷。" >/dev/null && rm -f "$STATE/raised-login"; fi
fi
if [[ $signed_out = 1 ]]; then
  [[ -f "$STATE/signed-out-since" ]] || date -u '+%Y-%m-%dT%H:%M:%SZ' > "$STATE/signed-out-since"
  since="$(cat "$STATE/signed-out-since")"
  total="$(print -r -- "$AFTER" | num pending)"
  SINCE="$since" FP="$fp" LEFT="${total:-$count}" node -e 'const fs=require("fs");const f=process.argv[1];fs.writeFileSync(f+".tmp",JSON.stringify({reason:"CLI_SIGNED_OUT",since:process.env.SINCE,at:new Date().toISOString().replace(/\.\d+Z$/,"Z"),pending:Number(process.env.LEFT)||0,fp:process.env.FP}));fs.renameSync(f+".tmp",f)' "$WORK/handoff.json"
  echo 0 > "$STATE/model-failures"
  log "the Claude CLI is signed out (since $since): ${total:-$count} alerts handed to the app-side schedule (handoff.json)"
  # The vague "stuck" notice, if this very cause raised it earlier, is replaced by the precise one below.
  if [[ -f "$STATE/raised-stuck" ]]; then node "$TOOL" resolve human-alert-schedule-stuck --note "原因查明：這台 Mac 的 Claude CLI 登入失效，不是排程卡住。警示判斷已改由 App 內的排程代做。" >/dev/null && rm -f "$STATE/raised-stuck"; fi
  # Asked once, and only after a day: a short lapse that the CLI recovers from by itself never reaches the hub.
  if [[ ! -f "$STATE/raised-login" && -n "$(find "$STATE/signed-out-since" -mmin +1440 2>/dev/null)" ]]; then
    node "$TOOL" raise claude-cli-login --title "這台 Mac 的 Claude CLI 需要重新登入" \
      --ask "在這台 Mac 的終端機執行 claude，輸入 /login 並在瀏覽器完成登入（約一分鐘）。登入後不用通知：警示排程下一輪跑成功就會自己關掉這一則。" \
      --note "從 $since 起 CLI 登入失效。這段期間警示判斷由 App 內的聊聊排程每 2 小時代做、Claude 用量電池也由它代讀，功能沒有停；登入後會恢復成每 15 分鐘判斷一次。" && touch "$STATE/raised-login"
  fi
  exit 0
fi
if [[ "$left" = 0 ]]; then
  echo 0 > "$STATE/model-failures"
  if [[ -f "$STATE/raised-stuck" ]]; then node "$TOOL" resolve human-alert-schedule-stuck --note "排程恢復了：$(TZ=Asia/Taipei date '+%m/%d %H:%M') 這一輪把所有新警示都判斷完。" >/dev/null && rm -f "$STATE/raised-stuck"; fi
  log "done; nothing left pending"
  exit 0
fi
mf=$(( $(cat "$STATE/model-failures" 2>/dev/null || echo 0) + 1 )); echo $mf > "$STATE/model-failures"
log "model left ${left:-?} alerts unjudged ($mf in a row)"
if [[ $mf -ge 3 && ! -f "$STATE/raised-stuck" ]]; then
  node "$TOOL" raise alert-schedule-stuck --title "警示處理排程卡住了" \
    --ask "排程連續 $mf 輪沒辦法把新警示判斷完（最後一次結束代碼 $code）。請看這台 Mac 的 ~/Library/Logs/aihankapps-hub-triage/ 最新日誌，常見原因是 Claude 額度用完或登入失效。" \
    --note "還沒判斷的警示有 ${left:-?} 則（包含重看與對策）；排程仍會每 15 分鐘再試。" && touch "$STATE/raised-stuck"
fi
exit 1
