"""
main.py
المسارات (endpoints) تاع الـAPI.
التشغيل:  uvicorn main:app --reload
التجربة:  http://127.0.0.1:8000  (الواجهة + الـAPI معا)
الوثائق:  http://127.0.0.1:8000/docs

رسائل الأخطاء ترجع كأكواد (مثلا "wrong_credentials") والواجهة تترجمها.
"""
import asyncio
import csv
import io
import math
import random
import sqlite3
import time
from contextlib import asynccontextmanager
from datetime import datetime
from zoneinfo import ZoneInfo

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from fastapi.staticfiles import StaticFiles

from database import BASE_DIR, UPLOADS_DIR, get_db, init_db, load_foods
from ocr import (OcrError, _local_ocr, extract_meter_reading,
                 normalize_image_name, save_uploaded_image, to_mgdl)
from push import public_key, send_to_user
from reminders import reminder_loop
from schemas import (BulkIn, Context, DoseIn, LoginIn, MealIn, PushEndpointIn,
                     PushSubIn, ReadingIn, ReadingUpdateIn, ReminderIn,
                     ReminderToggle, SettingsIn, SignupIn)
from security import create_token, hash_password, read_token, verify_password

DAY_MS = 86_400_000
MAX_REMINDERS = 20
RECHECK_AFTER_MS = 15 * 60_000          # أعد القياس بعد 15 دقيقة من الهبوط
HYPO_LIMIT = 70                         # تحت هذا الرقم = هبوط (mg/dL)
CONTEXT_ORDER = ("fasting", "before", "after", "bedtime")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # يتنفذ مرة وحدة كي يبدا الخادم
    init_db()
    load_foods()
    public_key()                                        # يصنع مفاتيح الإشعارات إذا ما كانوش
    asyncio.create_task(asyncio.to_thread(_local_ocr))  # تحضير نموذج القراءة المحلي مسبقا
    scheduler = asyncio.create_task(reminder_loop())    # مجدول التذكيرات
    yield
    scheduler.cancel()


app = FastAPI(title="DiaCare API", lifespan=lifespan)

# نسمحو للواجهة تكلم الخادم من الكمبيوتر ومن التلفون (شبكة البيت)
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"http://(127\.0\.0\.1|localhost|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?",
    allow_methods=["*"],
    allow_headers=["*"],
)

bearer = HTTPBearer(auto_error=False)

# نستعملو هاد الهاش كي الإيميل ما يكونش موجود، باش الوقت يبقى نفسو
DUMMY_HASH = hash_password("dummy-password")


def now_ms() -> int:
    return int(time.time() * 1000)


# ---------- من هو المستعمل؟ ----------
def current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
    db: sqlite3.Connection = Depends(get_db),
):
    user_id = read_token(credentials.credentials) if credentials else None
    row = None
    if user_id is not None:
        row = db.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    if row is None:
        raise HTTPException(401, "session_expired")
    return row


def profile(user) -> dict:
    return {
        "name": user["name"],
        "email": user["email"],
        "unit": user["unit"],
        "low": user["low"],
        "high": user["high"],
        "ramadan": bool(user["ramadan"]),
        "lang": user["lang"],
        "tz": user["tz"],
    }


def _resolve_reading_values(
    value: int | None,
    display_value: float | None,
    display_unit: str,
) -> tuple[int, float | None, str]:
    if display_value is not None and display_unit in ("mg", "mmol"):
        value_mgdl = to_mgdl(display_value, display_unit)
        clean_display = round(display_value, 1) if display_unit == "mmol" else float(round(display_value))
        clean_unit = display_unit
    elif value is not None:
        value_mgdl = value
        clean_display = float(round(display_value, 1)) if display_value is not None else None
        clean_unit = display_unit
    else:
        raise HTTPException(422, "bad_values")

    if not 20 <= value_mgdl <= 600:
        raise HTTPException(422, "bad_values")
    return value_mgdl, clean_display, clean_unit


