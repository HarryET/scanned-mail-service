FROM python:3.11-slim

# Install system dependencies
RUN apt-get update && apt-get install -y \
    tesseract-ocr \
    poppler-utils \
    webp \
    && rm -rf /var/lib/apt/lists/*

# Install Python dependencies
RUN pip install --no-cache-dir flask gunicorn

# Copy application
WORKDIR /app
COPY server.py .

# Expose port
EXPOSE 8080

# Run server
CMD ["gunicorn", "--bind", "0.0.0.0:8080", "--timeout", "300", "server:app"]