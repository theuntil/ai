"""
Çeviri motoru HTTP servisi (yalnızca iç ağ).

  GET  /health      → durum, model, hız istatistikleri
  POST /translate   → { texts: [...], source: "tr", target: "en", beam_size?: 2 }
                      ← { translations: [...], model, tokens_in, tokens_out, ms }
  GET  /languages?codes=en,ru,ar  → hangi diller destekleniyor
"""

from __future__ import annotations

import hmac
import logging
import os
import re
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from .engine import Engine, EngineError

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO").upper(), format="%(asctime)s %(levelname)s %(name)s: %(message)s")

LANG_RE = re.compile(r"^[a-z]{2,3}(-[A-Za-z]{2,4})?$")
MAX_TEXTS = 500
MAX_CHARS = 200_000
TOKEN = os.getenv("ENGINE_TOKEN") or None

engine = Engine()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Model arka planda yüklenir: servis hemen ayağa kalkar, /health durumu gösterir
    engine.start_background()
    yield


app = FastAPI(title="Çeviri motoru", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


class TranslateIn(BaseModel):
    texts: list[str] = Field(min_length=1, max_length=MAX_TEXTS)
    source: str = "tr"
    target: str
    beam_size: int | None = Field(default=None, ge=1, le=8)


def _err(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"code": code, "message": message}})


@app.middleware("http")
async def _auth(request: Request, call_next):
    if TOKEN and request.url.path != "/health":
        got = request.headers.get("authorization", "").removeprefix("Bearer ").strip()
        if not hmac.compare_digest(got, TOKEN):
            return _err(401, "unauthorized", "Yetkisiz")
    return await call_next(request)


@app.get("/health")
def health():
    h = engine.health()
    return JSONResponse(status_code=200, content=h)


@app.get("/languages")
def languages(codes: str = ""):
    out = {}
    for c in [x.strip() for x in codes.split(",") if x.strip()][:100]:
        out[c] = bool(LANG_RE.match(c)) and engine.supports(c)
    return {"status": engine.status, "languages": out}


@app.post("/translate")
def translate(body: TranslateIn):
    # FastAPI senkron uçları iş parçacığı havuzunda çalıştırır; motor kendi kilidiyle sıraya koyar
    if not LANG_RE.match(body.source) or not LANG_RE.match(body.target):
        return _err(400, "invalid_language", "Dil kodu geçersiz")
    if sum(len(t) for t in body.texts) > MAX_CHARS:
        return _err(413, "payload_too_large", f"Tek istekte en fazla {MAX_CHARS} karakter")
    try:
        return engine.translate(body.texts, body.source, body.target, body.beam_size)
    except EngineError as e:
        return _err(e.status, e.code, str(e))