def _insert_reading(
    db: sqlite3.Connection,
    user_id: int,
    t: int,
    value_mgdl: int,
    context: str,
    meal: str,
    display_value: float | None,
    display_unit: str,
    image_name: str,
    notes: str = "",
    ocr_engine: str = "",
    ocr_confidence: float | None = None,
) -> dict:
    """يحفظ قياس السكر ويدير تذكير إعادة الفحص عند الهبوط."""
    cursor = db.execute(
        "INSERT INTO readings "
        "(user_id, time, value, context, meal, display_value, display_unit, image_path, notes, ocr_engine, ocr_confidence) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            user_id,
            t,
            value_mgdl,
            context,
            meal,
            display_value,
            display_unit,
            image_name,
            notes,
            ocr_engine,
            ocr_confidence,
        ),
    )

    # قياس جديد يلغي أي "أعد القياس" قديم. وإذا هبوط، نبرمجو تذكير بعد 15 دقيقة.
    db.execute("DELETE FROM oneshots WHERE user_id = ?", (user_id,))
    recheck = False
    has_device = db.execute(
        "SELECT 1 FROM push_subs WHERE user_id = ? LIMIT 1", (user_id,)).fetchone()
    if value_mgdl < HYPO_LIMIT and has_device:
        db.execute("INSERT INTO oneshots (user_id, due, kind) VALUES (?, ?, 'recheck')",
                   (user_id, t + RECHECK_AFTER_MS))
        recheck = True
    db.commit()

    return {
        "id": cursor.lastrowid,
        "time": t,
        "value": value_mgdl,
        "context": context,
        "meal": meal,
        "display_value": display_value,
        "display_unit": display_unit,
        "image_path": image_name,
        "notes": notes,
        "ocr_engine": ocr_engine,
        "ocr_confidence": ocr_confidence,
        "recheck": recheck,
    }


def _compute_analytics(db: sqlite3.Connection, user, days: int) -> dict:
    since = now_ms() - days * DAY_MS
    readings = [
        dict(r)
        for r in db.execute(
            "SELECT id, time, value, context, meal, display_value, display_unit "
            "FROM readings WHERE user_id = ? AND time > ? ORDER BY time",
            (user["id"], since),
        ).fetchall()
    ]
    doses = db.execute(
        "SELECT type, units FROM doses WHERE user_id = ? AND time > ?",
        (user["id"], since),
    ).fetchall()
    meals = db.execute(
        "SELECT carbs FROM meals WHERE user_id = ? AND time > ?",
        (user["id"], since),
    ).fetchall()

    low_target = user["low"]
    high_target = user["high"]

    try:
        tz = ZoneInfo(user["tz"])
    except Exception:
        tz = ZoneInfo("UTC")

    rapid_units = round(sum(d["units"] for d in doses if d["type"] == "Rapid"), 1)
    basal_units = round(sum(d["units"] for d in doses if d["type"] == "Basal"), 1)
    total_carbs = sum(m["carbs"] for m in meals)

    if not readings:
        return {
            "period_days": days,
            "total": 0,
            "average": None,
            "min": None,
            "max": None,
            "std_dev": None,
            "cv_percent": None,
            "hba1c": None,
            "lows": 0,
            "in_range": 0,
            "highs": 0,
            "low_pct": 0,
            "in_range_pct": 0,
            "high_pct": 0,
            "by_context": {c: {"count": 0, "average": None} for c in CONTEXT_ORDER},
            "daily_series": [],
            "rapid_units": rapid_units,
            "basal_units": basal_units,
            "total_carbs": total_carbs,
        }

    vals = [r["value"] for r in readings]
    total = len(vals)
    avg = sum(vals) / total
    variance = sum((v - avg) ** 2 for v in vals) / total
    std_dev = math.sqrt(variance)
    cv_pct = round((std_dev / avg) * 100, 1) if avg > 0 else 0.0

    lows = sum(1 for v in vals if v < low_target)
    highs = sum(1 for v in vals if v > high_target)
    in_range = total - lows - highs
    low_pct = round(100 * lows / total)
    high_pct = round(100 * highs / total)
    in_range_pct = max(0, 100 - low_pct - high_pct)

    by_context = {}
    for ctx in CONTEXT_ORDER:
        c_vals = [r["value"] for r in readings if r["context"] == ctx]
        by_context[ctx] = {
            "count": len(c_vals),
            "average": round(sum(c_vals) / len(c_vals), 1) if c_vals else None,
        }

    buckets: dict[str, list[int]] = {}
    for r in readings:
        day_key = datetime.fromtimestamp(r["time"] / 1000, tz).strftime("%Y-%m-%d")
        buckets.setdefault(day_key, []).append(r["value"])

    daily_series = [
        {
            "date": day_key,
            "count": len(day_vals),
            "average": round(sum(day_vals) / len(day_vals), 1),
            "min": min(day_vals),
            "max": max(day_vals),
        }
        for day_key, day_vals in sorted(buckets.items())
    ]

    return {
        "period_days": days,
        "total": total,
        "average": round(avg, 1),
        "min": min(vals),
        "max": max(vals),
        "std_dev": round(std_dev, 1),
        "cv_percent": cv_pct,
        "hba1c": round(3.31 + 0.02392 * avg, 1),
        "lows": lows,
        "in_range": in_range,
        "highs": highs,
        "low_pct": low_pct,
        "in_range_pct": in_range_pct,
        "high_pct": high_pct,
        "by_context": by_context,
        "daily_series": daily_series,
        "rapid_units": rapid_units,
        "basal_units": basal_units,
        "total_carbs": total_carbs,
    }


