#!/bin/sh
# Creates an isolated Paseo instance in .paseo-dev/ and installs this plugin into it.
# Safe to run again.
set -eu
cd "$(dirname "$0")/.."
unset PASEO_HOST
home="$PWD/.paseo-dev"
paseo="$PWD/node_modules/.bin/paseo"

# Settings are written once, so later manual changes are kept.
if [ ! -f "$home/config.json" ]; then
  set_config() { "$paseo" daemon config set "$1" "$2" --home "$home" >/dev/null; }
  set_config daemon.listen 127.0.0.1:6790
  set_config daemon.relay.enabled false
  set_config features.webUi.enabled true
  set_config features.dictation.enabled false
  set_config features.voiceMode.enabled false
  set_config pluginsEnabled true
fi

"$paseo" daemon start --home "$home"
if "$paseo" plugin ls --home "$home" | grep -q '^waypoint '; then
  "$paseo" plugin reload waypoint --home "$home"
else
  "$paseo" plugin install "$PWD" --home "$home"
fi
echo "Open http://127.0.0.1:6790"
