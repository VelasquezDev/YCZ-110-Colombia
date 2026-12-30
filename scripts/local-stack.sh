#!/usr/bin/env bash
# Pila local casi idéntica a Supabase: PostgreSQL + GoTrue (Auth) + PostgREST, todo en Docker.
# Uso: scripts/local-stack.sh up | down | reset-db
# Luego:  node scripts/dev-server.mjs   (sirve el sitio, las Netlify Functions y un gateway tipo Supabase)
set -euo pipefail
cd "$(dirname "$0")/.."
JWT_SECRET=${JWT_SECRET:-super-secret-jwt-token-with-at-least-32-characters-long}
PGPORT=${PGPORT_LOCAL:-54330}
NET=ycz-net
PSQL_BASE="docker exec -i -e PGPASSWORD=test ycz-pg psql -U postgres -v ON_ERROR_STOP=1 -q -X"

apply_app_sql() {
  python3 scripts/make_live_stub.py > /tmp/live_stub.sql
  $PSQL_BASE -d ycz < supabase/schema.sql
  $PSQL_BASE -d ycz < /tmp/live_stub.sql
  for f in supabase/migrations/*.sql; do echo ">> $f"; $PSQL_BASE -d ycz < "$f"; done
  [ -f supabase/tests/seed_e2e.sql ] && $PSQL_BASE -d ycz < supabase/tests/seed_e2e.sql || true
  docker restart ycz-rest >/dev/null   # recarga el esquema de PostgREST
}

case "${1:-up}" in
  down)
    docker rm -f ycz-rest ycz-auth ycz-pg >/dev/null 2>&1 || true
    docker network rm $NET >/dev/null 2>&1 || true ;;
  reset-db)
    docker rm -f ycz-rest >/dev/null 2>&1 || true
    $PSQL_BASE -d postgres -c "drop schema public cascade" -c "create schema public" -c "grant usage on schema public to anon, authenticated, service_role" 2>/dev/null || true
    echo "Usa 'down' y luego 'up' para un reinicio completo." ;;
  up)
    "$0" down
    docker network create $NET >/dev/null
    docker run -d --name ycz-pg --network $NET -p $PGPORT:5432 -e POSTGRES_PASSWORD=test postgres:16 >/dev/null
    for i in $(seq 1 40); do docker exec ycz-pg pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done; sleep 2
    $PSQL_BASE -d postgres -c "create database ycz"
    $PSQL_BASE -d ycz < supabase/tests/00a_roles_stack.sql
    docker run -d --name ycz-auth --network $NET -p 9999:9999 \
      -e GOTRUE_API_HOST=0.0.0.0 -e GOTRUE_API_PORT=9999 -e API_EXTERNAL_URL=http://localhost:8888/_sb \
      -e GOTRUE_DB_DRIVER=postgres -e GOTRUE_DB_DATABASE_URL="postgres://supabase_auth_admin:test@ycz-pg:5432/ycz?search_path=auth" \
      -e GOTRUE_DB_NAMESPACE=auth -e GOTRUE_SITE_URL=http://localhost:8888 -e GOTRUE_JWT_SECRET="$JWT_SECRET" \
      -e GOTRUE_JWT_EXP=3600 -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated -e GOTRUE_DISABLE_SIGNUP=true \
      -e GOTRUE_MAILER_AUTOCONFIRM=true -e GOTRUE_SMTP_HOST=localhost -e GOTRUE_SMTP_PORT=2500 -e GOTRUE_SMTP_ADMIN_EMAIL=admin@example.com \
      -e GOTRUE_MFA_ENABLED=true -e GOTRUE_MFA_TOTP_ENROLL_ENABLED=true -e GOTRUE_MFA_TOTP_VERIFY_ENABLED=true \
      -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true -e GOTRUE_URI_ALLOW_LIST="http://localhost:8888/**" \
      supabase/gotrue:v2.158.1 >/dev/null
    for i in $(seq 1 60); do curl -sf http://127.0.0.1:9999/health >/dev/null 2>&1 && break; sleep 1; done
    curl -sf http://127.0.0.1:9999/health >/dev/null || { docker logs ycz-auth | tail -20; exit 1; }
    docker run -d --name ycz-rest --network $NET -p 3001:3000 \
      -e PGRST_DB_URI="postgres://authenticator:test@ycz-pg:5432/ycz" -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon \
      -e PGRST_JWT_SECRET="$JWT_SECRET" -e PGRST_DB_MAX_ROWS=1000 postgrest/postgrest:v12.2.3 >/dev/null
    apply_app_sql
    for i in $(seq 1 30); do curl -sf http://127.0.0.1:3001/ >/dev/null 2>&1 && break; sleep 1; done
    echo "Pila local lista: PG :$PGPORT · Auth :9999 · REST :3001" ;;
esac
