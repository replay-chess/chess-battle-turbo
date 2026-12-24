#!/usr/bin/env bash
# Creates the emulator "rc_phone" once: 1080 x 2400, 420 dpi, Android 17 (API 37), without a window or a device frame.
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
home="${ANDROID_AVD_HOME:-$HOME/.android/avd}"
image="system-images/android-37.0/google_apis/arm64-v8a"
if [ -f "$home/rc_phone.ini" ]; then exit 0; fi
if [ ! -d "$ANDROID_HOME/$image" ]; then
  echo "Missing: $image. Install it with: android --sdk=$ANDROID_HOME sdk install $image" >&2
  exit 1
fi
mkdir -p "$home/rc_phone.avd"
cat > "$home/rc_phone.avd/config.ini" <<INI
AvdId=rc_phone
PlayStore.enabled=false
abi.type=arm64-v8a
avd.ini.displayname=ReplayChess phone
avd.ini.encoding=UTF-8
disk.dataPartition.size=6G
fastboot.forceColdBoot=yes
hw.accelerometer=yes
hw.audioInput=no
hw.battery=yes
hw.camera.back=none
hw.camera.front=none
hw.cpu.arch=arm64
hw.cpu.ncore=4
hw.gpu.enabled=yes
hw.gpu.mode=host
hw.keyboard=yes
hw.lcd.density=420
hw.lcd.height=2400
hw.lcd.width=1080
hw.mainKeys=no
hw.ramSize=2560
image.sysdir.1=$image/
showDeviceFrame=no
tag.display=Google APIs
tag.id=google_apis
target=android-37.0
INI
cat > "$home/rc_phone.ini" <<INI
avd.ini.encoding=UTF-8
path=$home/rc_phone.avd
path.rel=avd/rc_phone.avd
target=android-37.0
INI
echo "Created rc_phone"
