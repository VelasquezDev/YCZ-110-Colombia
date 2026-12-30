#!/usr/bin/env bash
# Prueba real de respaldo y restauración sobre el contenedor ycz-pg-test (Fase 6).
set -euo pipefail
cd "$(dirname "$0")/.."
NAME=ycz-pg-test
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

docker exec -e PGPASSWORD=test "$NAME" pg_dump -U postgres -d ycz --format=custom --no-owner --no-privileges --schema=auth --schema=public > "$TMP/ycz.dump"
sha256sum "$TMP/ycz.dump" > "$TMP/ycz.dump.sha256"
sha256sum -c "$TMP/ycz.dump.sha256" >/dev/null

docker exec -e PGPASSWORD=test "$NAME" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q \
  -c "drop database if exists ycz_restore_check" -c "create database ycz_restore_check"
docker exec -e PGPASSWORD=test "$NAME" psql -U postgres -d ycz_restore_check -v ON_ERROR_STOP=1 -q \
  -c "drop schema public cascade"
docker exec -i -e PGPASSWORD=test "$NAME" pg_restore -U postgres -d ycz_restore_check --no-owner --no-privileges < "$TMP/ycz.dump"

COUNTS=$(docker exec -e PGPASSWORD=test "$NAME" psql -U postgres -d ycz_restore_check -t -A -c "
  select (select count(*) from public.co_departments) || ',' ||
         (select count(*) from public.co_municipalities) || ',' ||
         (select count(*) from public.legal_documents) || ',' ||
         (select count(*) from public.products);")
echo "Restauración verificada (dptos,mpios,legal,productos): $COUNTS"
[ "${COUNTS%%,*}" = "33" ] || { echo "Error en conteo restaurado"; exit 1; }
echo "PRUEBA DE RESPALDO Y RESTAURACIÓN: OK"
