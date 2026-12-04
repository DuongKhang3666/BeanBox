#!/bin/sh
# Lint Docker/compose đúng như CI (D-092). Từ gốc repo: sh .docker-lint/lint.sh
# Cần Docker và Node. Gồm: (1) hadolint cho 4 Dockerfile, (2) `trivy config` cho Dockerfile,
# (3) kiểm siết container ở mọi compose (Trivy không đọc compose).
# Chặn (mã thoát 1): hadolint mức error, trivy config HIGH/CRITICAL (sau .trivyignore.yaml), compose thiếu siết.
# Mức thấp hơn chỉ in ra. Image ghim digest; chạy offline sau lần đầu (Trivy tải bundle luật vào cache).
set -u
HADOLINT_IMAGE='hadolint/hadolint:v2.15.1@sha256:32dac94127fd60b7b7e3fbfc65e1383b9b5e25c9bfd7b8536de7a539fe68a12d'
# Cùng image Trivy ghim ở .github/workflows/ci.yml (job docker).
TRIVY_IMAGE='aquasec/trivy:0.76.2@sha256:8f6bb947dbc528902e11f2f5be52f7b519f6a39d5d148f41166f2040499768fb'
DOCKERFILES='backend/Dockerfile frontend/Dockerfile deploy/caddy/Dockerfile deploy/backup/Dockerfile'
export MSYS_NO_PATHCONV=1
status=0

echo "== hadolint (chặn mức error; cấu hình .hadolint.yaml)"
# Thư mục tạm nằm trong repo (đường dẫn tương đối chạy được cả Git Bash trên Windows lẫn Linux), đã gitignore.
STAGE=.docker-lint/.stage
rm -rf "$STAGE" && mkdir -p "$STAGE"
trap 'rm -rf "$STAGE"' EXIT
for f in $DOCKERFILES; do
  mkdir -p "$STAGE/$(dirname "$f")"
  cp "$f" "$STAGE/$f"
done
cp .hadolint.yaml .trivyignore.yaml "$STAGE/"
# shellcheck disable=SC2086 # DOCKERFILES là danh sách cố định, cần tách từ
CID=$(docker create -w /src "$HADOLINT_IMAGE" hadolint --config .hadolint.yaml $DOCKERFILES) || exit 2
docker cp "$STAGE/." "$CID:/src" || { docker rm -f "$CID" >/dev/null 2>&1; exit 2; }
docker start -a "$CID"
code=$?
docker rm -f "$CID" >/dev/null 2>&1
[ "$code" -eq 0 ] || status=1

echo "== trivy config (Dockerfile; chặn HIGH/CRITICAL; ngoại lệ .trivyignore.yaml)"
# Báo cáo mọi mức (bảng tóm tắt), rồi chặn riêng HIGH/CRITICAL. Cache luật trong volume docker riêng để chạy lại nhanh.
trivy_cfg() {
  CID=$(docker create -w /src -v beanbox-trivy-cache:/root/.cache/trivy "$TRIVY_IMAGE"     config --skip-version-check --ignorefile /src/.trivyignore.yaml "$@" /src) || return 2
  docker cp "$STAGE/." "$CID:/src" || { docker rm -f "$CID" >/dev/null 2>&1; return 2; }
  docker start -a "$CID"
  rc=$?
  docker rm -f "$CID" >/dev/null 2>&1
  return "$rc"
}
trivy_cfg --severity LOW,MEDIUM,HIGH,CRITICAL --format table || status=1
trivy_cfg --severity HIGH,CRITICAL --exit-code 1 --quiet --format table || status=1

echo "== kiểm siết container ở compose"
json() { docker compose "$@" config --format json; }
TMP_JSON="$STAGE/c.json"
# Giá trị giả chỉ để compose nội suy được; không phải secret.
cat > "$STAGE/ci.env" <<'ENVEOF'
PUBLIC_URL=https://ci-only.example.test
SITE_ADDRESS=ci-only.example.test
POSTGRES_USER=ci_only_user
POSTGRES_DB=ci_only_db
POSTGRES_PASSWORD=ci-only-not-a-real-password
JWT_ACCESS_SECRET=ci-only-not-a-real-jwt-secret-0123456789
INTERNAL_API_SECRET=ci-only-not-a-real-internal-secret-0123456789
TOTP_ENCRYPTION_KEY=Y2ktb25seS10b3RwLWtleS0wMTIzNDU2Nzg5YWJjZGU=
ENVEOF
json -f docker-compose.prod.yml --env-file "$STAGE/ci.env" --profile backup --profile tools > "$TMP_JSON" || exit 2
# prod: caddy publish 80/443 ra ngoài là chủ đích (điểm vào duy nhất, D-025)
node .docker-lint/check-compose-hardening.mjs "$TMP_JSON" docker-compose.prod.yml 'caddy:port=điểm vào duy nhất, publish 80/443' || status=1
json -f docker-compose.demo.yml > "$TMP_JSON" || exit 2
node .docker-lint/check-compose-hardening.mjs "$TMP_JSON" docker-compose.demo.yml || status=1
json -f docker-compose.demo.yml -f .zap/compose.scan.yml > "$TMP_JSON" || exit 2
node .docker-lint/check-compose-hardening.mjs "$TMP_JSON" 'demo + .zap/compose.scan.yml' || status=1
# dev: profile app (backend/frontend) chưa siết, chỉ là đường thử nhanh (xem ghi chú đầu docker-compose.yml)
json -f docker-compose.yml --profile app > "$TMP_JSON" || exit 2
node .docker-lint/check-compose-hardening.mjs "$TMP_JSON" docker-compose.yml \
  'backend=profile app, đường thử nhanh chưa siết (D-092)' 'frontend=profile app, đường thử nhanh chưa siết (D-092)' || status=1
exit "$status"
