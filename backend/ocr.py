"""
ocr.py
محرك قراءة رقم السكر من صورة جهاز القياس:
1. يعمل محليًا ومباشرة بدون أي مفتاح API عبر RapidOCR + OpenCV مع معالجة شاشات LCD.
2. إذا توفّر GEMINI_API_KEY يمكنه الاستفادة من Gemini Vision ثم الرجوع تلقائيًا للمحرك المحلي عند الحاجة.
"""
import os
import re
import uuid
from functools import lru_cache
from pathlib import Path
from typing import Literal

import cv2
import numpy as np
from dotenv import load_dotenv
from pydantic import BaseModel, Field
from rapidocr_onnxruntime import RapidOCR

from database import BASE_DIR, UPLOADS_DIR

load_dotenv(BASE_DIR / ".env")
load_dotenv(BASE_DIR.parent / ".env")

MG_PER_MMOL = 18.016
MAX_IMAGE_BYTES = 10 * 1024 * 1024  # 10 MB

ALLOWED_MIME_TYPES: dict[str, str] = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/heic": ".heic",
    "image/heif": ".heif",
}

SAFE_IMAGE_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]+$")

# أنماط التعرّف على الوحدة (تشمل أخطاء OCR الشائعة مع الخطوط الصغيرة أو السيريلية)
MMOL_UNIT_RE = re.compile(r"(mmol|mmo|mm0l|mmo1|ммоль|mimoab|mmol/l|mmo/l)", re.IGNORECASE)
MG_UNIT_RE = re.compile(r"(mg/dl|mg/d1|mg/d|mgdl|mg\s*/\s*d)", re.IGNORECASE)
TIME_OR_DATE_RE = re.compile(r"[:/\-]")
NUMBER_TOKEN_RE = re.compile(r"^\d{1,3}(?:[.,]\d{1,2})?$")

SYSTEM_PROMPT = (
    "You are a precision medical-meter OCR reader. Examine the image of a blood glucose meter "
    "and extract the exact blood glucose reading shown on the meter's main LCD display.\n"
    "Rules:\n"
    "1. Read 7-segment LCD digits carefully, preserving the exact decimal point if present "
    "(e.g., 9.2, 11.0, 154).\n"
    "2. Ignore clock times (e.g., 6:20), dates (e.g., 25-4), memory indices, battery indicators, "
    "test strip lot codes, or numbers on insulin pens.\n"
    "3. If multiple meters appear, read the primary/held meter (or the clearest active reading) "
    "and report meter_count > 1 in notes.\n"
    "4. Detect the unit printed on the screen: 'mg' for mg/dL, 'mmol' for mmol/L or ммоль/л, "
    "or 'unknown' if no unit text is readable.\n"
    "5. If no blood glucose reading is readable on a meter screen, set detected=false and value=null."
)


class MeterScanResult(BaseModel):
    detected: bool = Field(
        description="True if a blood glucose reading is clearly visible on a meter screen."
    )
    value: float | None = Field(
        default=None,
        description="Exact glucose number shown on the meter screen, keeping decimals as displayed.",
    )
    unit: Literal["mg", "mmol", "unknown"] = Field(
        default="unknown",
        description="Unit shown on the meter screen: 'mg' (mg/dL), 'mmol' (mmol/L), or 'unknown'.",
    )
    meter_count: int = Field(
        default=1,
        description="Number of blood glucose meters visible in the photo.",
    )
    notes: str = Field(
        default="",
        description="Brief note if multiple meters appear or anything needs user confirmation.",
    )


class OcrError(Exception):
    def __init__(self, code: str, status_code: int = 400):
        super().__init__(code)
        self.code = code
        self.status_code = status_code


@lru_cache(maxsize=1)
def _local_ocr() -> RapidOCR:
    return RapidOCR()


def _api_key() -> str:
    return (
        os.environ.get("GEMINI_API_KEY")
        or os.environ.get("GOOGLE_API_KEY")
        or ""
    ).strip()


def resolve_unit(detected_unit: str, display_value: float, fallback_unit: str) -> str:
    """يحدد الوحدة بدقة: من الشاشة أولا، وإلا من نطاق القيمة أو إعداد المستعمل."""
    if detected_unit in ("mg", "mmol"):
        return detected_unit
    if display_value < 20 or not float(display_value).is_integer():
        return "mmol"
    return fallback_unit if fallback_unit in ("mg", "mmol") else "mg"


