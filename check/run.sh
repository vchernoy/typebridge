#!/bin/bash
# Real key presses through macOS, so a browser's own menu shortcut can compete with the page.
python3 check/server.py & sleep 2
key() { osascript -e "tell application \"System Events\" to keystroke \"$1\" using $2" || echo "osascript failed"; }
findboard() { pbpaste -pboard find 2>/dev/null; }
note() { echo "$*" | tee -a keys.log; }
try() { # browser label, mode, opener...
  local app="$1" b="$2" mode="$3"; shift 3
  printf 'before' | pbcopy -pboard find
  "$@" "http://127.0.0.1:8123/?b=$b&mode=$mode" >/dev/null 2>&1 &
  sleep 12
  osascript -e "tell application \"$app\" to activate"; sleep 3
  note "$b $mode front=$(osascript -e 'tell application "System Events" to get name of first process whose frontmost is true')"
  key e "{command down}"; sleep 2
  note "$b $mode find-pasteboard=[$(findboard)]"
  screencapture -x "shot-$b-$mode.png"
  key x "{shift down}"; sleep 1
}
defaults write com.apple.Safari ShowFavoritesUnderSmartSearchField -bool false 2>/dev/null
for mode in native prevent; do try Safari safari $mode open -a Safari; done
C="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
for mode in native prevent; do try "Google Chrome" chrome $mode "$C" --no-first-run --no-default-browser-check --user-data-dir="$PWD/chrome"; done
mkdir -p ff; cat > ff/user.js <<'P'
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("browser.aboutwelcome.enabled", false);
user_pref("datareporting.policy.dataSubmissionEnabled", false);
user_pref("browser.startup.homepage_override.mstone", "ignore");
user_pref("termsofuse.bypassNotification", true);
P
F=/Applications/Firefox.app/Contents/MacOS/firefox
for mode in native prevent; do try Firefox firefox $mode "$F" -profile "$PWD/ff" -new-window; done
echo ==== ; cat keys.log; sw_vers
