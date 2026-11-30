# Python (FastAPI + BullMQ workers) backend. Node is included only because the workers run the
# promptfoo CLI as a subprocess.

# ---- promptfoo CLI + ioredis (for the shared rate-limit hook) ----
FROM node:22-bookworm-slim AS node
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# ---- runtime ----
FROM python:3.11-slim-bookworm
ARG INSTALL_CHROMIUM=true
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    WORKER_STATE_DIR=/tmp/promptfoo-workers \
    RUNS_BASE_DIR=/app/runs CUSTOM_PROVIDERS_DIR=/app/configs
COPY --from=node /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt \
 && if [ "$INSTALL_CHROMIUM" = "true" ]; then python -m playwright install --with-deps chromium; fi
COPY --from=node /app/node_modules ./node_modules
COPY package.json ./
COPY app ./app
COPY configs ./configs
RUN useradd --create-home --uid 10001 app && mkdir -p /app/runs && chown -R app /app/runs
USER app
EXPOSE 4100
# ROLE=all runs API + workers in one process; ROLE=api / ROLE=worker split them.
CMD ["python", "-m", "app"]