def to_mgdl(display_value: float, unit: str) -> int:
    """يحوّل القيمة الظاهرة إلى mg/dL (عدد صحيح)."""
    if unit == "mmol":
        return round(display_value * MG_PER_MMOL)
    return round(display_value)


def normalize_image_name(image_path: str, user_id: int) -> str:
    """يتحقق أن اسم الصورة آمن ويخص المستعمل وموجود داخل مجلد الصور."""
    if not image_path:
        return ""
    name = Path(image_path).name
    if not SAFE_IMAGE_NAME_RE.match(name) or not name.startswith(f"u{user_id}_"):
        return ""
    if not (UPLOADS_DIR / name).is_file():
        return ""
    return name


def save_uploaded_image(data: bytes, mime_type: str, user_id: int, timestamp_ms: int) -> str:
    """يحفظ صورة الجهاز على القرص ويرجع اسم الملف الآمن."""
    ext = ALLOWED_MIME_TYPES.get(mime_type.lower())
    if not ext:
        raise OcrError("bad_image", 422)
    if not data or len(data) > MAX_IMAGE_BYTES:
        raise OcrError("bad_image", 422)

    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    filename = f"u{user_id}_{timestamp_ms}_{uuid.uuid4().hex[:8]}{ext}"
    (UPLOADS_DIR / filename).write_bytes(data)
    return filename