# ---------- الحسابات ----------
@app.post("/api/auth/signup", status_code=201)
def signup(body: SignupIn, db: sqlite3.Connection = Depends(get_db)):
    email = body.email.strip().lower()
    try:
        cursor = db.execute(
            "INSERT INTO users (email, name, password_hash, created_at) VALUES (?, ?, ?, ?)",
            (email, body.name.strip(), hash_password(body.password), now_ms()),
        )
        db.commit()
    except sqlite3.IntegrityError:
        raise HTTPException(409, "email_taken")
    return {"token": create_token(cursor.lastrowid)}


@app.post("/api/auth/login")
def login(body: LoginIn, db: sqlite3.Connection = Depends(get_db)):
    row = db.execute(
        "SELECT * FROM users WHERE email = ?", (body.email.strip().lower(),)
    ).fetchone()
    stored = row["password_hash"] if row else DUMMY_HASH
    ok = verify_password(body.password, stored)
    if row is None or not ok:
        # نفس الرسالة في الحالتين، باش ما نكشفوش واش الإيميل مسجل
        raise HTTPException(401, "wrong_credentials")
    return {"token": create_token(row["id"])}


@app.get("/api/me")
def me(user=Depends(current_user)):
    return profile(user)


@app.put("/api/settings")
def update_settings(
    body: SettingsIn,
    user=Depends(current_user),
    db: sqlite3.Connection = Depends(get_db),
):
    if body.low >= body.high:
        raise HTTPException(422, "bad_range")
    try:
        ZoneInfo(body.tz)                      # نتأكدو أن المنطقة الزمنية صحيحة
    except Exception:
        raise HTTPException(422, "bad_timezone")
    db.execute(
        "UPDATE users SET unit = ?, low = ?, high = ?, ramadan = ?, lang = ?, tz = ? WHERE id = ?",
        (body.unit, body.low, body.high, int(body.ramadan), body.lang, body.tz, user["id"]),
    )
    db.commit()
    return {"ok": True}


# ---------- البيانات ----------
@app.get("/api/data")
def get_data(user=Depends(current_user), db: sqlite3.Connection = Depends(get_db)):
    since = now_ms() - 120 * DAY_MS           # آخر 120 يوم

    def rows(sql: str) -> list[dict]:
        return [dict(r) for r in db.execute(sql, (user["id"], since)).fetchall()]

    return {
        "readings": rows(
            "SELECT id, time, value, context, meal, display_value, display_unit, "
            "image_path, notes, ocr_engine, ocr_confidence "
            "FROM readings WHERE user_id = ? AND time > ? ORDER BY time"),
        "doses": rows(
            "SELECT time, type, units FROM doses "
            "WHERE user_id = ? AND time > ? ORDER BY time"),
        "meals": rows(
            "SELECT time, meal, carbs FROM meals "
            "WHERE user_id = ? AND time > ? ORDER BY time"),
    }


@app.get("/api/analytics")
def get_analytics(
    days: int = Query(default=7, ge=1, le=365),
    user=Depends(current_user),
    db: sqlite3.Connection = Depends(get_db),
):
    return _compute_analytics(db, user, days)


