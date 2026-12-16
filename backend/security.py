"""
security.py
- تشفير كلمة السر (PBKDF2 + salt عشوائي)
- التوكن JWT (يثبت أن المستعمل دخل)
"""
import hashlib
import hmac
import os
import time
import jwt

# المفتاح السري: في الاستعمال الحقيقي لازم يتحط في متغير بيئة DIACARE_SECRET
SECRET_KEY = os.environ.get(
    "DIACARE_SECRET", "dev-only-secret-change-me-before-real-use"
)
ALGORITHM = "HS256"
TOKEN_DAYS = 7
ROUNDS = 310_000                      # عدد دورات التشفير (كل ما كبر كل ما صعب التخمين)


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, ROUNDS)
    return f"{ROUNDS}${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        rounds, salt_hex, digest_hex = stored.split("$")
        digest = hashlib.pbkdf2_hmac(
            "sha256", password.encode(), bytes.fromhex(salt_hex), int(rounds)
        )
        return hmac.compare_digest(digest.hex(), digest_hex)
    except ValueError:
        return False


def create_token(user_id: int) -> str:
    payload = {"sub": str(user_id), "exp": int(time.time()) + TOKEN_DAYS * 86400}
    return jwt.encode(payload, SECRET_KEY, algorithm=ALGORITHM)


def read_token(token: str) -> int | None:
    """يرجع رقم المستعمل، أو None إذا التوكن خاطئ أو انتهت صلاحيته."""
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        return int(payload["sub"])
    except (jwt.PyJWTError, KeyError, ValueError):
        return None