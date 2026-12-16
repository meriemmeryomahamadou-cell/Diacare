"""
schemas.py
قواعد التحقق: أي بيانات خاطئة (سكر = 5000 مثلا) يرفضها الخادم.
"""
from typing import Literal

from pydantic import BaseModel, Field

Context = Literal["fasting", "before", "after", "bedtime"]
InsulinType = Literal["Rapid", "Basal"]
MealName = Literal["Breakfast", "Lunch", "Dinner", "Snack"]
ReminderKind = Literal["glucose", "rapid", "basal"]
UnitType = Literal["mg", "mmol"]

EMAIL_PATTERN = r"^[^@\s]+@[^@\s]+\.[^@\s]+$"
TIME_PATTERN = r"^([01]\d|2[0-3]):[0-5]\d$"     # مثلا 07:30 أو 22:00


# ----- الحسابات -----
class SignupIn(BaseModel):
    name: str = Field(default="", max_length=60)
    email: str = Field(max_length=120, pattern=EMAIL_PATTERN)
    password: str = Field(min_length=6, max_length=128)


class LoginIn(BaseModel):
    email: str = Field(max_length=120)
    password: str = Field(max_length=128)


class SettingsIn(BaseModel):
    unit: Literal["mg", "mmol"]
    low: int = Field(ge=40, le=150)
    high: int = Field(ge=100, le=300)
    ramadan: bool
    lang: Literal["en", "fr", "ar"] = "en"
    tz: str = Field(default="Africa/Algiers", max_length=64)


# ----- البيانات -----
class ReadingIn(BaseModel):
    value: int | None = Field(default=None, ge=20, le=600)          # mg/dL
    context: Context
    meal: str = Field(default="", max_length=20)
    display_value: float | None = Field(default=None, gt=0, le=600)
    display_unit: Literal["mg", "mmol", ""] = ""
    image_path: str = Field(default="", max_length=120)
    notes: str = Field(default="", max_length=200)
    ocr_engine: str = Field(default="", max_length=24)
    ocr_confidence: float | None = Field(default=None, ge=0, le=1)


class ReadingUpdateIn(BaseModel):
    value: int | None = Field(default=None, ge=20, le=600)
    display_value: float | None = Field(default=None, gt=0, le=600)
    display_unit: Literal["mg", "mmol", ""] = ""
    context: Context | None = None
    meal: str | None = Field(default=None, max_length=20)
    notes: str | None = Field(default=None, max_length=200)


class DoseIn(BaseModel):
    type: InsulinType
    units: float = Field(gt=0, le=100)


class MealIn(BaseModel):
    meal: MealName
    carbs: int = Field(gt=0, le=1000)


# ----- التذكيرات والإشعارات -----
class ReminderIn(BaseModel):
    kind: ReminderKind
    time: str = Field(pattern=TIME_PATTERN)


class ReminderToggle(BaseModel):
    enabled: bool


class PushKeys(BaseModel):
    p256dh: str = Field(max_length=300)
    auth: str = Field(max_length=100)


class PushSubIn(BaseModel):
    endpoint: str = Field(max_length=800)
    keys: PushKeys


class PushEndpointIn(BaseModel):
    endpoint: str = Field(max_length=800)


# ----- استيراد جماعي (للبيانات التجريبية) -----
class BulkReading(BaseModel):
    time: int
    value: int = Field(ge=20, le=600)
    context: Context


class BulkDose(BaseModel):
    time: int
    type: InsulinType
    units: float = Field(gt=0, le=100)


class BulkIn(BaseModel):
    readings: list[BulkReading] = Field(default=[], max_length=500)
    doses: list[BulkDose] = Field(default=[], max_length=200)