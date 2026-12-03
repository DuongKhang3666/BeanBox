#!/bin/sh
# ZAP baseline thụ động vào frontend của stack demo (D-088). Từ gốc repo:
#   docker compose -f docker-compose.demo.yml -p beanbox-w6-zap up -d --build --wait
#   sh .zap/baseline.sh beanbox-w6-zap zap-out
#   docker compose -f docker-compose.demo.yml -p beanbox-w6-zap down -v
# Tham số 1: tên project compose (mạng <project>_default). Tham số 2: thư mục kết quả (report.html, report.json, summary.md).
# Mã thoát: 0 đạt (WARN không chặn vì -I); 1 có mức FAIL; khác: lỗi ZAP.
set -u
PROJECT="${1:?Thiếu tên project compose}"
OUT="${2:-zap-out}"
WEB="${ZAP_WARM_URL:-http://127.0.0.1:3300}"
IMAGE='ghcr.io/zaproxy/zaproxy:2.17.1@sha256:d0fa70b1d435b883ed66ab97f8b50a5406dc75e9fbaeef80a8884293c8f9437c'
mkdir -p "$OUT"
OUT_ABS="$(cd "$OUT" && pwd)"
cp .zap/rules.tsv "$OUT/rules.tsv"
# ZAP chạy bằng user zap (uid 1000) trong container: thư mục kết quả phải ghi được.
chmod -R a+rwX "$OUT" 2>/dev/null || true

# Warm-up (giống global-setup của E2E): next start biên dịch route lần đầu chậm, ZAP spider có timeout.
i=0
until curl -fsS -o /dev/null "$WEB/"; do
  i=$((i + 1))
  [ "$i" -gt 60 ] && { echo "Frontend không sẵn sàng tại $WEB" >&2; exit 3; }
  sleep 2
done
for p in / /gio-hang /dang-nhap /dang-ky /lien-he /admin /robots.txt /sitemap.xml /api/v1/health /api/v1/products /danh-muc/ca-phe-hat; do
  curl -sS -o /dev/null --max-time 30 "$WEB$p" || true
done

# Git Bash trên Windows không được đổi đường dẫn trong container.
MSYS_NO_PATHCONV=1 docker run --rm --network "${PROJECT}_default" -v "$OUT_ABS:/zap/wrk:rw" "$IMAGE" \
  zap-baseline.py -t http://frontend:3000 -c rules.tsv -r report.html -J report.json -I -j -m 3 -T 10
code=$?
[ -f "$OUT/report.json" ] && node .zap/summarize.mjs "$OUT/report.json" > "$OUT/summary.md"
[ -f "$OUT/summary.md" ] && cat "$OUT/summary.md"
exit "$code"
