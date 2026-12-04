# Chính sách bảo mật

## Phạm vi

BeanBox là dự án portfolio chạy trên máy cục bộ (localhost). **Không có bản triển khai công khai**, không có dữ liệu khách hàng thật và không có thanh toán thật. Chính sách này dành cho người đọc mã nguồn muốn báo lỗi bảo mật trong mã, cấu hình hoặc phụ thuộc của repo.

## Phiên bản được hỗ trợ

Chỉ nhánh `main` được xem xét. Không có bản phát hành cũ nào được vá riêng.

## Cách báo lỗ hổng

Vui lòng **không mở issue công khai** cho lỗ hổng. Hãy dùng tính năng **Private vulnerability reporting / Security Advisories** của GitHub: vào tab **Security** của repo, chọn **Report a vulnerability**.

Nên gửi kèm:

- Mô tả lỗ hổng và tác động (dữ liệu nào bị lộ, quyền nào bị vượt).
- Các bước tái hiện cụ thể: yêu cầu HTTP mẫu hoặc thao tác giao diện, vai trò tài khoản cần có.
- Commit hoặc phiên bản (`main` tại thời điểm nào) và cách chạy (dev, `docker-compose.demo.yml`, prod cục bộ).
- Đề xuất cách sửa nếu có.

Không đưa dữ liệu cá nhân thật hoặc secret thật vào báo cáo.

## Kỳ vọng phản hồi

Đây là dự án cá nhân, phản hồi theo nỗ lực tốt nhất, **không cam kết SLA**. Báo cáo hợp lệ sẽ được xác nhận, sửa trên `main` kèm test hồi quy và ghi vào `docs/security.md` (mục các phát hiện PH-xx) khi phù hợp.

## Ngoài phạm vi

- Cổng thanh toán giả (mock gateway) và chế độ Stripe test: chỉ để minh họa, không xử lý tiền thật.
- Secret và mật khẩu trong `docker-compose.demo.yml`: công khai có chủ đích, chỉ dùng cho demo cục bộ.
- Tài khoản và dữ liệu seed (`prisma/seed.ts`).
- Tấn công từ chối dịch vụ bằng lưu lượng lớn, tấn công vật lý, kỹ nghệ xã hội.
- Lỗ hổng chỉ có ở phiên bản trình duyệt hoặc hệ điều hành đã hết hỗ trợ.
- Báo cáo từ công cụ quét tự động không kèm tác động thực tế.

## Tài liệu liên quan

- Mô hình mối đe dọa, checklist OWASP ASVS 5.0 và các phát hiện: [`docs/security.md`](docs/security.md).
- Kiểm thử bảo mật (SAST, DAST, phân quyền, fuzz, cổng chuỗi cung ứng): [`docs/testing.md`](docs/testing.md).
- Phụ thuộc có lỗ hổng đã biết mà chưa sửa được được ghi thành **ngoại lệ có hạn** (tối đa 90 ngày, hết hạn thì CI đỏ) ở `security/audit-exceptions.json` (npm) và `.trivyignore.yaml` (image); quy trình ở `docs/testing.md`.
