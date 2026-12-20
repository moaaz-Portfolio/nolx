#!/usr/bin/env bash
# حالة البوت بين التشغيلات: data (قاعدة البيانات) + profiles (بروفايل المتصفح)
# + wa-auth (جلسة واتساب). الملفات دي بتتحزم في state.tar.gz، بتتشفر في
# state.enc، والكاش بيحفظ state.enc بس.
#
# الاستخدام: bash scripts/state-cache.sh pack | unpack | list
#
# تحذير مهم: GitHub Actions بيحسب "نسخة" الكاش من قايمة المسارات اللي في
# خطوة الكاش. أي تغيير في القايمة (أو في ترتيبها) بيخلي الكاشات القديمة
# مش بتتطابق خالص — مش بترجع أقدم نسخة، بترجع ولا حاجة. عشان كده القايمة
# هنا وفي الوركفلو لازم تفضل هي هي.
set -euo pipefail

# ترتيب المسارات جزء من هوية الكاش — متغيّرهوش
STATE_PATHS=(data profiles wa-auth)
ARCHIVE=state.tar.gz
ENC=state.enc

die() { echo "::error::$*" >&2; exit 1; }

require_key() {
  if [ -z "${STATE_CACHE_KEY:-}" ]; then
    die "STATE_CACHE_KEY مش موجود — مش هكتب ولا هقرا حالة من غير تشفير"
  fi
}

pack() {
  require_key
  mkdir -p "${STATE_PATHS[@]}"
  # قاعدة بيانات اتلقت تالفة في التشغيل ده (اتنقلت لـ *.corrupt-<وقت>): الملف
  # التالف بيتساب بره الأرشيف — بنحفظ الحالة الجديدة النضيفة (قاعدة جديدة +
  # بروفايلات + جلسة واتساب) والملف التالف بيفضل على الديسك للمراجعة. كده
  # مفيش حلقة: التشغيل الجاي بيلاقي حالة سليمة.
  local corrupt
  corrupt=$(compgen -G "data/*.corrupt-*" || true)
  if [ -n "$corrupt" ]; then
    echo "::warning::قاعدة بيانات تالفة في التشغيل ده ($corrupt) — اتنقلت، وبتتساب بره الحالة المحفوظة"
  fi
  tar -czf "$ARCHIVE" --exclude='*.corrupt-*' "${STATE_PATHS[@]}"
  # أحجام المكوّنات في اللوج: عشان يبان إيه اللي كبر وإيه اللي ناقص
  du -sh "${STATE_PATHS[@]}" || true
  openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -in "$ARCHIVE" -out "$ENC" -pass env:STATE_CACHE_KEY
  rm -f "$ARCHIVE"
  ls -l "$ENC"
  echo "state packed and encrypted"
}

unpack() {
  if [ -f "$ENC" ]; then
    require_key
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in "$ENC" -out "$ARCHIVE" -pass env:STATE_CACHE_KEY
    tar -xzf "$ARCHIVE"
    rm -f "$ENC" "$ARCHIVE"
    echo "state decrypted and unpacked"
    return 0
  fi
  # كاش قديم كان محفوظ من غير تشفير: الملفات أصلاً مفكوكة في مكانها
  if [ -d data ] || [ -d wa-auth ] || [ -d profiles ]; then
    echo "::warning::كاش قديم من غير تشفير — الملفات مفكوكة أصلاً، والتشغيل ده هيحفظ نسخة مشفرة"
    return 0
  fi
  echo "::warning::مفيش حالة محفوظة — التشغيل ده هيبدأ من الأول"
}

list() {
  if [ -f "$ENC" ]; then
    require_key
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in "$ENC" -pass env:STATE_CACHE_KEY | tar -tzf -
    return 0
  fi
  tar -tzf "$ARCHIVE"
}

case "${1:-}" in
  pack) pack ;;
  unpack) unpack ;;
  list) list ;;
  *) die "استخدم: pack | unpack | list" ;;
esac
