"""Mapowanie kodów błędów silnika na odpowiedzi HTTP (plan, sekcja 5.1 i 5.2)."""
from __future__ import annotations

# Kody, przy których usługa odpowiada nie-200 (reszta porażek to HTTP 200 ze `status: failed`).
HTTP_STATUS = {"INVALID_REQUEST": 400, "MODEL_UNAVAILABLE": 503}


def error_body(code: str, message: str, retryable: bool = False) -> dict:
    return {"error": {"code": code, "message": message, "retryable": retryable}}


def http_status_for(response: dict) -> int:
    if response.get("status") != "failed":
        return 200
    return HTTP_STATUS.get((response.get("error") or {}).get("code"), 200)
