FROM python:3.11-slim-bookworm
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY main.py schemas.py ./
COPY providers/ providers/
COPY tracks/ tracks/
EXPOSE 8000
ENV UVICORN_HOST=0.0.0.0
CMD ["uvicorn", "main:app", "--port", "8000"]
