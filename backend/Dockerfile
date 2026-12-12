FROM python:3.13-slim-bookworm
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /app/backend
COPY requirements.txt /app/
RUN pip install --no-cache-dir -r /app/requirements.txt
COPY backend/ ./
RUN useradd --create-home app && mkdir -p uploads && chown app:app uploads
USER app
EXPOSE 4000
CMD ["python", "serve.py"]
