"""
database.py
الاتصال بقاعدة البيانات SQLite + إنشاء الجداول + تحميل dataset الأكل.
"""
import csv
import sqlite3
from pathlib import Path

BASE_DIR = Path(__file__).parent
DB_PATH = BASE_DIR / "diacare.db"          # ملف قاعدة البيانات (يتصنع وحدو)
FOODS_CSV = BASE_DIR / "data" / "foods.csv"
UPLOADS_DIR = BASE_DIR / "uploads" / "readings"

# كل الأوقات (time) تتخزن كأرقام بالميلي ثانية، كيما في الواجهة.
SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    email         TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    unit          TEXT NOT NULL DEFAULT 'mg',     -- mg أو mmol
    low           INTEGER NOT NULL DEFAULT 70,    -- أدنى المجال المستهدف
    high          INTEGER NOT NULL DEFAULT 180,   -- أعلى المجال المستهدف
    ramadan       INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL,
    tz            TEXT NOT NULL DEFAULT 'Africa/Algiers',  -- المنطقة الزمنية (للتذكيرات)
    lang          TEXT NOT NULL DEFAULT 'en'               -- لغة الإشعارات
);

CREATE TABLE IF NOT EXISTS readings (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    time           INTEGER NOT NULL,
    value          INTEGER NOT NULL,                     -- دايما بـ mg/dL
    context        TEXT NOT NULL,                        -- fasting / before / after / bedtime
    meal           TEXT NOT NULL DEFAULT '',
    display_value  REAL,                                 -- الرقم الدقيق الظاهر على الجهاز
    display_unit   TEXT NOT NULL DEFAULT '',             -- mg أو mmol (وحدة الجهاز)
    image_path     TEXT NOT NULL DEFAULT '',             -- مسار صورة الجهاز المحفوظة
    notes          TEXT NOT NULL DEFAULT '',             -- ملاحظات القياس
    ocr_engine     TEXT NOT NULL DEFAULT '',             -- محرك القراءة (rapidocr / gemini / manual)
    ocr_confidence REAL                                  -- نسبة الثقة في القراءة
);
CREATE INDEX IF NOT EXISTS idx_readings ON readings(user_id, time);

CREATE TABLE IF NOT EXISTS doses (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    time    INTEGER NOT NULL,
    type    TEXT NOT NULL,                        -- Rapid أو Basal
    units   REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_doses ON doses(user_id, time);

CREATE TABLE IF NOT EXISTS meals (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    time    INTEGER NOT NULL,
    meal    TEXT NOT NULL,
    carbs   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_meals ON meals(user_id, time);

CREATE TABLE IF NOT EXISTS foods (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    name_en  TEXT NOT NULL UNIQUE,
    name_fr  TEXT NOT NULL,
    name_ar  TEXT NOT NULL,
    portion  TEXT NOT NULL,
    carbs_g  INTEGER NOT NULL,
    category TEXT NOT NULL
);

-- التذكيرات: كل يوم في نفس الوقت
CREATE TABLE IF NOT EXISTS reminders (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,                     -- glucose / rapid / basal
    at         TEXT NOT NULL,                     -- الوقت HH:MM (بتوقيت المستعمل)
    enabled    INTEGER NOT NULL DEFAULT 1,
    sent_date  TEXT NOT NULL DEFAULT '',          -- آخر يوم أرسلنا فيه
    sent_count INTEGER NOT NULL DEFAULT 0,        -- كم مرة أرسلنا اليوم
    UNIQUE (user_id, kind, at)
);

-- أجهزة المستعمل اللي قبلت الإشعارات
CREATE TABLE IF NOT EXISTS push_subs (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh   TEXT NOT NULL,
    auth     TEXT NOT NULL
);

-- إشعارات تُرسل مرة وحدة (مثلا: أعد القياس بعد 15 دقيقة من هبوط)
CREATE TABLE IF NOT EXISTS oneshots (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    due     INTEGER NOT NULL,
    kind    TEXT NOT NULL
);
"""


def connect() -> sqlite3.Connection:
    # check_same_thread=False: لأن FastAPI يخدم الطلبات في threads مختلفة
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row            # باش نقراو الأعمدة بالاسم
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def get_db():
    """اتصال واحد لكل طلب، ويتسكر في الأخير."""
    conn = connect()
    try:
        yield conn
    finally:
        conn.close()


def init_db() -> None:
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    conn = connect()
    conn.execute("PRAGMA journal_mode = WAL")  # يسمح بالقراءة والكتابة في نفس الوقت
    conn.execute("DROP TABLE IF EXISTS foods")  # الأكل يتعاود تحميلو من CSV دايما
    conn.executescript(SCHEMA)
    # قاعدة بيانات قديمة؟ نزيدو الأعمدة الجديدة (إذا موجودة نتجاهلو الخطأ)
    for ddl in ("tz TEXT NOT NULL DEFAULT 'Africa/Algiers'",
                "lang TEXT NOT NULL DEFAULT 'en'"):
        try:
            conn.execute(f"ALTER TABLE users ADD COLUMN {ddl}")
        except sqlite3.OperationalError:
            pass
    for ddl in ("display_value REAL",
                "display_unit TEXT NOT NULL DEFAULT ''",
                "image_path TEXT NOT NULL DEFAULT ''",
                "notes TEXT NOT NULL DEFAULT ''",
                "ocr_engine TEXT NOT NULL DEFAULT ''",
                "ocr_confidence REAL"):
        try:
            conn.execute(f"ALTER TABLE readings ADD COLUMN {ddl}")
        except sqlite3.OperationalError:
            pass
    conn.commit()
    conn.close()


def load_foods() -> None:
    """يقرأ foods.csv ويحطو في قاعدة البيانات."""
    with open(FOODS_CSV, newline="", encoding="utf-8-sig") as f:
        rows = []
        for row in csv.DictReader(f):
            name_en = (row.get("name_en") or "").strip()
            if not name_en or name_en == "name_en":
                continue
            try:
                carbs_g = int(float(row["carbs_g"]))
            except (KeyError, TypeError, ValueError):
                continue
            rows.append({
                "name_en": name_en,
                "name_fr": (row.get("name_fr") or "").strip(),
                "name_ar": (row.get("name_ar") or "").strip(),
                "portion": (row.get("portion") or "").strip(),
                "carbs_g": carbs_g,
                "category": (row.get("category") or "").strip(),
            })

    conn = connect()
    conn.executemany(
        """
        INSERT INTO foods (name_en, name_fr, name_ar, portion, carbs_g, category)
        VALUES (:name_en, :name_fr, :name_ar, :portion, :carbs_g, :category)
        ON CONFLICT(name_en) DO UPDATE SET
            name_fr  = excluded.name_fr,
            name_ar  = excluded.name_ar,
            portion  = excluded.portion,
            carbs_g  = excluded.carbs_g,
            category = excluded.category
        """,
        rows,
    )
    conn.commit()
    conn.close()