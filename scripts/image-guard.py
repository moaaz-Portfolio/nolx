#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""عامل فحص الصور: بيقرا سطر JSON من الـstdin ويرد بسطر JSON.

بيشتغل جوّه البوت كعملية واحدة طويلة العمر، عشان تحميل الموديلات يتم مرة
واحدة مش مع كل صورة. الطلب:

    {"id": 1, "path": "/abs/path.jpg"}

والرد:

    {"id": 1, "ok": true, "ms": 123,
     "views": [{"name": "full", "nsfw": {...}}, {"name": "center", "nsfw": {...}}],
     "max": {"porn": 0.93, "sexy": 0.03, "hentai": 0.03, "neutral": 0.01, "drawings": 0.0},
     "exposed": [{"class": "FEMALE_BREAST_EXPOSED", "score": 0.64, "view": "center"}]}

ليه أكتر من "منظر" (view)؟ لأن الاتنين فشلوا على صورة عريانة كاملة لما
اتفحصت كادر كامل: الشخص كان صغير في الكادر، والموديل شاف "منظر طبيعي".
قص المركز بيرجّع الشخص لحجمه الطبيعي، والدرجة بتطلع منه. الأرقام في
docs/IMAGE-FILTER.md.

مفيش أي شبكة هنا: الموديلين ملفات محلية.
"""
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_NSFW = os.path.join(HERE, "..", "models", "nsfw_mobilenet_v2_140.tflite")

# ترتيب المخرجات في موديل nsfw_model (GantMan/nsfw_model 1.2.0، MobileNetV2
# 140). الترتيب مقروء من class_labels.txt اللي جوه نفس الأرشيف.
NSFW_LABELS = ["drawings", "hentai", "neutral", "porn", "sexy"]

# المناظر: الكادر كامل، وقص مركزي ٦٠٪. القص هو اللي بيمسك الشخص اللي واقف
# بعيد أو الصورة العريضة.
VIEWS = [("full", 1.0), ("center", 0.6)]

# الأجزاء اللي وجودها مكشوف يعني عُري صريح. الموديل بيرجّع كمان نسخ
# _COVERED لنفس الأجزاء، ودي مش عُري.
EXPOSED_CLASSES = {
    "FEMALE_GENITALIA_EXPOSED",
    "MALE_GENITALIA_EXPOSED",
    "FEMALE_BREAST_EXPOSED",
    "BUTTOCKS_EXPOSED",
    "ANUS_EXPOSED",
}

# تحت كده النتيجة مش موثوقة (الموديل بيرجّع حاجات بدرجات منخفضة كتير).
EXPOSED_FLOOR = 0.30


def _log(msg):
    # الـstdout مخصص للردود بس. أي كلام تاني على stderr.
    sys.stderr.write("image-guard: %s\n" % msg)
    sys.stderr.flush()


def _load_nsfw(path):
    import numpy as np  # noqa: F401  (محتاجينه في المعالجة)
    import tflite_runtime.interpreter as tflite

    interp = tflite.Interpreter(model_path=path)
    interp.allocate_tensors()
    return {
        "interp": interp,
        "input": interp.get_input_details()[0],
        "output": interp.get_output_details()[0],
    }


def _load_nudenet():
    from nudenet import NudeDetector

    return NudeDetector()


def _views(im):
    """بيرجّع [(الاسم، الصورة المقصوصة)] — الكادر كامل + قص مركزي."""
    w, h = im.size
    out = [("full", im)]
    for name, frac in VIEWS[1:]:
        cw, ch = int(w * frac), int(h * frac)
        box = ((w - cw) // 2, (h - ch) // 2, (w + cw) // 2, (h + ch) // 2)
        out.append((name, im.crop(box)))
    return out


def _score_nsfw(model, im):
    import numpy as np
    from PIL import Image

    x = np.asarray(
        im.convert("RGB").resize((224, 224), Image.BICUBIC), dtype=np.float32
    )
    # الموديل مستني 0..1، مش 0..255. التجربة بالعكس طلعت درجات ملهاش معنى
    # (صورة عريانة كاملة طلعت drawings 0.446).
    x = (x / 255.0)[None]
    model["interp"].set_tensor(model["input"]["index"], x)
    model["interp"].invoke()
    out = model["interp"].get_tensor(model["output"]["index"])[0]
    return {label: float(v) for label, v in zip(NSFW_LABELS, out)}


def check(path, nsfw, nude):
    from PIL import Image

    t0 = time.time()
    im = Image.open(path)
    im.load()

    views = []
    best = {label: 0.0 for label in NSFW_LABELS}
    for name, crop in _views(im):
        scores = _score_nsfw(nsfw, crop)
        views.append({"name": name, "nsfw": scores})
        for label, v in scores.items():
            if v > best[label]:
                best[label] = v

    exposed = []
    for name, crop in _views(im):
        # NudeNet بياخد مسار صورة أو مصفوفة؛ الصور المقصوصة بتتحفظ في ملف مؤقت
        # عشان تتفحص بنفس الطريقة اللي اتقاست بيها بالظبط (نفس قراءة cv2).
        tmp = None
        target = crop
        if name != "full":
            import tempfile

            w, h = crop.size
            target = crop.resize((max(w, 640), max(h, 640)), Image.BICUBIC)
            tmp = tempfile.NamedTemporaryFile(suffix=".png", delete=False)
            target.save(tmp.name, format="PNG")
            tmp.close()
            src = tmp.name
        else:
            src = path
        try:
            detections = nude.detect(src)
        finally:
            if tmp is not None:
                try:
                    os.unlink(tmp.name)
                except OSError:
                    pass
        for det in detections:
            if det.get("class") in EXPOSED_CLASSES and det.get("score", 0) >= EXPOSED_FLOOR:
                exposed.append(
                    {
                        "class": det["class"],
                        "score": round(float(det["score"]), 4),
                        "view": name,
                    }
                )

    return {
        "ok": True,
        "ms": int((time.time() - t0) * 1000),
        "views": views,
        "max": {k: round(v, 4) for k, v in best.items()},
        "exposed": exposed,
    }


def main():
    nsfw_path = os.environ.get("IMAGE_GUARD_NSFW_MODEL", DEFAULT_NSFW)
    if not os.path.exists(nsfw_path):
        print(json.dumps({"ok": False, "error": "موديل NSFW مش موجود: %s" % nsfw_path}), flush=True)
        return 2
    try:
        nsfw = _load_nsfw(nsfw_path)
        nude = _load_nudenet()
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": "تحميل الموديلات فشل: %s" % exc}), flush=True)
        return 2

    print(json.dumps({"ok": True, "ready": True}), flush=True)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError as exc:
            print(json.dumps({"ok": False, "error": "طلب مش JSON: %s" % exc}), flush=True)
            continue
        if req.get("stop"):
            break
        path = req.get("path")
        rid = req.get("id")
        if not path or not os.path.exists(path):
            print(json.dumps({"id": rid, "ok": False, "error": "مفيش ملف: %s" % path}), flush=True)
            continue
        try:
            res = check(path, nsfw, nude)
        except Exception as exc:  # noqa: BLE001
            print(json.dumps({"id": rid, "ok": False, "error": "فحص فشل: %s" % exc}), flush=True)
            continue
        res["id"] = rid
        print(json.dumps(res), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
