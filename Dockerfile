# iss in a container: `iss serve` on 0.0.0.0:8765, for a port published to the host's 127.0.0.1.
# Mount the issues folder (the whole git repo that holds it, so sync can commit) and set ISS_ROOT.
# Tokens: ISS_TOKEN_<REMOTE>_FILE pointing at a container secret.

# --- the web frontend: writes /app/src/iss/static
FROM node:22-slim AS web
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# --- the Python package and its locked dependencies, in /opt/venv
FROM python:3.12-slim AS build
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv
ENV UV_PROJECT_ENVIRONMENT=/opt/venv \
    UV_LINK_MODE=copy \
    UV_COMPILE_BYTECODE=1 \
    UV_PYTHON_DOWNLOADS=never
WORKDIR /app
COPY pyproject.toml uv.lock README.md ./
RUN uv sync --frozen --no-dev --extra web --no-install-project
COPY src/ src/
COPY --from=web /app/src/iss/static/ src/iss/static/
RUN uv sync --frozen --no-dev --extra web --no-editable

# --- runtime
FROM python:3.12-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /opt/venv /opt/venv
# HOME must be writable for whatever uid the container runs as (git wants one).
ENV PATH=/opt/venv/bin:$PATH \
    HOME=/tmp \
    PYTHONUNBUFFERED=1
EXPOSE 8765
ENTRYPOINT ["iss"]
CMD ["serve", "--host", "0.0.0.0"]
