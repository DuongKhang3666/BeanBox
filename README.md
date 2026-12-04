# BeanBox

[![CI](https://github.com/DuongKhang3666/BeanBox/actions/workflows/ci.yml/badge.svg)](https://github.com/DuongKhang3666/BeanBox/actions/workflows/ci.yml)

BeanBox là web thương mại điện tử bán hạt cà phê, dụng cụ pha chế và phụ kiện, giao diện tiếng Việt, tiền tệ VND. Đây là dự án portfolio full-stack (Next.js, Express, Prisma, PostgreSQL) chạy trên localhost: clone về và chạy bằng một lệnh Docker là có site, dữ liệu mẫu và tài khoản demo.

Mọi thanh toán và vận chuyển trong bản demo đều là giả lập (cổng VNPay/MoMo giả, chuyển khoản VietQR demo, mã vận đơn và hành trình mô phỏng), không có tiền thật và không gọi dịch vụ ngoài. Phần lõi (giá, tồn kho, thanh toán, phiên đăng nhập) vẫn đi qua đúng logic như khi dùng nhà cung cấp thật; xem [tổng quan quyết định kỹ thuật](docs/overview.md).

**Trạng thái:** hoàn thiện, chỉ bảo trì (Dependabot). Roadmap tính năng đã đóng (2026-11-23, [roadmap](docs/roadmap-next.md)); **Đợt 6 – Bảo mật đã xong (2026-12-04, [D-085](docs/decisions.md#d-085-mở-lại-dự-án-cho-đợt-6--bảo-mật)..D-096)**: threat model STRIDE + bảng kiểm OWASP ASVS 5.0 L2 và Top 10:2025 ([security.md](docs/security.md)), SAST Semgrep, DAST ZAP, test phân quyền tự liệt kê route, fuzz seed cố định, siết container, SBOM. Các bước CI mới của Đợt 6 đã chạy tương đương cục bộ, chưa chạy trên runner GitHub. Số liệu kiểm thử và đo tải ở [Kiểm thử và CI](#kiểm-thử-và-ci); phần bảo mật ở [Bảo mật](#bảo-mật).

## Mục lục

- [Chạy demo bằng một lệnh](#chạy-demo-bằng-một-lệnh)
- [Kịch bản demo 5 phút](#kịch-bản-demo-5-phút)
- [Tour tính năng](#tour-tính-năng)
- [Điểm kỹ thuật nổi bật](#điểm-kỹ-thuật-nổi-bật)
- [Kiến trúc](#kiến-trúc)
- [Stack](#stack)
- [Chạy từng phần để phát triển](#chạy-từng-phần-để-phát-triển)
- [Kiểm thử và CI](#kiểm-thử-và-ci)
- [Bảo mật](#bảo-mật)
- [Cấu trúc thư mục](#cấu-trúc-thư-mục)
- [Triển khai](#triển-khai)
- [Tài liệu](#tài-liệu)

## Chạy demo bằng một lệnh

Chỉ cần Docker (Compose v2), không cần cài Node hay Postgres. Lệnh dưới dựng sẵn DB, migrate, seed cơ bản, seed nhiều (khoảng 160 sản phẩm, 150 khách, 300 đơn kèm đánh giá, D-084), khoảng 1.500 đơn demo trong 90 ngày, backend, frontend và một Mailpit riêng (D-066).

```bash
docker compose -f docker-compose.demo.yml up --build     # PowerShell và Git Bash giống nhau
```

- Web: <http://localhost:3300> (khu quản trị: `/admin`). Email đặt hàng/hủy xem ở Mailpit: <http://localhost:8026>.
- Tài khoản demo (mật khẩu công khai, chỉ dùng cho demo local):

  | Vai trò    | Email                    | Mật khẩu                  |
  | ---------- | ------------------------ | ------------------------- |
  | Admin      | `admin@beanbox.local`    | `Demo-only-Admin-2026`    |
  | Staff      | `staff@beanbox.local`    | `Demo-only-Staff-2026`    |
  | Khách hàng | `customer@beanbox.local` | `Demo-only-Customer-2026` |

- Dừng và xóa sạch dữ liệu demo: `docker compose -f docker-compose.demo.yml down -v` (thêm `--rmi local` nếu muốn xóa cả image đã build). Chỉ `Ctrl+C` hoặc `down` (không `-v`) thì dữ liệu giữ lại và lần `up` sau không sinh thêm đơn.
- Cổng host dùng: 3300 và 8026 (bind 127.0.0.1); không đụng môi trường dev (3000/4000/5432/8025).
- Thời gian và RAM (đo lại 2026-11-23, máy dev, Docker Desktop): `up --build -d` tới khi `http://localhost:3300` trả 200 mất khoảng 150 giây khi đã có cache lớp build (lần đầu không cache khoảng 5 phút, chưa tính tải image nền). Cần khoảng 2 GB RAM trống khi build; lúc chạy 4 container dùng khoảng 230 MB ngay sau khi khởi động và khoảng 380 MB sau khi chạy kịch bản.

## Kịch bản demo 5 phút

Mở <http://localhost:3300> sau khi chạy demo. Mỗi bước ghi tài khoản dùng; "khách" là chưa đăng nhập.

1. **Duyệt và so sánh (khách).** Vào "Cà phê hạt" (`/danh-muc/ca-phe-hat`), lọc theo mức rang hoặc xuất xứ, bấm "So sánh" ở 2-3 sản phẩm rồi mở `/so-sanh` để xem bảng thông số.
2. **Thanh toán VNPay giả (khách).** Ở trang sản phẩm bấm "Thêm vào giỏ", vào `/gio-hang` chọn "Tiến hành thanh toán", điền thông tin giao hàng (dữ liệu giả, ví dụ SĐT `0912345678`), chọn VNPay (có nhãn "Giả lập, không trừ tiền thật"), tích đồng ý điều khoản, bấm "Đặt hàng". Ở trang cổng giả bấm "Thanh toán thành công" để về trang "Thanh toán thành công". Thử thêm "Thanh toán thất bại" hoặc "Hủy giao dịch" ở một đơn khác để xem đơn vẫn chờ thanh toán.
3. **Chuyển khoản có QR (khách).** Đặt đơn khác, chọn "Chuyển khoản". Trang đặt hàng thành công hiện mã QR VietQR kèm cảnh báo "KHÔNG chuyển tiền thật"; bấm "Tôi đã chuyển khoản". Đơn vẫn "Chờ thanh toán" vì chỉ nhân viên mới xác nhận được. Ghi lại mã đơn và SĐT đã nhập.
4. **Nhân viên xử lý (staff).** Đăng nhập `staff@beanbox.local`, vào `/admin/don-hang`, chọn bộ lọc "Khách báo đã chuyển khoản", mở đơn và bấm "Xác nhận đã nhận tiền" (xác nhận lần hai). Sau đó bấm "Bắt đầu đóng gói", rồi "Giao cho vận chuyển" và để trống ô mã vận đơn: hệ thống tự sinh mã giả dạng `BBL-YYYYMMDD-XXXXXX`.
5. **Tra cứu đơn (khách).** Mở `/tra-cuu-don-hang`, nhập mã đơn và SĐT ở bước 3. Trang hiện dự kiến giao và khối "Hành trình vận chuyển (mô phỏng)": mốc "Đã bàn giao cho đơn vị vận chuyển" có ngay, các mốc sau xuất hiện theo giờ thật (lấy hàng sau 2 giờ, v.v.).
6. **Phân tích và xuất CSV (admin).** Đăng nhập `admin@beanbox.local`, vào `/admin/phan-tich`: KPI so với kỳ trước, biểu đồ doanh thu, cơ cấu theo danh mục/thanh toán/tỉnh; kéo xuống hàng KPI có "Lợi nhuận gộp", "Biên lợi nhuận gộp" và "Độ phủ giá vốn" (D-078; chỉ Admin thấy giá vốn); bấm "Xuất CSV" ở một khối để tải file (ghi vào nhật ký tại `/admin/nhat-ky`).
7. **Xác thực 2 lớp (staff).** Đăng nhập staff, vào `/tai-khoan`, mục "Xác thực 2 lớp": "Bật xác thực 2 lớp", nhập mật khẩu, quét QR bằng ứng dụng xác thực (Google/Microsoft Authenticator...) hoặc nhập khóa bằng tay, nhập mã 6 số, lưu 10 mã dự phòng. Đăng xuất rồi đăng nhập lại: sau mật khẩu sẽ có bước "Xác thực 2 lớp". Muốn trở lại như cũ: tắt trong cùng mục, hoặc admin đặt lại ở `/admin/nguoi-dung`.
8. **Dữ liệu cá nhân (khách).** Đăng ký một tài khoản mới (để không xóa tài khoản demo), vào `/tai-khoan`, mục "Dữ liệu cá nhân": "Tải dữ liệu của tôi (JSON)" và "Xóa tài khoản" (nhập mật khẩu và cụm `XOA TAI KHOAN`; bị chặn khi còn đơn đang xử lý). Tài khoản bị ẩn danh hóa, đơn cũ vẫn được giữ để đối soát.
9. **Độ tươi hạt và Mua lại (khách hàng).** Đăng nhập `customer@beanbox.local`, mở một sản phẩm cà phê hạt: dưới biến thể có dòng "Ngày rang: ... (Rang X ngày trước)" (cảnh báo khi quá 30 ngày; quá 90 ngày thì ngừng bán, D-082). Tài khoản demo chưa có đơn nên hãy đặt một đơn COD khi đang đăng nhập (dùng địa chỉ đã lưu), rồi vào `/tai-khoan/don-hang`, mở đơn đó và bấm "Mua lại" để đưa lại các dòng còn bán được vào giỏ (D-077).
10. **Email (Mailpit).** Mở <http://localhost:8026> để xem email xác nhận đơn và email đổi trạng thái của các bước trên.

## Tour tính năng

### Khách hàng

- Danh mục, chi tiết sản phẩm (biến thể, giá khuyến mãi, tồn kho), lọc, sắp xếp, tìm kiếm không phân biệt dấu tiếng Việt kèm gợi ý khi gõ.
- Gợi ý "Sản phẩm liên quan" (chấm điểm theo danh mục, thương hiệu, tag, thông số, giá) và "Thường được mua cùng" (từ đơn thật, chỉ hiện khi có ít nhất 2 khách khác nhau mua cùng; demo một lệnh sinh sẵn 1.500 đơn nên mục này có dữ liệu ở trang sản phẩm, còn môi trường dev chỉ seed sạch thì trống cho tới khi có đơn).
- So sánh 2-4 sản phẩm (lưu ở trình duyệt, chia sẻ bằng `?sp=`), giỏ hàng lưu ở server cho cả khách vãng lai, mã giảm giá, phí ship theo khu vực và khối lượng.
- Độ tươi hạt (D-082): trang sản phẩm hiện "Ngày rang" và "Rang X ngày trước"; quá 30 ngày có cảnh báo, quá 90 ngày thì ngừng bán và server từ chối ở giỏ, báo giá và đặt đơn. "Mua lại" ở chi tiết đơn đưa các dòng còn bán được vào giỏ (D-077).
- Đánh giá (chỉ người đã nhận hàng), trang chính sách, giới thiệu, liên hệ (captcha Turnstile tùy chọn). SEO: sitemap có `lastmod`, canonical/noindex, ảnh Open Graph tự sinh, JSON-LD, trang chủ ISR 60 giây.

| Danh mục có bộ lọc                                                               | So sánh sản phẩm                                          |
| -------------------------------------------------------------------------------- | --------------------------------------------------------- |
| ![Danh sách cà phê hạt với bộ lọc và nút so sánh](docs/screenshots/category.png) | ![Bảng so sánh ba sản phẩm](docs/screenshots/compare.png) |

| Chi tiết sản phẩm                                                           | Trang chủ trên điện thoại                                      |
| --------------------------------------------------------------------------- | -------------------------------------------------------------- |
| ![Chi tiết sản phẩm với biến thể và giá sale](docs/screenshots/product.png) | ![Trang chủ trên điện thoại](docs/screenshots/mobile-home.png) |

![Trang chủ (desktop)](docs/screenshots/home.png)

### Thanh toán và vận chuyển (giả lập)

- Checkout: COD, VNPay sandbox hoặc Stripe test mode khi có khóa; bật `PAYMENT_MOCKS_ENABLED` và `BANK_TRANSFER_ENABLED` (đã bật sẵn trong demo một lệnh, xem [docs/payments-setup.md](docs/payments-setup.md)) để có VNPay/MoMo giả và chuyển khoản VietQR.
- Cổng giả đi qua đúng hàm xử lý IPN có chữ ký như cổng thật; chuyển khoản chỉ thành "đã thanh toán" khi nhân viên xác nhận.
- Giao hàng giả lập: ngày giao dự kiến theo vùng và phương thức, mã vận đơn giả, hành trình mô phỏng tính từ lịch sử đơn (nhãn "giả lập" luôn hiện).
- Khách vãng lai tra cứu và hủy đơn bằng mã đơn + SĐT; nhập sai 5 lần trong 15 phút thì khóa tạm mã đơn đó 15 phút (D-076).

| Cổng VNPay giả lập                                                                                     | Chuyển khoản VietQR demo                                                                                  |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| ![Trang cổng VNPay giả lập có cảnh báo không trừ tiền thật](docs/screenshots/payment-mock-gateway.png) | ![Đơn chờ chuyển khoản có mã QR VietQR và cảnh báo tài khoản demo](docs/screenshots/bank-transfer-qr.png) |

![Tra cứu đơn đang giao có mã vận đơn giả và hành trình mô phỏng](docs/screenshots/order-tracking-shipment.png)

| Giỏ hàng                                              | Thanh toán                                                             |
| ----------------------------------------------------- | ---------------------------------------------------------------------- |
| ![Giỏ hàng có ba sản phẩm](docs/screenshots/cart.png) | ![Form thanh toán đã điền dữ liệu demo](docs/screenshots/checkout.png) |

### Tài khoản và bảo mật

- Đăng ký, xác thực email, quên/đặt lại mật khẩu, sổ địa chỉ (dữ liệu hành chính 2 cấp), lịch sử đơn, yêu thích.
- Xác thực 2 lớp (TOTP) tùy chọn cho Staff/Admin: QR, 10 mã dự phòng, đăng nhập 2 bước; Admin đặt lại 2FA của người khác; cờ `REQUIRE_ADMIN_2FA` (mặc định tắt) để bắt buộc với Admin.
- Dữ liệu cá nhân: khách tải bản sao dữ liệu (JSON) và tự xóa tài khoản (ẩn danh hóa, giữ đơn để đối soát).
- Ảnh đại diện chỉ nhận đường dẫn `/uploads/...` hoặc https có host trong danh sách cho phép (`AVATAR_URL_HOSTS`, D-081); giá trị khác bị từ chối ở server và không được hiển thị ở frontend.

| Đăng nhập bước 2 (mã 2 lớp)                                                  | Bảo mật tài khoản và dữ liệu cá nhân                                                       |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| ![Bước nhập mã xác thực 2 lớp khi đăng nhập](docs/screenshots/login-2fa.png) | ![Mục xác thực 2 lớp đã bật và mục dữ liệu cá nhân](docs/screenshots/account-security.png) |

| Đơn hàng của tôi                                                                 | Tra cứu đơn khách vãng lai                                                             |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| ![Danh sách đơn hàng trong tài khoản khách](docs/screenshots/account-orders.png) | ![Kết quả tra cứu đơn bằng mã đơn và số điện thoại](docs/screenshots/order-lookup.png) |

### Quản trị và phân tích

- Dashboard, quản lý đơn theo máy trạng thái (xác nhận, giao, hủy, ghi nhận hoàn tiền thủ công, xác nhận chuyển khoản), sản phẩm/biến thể/ảnh, danh mục, thương hiệu, tồn kho kèm lịch sử, mã giảm giá, đánh giá, liên hệ, nhật ký thao tác, cài đặt cửa hàng, quản lý người dùng.
- Công cụ vận hành (D-071..D-073): ghi chú nội bộ trên đơn (khách không thấy), chọn nhiều đơn để in phiếu giao hàng loạt (tối đa 50 đơn), xuất/nhập CSV sản phẩm (xem trước từng dòng, áp dụng trong một transaction, không bao giờ đổi slug/SKU).
- Giá vốn và lợi nhuận gộp (D-078): nhập hàng kèm đơn giá tính giá vốn bình quân gia quyền di động theo biến thể, chụp vào dòng đơn lúc đặt; `/admin/phan-tich` có lợi nhuận gộp, biên và độ phủ giá vốn (chỉ Admin; đơn cũ chưa có giá vốn, không đoán).
- Phân tích kinh doanh (chỉ Admin, `/admin/phan-tich`; định nghĩa chỉ số ở [D-049](docs/decisions.md#d-049-khu-phân-tích-kinh-doanh-chỉ-admin), API ở [api-contract §16](docs/api-contract.md)): KPI so với kỳ trước, doanh thu theo ngày/tuần/tháng (có bảng thay thế cho trình đọc màn hình), cơ cấu theo danh mục, thương hiệu, thanh toán, giao hàng, tỉnh; top sản phẩm, top khách, khách mới/quay lại; vận hành, tồn kho, hiệu quả mã giảm giá; xuất CSV (chống CSV injection, có audit và rate limit) và bản in.

| Phân tích kinh doanh                                                                                              | Cơ cấu doanh thu                                                                  |
| ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| ![Phân tích kinh doanh: KPI so với kỳ trước và biểu đồ doanh thu theo ngày](docs/screenshots/admin-analytics.png) | ![Cơ cấu doanh thu theo danh mục](docs/screenshots/admin-analytics-breakdown.png) |

| Dashboard quản trị                                                                               | Sửa sản phẩm                                                              |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| ![Dashboard quản trị với doanh thu và đơn theo trạng thái](docs/screenshots/admin-dashboard.png) | ![Form sửa sản phẩm trong admin](docs/screenshots/admin-product-edit.png) |

| Quản lý đơn hàng                                                       | Quản lý đơn hàng trên điện thoại                                                        |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| ![Trang quản lý đơn hàng của admin](docs/screenshots/admin-orders.png) | ![Quản lý đơn hàng của admin trên điện thoại](docs/screenshots/mobile-admin-orders.png) |

Ảnh chụp bằng script tái lập được trên DB tạm với dữ liệu demo (đơn sinh ngẫu nhiên có seed cố định, không phải số liệu thật); xem [docs/screenshots/README.md](docs/screenshots/README.md).

### Vận hành

- Docker Compose cho demo (một lệnh), dev và production (Caddy với HTTPS tự động, rate limit ở edge), backup hằng ngày (off-site tùy chọn, mã hóa age), giám sát uptime bằng script.
- Job nền hủy đơn quá hạn thanh toán, dọn dữ liệu hết hạn và làm mới giá theo mốc sale (D-080); gửi email bền vững (thử lại, không chặn đặt hàng); tắt êm khi nhận SIGTERM hoặc lỗi tiến trình (D-079).
- Cache HTTP ngắn cho catalog và ảnh bất biến (D-075).
- CI GitHub Actions 9 job, gồm SAST Semgrep và DAST ZAP baseline (xem [Kiểm thử và CI](#kiểm-thử-và-ci)); không có deploy tự động.

## Điểm kỹ thuật nổi bật

Bảng tổng hợp quyết định theo chủ đề nằm ở [docs/overview.md](docs/overview.md); danh sách đầy đủ ở [docs/decisions.md](docs/decisions.md).

- **Tiền và giá tính ở server:** mọi số tiền là `Int` VND, checkout không nhận giá từ client mà tính lại giá, mã giảm giá, phí ship và phụ phí khối lượng từ giỏ ([D-003](docs/decisions.md#d-003-phụ-phí-khối-lượng-và-freeship), [kiến trúc, mục 5](docs/architecture.md#5-giỏ-hàng-giá-đơn-hàng)).
- **Idempotency khi đặt đơn:** `POST /orders` bắt buộc `Idempotency-Key`, lưu fingerprint gắn người gọi nên cùng key khác payload hoặc khác người gọi trả 409 ([D-010](docs/decisions.md#d-010-quy-tắc-nghiệp-vụ-checkout-m3)).
- **Giữ tồn kho có điều kiện:** `UPDATE ... SET stock = stock - n WHERE stock >= n` trong một transaction, khóa variant theo thứ tự id để tránh deadlock, hoàn kho và lượt mã khi hủy ([D-004](docs/decisions.md#d-004-giữ-lượt-mã-giảm-giá-khi-tạo-đơn)).
- **Refresh token xoay vòng:** refresh token ngẫu nhiên chỉ lưu SHA-256, cookie httpOnly, dùng lại token đã thu hồi sẽ thu hồi cả chuỗi phiên; access token gắn với phiên nên bị chặn ngay khi đăng xuất hoặc đổi quyền ([D-045](docs/decisions.md#d-045-rà-soát-bảo-mật-sau-m8)).
- **CSP có nonce cho `/admin`:** nonce theo request cùng `'strict-dynamic'` cho khu quản trị; storefront giữ `'unsafe-inline'` để còn static/ISR và đánh đổi này được ghi rõ ([D-040](docs/decisions.md#d-040-csp-ở-m8)).
- **Cổng thanh toán giả đi qua đúng đường thật:** `POST /mock-gateway/*/complete` kiểm chữ ký rồi gọi trực tiếp handler IPN có chữ ký, đối chiếu số tiền và `applyPaymentResult` idempotent, không có đường tắt vào DB ([D-060](docs/decisions.md#d-060-thanh-toán-giả-lập-cho-demo-vnpay-giả-momo-giả)).
- **TOTP tự cài theo RFC 6238:** kiểm bằng vector chuẩn, secret mã hóa AES-256-GCM (AAD là userId), chống dùng lại bằng cập nhật nguyên tử `lastStep`, tối đa 5 lượt thử mỗi challenge và khóa tạm ([D-063](docs/decisions.md#d-063-xác-thực-2-lớp-totp-cho-staff-và-admin), cờ bắt buộc cho Admin: [D-070](docs/decisions.md#d-070-bắt-buộc-2fa-cho-admin-bằng-cờ-require_admin_2fa)).
- **Ẩn danh hóa tài khoản mà giữ analytics:** xóa dữ liệu cá nhân nhưng giữ đơn và số tiền, nên doanh thu và cơ cấu tỉnh không đổi (có test so trước và sau) ([D-065](docs/decisions.md#d-065-quyền-dữ-liệu-cá-nhân-khách-tự-xóa-ẩn-danh-hóa-tài-khoản-và-xuất-dữ-liệu)).
- **Phân tích đo thật, xuất CSV an toàn:** phân tích chạy trên 100.000 đơn sinh bằng script (Postgres 17): `overview` 30 ngày khoảng 40 ms, 365 ngày khoảng 54 ms, mọi endpoint dưới 1 giây ở quy mô dưới khoảng 100.000 đơn/năm; kèm pool riêng và `statement_timeout` để không làm nghẽn đặt hàng; CSV chống CSV injection, ghi audit trước khi gửi dữ liệu, có rate limit ([D-053](docs/decisions.md#d-053-hiệu-quả-mã-giảm-giá-và-xuất-csv-bước-4), [D-054](docs/decisions.md#d-054-hiệu-năng-a11y-và-bản-in-khu-phân-tích-bước-5-phần-a), [D-058](docs/decisions.md#d-058-bảo-vệ-db-khỏi-truy-vấn-analytics-nặng-và-giới-hạn-tài-nguyên-container)).
- **Chuyển khoản không tự tin khách:** "Tôi đã chuyển khoản" chỉ ghi nhận, nhân viên xác nhận qua cùng hàm thanh toán, có audit; QR dùng BIN không tồn tại nên không thể chuyển tiền thật ([D-061](docs/decisions.md#d-061-chuyển-khoản--vietqr-demo)).
- **CI 9 job và backup có kiểm chứng:** coverage có ngưỡng, kiểm định dạng, gitleaks, SAST Semgrep chặn mức ERROR ([D-087](docs/decisions.md#d-087-sast-bằng-semgrep-ce-đợt-6-bước-2-c)), DAST ZAP baseline ([D-088](docs/decisions.md#d-088-dast-bằng-owasp-zap-đợt-6-bước-2-d)), cổng `npm audit` chặn mức high, Trivy chặn CRITICAL có bản vá và sinh SBOM CycloneDX ([D-094](docs/decisions.md#d-094-chuỗi-cung-ứng-cổng-npm-audit-trivy-chặn-critical-sbom-securitymd-đợt-6-bước-3-việc-k)), fuzz API seed cố định ([D-095](docs/decisions.md#d-095-fuzz-đầu-vào-với-seed-cố-định-đợt-6-bước-3-việc-f)), ghim SHA cho Actions, kiểm drift migration; `pg_dump` và uploads hằng ngày, off-site mã hóa age, selftest chạy trong CI ([D-055](docs/decisions.md#d-055-ci-coverage-kiểm-định-dạng-và-dependabot), [D-067](docs/decisions.md#d-067-ci-supply-chain-ghim-sha-actions-và-trivy-chỉ-báo-cáo), [D-034](docs/decisions.md#d-034-backup-và-khôi-phục), [D-043](docs/decisions.md#d-043-selftest-backup-trong-ci)).
- **Tắt êm:** `SIGTERM`/`SIGINT` và lỗi không bắt được đi qua một hàm duy nhất: ngừng nhận kết nối, đóng socket nhàn rỗi, chờ job và request đang chạy, đóng DB, mã thoát đúng; có timeout tổng và test thứ tự ([D-079](docs/decisions.md#d-079-tắt-êm-và-lỗi-tiến-trình)).
- **Đối soát giá theo mốc sale:** `minPrice` (dùng để lọc/sắp xếp theo giá) chỉ được ghi khi có thay đổi dữ liệu, nên job đối soát bằng một câu SQL tập hợp rồi gọi lại đúng hàm tính denorm; test dùng đồng hồ tiêm quanh các biên `saleStart`/`saleEnd` ([D-080](docs/decisions.md#d-080-làm-mới-minprice-theo-mốc-sale)).
- **Độ tươi hạt do server quyết định:** tuổi hạt tính theo ngày giờ Việt Nam; hạt quá 90 ngày kể từ ngày rang bị chặn ở giỏ, báo giá và đặt đơn chứ không chỉ ẩn nút ở giao diện ([D-082](docs/decisions.md#d-082-độ-tươi-hạt-cà-phê)).
- **Kiểm thử đa trình duyệt và đo tải:** E2E luồng mua ở 390 px và smoke WebKit, warm-up chống lỗi khởi động nguội, script đo đặt hàng đồng thời cùng SKU (không oversell, không deadlock; số đo ở [Kiểm thử và CI](#kiểm-thử-và-ci)) ([D-083](docs/decisions.md#d-083-e2e-mobile-390-px-smoke-webkit-warm-up-khởi-động-nguội-đo-tải-đặt-hàng-đồng-thời)).

## Kiến trúc

```mermaid
flowchart LR
  B[Trình duyệt] -->|HTTPS| C[Caddy<br/>TLS + rate limit edge]
  C -->|trang, /_next| F[Next.js frontend :3000]
  C -->|/api/v1, /uploads| A[Express API :4000]
  F -->|SSR: API_INTERNAL_URL<br/>kèm X-Internal-Secret| A
  A --> D[(PostgreSQL)]
  A -->|SMTP| M[Mailpit khi dev/demo<br/>hoặc SMTP thật]
  P[VNPay / Stripe] -->|IPN, return, webhook<br/>xác thực chữ ký| C
  F -.->|demo: trang cổng giả<br/>/cong-thanh-toan-gia-lap| G[Cổng giả lập]
  G -.->|POST /mock-gateway/*/complete<br/>gọi handler IPN| A
  K[Service backup] -->|pg_dump + uploads| D
  K -->|age + rclone, tùy chọn| O[(Lưu trữ off-site)]
```

- Production chỉ Caddy publish cổng ra ngoài. Caddy định tuyến `/api/v1/*` và `/uploads/*` thẳng tới backend, phần còn lại tới Next.js.
- Server Components của Next.js gọi backend qua mạng Docker nội bộ (`API_INTERNAL_URL`) cho dữ liệu công khai, kèm `X-Internal-Secret` để không bị tính chung vào rate limit của backend. Rate limit cho lưu lượng SSR do Caddy đảm nhiệm.
- Ở dev, trình duyệt gọi `/api/v1/*` qua `rewrites` của Next.js tới `localhost:4000`, nên cookie vẫn first-party.
- Demo một lệnh không có Caddy: trình duyệt vào thẳng frontend (cổng 3300), frontend gọi backend qua mạng nội bộ, cổng thanh toán giả và Mailpit thay cho nhà cung cấp thật.
- Sơ đồ đã thu gọn: callback thanh toán đi qua Caddy tới API. Chi tiết: [docs/architecture.md](docs/architecture.md); luồng thanh toán giả và đăng nhập 2 bước: [docs/overview.md](docs/overview.md#sơ-đồ-luồng).

## Stack

| Thành phần        | Công nghệ                                                                           | Phiên bản (theo `package.json`) |
| ----------------- | ----------------------------------------------------------------------------------- | ------------------------------- |
| Runtime           | Node.js                                                                             | >= 22                           |
| Frontend          | Next.js (App Router), React                                                         | `^16.4`, `^19.3`                |
| Styling           | Tailwind CSS                                                                        | `^4.3`                          |
| Ngôn ngữ          | TypeScript                                                                          | backend `~5.9`, frontend `^6.0` |
| Backend           | Express                                                                             | `^4.22`                         |
| Validate          | Zod                                                                                 | `^4.6`                          |
| ORM               | Prisma (driver adapter `pg`)                                                        | `~7.10`                         |
| Database          | PostgreSQL                                                                          | 17 (image Docker)               |
| Auth              | argon2 (argon2id), jose (JWT); TOTP tự cài                                          | `^0.45`, `^6.2`                 |
| Email, QR         | nodemailer, qrcode                                                                  | `^10.6`, `^1.5`                 |
| Log, bảo mật HTTP | pino, helmet, express-rate-limit                                                    | `^10.4`, `^8.3`, `^8.7`         |
| Test              | Vitest + supertest (backend), Vitest + Testing Library (frontend), Playwright (E2E) | `^5.1`, `^5.1`, `^1.65`         |
| Hạ tầng           | Docker Compose, Caddy, GitHub Actions                                               |                                 |

## Chạy từng phần để phát triển

Yêu cầu: Node.js >= 22 với npm, Docker và Docker Compose.

```bash
# 1. Hạ tầng: PostgreSQL (127.0.0.1:5432, tự tạo thêm DB beanbox_test)
#    và Mailpit (SMTP 1025, giao diện http://localhost:8025)
docker compose up -d db mailpit

# 2. Backend
cd backend
cp .env.example .env          # PowerShell: Copy-Item .env.example .env
npm install
npm run prisma:generate       # Prisma 7 bắt buộc (D-036): sinh client vào src/generated, không commit
npm run prisma:deploy         # áp migration (hoặc npm run prisma:migrate khi phát triển schema)
npm run prisma:seed           # tài khoản, danh mục, sản phẩm, cài đặt, mã giảm giá mẫu (bộ cơ bản, 41 sản phẩm)
# npm run seed:rich           # tùy chọn: dữ liệu mẫu nhiều cho demo/dev (xem "Dữ liệu mẫu" bên dưới)
npm run dev                   # http://localhost:4000/api/v1/health

# 3. Frontend (terminal khác)
cd frontend
cp .env.example .env.local    # PowerShell: Copy-Item .env.example .env.local
npm install
npm run dev                   # http://localhost:3000
```

Phải chạy lại `npm run prisma:generate` sau mỗi lần `npm install`/`npm ci` hoặc khi sửa `schema.prisma`.

Tùy chọn: chạy cả backend và frontend trong Docker bằng profile `app`. Cần `JWT_ACCESS_SECRET` và `INTERNAL_API_SECRET` (mỗi biến >= 32 ký tự, tự đặt) trong `.env` ở thư mục gốc hoặc môi trường shell.

```bash
docker compose --profile app up -d --build
# Frontend http://localhost:3000, backend http://localhost:4000/api/v1/health
```

Tài khoản từ seed: `admin@beanbox.local` (Admin), `staff@beanbox.local` (Staff), `customer@beanbox.local` (Khách hàng). Mật khẩu lấy từ các biến `SEED_ADMIN_PASSWORD`, `SEED_STAFF_PASSWORD`, `SEED_CUSTOMER_PASSWORD` trong `backend/.env` (giá trị dev mặc định nằm trong [backend/.env.example](backend/.env.example), chỉ dùng cho môi trường dev). Seed từ chối chạy khi `NODE_ENV=production`, trừ khi đặt `SEED_ALLOW_PRODUCTION=true` có chủ ý (xem [docs/deployment.md](docs/deployment.md)).

Reset DB dev (xóa sạch dữ liệu, migrate lại và seed lại): `npm run db:reset` trong `backend/`. Cổng thanh toán giả và chuyển khoản demo ở môi trường dev bật bằng `PAYMENT_MOCKS_ENABLED=true`, `BANK_TRANSFER_ENABLED=true` và `TOTP_ENCRYPTION_KEY` trong `backend/.env` (mẫu trong `.env.example`).

### Dữ liệu mẫu

BeanBox có hai bộ dữ liệu mẫu (D-084), cả hai đều giả, tất định và chạy lại an toàn:

| Lệnh (trong `backend/`) | Nội dung | Dùng cho |
| ------------------------ | -------- | -------- |
| `npm run prisma:seed` | Bộ **cơ bản**: 3 tài khoản, 41 sản phẩm, danh mục, thương hiệu, cài đặt, 4 mã giảm giá | Test, E2E, CI (số lượng/slug/SKU được test phụ thuộc, không đổi) |
| `npm run seed:rich` | Bộ **nhiều**, chạy SAU bộ cơ bản và CỘNG THÊM: 120 sản phẩm (tổng khoảng 160), 9 danh mục con, 20 thương hiệu minh họa, 150 khách (mật khẩu = `SEED_CUSTOMER_PASSWORD`), 300 đơn trong 120 ngày gần nhất, hơn 300 đánh giá, 30 mã giảm giá, 40 tin nhắn liên hệ, ghi chú nội bộ | Demo, chụp ảnh, xem giao diện với dữ liệu đầy đặn |

`seed:rich` chỉ cộng thêm và không xóa dữ liệu nào, upsert theo slug/SKU/email/mã cố định nên chạy lại không nhân bản, từ chối khi `NODE_ENV=production`, mất khoảng 5 giây. Đơn lịch sử không trừ tồn kho thật (dữ liệu demo, giống `generate-demo-orders.ts`). Khách rich có email `rich.khachNNN@example.com` (NNN từ 000 đến 149). Demo một lệnh tự chạy cả hai bộ.

#### Áp dữ liệu mẫu nhiều lên DB dev

Làm trong `backend/`, **bạn tự chạy** các bước sau (không script nào làm thay). Giả định DB dev là container `db` của `docker-compose.yml` (user `beanbox`, DB `beanbox`, đúng như `backend/.env.example`); nếu `backend/.env` của bạn khác thì thay cho khớp.

```bash
# 1. Sao lưu trước (từ thư mục gốc repo; thư mục backups/ đã được .gitignore). Git Bash/macOS/Linux:
mkdir -p backups
docker compose exec -T db pg_dump -U beanbox -Fc beanbox > backups/beanbox-dev-truoc-seed-rich.dump
#    PowerShell: dùng cmd để không làm hỏng dữ liệu nhị phân (mkdir backups trước nếu chưa có):
#    cmd /c "docker compose exec -T db pg_dump -U beanbox -Fc beanbox > backups/beanbox-dev-truoc-seed-rich.dump"

# 2. Kiểm migration (không reset, không xóa dữ liệu)
cd backend
npx prisma migrate status
npx prisma migrate deploy     # chỉ khi status báo còn migration chưa áp

# 3. Bộ cơ bản (idempotent) rồi bộ nhiều
npm run prisma:seed
npm run seed:rich
```

- `seed:rich` in tóm tắt số bản ghi; chạy lần 2 phải báo "Bản ghi MỚI ... 0". Nó cần tài khoản STAFF/ADMIN và danh mục gốc có sẵn (do `prisma:seed` tạo) và `SEED_CUSTOMER_PASSWORD` trong `backend/.env`.
- Sản phẩm rich được đặt lại theo giá trị mẫu mỗi lần chạy (giá, tồn, ngày rang, sale) như bộ cơ bản; sản phẩm và đơn bạn tự tạo không bị đụng. Các sản phẩm của bộ cơ bản có đánh giá rich sẽ có điểm đánh giá tính lại theo đánh giá thật trong DB (thay cho số giả của bộ cơ bản).
- Khôi phục nếu cần (xóa dữ liệu hiện tại và nạp lại bản sao lưu). Git Bash: `docker compose exec -T db pg_restore -U beanbox -d beanbox --clean --if-exists < backups/beanbox-dev-truoc-seed-rich.dump`. PowerShell: `cmd /c "docker compose exec -T db pg_restore -U beanbox -d beanbox --clean --if-exists < backups/beanbox-dev-truoc-seed-rich.dump"`. Dừng backend đang chạy trước khi khôi phục.

## Kiểm thử và CI

```bash
# Backend (cần Postgres đang chạy; test dùng DB riêng beanbox_test, tự áp migration)
cd backend
npm run lint && npm run typecheck && npm run test:coverage && npm run build

# Frontend
cd frontend
npm run lint && npm run typecheck && npm run test:coverage && npm run build

# E2E (Playwright): cần Postgres đã migrate + seed
cd frontend
npx playwright install chromium webkit    # một lần
npm run test:e2e
```

Số liệu lần kiểm cuối (2026-11-23, Windows, Postgres 17 tạm, chi tiết ở [docs/testing.md](docs/testing.md#kết-quả-kiểm-tổng-đợt-5-chốt-dự-án)):

| Phần               | Kết quả                                                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Backend            | 113 file, 2.173 test đạt (unit + integration trên Postgres thật); coverage statements 96,28 %, branches 89,13 %, functions 97,8 %, lines 97,8 % (ngưỡng CI: 94 / 87 / 95 / 95) |
| Frontend           | 122 file, 1.072 test đạt (Vitest + Testing Library); coverage statements 86,47 %, branches 80,95 %, functions 86,05 %, lines 88,97 %                                           |
| E2E                | 40 test: 38 `chromium` (desktop) + 1 `mobile-390` (Pixel 7 chỉnh 390 px) + 1 `webkit-smoke` (iPhone 13); luồng mua mobile chạy ở cả 3 project, 0 lỗi hai lượt liên tiếp        |
| Đặt hàng đồng thời | cùng một SKU, 100 đơn tranh 20 tồn, 3 mức đồng thời x 3 lượt: luôn đúng 20 đơn 201 và 80 đơn 409, 0 lỗi 5xx, 0 deadlock, tồn cuối 0                                            |

Đo đặt hàng đồng thời (D-083; đo lại ở C = 50 ngày 2026-11-23: 3/3 lượt đạt, p50 714 ms, p95 1324 ms, 51,1 đơn/giây, máy ít tải hơn lần đo bảng dưới; script `backend/scripts/load-order-concurrency.ts`, trung vị 3 lượt, máy dev cá nhân: client và server cùng một máy nên chỉ có ý nghĩa so sánh):

| Đồng thời | 201 | 409 `OUT_OF_STOCK` | 5xx | Deadlock | p50 (ms) | p95 (ms) | Thông lượng (đơn/giây) |
| --------- | --- | ------------------ | --- | -------- | -------- | -------- | ---------------------- |
| 25        | 20  | 80                 | 0   | 0        | 481      | 1388     | 36,5                   |
| 50        | 20  | 80                 | 0   | 0        | 975      | 1673     | 39,4                   |
| 100       | 20  | 80                 | 0   | 0        | 1748     | 2330     | 41,6                   |

- Test backend gồm property test hàm thuần (`fast-check`, seed cố định) và unit (tính giá, phí ship, máy trạng thái, TOTP theo vector RFC, độ tươi hạt...) và integration bằng supertest trên Postgres thật, trong đó có ma trận phân quyền tự động cho các route (`backend/tests/securityAuthz.integration.test.ts`).
- Nếu volume Postgres có từ trước nên chưa có DB `beanbox_test`: `docker compose exec db psql -U beanbox -c "CREATE DATABASE beanbox_test"`.
- E2E cần `backend/.env` có các biến `SEED_*` (config tự đọc mật khẩu từ đó). Playwright tự khởi động backend và frontend, có bước warm-up cho lần khởi động nguội. Nếu cổng 3000/4000 đang bận, đặt `E2E_API_PORT` và `E2E_WEB_PORT`.
- Máy chặn chạy file tải về (Windows Application Control) thì dùng Edge có sẵn: `E2E_BROWSER_CHANNEL=msedge`. Khi đó project `webkit-smoke` tự bị bỏ qua (không có WebKit); muốn kiểm WebKit thì chạy Playwright trong Docker theo hướng dẫn ở [docs/testing.md](docs/testing.md#warm-up-khởi-động-nguội-project-mobile-và-webkit-d-083).

Workflow `.github/workflows/ci.yml` chạy khi push lên `main` và trên pull request:

| Job           | Nội dung                                                                                                                                                                                                                                                       |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend`     | Postgres service, `prisma migrate deploy` trên DB trống, kiểm drift migration, lint, `format:check`, typecheck, test kèm coverage (có ngưỡng), fuzz API seed cố định (`npm run test:fuzz`, ~40 giây, D-095), build |
| `frontend`    | lint, `format:check`, typecheck, test kèm coverage (có ngưỡng), build                                                                                                                                                                                          |
| `e2e`         | Playwright với Postgres + Mailpit: project `chromium`, `mobile-390` và `webkit-smoke` (cài Chromium + WebKit, cache trình duyệt theo phiên bản); bật cổng thanh toán giả và chuyển khoản demo, seed bằng mật khẩu giả của CI; chạy sau `backend` và `frontend` |
| `secret-scan` | gitleaks (Docker, ghim phiên bản) quét toàn bộ lịch sử git                                                                                                                                                                                                     |
| `sast`        | Semgrep CE (Docker, ghim digest): rule công khai + 6 rule riêng có ca kiểm; thoát ≠ 0 nếu còn phát hiện mức ERROR (D-087); xuất SARIF và bảng tóm tắt                                                                                                          |
| `dast`        | Dựng stack demo tạm, chạy ZAP baseline thụ động vào frontend; chặn ở mức FAIL trong `.zap/rules.tsv`, WARN chỉ báo cáo (D-088). Quét chủ động chạy tay, không vào CI                                                                                         |
| `audit`       | Cổng `npm audit --omit=dev` CHẶN mức high trở lên cả hai phía, ngoại lệ có hạn <= 90 ngày (`scripts/audit-gate.mjs`, có unit test; D-094); SBOM CycloneDX npm là artifact (30 ngày) |
| `docker`      | Lint Dockerfile/compose (hadolint, `trivy config`, kiểm siết container); build image backend, frontend, Caddy, backup; Trivy CHẶN CRITICAL có bản vá (D-094), HIGH chỉ báo cáo; SBOM CycloneDX image là artifact; selftest backup off-site |
| `ops-lint`    | `shellcheck` cho script trong `deploy/`, `docker compose config` cho các file compose (production và demo)                                                                                                                                                     |

Mọi `uses:` trong workflow được ghim vào full commit SHA kèm comment phiên bản ([D-067](docs/decisions.md#d-067-ci-supply-chain-ghim-sha-actions-và-trivy-chỉ-báo-cáo)). Báo cáo coverage html được lưu ở artifact của job (7 ngày). Dependabot (`.github/dependabot.yml`) mở PR cập nhật hằng tuần cho npm, Docker và GitHub Actions, gộp minor/patch ([D-055](docs/decisions.md#d-055-ci-coverage-kiểm-định-dạng-và-dependabot)). Không có deploy tự động. Job `e2e` (cài WebKit, cache trình duyệt), Trivy, `sast` và `dast` chưa được chạy trên runner GitHub thật ở thời điểm đóng dự án.

## Bảo mật

Đợt 6 là một đợt bảo mật riêng, có chuẩn tham chiếu và bằng chứng (không phải kiểm toán của bên thứ ba): tự đánh giá theo OWASP ASVS 5.0.0 mức L2 (chọn lọc) và OWASP Top 10:2025, mỗi mục "Đạt" phải trỏ tới mã và test đang chạy xanh. Kết quả ở [docs/security.md](docs/security.md); chính sách báo lỗ hổng ở [SECURITY.md](SECURITY.md).

- **Threat model và ASVS:** STRIDE 59 dòng (48 đã xử lý, 4 một phần, 7 chấp nhận có lý do, 0 mở) và ASVS 91 dòng (57 Đạt, 22 Một phần, 5 Không đạt, 7 N/A); các mục chưa đạt và rủi ro chấp nhận được nêu rõ, không giấu.
- **SAST Semgrep** (rule công khai + 6 rule riêng có ca kiểm, chặn mức ERROR; 0 ERROR, 0 WARNING) và **DAST OWASP ZAP baseline** (chặn mức FAIL theo `.zap/rules.tsv`) trong CI ([D-087](docs/decisions.md#d-087-sast-bằng-semgrep-ce-đợt-6-bước-2-c), [D-088](docs/decisions.md#d-088-dast-bằng-owasp-zap-đợt-6-bước-2-d)).
- **Test phân quyền tự liệt kê route** (mọi route phát hiện được phải có lớp phân quyền, route mới chưa phân loại làm test đỏ) và test IDOR chéo người dùng ([D-086](docs/decisions.md#d-086-bảng-phân-loại-route-tường-minh-và-test-idorcsrf-đợt-6-bước-2-e)).
- **Fuzz đầu vào với seed cố định** ([D-095](docs/decisions.md#d-095-fuzz-đầu-vào-với-seed-cố-định-đợt-6-bước-3-việc-f)): 26 property test hàm thuần (CSV, SĐT, redact log, VietQR/CRC, base32, chuyển hướng, JSON-LD...) và fuzz API trên 138 route (6594 request, 0 lỗi 5xx); đã tìm và sửa 2 lỗi 500 (ký tự NUL, mã hóa % sai).
- **Xác thực và phiên:** sự kiện đăng nhập/đặt lại mật khẩu/2FA vào audit log, chặn mật khẩu phổ biến (danh sách offline), trần phiên 30 ngày, mã dự phòng 2FA băm HMAC có muối, log lỗi không chứa dữ liệu người dùng ([D-089](docs/decisions.md#d-089-sự-kiện-xác-thực-vào-audit-log-đợt-6-bước-3-việc-g)..[D-091](docs/decisions.md#d-091-trần-phiên-mã-dự-phòng-2fa-redirect-khi-gọi-ra-ngoài-pii-trong-log-đợt-6-bước-3-ph-02-đến-ph-05), [D-096](docs/decisions.md#d-096-vòng-đời-khóa-kiểm-kê-log-và-log-lỗi-không-chứa-dữ-liệu-người-dùng-đợt-6-bước-3-ph-10-v1611-t-50)).
- **Container và ảnh tải lên:** `cap_drop: ALL`, `no-new-privileges`, `read_only` cho mọi service demo/prod, hadolint + `trivy config` ([D-092](docs/decisions.md#d-092-siết-container-và-lint-dockerfilecompose-đợt-6-bước-3-việc-h)); ảnh tải lên được giải mã và mã hóa lại bằng sharp, bỏ EXIF và dữ liệu nối ([D-093](docs/decisions.md#d-093-mã-hóa-lại-ảnh-upload-bằng-sharp-đợt-6-bước-3-việc-j)).
- **Chuỗi cung ứng:** `npm audit` chặn CI (backend và frontend 0 cảnh báo ở phụ thuộc production), Trivy chặn CRITICAL có bản vá, SBOM CycloneDX, ngoại lệ có hạn tối đa 90 ngày ([D-094](docs/decisions.md#d-094-chuỗi-cung-ứng-cổng-npm-audit-trivy-chặn-critical-sbom-securitymd-đợt-6-bước-3-việc-k)).
- **Giới hạn đã nêu:** dự án chạy localhost, thanh toán là giả lập; không có pentest bên thứ ba, SIEM hay TLS công khai (ngoài phạm vi, [D-085](docs/decisions.md#d-085-mở-lại-dự-án-cho-đợt-6--bảo-mật)); xoay `TOTP_ENCRYPTION_KEY` buộc đăng ký lại 2FA ([security.md §2.6](docs/security.md#26-vòng-đời-và-xoay-khóa-ph-10-v1111-d-096)).

## Cấu trúc thư mục

```
BeanBox/
├─ backend/                 Express API
│  ├─ src/                  config, lib, middlewares, modules/<module>, jobs
│  ├─ prisma/               schema.prisma, migrations, seed
│  ├─ prisma.config.ts      cấu hình Prisma CLI (Prisma 7)
│  ├─ scripts/              generate-demo-orders.ts (đơn demo), demo-init.sh (khởi tạo demo một lệnh), load-order-concurrency.ts (đo tải đặt hàng đồng thời)
│  └─ tests/                unit + integration
├─ frontend/                Next.js (App Router)
│  ├─ src/app/              route (/san-pham, /gio-hang, /admin ...)
│  ├─ src/components/       UI dùng chung
│  ├─ src/features/         theo nghiệp vụ (orders, payments, account, admin ...)
│  ├─ e2e/                  Playwright
│  └─ scripts/screenshots/  script chụp ảnh cho README (không chạy trong CI)
├─ deploy/
│  ├─ caddy/                Caddyfile, Dockerfile (plugin rate limit)
│  ├─ backup/               backup, restore, off-site, selftest
│  └─ monitoring/           check.sh
├─ docker/db-init/          khởi tạo DB test cho docker compose
├─ docs/                    tài liệu thiết kế, kiểm thử, triển khai; screenshots/
├─ docker-compose.demo.yml  demo một lệnh: db, init, backend, frontend, mailpit riêng
├─ docker-compose.yml       dev: db, mailpit; profile app
├─ docker-compose.prod.yml  production/demo VPS: caddy, frontend, backend, db; profile backup, tools
├─ .env.production.example  mẫu biến môi trường production
└─ .github/workflows/ci.yml
```

## Triển khai

Dự án này là portfolio chạy localhost, không có bản demo công khai. Nếu muốn chạy trên một VPS, `docker-compose.prod.yml` dựng Caddy làm reverse proxy với HTTPS tự động, chỉ Caddy publish cổng; backend, frontend, PostgreSQL nằm trong mạng Docker nội bộ. Biến môi trường lấy từ `.env.production` (mẫu: `.env.production.example`). Hướng dẫn VPS, DNS, thanh toán sandbox, backup/restore, rollback và checklist go-live: [docs/deployment.md](docs/deployment.md).

## Tài liệu

- [Tổng quan quyết định kỹ thuật và sơ đồ luồng](docs/overview.md) (đọc đầu tiên)
- [Yêu cầu](docs/requirements.md)
- [Kiến trúc](docs/architecture.md)
- [Nhật ký quyết định](docs/decisions.md)
- [API contract](docs/api-contract.md) (nguồn sự thật cho FE và BE)
- [Thiết kế DB](docs/db-schema.md)
- [Kiểm thử](docs/testing.md)
- [Triển khai](docs/deployment.md)
- [Cấu hình thanh toán sandbox](docs/payments-setup.md)
- [Hướng dẫn chụp lại ảnh màn hình](docs/screenshots/README.md)
- [Tổng quan và lịch sử phát triển theo đợt](docs/overview.md); [roadmap đã đóng](docs/roadmap-next.md)
- [Bảo mật: threat model, ASVS, rủi ro chấp nhận, khoảng trống](docs/security.md); [SECURITY.md](SECURITY.md) (cách báo lỗ hổng)
