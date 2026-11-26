# =============================================================
#  ÇEVİRİ MOTORU — MADLAD-400 (CTranslate2 INT8), yalnızca CPU
#  Derleme bağlamı: apps/translator
#
#  Model imaja gömülmez: ilk açılışta /models birimine indirilir
#  (~3 GB, bir kez). Sonraki açılışlarda diskten yüklenir.
# =============================================================
FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    HF_HUB_DISABLE_TELEMETRY=1 \
    HF_HOME=/models/.hf

RUN apt-get update && apt-get install -y --no-install-recommends tini curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --create-home app \
    && mkdir -p /models && chown app:app /models

WORKDIR /srv
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY app ./app

USER app
EXPOSE 8000

# Süreç ayakta mı? (Model yüklenirken de 200 döner; durum JSON içinde)
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8000/health || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--timeout-graceful-shutdown", "60", "--no-access-log"]