@app.get("/api/export.csv")
def export_csv(
    days: int = Query(default=30, ge=1, le=365),
    user=Depends(current_user),
    db: sqlite3.Connection = Depends(get_db),
):
    since = now_ms() - days * DAY_MS
    rows = db.execute(
        "SELECT time, display_value, display_unit, value, context, meal, notes, ocr_engine "
        "FROM readings WHERE user_id = ? AND time > ? ORDER BY time DESC",
        (user["id"], since),
    ).fetchall()

    try:
        tz = ZoneInfo(user["tz"])
    except Exception:
        tz = ZoneInfo("UTC")

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["date_time", "display_value", "display_unit", "value_mgdl", "context", "meal", "notes", "ocr_engine"])
    for r in rows:
        dt = datetime.fromtimestamp(r["time"] / 1000, tz).strftime("%Y-%m-%d %H:%M")
        writer.writerow([
            dt,
            r["display_value"] if r["display_value"] is not None else r["value"],
            r["display_unit"] or "mg",
            r["value"],
            r["context"],
            r["meal"],
            r["notes"],
            r["ocr_engine"] or "manual",
        ])

    return Response(
        content=buf.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f"attachment; filename=diacare-{days}d-report.csv"},
    )


@app.post("/api/readings/scan")
async def scan_reading(
    file: UploadFile = File(...),
    context: Context = Form("before"),
    meal: str = Form(""),
    notes: str = Form(""),
    auto_save: bool = Form(False),
    user=Depends(current_user),
    db: sqlite3.Connection = Depends(get_db),
):
    """يقرأ قيمة السكر الظاهرة في صورة الجهاز، ويحفظها تلقائيا إذا auto_save=True."""
    image_bytes = await file.read()
    mime_type = (file.content_type or "image/jpeg").split(";")[0].strip().lower()
    t = now_ms()
    meal_clean = meal.strip()[:20]
    notes_clean = notes.strip()[:200]

    image_name = ""
    try:
        image_name = save_uploaded_image(image_bytes, mime_type, user["id"], t)
        result = extract_meter_reading(image_bytes, mime_type, fallback_unit=user["unit"])
    except OcrError as exc:
        if image_name:
            (UPLOADS_DIR / image_name).unlink(missing_ok=True)
        raise HTTPException(exc.status_code, exc.code)

    if auto_save:
        saved = _insert_reading(
            db,
            user["id"],
            t,
            result["value"],
            context,
            meal_clean,
            result["display_value"],
            result["display_unit"],
            image_name,
            notes=notes_clean,
            ocr_engine=result.get("ocr_engine", "rapidocr"),
            ocr_confidence=result.get("confidence"),
        )
        return {
            "saved": True,
            "reading": saved,
            **result,
            "image_path": image_name,
        }

    return {
        "saved": False,
        **result,
        "image_path": image_name,
    }


@app.post("/api/readings", status_code=201)
def add_reading(
    body: ReadingIn,
    user=Depends(current_user),
    db: sqlite3.Connection = Depends(get_db),
):
    t = now_ms()                               # الوقت من الخادم، ماشي من المستعمل
    value_mgdl, display_value, display_unit = _resolve_reading_values(
        body.value, body.display_value, body.display_unit
    )
    image_name = normalize_image_name(body.image_path, user["id"])
    return _insert_reading(
        db,
        user["id"],
        t,
        value_mgdl,
        body.context,
        body.meal.strip()[:20],
        display_value,
        display_unit,
        image_name,
        notes=body.notes.strip()[:200],
        ocr_engine=body.ocr_engine.strip()[:24] or ("rapidocr" if image_name else "manual"),
        ocr_confidence=body.ocr_confidence,
    )


