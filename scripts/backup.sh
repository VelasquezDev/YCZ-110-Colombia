#!/usr/bin/env bash
# Respaldo lógico de PostgreSQL / Supabase con verificación SHA-256 (Fase 6).
# Uso: DATABASE_URL="postgres://..." scripts/backup.sh [directorio_destino]
set -euo pipefail
: "${DATABASE_URL:?Define DATABASE_URL con la cadena de conexión directa de Supabase (Database > Connection string).}"
OUT_DIR="${1:-./backups}"
mkdir -p "$OUT_DIR"
STAMP=$(date -u +%Y%m%d_%H%M%SZ)
FILE="$OUT_DIR/ycz110_${STAMP}.dump"

if command -v pg_dump >/dev/null 2>&1; then
  pg_dump --format=custom --no-owner --no-privileges --schema=public "$DATABASE_URL" > "$FILE"
else
  docker run --rm postgres:16 pg_dump --format=custom --no-owner --no-privileges --schema=public "$DATABASE_URL" > "$FILE"
fi

sha256sum "$FILE" > "${FILE}.sha256"
echo "Respaldo creado: $FILE ($(du -h "$FILE" | cut -f1))"
echo "Checksum guardado en ${FILE}.sha256"
