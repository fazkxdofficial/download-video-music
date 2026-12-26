FROM python:3.12-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip && pip install --no-cache-dir -r requirements.txt
COPY server.py .

ENV PORT=8000
ENV JOBS_DIR=/tmp/dvm_jobs
ENV WORKERS=4
EXPOSE 8000

CMD ["python3", "server.py"]
