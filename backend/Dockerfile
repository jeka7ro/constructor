FROM python:3.11-slim-bookworm

WORKDIR /app

# System dependencies for psycopg2 + Playwright Chromium PDF rendering
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    libpq-dev \
    && rm -rf /var/lib/apt/lists/*

# Install Python dependencies first (cached layer)
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# Install Playwright Chromium + OS libs (cached layer for fast future deploys)
RUN playwright install --with-deps chromium

# Copy backend source
COPY . .

# Ensure local uploads directory exists
RUN mkdir -p /app/uploads/pdfs

CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000}"]
