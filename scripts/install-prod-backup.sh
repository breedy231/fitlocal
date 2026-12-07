#!/usr/bin/env bash
# Installs the weekly production-DB backup (scripts/backup-prod-db.sh) as a
# launchd agent: Sundays 04:10 local. launchd runs a missed slot at the next wake.
# Writes a real plist (not a symlink into the repo, which broke silently before)
# and checks that launchd loaded it. Re-run to update; --uninstall to remove.
set -euo pipefail

LABEL="com.brendan.fitlocal-prod-backup"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/backup-prod-db.sh"
LOGDIR="$HOME/Library/Logs"
DOMAIN="gui/$(id -u)"

launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
if [[ "${1:-}" == "--uninstall" ]]; then
  rm -f "$PLIST"; echo "removed $LABEL"; exit 0
fi

cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$SCRIPT</string></array>
  <key>StartCalendarInterval</key>
  <dict><key>Weekday</key><integer>0</integer><key>Hour</key><integer>4</integer><key>Minute</key><integer>10</integer></dict>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>StandardOutPath</key><string>$LOGDIR/fitlocal-prod-backup.out.log</string>
  <key>StandardErrorPath</key><string>$LOGDIR/fitlocal-prod-backup.err.log</string>
</dict>
</plist>
EOF

plutil -lint "$PLIST" >/dev/null
launchctl bootstrap "$DOMAIN" "$PLIST"
# Not `launchctl list | grep -q`: with pipefail, grep -q exiting early makes
# launchctl die of SIGPIPE and the script report failure (exit 141) on success.
launchctl print "$DOMAIN/$LABEL" >/dev/null
echo "installed $LABEL (Sundays 04:10) -> $SCRIPT"
