"""
push.py
إرسال الإشعارات (Web Push) للأجهزة.
- مفاتيح VAPID تتصنع وحدها أول مرة وتتخزن في vapid_private.pem (ما تشاركيهاش!)
- نصوص الإشعارات بالعربية والفرنسية والإنجليزية
"""
import base64
import functools
import json
import os
import sqlite3
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from py_vapid import Vapid
from pywebpush import WebPushException, webpush

KEY_FILE = Path(__file__).parent / "vapid_private.pem"
# عنوان تواصل يطلبو معيار Web Push. بدليه بإيميلك الحقيقي قبل النشر.
VAPID_SUB = os.environ.get("DIACARE_VAPID_SUB", "mailto:diacare@example.com")

REMINDER_NOTE_EN = "Already taken? Check your log before dosing again."

# كل رسالة = (العنوان، النص)
MESSAGES = {
    "en": {
        "glucose": ("Time to check your glucose", "Measure and log your reading."),
        "rapid":   ("Time for rapid-acting insulin", REMINDER_NOTE_EN),
        "basal":   ("Time for basal insulin", REMINDER_NOTE_EN),
        "recheck": ("Recheck your glucose", "15 minutes have passed since your low reading."),
        "test":    ("DiaCare", "Notifications are working on this device."),
    },
    "fr": {
        "glucose": ("C’est l’heure de mesurer votre glycémie", "Mesurez et enregistrez votre résultat."),
        "rapid":   ("Heure de l’insuline rapide", "Déjà faite ? Vérifiez votre journal avant de refaire une injection."),
        "basal":   ("Heure de l’insuline basale", "Déjà faite ? Vérifiez votre journal avant de refaire une injection."),
        "recheck": ("Contrôlez à nouveau votre glycémie", "15 minutes se sont écoulées depuis votre hypoglycémie."),
        "test":    ("DiaCare", "Les notifications fonctionnent sur cet appareil."),
    },
    "ar": {
        "glucose": ("وقت قياس السكر", "قِس السكر وسجّل النتيجة."),
        "rapid":   ("وقت الأنسولين السريع", "هل أخذته؟ راجع السجل قبل أن تأخذ جرعة أخرى."),
        "basal":   ("وقت الأنسولين القاعدي", "هل أخذته؟ راجع السجل قبل أن تأخذ جرعة أخرى."),
        "recheck": ("أعد قياس السكر", "مرّت 15 دقيقة منذ قياسك المنخفض."),
        "test":    ("DiaCare", "الإشعارات تعمل على هذا الجهاز."),
    },
}


@functools.lru_cache(maxsize=1)
def _vapid() -> Vapid:
    if not KEY_FILE.exists():
        v = Vapid()
        v.generate_keys()
        v.save_key(str(KEY_FILE))
    return Vapid.from_file(str(KEY_FILE))


def public_key() -> str:
    """المفتاح العمومي اللي يحتاجو المتصفح باش يشترك."""
    raw = _vapid().public_key.public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def send_to_user(conn: sqlite3.Connection, user_id: int, lang: str, kind: str,
                 tag: str, hash: str = "") -> int:
    """يبعث إشعار لكل أجهزة المستعمل. يرجع عدد الأجهزة اللي وصلها."""
    title, body = MESSAGES.get(lang, MESSAGES["en"])[kind]
    payload = json.dumps({"title": title, "body": body, "tag": tag, "hash": hash})

    subs = conn.execute(
        "SELECT id, endpoint, p256dh, auth FROM push_subs WHERE user_id = ?", (user_id,)
    ).fetchall()

    delivered = 0
    for sub in subs:
        try:
            webpush(
                subscription_info={
                    "endpoint": sub["endpoint"],
                    "keys": {"p256dh": sub["p256dh"], "auth": sub["auth"]},
                },
                data=payload,
                vapid_private_key=_vapid(),
                vapid_claims={"sub": VAPID_SUB},      # قاموس جديد في كل مرة (المكتبة تعدّل فيه)
                ttl=3600,                              # إذا الجهاز مطفي، نحاولو ساعة
                headers={"Urgency": "high"},           # أولوية عالية (يوصل حتى في وضع التوفير)
                timeout=10,
            )
            delivered += 1
        except WebPushException as e:
            status = e.response.status_code if e.response is not None else None
            if status in (404, 410):                  # الاشتراك انتهى: نمسحوه
                conn.execute("DELETE FROM push_subs WHERE id = ?", (sub["id"],))
                conn.commit()
            else:
                print("push failed:", e)
        except Exception as e:                        # مثلا مشكل في الشبكة
            print("push error:", e)
    return delivered