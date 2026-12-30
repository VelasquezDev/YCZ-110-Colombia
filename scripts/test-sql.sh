#!/usr/bin/env bash
# Prueba las migraciones SQL contra un PostgreSQL 16 local en Docker.
# Uso: scripts/test-sql.sh [fase ...]   (sin argumentos aplica y prueba todas las fases disponibles)
set -euo pipefail
cd "$(dirname "$0")/.."
NAME=ycz-pg-test
PORT=${PGTEST_PORT:-54329}
docker rm -f $NAME >/dev/null 2>&1 || true
docker run -d --name $NAME -e POSTGRES_PASSWORD=test -p $PORT:5432 postgres:16 >/dev/null
for i in $(seq 1 40); do docker exec $NAME pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
sleep 2
export PGPASSWORD=test
PSQL="psql -h 127.0.0.1 -p $PORT -U postgres -v ON_ERROR_STOP=1 -q -X"
command -v psql >/dev/null || PSQL="docker exec -i -e PGPASSWORD=test $NAME psql -U postgres -v ON_ERROR_STOP=1 -q -X"
run() { echo ">> $1"; $PSQL < "$1"; }

$PSQL -d postgres -c "drop database if exists ycz" -c "create database ycz"
PSQL="$PSQL -d ycz"
run supabase/tests/00_supabase_stub.sql
run supabase/schema.sql
# "Esquema vivo" simulado: tu base real ya tiene promotions y create_order(p_coupon_code).
python3 scripts/make_live_stub.py > /tmp/live_stub.sql
run /tmp/live_stub.sql
for f in supabase/migrations/*.sql; do run "$f"; done
for t in supabase/tests/[1-9]*.sql; do [ -e "$t" ] && run "$t"; done
echo "SQL: todas las migraciones y pruebas aplicadas"
