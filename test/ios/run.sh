#!/bin/bash
# Runs the app of app.sh in the simulator, with a real media server on this computer.
# NET=tcp: as in a network without UDP.
set -eo pipefail
here=$(cd "$(dirname "$0")" && pwd)
app=${RUNNER_TEMP:-/tmp}/CallTest.app
HOMEBREW_NO_AUTO_UPDATE=1 brew install --quiet livekit
force=false; [ "$NET" = tcp ] && force=true
livekit-server --dev --config-body "rtc: {tcp_port: 7881, force_tcp: $force}" > media.log 2>&1 &
sudo tcpdump -i lo0 -nn -l 'tcp port 7881 and tcp[tcpflags] & tcp-push != 0' > net.log 2> /dev/null & # the size of the first packets
node "$here/server.mjs" > server.log 2>&1 &
trap 'sudo pkill tcpdump; kill $(jobs -p) 2>/dev/null || true' EXIT
UDID=$(xcrun simctl list devices available -j | node -p "Object.entries(JSON.parse(require('fs').readFileSync(0)).devices).filter(([k]) => k.includes('iOS-18')).flatMap(([, d]) => d).filter((d) => d.name.startsWith('iPhone')).at(-1).udid")
xcrun simctl boot "$UDID" && xcrun simctl bootstatus "$UDID" > /dev/null
echo "simulator started after $SECONDS s"
for _ in $(seq 6); do [ "$(sysctl -n vm.loadavg | awk '{print int($2)}')" -lt 6 ] && break; sleep 10; done # a new simulator is busy with itself
echo "calm after $SECONDS s, load $(sysctl -n vm.loadavg)"
id=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Info.plist")
xcrun simctl install booted "$app"
xcrun simctl privacy booted grant microphone "$id"
for start in 1 2 3 4; do
  echo "start $start after $SECONDS s"
  xcrun simctl launch --terminate-running-process booted "$id"
  for _ in $(seq 100); do [ "$(grep -cE '^(done|FAILED)' server.log)" = $start ] && break; sleep 1; done
  [ "$(grep -cE '^(done|FAILED)' server.log)" = $start ] || break
done
ls -t ~/Library/Logs/DiagnosticReports 2>/dev/null | grep CallTest || echo 'no crash'
cat server.log; tail -30 media.log | cut -c1-400
echo 'packets to the media server over TCP:'; grep -E '> [0-9a-f.:]+\.7881:' net.log | head -12 || true
ways=$(grep 'selected ICE candidate pair' media.log | grep '"participant": "ali"' | grep -oE '"localProtocol": "[a-z]+"' | sort -u || true); echo "connected with $ways"
xcrun simctl spawn booted log show --last 2m --style compact --predicate 'process == "CallTest" AND (eventMessage CONTAINS "AmarWave" OR eventMessage CONTAINS "auto-config" OR eventMessage CONTAINS[c] "fatal")' | tail -40
xcrun simctl spawn booted log show --last 3m --style compact --predicate 'process == "CallTest" AND (messageType == error OR messageType == fault OR subsystem BEGINSWITH "com.facebook")' | cut -c1-300 | tail -40
[ "$(grep -c '^done' server.log)" = 4 ]
[ "$(grep -c '^state connected' server.log)" = 8 ]
[ "$(grep -c '^ended: hung up' server.log)" = 8 ]
[ "$ways" = "\"localProtocol\": \"${NET:-udp}\"" ]
echo ALL PASSED
