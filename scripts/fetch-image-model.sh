#!/usr/bin/env bash
# تنزيل موديل فلتر الصور (nsfw_model 1.2.0، MobileNetV2 140) مكانه في models/.
#
# ليه مش في جيت: ١٧ ميجا بايت باينري في ريبو عام، بيتغير مرة في العمر.
# التنزيل بيحصل مرة واحدة وبيتحفظ في كاش الـActions مع باقي الحالة.
#
# الموديل ده هو نفس اللي nsfwjs بيستخدمه، بس بصيغة tflite عشان يشتغل من
# بايثون في نفس عملية NudeNet — من غير ما نضيف تينسورفلو كامل ولا Node.
set -euo pipefail
cd "$(dirname "$0")/.."

URL="https://github.com/GantMan/nsfw_model/releases/download/1.2.0/mobilenet_v2_140_224.1.zip"
WANT="380f98f7685f9d8a386f8cc595b6dfcb972989aae3d1b8b270d3a4a5b96fab40"
OUT="models/nsfw_mobilenet_v2_140.tflite"

mkdir -p models
if [ -f "$OUT" ] && [ "$(sha256sum "$OUT" | cut -d' ' -f1)" = "$WANT" ]; then
  echo "الموديل موجود وبصمته صح"
  exit 0
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
curl -fsSL -o "$TMP/m.zip" "$URL"
unzip -q "$TMP/m.zip" -d "$TMP"
cp "$TMP/mobilenet_v2_140_224/saved_model.tflite" "$OUT"

GOT="$(sha256sum "$OUT" | cut -d' ' -f1)"
if [ "$GOT" != "$WANT" ]; then
  echo "بصمة الموديل غلط: $GOT" >&2
  rm -f "$OUT"
  exit 1
fi
echo "الموديل اتنزّل: $OUT"