def _decode_image(image_bytes: bytes) -> np.ndarray:
    arr = np.frombuffer(image_bytes, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise OcrError("bad_image", 422)
    return img


def _detect_unit_token(text: str) -> str:
    cleaned = text.strip()
    if MG_UNIT_RE.search(cleaned):
        return "mg"
    if MMOL_UNIT_RE.search(cleaned):
        return "mmol"
    return ""


def _box_metrics(box) -> tuple[float, float, float, float]:
    xs = [float(pt[0]) for pt in box]
    ys = [float(pt[1]) for pt in box]
    w = max(xs) - min(xs)
    h = max(ys) - min(ys)
    cx = sum(xs) / 4.0
    cy = sum(ys) / 4.0
    return cx, cy, w, h


def _has_decimal_dot(gray: np.ndarray, box) -> bool:
    """يتحقق بصريا من وجود نقطة عشرية صغيرة في الثلث السفلي بين الأرقام."""
    xs = [int(pt[0]) for pt in box]
    ys = [int(pt[1]) for pt in box]
    x1, x2 = max(0, min(xs)), min(gray.shape[1], max(xs))
    y1, y2 = max(0, min(ys)), min(gray.shape[0], max(ys))
    if x2 - x1 < 16 or y2 - y1 < 16:
        return False

    roi = gray[y1:y2, x1:x2]
    h, w = roi.shape
    lower = roi[int(h * 0.62) : h, int(w * 0.2) : int(w * 0.85)]
    if lower.size == 0:
        return False

    _, bw = cv2.threshold(lower, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    num_labels, _, stats, _ = cv2.connectedComponentsWithStats(bw)
    box_area = float(w * h)
    for idx in range(1, num_labels):
        cw = stats[idx, cv2.CC_STAT_WIDTH]
        ch = stats[idx, cv2.CC_STAT_HEIGHT]
        area = stats[idx, cv2.CC_STAT_AREA]
        if 0.002 * box_area <= area <= 0.035 * box_area and ch <= h * 0.25 and cw <= w * 0.2:
            if 0.45 <= (cw / max(ch, 1)) <= 2.2:
                return True
    return False


def _interpret_numeric_token(
    raw_txt: str,
    nearby_unit: str,
    has_dot_visual: bool,
    fallback_unit: str,
) -> tuple[float, str, int] | None:
    """يفسر الرقم المكتشف مع الوحدة بشكل طبيعي ومنطقي لقياسات السكر."""
    txt = raw_txt.strip().replace(" ", "").replace(",", ".")
    if TIME_OR_DATE_RE.search(txt):
        return None
    if not NUMBER_TOKEN_RE.match(txt):
        return None

    has_dot_text = "." in txt
    try:
        val = float(txt)
    except ValueError:
        return None

    unit = nearby_unit
    if unit == "mg":
        # مثال: قراءة 1.18 مع وحدة mg/dL هي في الحقيقة 118
        if has_dot_text and val < 20 and len(txt.replace(".", "")) >= 2:
            val = float(txt.replace(".", ""))
        val_int = round(val)
        if 20 <= val_int <= 600:
            return float(val_int), "mg", val_int
        return None

    if unit == "mmol":
        # مثال: قراءة 92 مع وحدة mmol/L هي 9.2
        if not has_dot_text and val > 35:
            val = val / 10.0
        val_dec = round(val, 1)
        mgdl = to_mgdl(val_dec, "mmol")
        if 20 <= mgdl <= 600:
            return val_dec, "mmol", mgdl
        return None

    # وحدة غير ظاهرة بوضوح: نستنتجها من الفاصلة العشرية أو البصرية أو إعداد المستعمل
    if has_dot_text and 1.1 <= val <= 33.3:
        val_dec = round(val, 1)
        return val_dec, "mmol", to_mgdl(val_dec, "mmol")

    if not has_dot_text and val > 35 and has_dot_visual and fallback_unit == "mmol":
        val_dec = round(val / 10.0, 1)
        mgdl = to_mgdl(val_dec, "mmol")
        if 20 <= mgdl <= 600:
            return val_dec, "mmol", mgdl

    if fallback_unit == "mmol" and not has_dot_text and 1.1 <= val / 10.0 <= 33.3 and val > 35 and has_dot_visual:
        val_dec = round(val / 10.0, 1)
        return val_dec, "mmol", to_mgdl(val_dec, "mmol")

    if 20 <= round(val) <= 600:
        val_int = round(val)
        return float(val_int), "mg", val_int

    if 1.1 <= val <= 33.3:
        val_dec = round(val, 1)
        return val_dec, "mmol", to_mgdl(val_dec, "mmol")

    return None


def _extract_candidates_from_pass(img: np.ndarray, fallback_unit: str) -> list[dict]:
    ocr_engine = _local_ocr()
    res, _ = ocr_engine(img)
    if not res:
        return []

    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) if img.ndim == 3 else img
    img_h, img_w = gray.shape[:2]
    diag = float(np.hypot(img_w, img_h)) or 1.0

    unit_tokens = []
    text_items = []
    for box, txt, score in res:
        cx, cy, w, h = _box_metrics(box)
        conf = float(score)
        text_items.append((box, txt, conf, cx, cy, w, h))
        u = _detect_unit_token(txt)
        if u:
            unit_tokens.append((u, cx, cy, w, h))

    max_height = max((item[6] for item in text_items), default=1.0)
    candidates: list[dict] = []

    for box, txt, conf, cx, cy, w, h in text_items:
        # إيجاد أقرب وحدة للرقم
        nearby_unit = ""
        min_dist = diag
        for u, ux, uy, _, _ in unit_tokens:
            dist = float(np.hypot(ux - cx, uy - cy))
            if dist < min_dist and dist < max(h * 3.5, diag * 0.25):
                min_dist = dist
                nearby_unit = u

        has_dot_vis = _has_decimal_dot(gray, box)
        parsed = _interpret_numeric_token(txt, nearby_unit, has_dot_vis, fallback_unit)
        if not parsed:
            continue

        display_value, display_unit, value_mgdl = parsed

        # نقاط الترتيب: الأرقام الكبيرة والقريبة من الوحدة والمركز تأخذ أولوية أعلى
        size_score = min(1.0, h / max(max_height, 1.0))
        unit_bonus = 0.35 if nearby_unit else 0.0
        center_dist = float(np.hypot(cx - img_w / 2.0, cy - img_h / 2.0)) / diag
        rank = (size_score * 0.45) + (conf * 0.35) + unit_bonus - (center_dist * 0.15)

        candidates.append({
            "display_value": display_value,
            "display_unit": display_unit,
            "value": value_mgdl,
            "confidence": round(min(0.99, max(0.3, conf)), 3),
            "rank": rank,
        })

    candidates.sort(key=lambda c: c["rank"], reverse=True)
    return candidates


def _dedupe_candidates(candidates: list[dict]) -> list[dict]:
    seen: set[tuple[float, str]] = set()
    unique: list[dict] = []
    for c in candidates:
        key = (c["display_value"], c["display_unit"])
        if key in seen:
            continue
        seen.add(key)
        unique.append({
            "display_value": c["display_value"],
            "display_unit": c["display_unit"],
            "value": c["value"],
            "confidence": c["confidence"],
        })
    return unique


def _extract_with_local_ocr(image_bytes: bytes, fallback_unit: str = "mg") -> dict:
    img = _decode_image(image_bytes)
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    clahe = cv2.createCLAHE(clipLimit=3.0, tileGridSize=(8, 8)).apply(gray)
    clahe_bgr = cv2.cvtColor(clahe, cv2.COLOR_GRAY2BGR)
    upscaled = cv2.resize(clahe_bgr, None, fx=1.5, fy=1.5, interpolation=cv2.INTER_CUBIC)

    passes = [img, clahe_bgr, upscaled]
    all_candidates: list[dict] = []

    for variant in passes:
        found = _extract_candidates_from_pass(variant, fallback_unit)
        all_candidates.extend(found)
        if found and found[0]["rank"] >= 0.6:
            break

    # إذا لم يجد أي قراءة بعد، نجرب تدوير الصورة
    if not all_candidates:
        for rot in (cv2.ROTATE_90_CLOCKWISE, cv2.ROTATE_90_COUNTERCLOCKWISE, cv2.ROTATE_180):
            found = _extract_candidates_from_pass(cv2.rotate(clahe_bgr, rot), fallback_unit)
            if found:
                all_candidates.extend(found)
                break

    all_candidates.sort(key=lambda c: c["rank"], reverse=True)
    unique = _dedupe_candidates(all_candidates)
    if not unique:
        raise OcrError("ocr_no_reading", 422)

    best = unique[0]
    notes = (
        f"Detected {len(unique)} candidate readings."
        if len(unique) > 1
        else ""
    )
    return {
        "display_value": best["display_value"],
        "display_unit": best["display_unit"],
        "value": best["value"],
        "confidence": best["confidence"],
        "candidates": unique[:4],
        "meter_count": len(unique),
        "ocr_engine": "rapidocr",
        "notes": notes,
    }


def _extract_with_gemini(
    image_bytes: bytes,
    mime_type: str,
    fallback_unit: str = "mg",
) -> dict:
    from google import genai
    from google.genai import types

    api_key = _api_key()
    if not api_key:
        raise OcrError("ocr_not_configured", 503)

    model = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash").strip() or "gemini-2.5-flash"
    client = genai.Client(api_key=api_key)

    try:
        response = client.models.generate_content(
            model=model,
            contents=[
                types.Part.from_bytes(data=image_bytes, mime_type=mime_type),
                "Read the exact blood glucose reading and unit displayed on the glucose meter screen.",
            ],
            config=types.GenerateContentConfig(
                system_instruction=SYSTEM_PROMPT,
                temperature=0,
                response_mime_type="application/json",
                response_schema=MeterScanResult,
            ),
        )
    except Exception as exc:
        raise OcrError("ocr_failed", 502) from exc

    parsed = getattr(response, "parsed", None)
    if parsed is None and getattr(response, "text", None):
        try:
            parsed = MeterScanResult.model_validate_json(response.text)
        except Exception:
            parsed = None

    if parsed is None or not parsed.detected or parsed.value is None:
        raise OcrError("ocr_no_reading", 422)

    unit = resolve_unit(parsed.unit, parsed.value, fallback_unit)
    display_value = round(float(parsed.value), 1) if unit == "mmol" else round(float(parsed.value))
    value_mgdl = to_mgdl(display_value, unit)

    if not 20 <= value_mgdl <= 600:
        raise OcrError("ocr_no_reading", 422)

    return {
        "display_value": display_value,
        "display_unit": unit,
        "value": value_mgdl,
        "confidence": 0.98,
        "candidates": [{
            "display_value": display_value,
            "display_unit": unit,
            "value": value_mgdl,
            "confidence": 0.98,
        }],
        "meter_count": parsed.meter_count,
        "ocr_engine": "gemini",
        "notes": parsed.notes,
    }


def extract_meter_reading(
    image_bytes: bytes,
    mime_type: str,
    fallback_unit: str = "mg",
) -> dict:
    """يقرأ صورة الجهاز: يستعمل Gemini إذا كان مفعلا، وإلا RapidOCR المحلي مباشرة."""
    if _api_key():
        try:
            return _extract_with_gemini(image_bytes, mime_type, fallback_unit)
        except OcrError:
            pass
    return _extract_with_local_ocr(image_bytes, fallback_unit)
