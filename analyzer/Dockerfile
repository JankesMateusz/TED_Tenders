# Usługa analizy (Cloud Run). Kontekst budowania: katalog analyzer/.
# Baza: Python 3.13 (319+ testów przechodzi, patrz docs); 3.15 użyć dopiero po sprawdzeniu dostępności obrazu.
FROM python:3.13-slim

ARG TE_BUILD_SHA=""
ENV TE_BUILD_SHA=${TE_BUILD_SHA} \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    TE_CACHE_DIR=/tmp/te-cache

RUN apt-get update \
    && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-pol tesseract-ocr-osd antiword \
    && ln -s "$(dirname "$(find /usr/share -name pol.traineddata | head -1)")" /opt/tessdata \
    && rm -rf /var/lib/apt/lists/*
ENV TESSDATA_PREFIX=/opt/tessdata
# Build ma się wywrócić, gdy OCR nie widzi języka polskiego (inaczej skany są po cichu nieczytane dopiero w działaniu)
# (te same flagi co w ocr.py; bez --tessdata-dir Tesseract wraca do katalogu domyślnego i błędna ścieżka by nie wyszła)
RUN tesseract --list-langs --tessdata-dir "$TESSDATA_PREFIX" 2>&1 | grep -qx pol

WORKDIR /app
COPY requirements-service.txt .
RUN pip install --no-cache-dir -r requirements-service.txt

COPY src ./src
ENV PYTHONPATH=/app/src

RUN useradd --create-home --uid 10001 te
USER te

# Cloud Run ustawia PORT; jeden worker (współbieżność 1 ustawia się we wdrożeniu).
CMD ["sh", "-c", "exec uvicorn tender_explorer.service.app:create_app --factory --host 0.0.0.0 --port ${PORT:-8080}"]