@app.put("/api/readings/{reading_id}")
def update_reading(
    reading_id: int,
    body: ReadingUpdateIn,
    user=Depends(current_user),
    db: sqlite3.Connection = Depends(get_db),
):
    row = db.execute(
        "SELECT * FROM readings WHERE id = ? AND user_id = ?",
        (reading_id, user["id"]),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "not_found")

    if body.display_value is not None or body.value is not None:
        unit = body.display_unit or row["display_unit"] or user["unit"]
        value_mgdl, display_value, display_unit = _resolve_reading_values(
            body.value, body.display_value, unit
        )
    else:
        value_mgdl = row["value"]
        display_value = row["display_value"]
        display_unit = row["display_unit"]

    context = body.context if body.context is not None else row["context"]
    meal = body.meal.strip()[:20] if body.meal is not None else row["meal"]
    notes = body.notes.strip()[:200] if body.notes is not None else row["notes"]

    db.execute(
        "UPDATE readings SET value = ?, display_value = ?, display_unit = ?, context = ?, meal = ?, notes = ? "
        "WHERE id = ? AND user_id = ?",
        (value_mgdl, display_value, display_unit, context, meal, notes, reading_id, user["id"]),
    )
    db.commit()
    updated = db.execute(
        "SELECT id, time, value, context, meal, display_value, display_unit, "
        "image_path, notes, ocr_engine, ocr_confidence FROM readings WHERE id = ?",
        (reading_id,),
    ).fetchone()
    return dict(updated)


@app.delete("/api/readings/{reading_id}")
def delete_reading(
    reading_id: int,
    user=Depends(current_user),
    db: sqlite3.Connection = Depends(get_db),
):
    row = db.execute(
        "SELECT image_path FROM readings WHERE id = ? AND user_id = ?",
        (reading_id, user["id"]),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "not_found")
    name = normalize_image_name(row["image_path"], user["id"])
    if name:
        (UPLOADS_DIR / name).unlink(missing_ok=True)
    db.execute("DELETE FROM readings WHERE id = ? AND user_id = ?", (reading_id, user["id"]))
    db.commit()
    return {"ok": True}


@app.get("/api/readings/{reading_id}/image")
def reading_image(
    reading_id: int,
    user=Depends(current_user),
    db: sqlite3.Connection = Depends(get_db),
):
    row = db.execute(
        "SELECT image_path FROM readings WHERE id = ? AND user_id = ?",
        (reading_id, user["id"]),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "not_found")
    image_name = normalize_image_name(row["image_path"], user["id"])
    if not image_name:
        raise HTTPException(404, "not_found")
    return FileResponse(UPLOADS_DIR / image_name)


@app.post("/api/doses", status_code=201)
def add_dose(
    body: DoseIn,
    user=Depends(current_user),
    db: sqlite3.Connection = Depends(get_db),
):
    t = now_ms()
    db.execute(
        "INSERT INTO doses (user_id, time, type, units) VALUES (?, ?, ?, ?)",
        (user["id"], t, body.type, body.units),
    )
    db.commit()
    return {"time": t, "type": body.type, "units": body.units}


@app.post("/api/meals", status_code=201)
def add_meal(
    body: MealIn,
    user=Depends(current_user),
    db: sqlite3.Connection = Depends(get_db),
):
    t = now_ms()
    db.execute(
        "INSERT INTO meals (user_id, time, meal, carbs) VALUES (?, ?, ?, ?)",
        (user["id"], t, body.meal, body.carbs),
    )
    db.commit()
    return {"time": t, "meal": body.meal, "carbs": body.carbs}


@app.post("/api/bulk", status_code=201)
def bulk_import(
    body: BulkIn,
    user=Depends(current_user),
    db: sqlite3.Connection = Depends(get_db),
):
    now = now_ms()
    oldest = now - 400 * DAY_MS
    for item in [*body.readings, *body.doses]:
        if not oldest <= item.time <= now + 3_600_000:
            raise HTTPException(422, "bad_values")

    db.executemany(
        "INSERT INTO readings (user_id, time, value, context) VALUES (?, ?, ?, ?)",
        [(user["id"], r.time, r.value, r.context) for r in body.readings],
    )
    db.executemany(
        "INSERT INTO doses (user_id, time, type, units) VALUES (?, ?, ?, ?)",
        [(user["id"], d.time, d.type, d.units) for d in body.doses],
    )
    db.commit()
    return {"readings": len(body.readings), "doses": len(body.doses)}


