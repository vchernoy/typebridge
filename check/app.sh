#!/bin/bash
# The built app, typed into through macOS itself: Latin letters, ⌘E, Latin letters again, then copy.
(cd app && npx vite preview --port 8124 --strictPort >/dev/null 2>&1 &) ; sleep 6
sys() { osascript -e "tell application \"System Events\" to $1"; }
try() { local app="$1"; shift
  "$@" "http://localhost:8124/editor.html" >/dev/null 2>&1 & sleep 14
  osascript -e "tell application \"$app\" to activate"; sleep 3
  printf 'before' | pbcopy -pboard find
  sys 'key code 53'; sleep 2 # Escape: Focus mode, which puts the caret in the text
  sys 'keystroke "a" using {command down}'; sleep 1
  sys 'keystroke "privet"'; sleep 1; sys 'keystroke "e" using {command down}'; sleep 1
  sys 'keystroke " privet"'; sleep 1; sys 'keystroke "e" using {command down}'; sleep 1; sys 'keystroke " mir"'; sleep 1
  sys 'keystroke "a" using {command down}'; sleep 1; sys 'keystroke "c" using {command down}'; sleep 1
  echo "RESULT $app text=[$(LC_ALL=en_US.UTF-8 pbpaste | head -c 200 | tr '\n' '|')] find=[$(pbpaste -pboard find)]"
}
try Safari open -a Safari
try "Google Chrome" "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --no-first-run --no-default-browser-check --user-data-dir="$PWD/chrome"
mkdir -p ff; printf 'user_pref("browser.shell.checkDefaultBrowser", false);\nuser_pref("browser.aboutwelcome.enabled", false);\nuser_pref("datareporting.policy.dataSubmissionEnabled", false);\nuser_pref("browser.startup.homepage_override.mstone", "ignore");\nuser_pref("termsofuse.bypassNotification", true);\n' > ff/user.js
try Firefox /Applications/Firefox.app/Contents/MacOS/firefox -profile "$PWD/ff"
