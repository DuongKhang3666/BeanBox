#!/bin/sh
# Chạy Semgrep CE đúng như CI (D-087). Từ gốc repo: sh .semgrep/scan.sh [thư mục kết quả]
# Cần Docker và Node (để tóm tắt). Không đăng nhập, --metrics=off; chỉ tải rule công khai từ registry.
# Kết quả: <out>/semgrep.sarif, <out>/semgrep.json, <out>/summary.md, <out>/semgrep.log.
# Mã thoát: 0 nếu không còn phát hiện mức ERROR (WARNING/INFO chỉ báo cáo); 1 nếu còn; 2 nếu Semgrep lỗi.
# Mã nguồn được chép vào container (không bind mount): bind mount từ Windows chậm hàng chục lần.
# Kiểm quy tắc riêng (ca ruleid:/ok: trong .semgrep/): sh .semgrep/scan.sh --test
set -u
IMAGE='semgrep/semgrep:1.187.0@sha256:0c8dfa7aa1ca8c50233ec9110e8cd88d139dedd603d56507493f74c6f4b3e062'
if [ "${1:-}" = "--test" ]; then
  # Phải chạy từ trong thư mục .semgrep (Semgrep bỏ qua thư mục ẩn nếu truyền .semgrep/ từ gốc repo).
  MSYS_NO_PATHCONV=1 docker run --rm -v "$PWD/.semgrep:/rules" -w /rules "$IMAGE" semgrep --test --metrics=off .
  exit $?
fi
OUT="${1:-semgrep-out}"
TARGETS='backend/src backend/scripts backend/prisma frontend/src frontend/scripts deploy .github docker-compose.yml docker-compose.demo.yml docker-compose.prod.yml .semgrep .semgrepignore'
mkdir -p "$OUT"
# Git Bash trên Windows không được đổi đường dẫn trong container.
export MSYS_NO_PATHCONV=1
# regex_dos bị loại có lý do (D-087): cờ mọi regex.test() trên chuỗi từ request dù regex tuyến tính.
# Test bị loại bằng --exclude (không tin .semgrepignore khi chạy không có git).
CID=$(docker create -w /src "$IMAGE" sh -c 'mkdir -p /out && semgrep scan \
  --metrics=off --disable-version-check --quiet --timeout 30 \
  --exclude-rule ajinabraham.njsscan.dos.regex_dos.regex_dos \
  --exclude=*.test.ts --exclude=*.test.tsx --exclude=*.spec.ts \
  --config p/owasp-top-ten --config p/typescript --config p/javascript --config p/react \
  --config p/nextjs --config p/nodejsscan --config p/expressjs --config p/jwt --config p/secrets \
  --config .semgrep/beanbox.yml --config .semgrep/beanbox-react.yml \
  --sarif-output=/out/semgrep.sarif --json-output=/out/semgrep.json \
  backend/src backend/scripts backend/prisma frontend/src frontend/scripts \
  deploy .github docker-compose.yml docker-compose.demo.yml docker-compose.prod.yml \
  > /out/semgrep.log 2>&1') || exit 2
trap 'docker rm -f "$CID" >/dev/null 2>&1' EXIT
# shellcheck disable=SC2086
tar -c --exclude=node_modules --exclude=generated --exclude=.next $TARGETS | docker cp - "$CID:/src" || exit 2
docker start -a "$CID" >/dev/null
code=$?
docker cp "$CID:/out/." "$OUT/" || exit 2
# Không dùng --error nên phát hiện không làm Semgrep thoát khác 0; khác 0 = Semgrep lỗi.
if [ "$code" -ne 0 ]; then
  echo "Semgrep lỗi (mã $code); xem $OUT/semgrep.log" >&2
  exit 2
fi
node .semgrep/summarize.mjs "$OUT/semgrep.json" > "$OUT/summary.md"
status=$?
cat "$OUT/summary.md"
exit "$status"