@app.post("/api/demo", status_code=201)
def seed_tested_dataset(user=Depends(current_user), db: sqlite3.Connection = Depends(get_db)):
    """يمسح البيانات القديمة ويزرع dataset مجربة لـ 30 يوم (قياسات + جرعات + وجبات)."""
    rows = db.execute(
        "SELECT image_path FROM readings WHERE user_id = ? AND image_path != ''",
        (user["id"],),
    ).fetchall()
    for row in rows:
        name = normalize_image_name(row["image_path"], user["id"])
        if name:
            (UPLOADS_DIR / name).unlink(missing_ok=True)
    for table in ("readings", "doses", "meals", "oneshots"):
        db.execute(f"DELETE FROM {table} WHERE user_id = ?", (user["id"],))

    rng = random.Random(42)
    now = now_ms()
    unit = user["unit"] if user["unit"] in ("mg", "mmol") else "mg"

    try:
        tz = ZoneInfo(user["tz"])
    except Exception:
        tz = ZoneInfo("UTC")

    slots = [
        ("fasting", 7, 15, "", 104, 16),
        ("before", 12, 30, "Lunch", 118, 22),
        ("after", 14, 45, "Lunch", 162, 28),
        ("bedtime", 22, 0, "Dinner", 132, 20),
    ]

    readings_rows = []
    doses_rows = []
    meals_rows = []

    for days_ago in range(29, -1, -1):
        day_dt = datetime.fromtimestamp((now - days_ago * DAY_MS) / 1000, tz)
        for ctx, hh, mm, meal, base, spread in slots:
            slot_dt = day_dt.replace(hour=hh, minute=mm, second=0, microsecond=0)
            slot_ms = int(slot_dt.timestamp() * 1000)
            if slot_ms > now:
                continue
            val = max(54, min(295, round(base + rng.gauss(0, spread))))
            disp = round(val / 18.016, 1) if unit == "mmol" else float(val)
            readings_rows.append((user["id"], slot_ms, val, ctx, meal, disp, unit, "", "", "demo", 1.0))

        # جرعات أنسولين يومية ووجبات
        lunch_ms = int(day_dt.replace(hour=12, minute=20, second=0, microsecond=0).timestamp() * 1000)
        dinner_ms = int(day_dt.replace(hour=19, minute=40, second=0, microsecond=0).timestamp() * 1000)
        basal_ms = int(day_dt.replace(hour=22, minute=10, second=0, microsecond=0).timestamp() * 1000)
        if lunch_ms <= now:
            doses_rows.append((user["id"], lunch_ms, "Rapid", float(rng.choice([6, 8, 10]))))
            meals_rows.append((user["id"], lunch_ms + 300_000, "Lunch", rng.randint(40, 75)))
        if dinner_ms <= now:
            doses_rows.append((user["id"], dinner_ms, "Rapid", float(rng.choice([6, 8, 9]))))
            meals_rows.append((user["id"], dinner_ms + 300_000, "Dinner", rng.randint(35, 65)))
        if basal_ms <= now:
            doses_rows.append((user["id"], basal_ms, "Basal", 18.0))

    db.executemany(
        "INSERT INTO readings "
        "(user_id, time, value, context, meal, display_value, display_unit, image_path, notes, ocr_engine, ocr_confidence) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        readings_rows,
    )
    db.executemany(
        "INSERT INTO doses (user_id, time, type, units) VALUES (?, ?, ?, ?)",
        doses_rows,
    )
    db.executemany(
        "INSERT INTO meals (user_id, time, meal, carbs) VALUES (?, ?, ?, ?)",
        meals_rows,
    )
    db.commit()
    return {
        "readings": len(readings_rows),
        "doses": len(doses_rows),
        "meals": len(meals_rows),
    }


@app.delete("/api/data")
def delete_data(user=Depends(current_user), db: sqlite3.Connection = Depends(get_db)):
    """يمسح القياسات والأنسولين والوجبات (الحساب والتذكيرات يبقاو)."""
    rows = db.execute(
        "SELECT image_path FROM readings WHERE user_id = ? AND image_path != ''",
        (user["id"],),
    ).fetchall()
    for row in rows:
        name = normalize_image_name(row["image_path"], user["id"])
        if name:
            (UPLOADS_DIR / name).unlink(missing_ok=True)
    for table in ("readings", "doses", "meals", "oneshots"):
        db.execute(f"DELETE FROM {table} WHERE user_id = ?", (user["id"],))
    db.commit()
    return {"ok": True}


