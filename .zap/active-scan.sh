#!/bin/sh
# Quét chủ động ZAP trên stack demo TẠM (D-088). CHỈ chạy tay, không vào CI.
#   docker compose -f docker-compose.demo.yml -f .zap/compose.scan.yml -p beanbox-w6-zapscan up -d --build --wait
#   sh .zap/active-scan.sh beanbox-w6-zapscan zap-out customer   # rồi lặp lại với: admin
#   docker compose -f docker-compose.demo.yml -f .zap/compose.scan.yml -p beanbox-w6-zapscan down -v
# Không bao giờ trỏ vào DB hay stack dev (3000/4000/5432). Mỗi lượt tối đa khoảng 15 phút (token sống 15 phút).
# Ghi báo cáo vào <out>/active-<vai trò>.html|json; không commit.
set -u
PROJECT="${1:?Thiếu tên project compose (chỉ dùng project tạm, không dùng project dev)}"
OUT="${2:-zap-out}"
ROLE="${3:?Thiếu vai trò: customer hoặc admin}"
case "$PROJECT" in
  beanbox|beanbox-dev|beanbox-prod|beanbox-demo) echo "Từ chối: $PROJECT không phải project quét tạm" >&2; exit 2 ;;
esac
case "$ROLE" in
  customer) EMAIL='customer@beanbox.local'; PASS='Demo-only-Customer-2026' ;;
  admin) EMAIL='admin@beanbox.local'; PASS='Demo-only-Admin-2026' ;;
  *) echo "Vai trò phải là customer hoặc admin" >&2; exit 2 ;;
esac
WEB="${ZAP_WARM_URL:-http://127.0.0.1:3300}"
IMAGE='ghcr.io/zaproxy/zaproxy:2.17.1@sha256:d0fa70b1d435b883ed66ab97f8b50a5406dc75e9fbaeef80a8884293c8f9437c'
mkdir -p "$OUT"
cp .zap/active-scan.yaml "$OUT/active-scan.yaml"
chmod -R a+rwX "$OUT" 2>/dev/null || true
# Bearer lấy qua /auth/login (REQUIRE_ADMIN_2FA tắt ở demo nên Admin không cần mã TOTP).
RESP=$(curl -sS -X POST "$WEB/api/v1/auth/login" -H 'Content-Type: application/json' -H "Origin: $WEB" \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASS\"}") || exit 3
TOKEN=$(printf '%s' "$RESP" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const t=JSON.parse(s).data.accessToken;if(!t)throw 0;process.stdout.write(t)}catch{process.exit(1)}})") || {
  echo "Không lấy được access token (2FA bật hay sai mật khẩu?)" >&2; exit 3; }
MSYS_NO_PATHCONV=1 docker run --rm --network "${PROJECT}_default" -v "$PWD/$OUT:/zap/wrk:rw" \
  -e "ZAP_TOKEN=$TOKEN" -e "ZAP_PASS=$ROLE" "$IMAGE" \
  zap.sh -cmd -autorun /zap/wrk/active-scan.yaml
code=$?
[ -f "$OUT/active-$ROLE.json" ] && node .zap/summarize.mjs "$OUT/active-$ROLE.json" | tee "$OUT/active-$ROLE.md"
exit "$code"
