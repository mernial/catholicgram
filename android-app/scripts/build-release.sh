#!/usr/bin/env bash
# 가톨릭그램 하이브리드 앱(android-app/) 정식 .aab 를 운영자 Mac 에서 만든다 → Play Console 에 업데이트로 올림 (2026-11-29)
# 쓰는 법 (터미널):  cd ~/catholicgram && git pull && bash android-app/scripts/build-release.sh
#   버전을 바꾸려면:  VERSION_CODE=5 VERSION_NAME=1.1.1 bash android-app/scripts/build-release.sh
# 들어가는 것: iCloud '가톨릭그램 관리자' 의 signing.keystore(+ signing-key-info.txt 비밀번호) · Firebase/google-services.json
# 서명 키·비밀번호는 읽기만 하고 화면에 보이거나 저장소에 들어가지 않는다. google-services.json 도 빌드 뒤 지운다.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
APP="$REPO/android-app"
ICLOUD="$HOME/Library/Mobile Documents/com~apple~CloudDocs/가톨릭그램 관리자"
VERSION_CODE="${VERSION_CODE:-4}"
VERSION_NAME="${VERSION_NAME:-1.1.0}"
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

say "① 서명 키 찾기 (iCloud '가톨릭그램 관리자' → 바탕화면 → 다운로드)"
KEYSTORE="${KEYSTORE:-}"
if [ -z "$KEYSTORE" ]; then
  for where in "$ICLOUD" "$HOME/Desktop" "$HOME/Downloads"; do
    KEYSTORE="$(find "$where" -maxdepth 4 -name 'signing.keystore' -size +0 -print 2>/dev/null | head -1 || true)"
    [ -n "$KEYSTORE" ] && break
  done
fi
[ -n "$KEYSTORE" ] && [ -f "$KEYSTORE" ] || { echo "signing.keystore 를 찾지 못했어요. iCloud '가톨릭그램 관리자' 폴더를 Finder 에서 한 번 열어 내려받은 뒤 다시 실행해 주세요."; exit 1; }
echo "서명 키: $KEYSTORE"
INFO="$(dirname "$KEYSTORE")/signing-key-info.txt"
field() { grep -i "^$1:" "$INFO" 2>/dev/null | head -1 | sed 's/^[^:]*:[[:space:]]*//' | tr -d '\r' || true; }
export CG_KEYSTORE="$KEYSTORE"
export CG_KEY_ALIAS="${KEY_ALIAS:-$( [ -f "$INFO" ] && field 'Key alias' )}"
CG_KEY_ALIAS="${CG_KEY_ALIAS:-my-key-alias}"
if [ -f "$INFO" ] && [ -n "$(field 'Key store password')" ]; then
  export CG_KEYSTORE_PASSWORD="$(field 'Key store password')" CG_KEY_PASSWORD="$(field 'Key password')"
  echo "비밀번호: signing-key-info.txt 에서 읽음 (화면에는 안 보여요)"
else
  read -r -s -p "키 저장소 비밀번호 (입력해도 안 보여요): " CG_KEYSTORE_PASSWORD; echo
  read -r -s -p "키 비밀번호 (같으면 그냥 엔터): " CG_KEY_PASSWORD; echo
  CG_KEY_PASSWORD="${CG_KEY_PASSWORD:-$CG_KEYSTORE_PASSWORD}"
  export CG_KEYSTORE_PASSWORD CG_KEY_PASSWORD
fi

say "② Firebase 설정 파일 (iCloud '가톨릭그램 관리자/Firebase/google-services.json')"
GS="$(find "$ICLOUD" -maxdepth 3 -name 'google-services*.json' -size +0 -print 2>/dev/null | head -1 || true)"
[ -n "$GS" ] || GS="$(find "$HOME/Downloads" "$HOME/Desktop" -maxdepth 2 -name 'google-services*.json' -size +0 -print 2>/dev/null | head -1 || true)"
[ -n "$GS" ] && grep -q '"project_info"' "$GS" || { echo "google-services.json 을 찾지 못했어요 (알림이 빠진 앱이 되므로 멈춰요). iCloud '가톨릭그램 관리자/Firebase' 에 넣어 주세요."; exit 1; }
cp "$GS" "$APP/app/google-services.json"
trap 'rm -f "$APP/app/google-services.json"' EXIT
echo "설정 파일: $GS"

say "③ Java·Android 도구 (예전 Play 앱 빌드 때 받은 것을 다시 씀 — 없으면 먼저 bash scripts/android-build.sh 를 한 번)"
BWHOME="$HOME/.bubblewrap"
export JAVA_HOME="$BWHOME/jdk/jdk-17.0.11+9/Contents/Home"
export ANDROID_HOME="$BWHOME/android_sdk" ANDROID_SDK_ROOT="$BWHOME/android_sdk"
[ -x "$JAVA_HOME/bin/java" ] || { echo "Java 가 없어요. 먼저  bash scripts/android-build.sh  를 한 번 실행해 도구를 받아 주세요 (중간에 멈춰도 됨)."; exit 1; }
SDKMANAGER="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
[ -x "$SDKMANAGER" ] || { echo "Android SDK 가 없어요. 먼저  bash scripts/android-build.sh  를 한 번 실행해 주세요."; exit 1; }
export PATH="$JAVA_HOME/bin:$PATH"
yes | "$SDKMANAGER" --licenses >/dev/null 2>&1 || true
"$SDKMANAGER" "platforms;android-36" "build-tools;36.0.0" "platform-tools" >/dev/null 2>&1 || true
echo "도구 준비됨"

say "④ 정식 앱 만들기 (버전 $VERSION_NAME, 코드 $VERSION_CODE) — 처음엔 5~10분"
cd "$APP"
chmod +x gradlew
./gradlew --no-daemon bundleRelease -PversionCode="$VERSION_CODE" -PversionName="$VERSION_NAME"
AAB="$APP/app/build/outputs/bundle/release/app-release.aab"
[ -f "$AAB" ] || { echo "앱 파일이 만들어지지 않았어요. 위의 글을 Claude 에게 보내 주세요."; exit 1; }

say "⑤ 결과 옮기기"
DEST="$ICLOUD/Play 업데이트"
mkdir -p "$DEST"
OUTFILE="$DEST/catholicgram-$VERSION_NAME-($VERSION_CODE)-hybrid.aab"
cp "$AAB" "$OUTFILE"
echo "완성: $OUTFILE"
echo "Play Console → 프로덕션 → 새 버전 만들기 → 이 파일을 올리면 됩니다."
open "$DEST" 2>/dev/null || true