# ---------- الأكل (dataset) ----------
@app.get("/api/foods")
def list_foods(db: sqlite3.Connection = Depends(get_db)):
    rows = db.execute(
        "SELECT name_en, name_fr, name_ar, portion, carbs_g, category "
        "FROM foods ORDER BY category, name_en"
    ).fetchall()
    return [dict(r) for r in rows]


# ---------- التذكيرات ----------
@app.get("/api/reminders")
def list_reminders(user=Depends(current_user), db: sqlite3.Connection = Depends(get_db)):
    rows = db.execute(
        "SELECT id, kind, at, enabled FROM reminders WHERE user_id = ? ORDER BY at, kind",
        (user["id"],)).fetchall()
    return [{"id": r["id"], "kind": r["kind"], "time": r["at"], "enabled": bool(r["enabled"])}
            for r in rows]


@app.post("/api/reminders", status_code=201)
def add_reminder(
    body: ReminderIn,
    user=Depends(current_user),
    db: sqlite3.Connection = Depends(get_db),
):
    count = db.execute("SELECT COUNT(*) FROM reminders WHERE user_id = ?",
                       (user["id"],)).fetchone()[0]
    if count >= MAX_REMINDERS:
        raise HTTPException(422, "too_many")
    try:
        cursor = db.execute(
            "INSERT INTO reminders (user_id, kind, at) VALUES (?, ?, ?)",
            (user["id"], body.kind, body.time))
        db.commit()
    except sqlite3.IntegrityError:
        raise HTTPException(409, "reminder_exists")
    return {"id": cursor.lastrowid, "kind": body.kind, "time": body.time, "enabled": True}


@app.put("/api/reminders/{reminder_id}")
def toggle_reminder(
    reminder_id: int,
    body: ReminderToggle,
    user=Depends(current_user),
    db: sqlite3.Connection = Depends(get_db),
):
    cursor = db.execute("UPDATE reminders SET enabled = ? WHERE id = ? AND user_id = ?",
                        (int(body.enabled), reminder_id, user["id"]))
    db.commit()
    if cursor.rowcount == 0:
        raise HTTPException(404, "not_found")
    return {"ok": True}


@app.delete("/api/reminders/{reminder_id}")
def delete_reminder(
    reminder_id: int,
    user=Depends(current_user),
    db: sqlite3.Connection = Depends(get_db),
):
    db.execute("DELETE FROM reminders WHERE id = ? AND user_id = ?", (reminder_id, user["id"]))
    db.commit()
    return {"ok": True}


# ---------- الإشعارات ----------
@app.get("/api/push/key")
def push_key(user=Depends(current_user)):
    return {"key": public_key()}


@app.post("/api/push/subscribe", status_code=201)
def push_subscribe(
    body: PushSubIn,
    user=Depends(current_user),
    db: sqlite3.Connection = Depends(get_db),
):
    # نفس الجهاز يتنقل لآخر مستعمل دخل منو
    db.execute(
        "INSERT INTO push_subs (user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?) "
        "ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, "
        "p256dh = excluded.p256dh, auth = excluded.auth",
        (user["id"], body.endpoint, body.keys.p256dh, body.keys.auth))
    db.commit()
    return {"ok": True}


@app.post("/api/push/unsubscribe")
def push_unsubscribe(
    body: PushEndpointIn,
    user=Depends(current_user),
    db: sqlite3.Connection = Depends(get_db),
):
    db.execute("DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?",
               (body.endpoint, user["id"]))
    db.commit()
    return {"ok": True}


@app.post("/api/push/test")
def push_test(user=Depends(current_user), db: sqlite3.Connection = Depends(get_db)):
    sent = send_to_user(db, user["id"], user["lang"], "test", tag="test")
    if sent == 0:
        raise HTTPException(404, "no_device")
    return {"sent": sent}


@app.get("/api/health")
def health():
    return {"status": "ok"}


# تقديم الواجهة مباشرة على http://127.0.0.1:8000
FRONTEND_DIR = BASE_DIR.parent / "frontend"
if FRONTEND_DIR.is_dir():
    app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
