"""
reminders.py
المجدول: كل 30 ثانية يشوف التذكيرات المستحقة ويبعث الإشعارات.

القواعد:
- يبعث التذكير في وقته (بتوقيت المستعمل).
- إذا المريض سجّل القياس/الجرعة قبل التذكير بـ30 دقيقة أو بعده، ما يبعثش (ولا يعاود).
- إذا ما سجّلش، يعاود كل 15 دقيقة، 3 مرات كحد أقصى.
- بعد 90 دقيقة من الوقت، التذكير يتهمل (ما يبعثش حاجة قديمة).
"""
import asyncio
import time
from datetime import datetime, timedelta, time as dtime
from zoneinfo import ZoneInfo

from database import connect
from push import send_to_user

CHECK_EVERY_SEC = 30
WINDOW_MIN = 90          # نافذة صلاحية التذكير
REPEAT_MIN = 15          # المدة بين كل تذكير والتالي
MAX_SENDS = 3            # أقصى عدد إرسالات في اليوم لنفس التذكير
EARLY_MIN = 30           # إدخال مبكر يُحسب كافي
RECHECK_STALE_MIN = 30   # إشعار "أعد القياس" يتهمل إذا تأخر أكثر من هذا


def _zone(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except Exception:
        return ZoneInfo("UTC")


def due_schedule(at: str, now_ms: int, tz: ZoneInfo):
    """يرجع (وقت التذكير بالميلي ثانية، تاريخ اليوم) إذا نحن داخل نافذته، وإلا None."""
    now_local = datetime.fromtimestamp(now_ms / 1000, tz)
    hour, minute = int(at[:2]), int(at[3:])
    for days_back in (0, 1):                  # اليوم، وأمس (لتذكير قرب منتصف الليل)
        day = now_local.date() - timedelta(days=days_back)
        sched_ms = int(datetime.combine(day, dtime(hour, minute), tzinfo=tz).timestamp() * 1000)
        if sched_ms <= now_ms < sched_ms + WINDOW_MIN * 60_000:
            return sched_ms, day.isoformat()
    return None


def already_logged(conn, row, sched_ms: int) -> bool:
    """واش المريض سجّل القياس أو الجرعة؟"""
    since = sched_ms - EARLY_MIN * 60_000
    if row["kind"] == "glucose":
        found = conn.execute(
            "SELECT 1 FROM readings WHERE user_id = ? AND time >= ? LIMIT 1",
            (row["user_id"], since)).fetchone()
    else:
        dose_type = "Rapid" if row["kind"] == "rapid" else "Basal"
        found = conn.execute(
            "SELECT 1 FROM doses WHERE user_id = ? AND type = ? AND time >= ? LIMIT 1",
            (row["user_id"], dose_type, since)).fetchone()
    return found is not None


def process_reminders(conn, now_ms: int) -> None:
    rows = conn.execute(
        "SELECT r.*, u.tz, u.lang FROM reminders r "
        "JOIN users u ON u.id = r.user_id WHERE r.enabled = 1"
    ).fetchall()

    for r in rows:
        due = due_schedule(r["at"], now_ms, _zone(r["tz"]))
        if due is None:
            continue
        sched_ms, day = due

        sent = r["sent_count"] if r["sent_date"] == day else 0
        if sent >= MAX_SENDS or now_ms < sched_ms + sent * REPEAT_MIN * 60_000:
            continue

        if already_logged(conn, r, sched_ms):
            # سجّل: نغلقو التذكير لهذا اليوم
            conn.execute("UPDATE reminders SET sent_date = ?, sent_count = ? WHERE id = ?",
                         (day, MAX_SENDS, r["id"]))
            conn.commit()
            continue

        target = "#scan" if r["kind"] == "glucose" else "#insulin"
        delivered = send_to_user(conn, r["user_id"], r["lang"], r["kind"],
                                 tag=f"reminder-{r['id']}", hash=target)
        if delivered:                          # إذا ما كاينش جهاز مشترك، ما نحسبوهاش
            conn.execute("UPDATE reminders SET sent_date = ?, sent_count = ? WHERE id = ?",
                         (day, sent + 1, r["id"]))
            conn.commit()


def process_oneshots(conn, now_ms: int) -> None:
    rows = conn.execute(
        "SELECT o.*, u.lang FROM oneshots o JOIN users u ON u.id = o.user_id WHERE o.due <= ?",
        (now_ms,)).fetchall()
    for o in rows:
        if now_ms - o["due"] <= RECHECK_STALE_MIN * 60_000:
            send_to_user(conn, o["user_id"], o["lang"], o["kind"],
                         tag=f"oneshot-{o['id']}", hash="#scan")
        conn.execute("DELETE FROM oneshots WHERE id = ?", (o["id"],))
        conn.commit()


def tick(now_ms: int | None = None) -> None:
    conn = connect()
    try:
        now_ms = now_ms or int(time.time() * 1000)
        process_oneshots(conn, now_ms)
        process_reminders(conn, now_ms)
    finally:
        conn.close()


async def reminder_loop() -> None:
    """حلقة تخدم طول ما الخادم يخدم."""
    while True:
        try:
            await asyncio.to_thread(tick)      # في thread منفصل باش ما يوقفش الخادم
        except Exception as e:
            print("reminder loop error:", e)
        await asyncio.sleep(CHECK_EVERY_SEC)