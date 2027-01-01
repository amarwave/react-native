#!/bin/bash
# Builds a new app with this package: app.sh simulator, or app.sh iphone.
set -eo pipefail
here=$(cd "$(dirname "$0")" && pwd)
pack=$(cd "$here/../.." && npm pack --silent --pack-destination "${RUNNER_TEMP:-/tmp}")
cd "${RUNNER_TEMP:-/tmp}"
npx --yes @react-native-community/cli@20.0.0 init CallTest --version 0.83.10 --skip-install --skip-git-init
cd CallTest
npm install --no-audit --no-fund "../$pack" @livekit/react-native@^3.2.0 @livekit/react-native-webrtc@^150.2.0 livekit-client@^2.26.3
[ "$VERSION" = old ] && npm install --no-audit --no-fund amarwave-react-native@1.9.0
grep -c smallFirstPacket node_modules/amarwave-react-native/ios/AmarWaveCall.m || true
cp "$here/app.js" index.js
plist=ios/CallTest/Info.plist
/usr/libexec/PlistBuddy -c 'Add :UIBackgroundModes array' -c 'Add :UIBackgroundModes:0 string audio' -c 'Add :UIBackgroundModes:1 string voip' \
  -c 'Add :NSMicrophoneUsageDescription string calls' -c 'Add :NSCameraUsageDescription string calls' $plist
sed -i '' -e 's/^import UIKit/import UIKit\
import livekit_react_native/' -e 's/let delegate = ReactNativeDelegate()/LivekitReactNative.setup()\
    Finger.shared.start()\
    let delegate = ReactNativeDelegate()/' ios/CallTest/AppDelegate.swift
cat "$here/Finger.swift" >> ios/CallTest/AppDelegate.swift
printf "source 'https://github.com/livekit/podspecs.git'\nsource 'https://cdn.cocoapods.org/'\n" | cat - ios/Podfile > Podfile.new && mv Podfile.new ios/Podfile
export RCT_USE_RN_DEP=1 RCT_USE_PREBUILT_RNCORE=1 # React Native itself is built already
(cd ios && pod install)
build() { xcodebuild -workspace ios/CallTest.xcworkspace -scheme CallTest -configuration Release -derivedDataPath "build-$1" -destination "$2" ARCHS=arm64 CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO -quiet > "build-$1.log" 2>&1 || { grep -E 'error:|FAILED' "build-$1.log" | head -40; tail -40 "build-$1.log"; exit 1; }; grep -E 'amarwave-react-native/ios.*warning:' "build-$1.log" | sort -u || true; echo "built for $1"; }
if [ "$1" = iphone ]; then build iphone "generic/platform=iOS"; else build simulator "generic/platform=iOS Simulator"; fi
