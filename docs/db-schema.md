# BeanBox – Thiết kế cơ sở dữ liệu

> Phiên bản 0.17 · 2026-12-04 · PostgreSQL + Prisma 7 (D-036).
> Thay đổi 0.17: MIGRATION mới `20261204090000_d091_session_absolute_ttl` (D-091, PH-02): `RefreshToken.familyCreatedAt TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP` (thời điểm tạo chuỗi/family, chép nguyên khi xoay vòng; dùng cho trần tuyệt đối `SESSION_ABSOLUTE_TTL`). **Backfill** trong migration: `familyCreatedAt = MIN(createdAt)` theo `familyId` cho dòng có sẵn. Không chỉ mục mới. Ngoài ra (D-091, PH-03) định dạng `TwoFactorBackupCode.codeHash` đổi sang `bc1$<muối hex>$<HMAC-SHA256 hex>` cho mã tạo từ nay (cột `String` không đổi; dòng cũ SHA-256 hex 64 ký tự vẫn hợp lệ) và (D-089) `AuditLog` nhận thêm action `auth.*` (cột `action` là `String`, không đổi lược đồ).
> Thay đổi 0.16: MIGRATION mới `d078_avg_cost` (D-078): 3 cột `Int?` (nullable, không default, KHÔNG backfill): `ProductVariant.avgCost` (giá vốn bình quân gia quyền di động, VND, null = chưa có), `InventoryMovement.unitCost` (đơn giá nhập của dòng `RESTOCK`), `OrderItem.unitCost` (snapshot `avgCost` lúc đặt; đơn cũ null). Không enum mới (`RESTOCK` đã có), không chỉ mục mới, không CHECK mới. Chỉ Admin đọc/ghi qua API; xem `api-contract.md` 0.28.
> Thay đổi 0.15: MIGRATION mới `d071_order_note` (D-071): bảng `OrderNote` (`id`, `orderId` FK `ON DELETE CASCADE`, `authorId` FK `ON DELETE SET NULL`, `body`, `createdAt`; chỉ mục `[orderId, createdAt]`) và 2 quan hệ ngược (`Order.notes`, `User.orderNotes`). Ghi chú nội bộ của nhân viên, append-only, không bao giờ xuất ra API khách. Không đổi dữ liệu cũ. Không có thay đổi schema cho D-072/D-073.
> Thay đổi 0.14: MIGRATION mới `d068_tracking_number_unique` (D-068): `Order.trackingNumber` thành `@unique` (chỉ mục `Order_trackingNumber_key`; NULL được phép nhiều bản). Migration (1) chuẩn hóa `''`/chỉ khoảng trắng thành NULL, (2) chạy khối `DO $$ ... RAISE EXCEPTION` nếu dữ liệu cũ có mã trùng (thông báo liệt kê vài mã trùng và câu SQL tìm mọi bản trùng; KHÔNG tự xóa/sửa dữ liệu), (3) `CREATE UNIQUE INDEX`. Tên chỉ mục trùng quy ước Prisma nên `prisma migrate diff` không báo drift. Lỗi unique -> 409 `TRACKING_NUMBER_TAKEN` (staff nhập) hoặc thử lại (mã sinh tự động), `api-contract.md` §12.1.
> Thay đổi 0.13: MIGRATION mới `d065_user_deleted_at` (D-065): `User.deletedAt TIMESTAMP(3)` nullable, đặt khi khách tự xóa tài khoản (ẩn danh hóa, `api-contract.md` §6.6). Khác `status = DISABLED` do admin khóa; tài khoản đã xóa cũng được đặt `DISABLED` để chặn đăng nhập/refresh. Không đổi ràng buộc/index khác. Sau khi xóa: `email` = `deleted-<id>@deleted.invalid` (vẫn unique), `Order.contactPhone` = `""` (cột NOT NULL, không có CHECK), `shippingAddress` JSON ẩn tên/SĐT/line1 nhưng giữ tỉnh/phường, `Order.userId` giữ nguyên (analytics không đổi).
> Thay đổi 0.12: MIGRATION mới `d063_two_factor` (D-063): `User` thêm `twoFactorEnabledAt`, `twoFactorSecretEnc` (secret TOTP mã hóa AES-256-GCM `v1:<iv>:<tag>:<ct>`), `twoFactorPendingSecretEnc` + `twoFactorPendingAt` (secret đang setup, chưa xác nhận, hết hạn 10 phút), `twoFactorLastStep Int?` (bước TOTP đã dùng, chống replay); bảng mới `TwoFactorBackupCode` (băm SHA-256, `usedAt`, unique `userId+codeHash`) và `TwoFactorChallenge` (token đăng nhập bước 2: `tokenHash` unique, `attempts`, `usedAt`, `expiresAt`); cả hai FK cascade theo `User`.
> Thay đổi 0.11: MIGRATION mới `d062_order_eta` (D-062): `Order.etaFrom DATE?` và `Order.etaTo DATE?` (kiểu `@db.Date`: ngày giao dự kiến sớm/muộn nhất theo NGÀY LỊCH Việt Nam, lưu dạng ngày thuần, snapshot lúc đặt do server tính; `null` với đơn tạo trước migration; không thêm index). Setting mới `shipping.eta` (JSON, không cần migration, §6). Hành trình vận chuyển giả lập KHÔNG có bảng riêng: tính từ `OrderStatusHistory` + `etaTo` + `deliveredAt` khi trả API.
> Thay đổi 0.10: MIGRATION mới `d060_mock_payments_bank_transfer` (D-060, D-061): enum `PaymentMethod` và `PaymentProvider` thêm `MOMO` và `BANK_TRANSFER` (`ALTER TYPE ... ADD VALUE`, không đổi dữ liệu cũ); `Order.transferClaimedAt DateTime?` (thời điểm khách bấm "Tôi đã chuyển khoản"; chỉ để nhân viên ưu tiên đối soát, KHÔNG phải bằng chứng đã thanh toán; không thêm index vì danh sách lọc theo `paymentMethod` + `transferClaimedAt` có số dòng nhỏ). Setting mới `payment.bankTransfer` (JSON, không cần migration, §6).
> Thay đổi 0.9: MIGRATION mới `m10_analytics_indexes` (D-049, D-050): thêm `Order @@index([paidAt])` (doanh thu theo ngày thanh toán) và `Payment @@index([refundedAt])` (tổng hoàn tiền theo kỳ) cho khu Phân tích kinh doanh; không đổi cột/enum.
> Thay đổi 0.8: MIGRATION mới `m6b_contact_message` (D-023): thêm enum `ContactStatus`, model `ContactMessage` và 2 quan hệ ngược ở `User` (`contactMessages`, `handledContactMessages`); cập nhật giải thích `ContactMessage`, `Setting` (§3), ghi chú ràng buộc setting (§6), §7 mục 5. Quy tắc nghiệp vụ: api-contract §14.9–14.11.
> Thay đổi 0.7: MIGRATION mới `m6_slug_redirect` (D-018): thêm enum `SlugEntity`, model `SlugRedirect`, `Review @@index([status, createdAt])` (danh sách duyệt đánh giá của admin) và `Review @@unique([userId, productId])` (1 đánh giá/user/sản phẩm, chặn gửi đồng thời; Tech Lead chốt); cập nhật giải thích `Review`, `Wishlist`, `SlugRedirect` (§3) và `ratingAvg/ratingCount` chỉ tính `PUBLISHED` (§5). Quy tắc nghiệp vụ: api-contract §14.
> Thay đổi 0.6: MIGRATION mới `m5_payment_refund` (D-015): thêm vào `Payment` các cột `refundedAt`, `refundNote`, `refundedById` (+ relation `refundedBy`/`User.paymentRefunds`) và `@@index([status])`; cập nhật giải thích `Payment` (§3).
> Thay đổi 0.5: không đổi schema; quy tắc ghi AuditLog và InventoryMovement cho admin (api-contract §12).
> Thay đổi 0.4: không đổi Prisma schema; thêm setting `shipping.innerCityWardCodes` (§6) và chốt phạm vi nội thành (§7 mục 4, D-006 cập nhật M3).
> Thay đổi 0.3.1: không đổi Prisma schema; đường dẫn dữ liệu hành chính là `backend/data/provinces-wards.json` (đã có trong repo, 34 tỉnh / 3.321 phường); seed 2 địa chỉ mẫu cho customer (D-006, D-008 đã đóng).
> Thay đổi 0.3: không đổi Prisma schema; chốt đồng bộ `Order.contactEmail/contactPhone` với requirements §7 (§3, §7 mục 1); seed chưa tạo địa chỉ mẫu cho customer cho tới khi có file hành chính (D-008, §6).
> Thay đổi 0.2: không đổi Prisma schema; cập nhật giải thích `Coupon`/`CouponRedemption` (giữ lượt khi tạo đơn, D-004), SĐT lưu dạng chuẩn hóa (D-007), dữ liệu hành chính do chủ dự án cung cấp (D-006). Xem [`decisions.md`](decisions.md).
> Khối schema ở §2 sẽ được copy gần như nguyên văn vào `backend/prisma/schema.prisma`.
> Quy ước: id `String @default(cuid())`; tiền là `Int` VND; mọi bảng có `createdAt` (và `updatedAt` nếu có sửa); thời gian lưu UTC.

## Mục lục

1. [Quy ước chung](#1-quy-ước-chung)
2. [Prisma schema](#2-prisma-schema)
3. [Giải thích model](#3-giải-thích-model)
4. [Ràng buộc & index viết bằng raw SQL](#4-ràng-buộc--index-viết-bằng-raw-sql)
5. [Quy tắc dữ liệu denormalize](#5-quy-tắc-dữ-liệu-denormalize)
6. [Seed](#6-seed)
7. [Câu hỏi mở / Giả định](#7-câu-hỏi-mở--giả-định)

## 1. Quy ước chung

- Email lưu **lowercase** (service chuẩn hóa), unique.
- Soft delete: `Product.deletedAt`, `ProductVariant.deletedAt`. Mọi query công khai lọc `deletedAt IS NULL`. Slug của sản phẩm đã xóa mềm vẫn bị giữ (unique), muốn dùng lại phải đổi slug.
- Token (refresh, reset, verify, cart) **chỉ lưu SHA-256 hash**, không lưu bản rõ.
- `OrderItem` giữ snapshot (tên, SKU, giá, ảnh) nên đơn cũ không đổi khi sản phẩm sửa; FK tới variant/product dùng `Restrict` để không hard-delete được thứ đã có đơn.
- Bảng giữ dữ liệu nghiệp vụ (Order, Payment, Review...) không cascade từ User; bảng "của phiên/tiện ích" (RefreshToken, Address, Cart, Wishlist, token) cascade theo User.
- Tên bảng/cột giữ mặc định của Prisma (PascalCase bảng, camelCase cột, cần dấu nháy kép trong raw SQL).

## 2. Prisma schema

```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

// ───────────── Enums ─────────────

enum Role {
  CUSTOMER
  STAFF
  ADMIN
}

enum UserStatus {
  ACTIVE
  DISABLED // admin khóa vĩnh viễn; khóa tạm do đăng nhập sai dùng User.lockedUntil
}

enum ProductStatus {
  DRAFT
  ACTIVE
  ARCHIVED
}

enum RoastLevel {
  LIGHT
  MEDIUM
  MEDIUM_DARK
  DARK
}

enum CoffeeProcess {
  WASHED
  NATURAL
  HONEY
  ANAEROBIC
  OTHER
}

enum BrewMethod {
  PHIN
  ESPRESSO
  POUR_OVER
  COLD_BREW
  FRENCH_PRESS
  AEROPRESS
  MOKA
}

enum OrderStatus {
  PENDING_PAYMENT
  PENDING
  CONFIRMED
  PROCESSING
  SHIPPING
  DELIVERED
  FAILED_DELIVERY
  CANCELLED
  RETURN_REQUESTED
  RETURNED
}

enum PaymentStatus {
  UNPAID
  PAID
  FAILED
  REFUNDED
}

enum PaymentMethod {
  COD
  VNPAY
  STRIPE
  MOMO // D-060: MoMo giả lập, chỉ khi PAYMENT_MOCKS_ENABLED
  BANK_TRANSFER // D-061: chuyển khoản / VietQR, nhân viên xác nhận thủ công
}

enum PaymentProvider {
  VNPAY
  STRIPE
  MOMO
  BANK_TRANSFER
}

enum PaymentTxnStatus {
  PENDING
  SUCCEEDED
  FAILED
  REFUNDED
}

enum ShippingMethod {
  STANDARD
  EXPRESS
}

enum CouponType {
  PERCENT
  FIXED
  FREESHIP
}

enum InventoryReason {
  ORDER_RESERVE
  ORDER_RELEASE
  RESTOCK
  DAMAGE
  STOCKTAKE
  ADJUSTMENT
}

enum ReviewStatus {
  PUBLISHED
  HIDDEN
}

// ───────────── Người dùng & phiên ─────────────

model User {
  id                String     @id @default(cuid())
  email             String     @unique
  passwordHash      String
  fullName          String
  phone             String?
  birthDate         DateTime?  @db.Date
  avatarUrl         String?
  role              Role       @default(CUSTOMER)
  status            UserStatus @default(ACTIVE)
  emailVerifiedAt   DateTime?
  failedLoginCount  Int        @default(0)
  lastFailedLoginAt DateTime?
  lockedUntil       DateTime?
  lastLoginAt       DateTime?
  // 2FA TOTP (D-063)
  twoFactorEnabledAt        DateTime?
  twoFactorSecretEnc        String?
  twoFactorPendingSecretEnc String?
  twoFactorPendingAt        DateTime?
  twoFactorLastStep         Int?
  deletedAt         DateTime? // D-065: khách tự xóa tài khoản (đã ẩn danh hóa)
  createdAt         DateTime   @default(now())
  updatedAt         DateTime   @updatedAt

  addresses               Address[]
  refreshTokens           RefreshToken[]
  passwordResetTokens     PasswordResetToken[]
  emailVerificationTokens EmailVerificationToken[]
  cart                    Cart?
  wishlist                Wishlist[]
  orders                  Order[]
  orderStatusChanges      OrderStatusHistory[]
  orderNotes              OrderNote[]
  inventoryMovements      InventoryMovement[]
  couponRedemptions       CouponRedemption[]
  reviews                 Review[]
  auditLogs               AuditLog[]
  paymentRefunds          Payment[] @relation("PaymentRefunds")
  contactMessages         ContactMessage[] @relation("ContactMessageUser")
  handledContactMessages  ContactMessage[] @relation("ContactMessageHandler")
  twoFactorBackupCodes    TwoFactorBackupCode[]
  twoFactorChallenges     TwoFactorChallenge[]

  @@index([role])
  @@index([createdAt])
}

model Address {
  id           String   @id @default(cuid())
  userId       String
  fullName     String
  phone        String // dạng chuẩn hóa 0xxxxxxxxx (D-007)
  provinceCode String
  provinceName String
  wardCode     String
  wardName     String
  line1        String
  isDefault    Boolean  @default(false)
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
}

model RefreshToken {
  id           String    @id @default(cuid())
  userId       String
  familyId     String // mọi token cùng chuỗi rotation chung familyId
  familyCreatedAt DateTime @default(now()) // D-091: lúc tạo chuỗi (đăng nhập), chép khi xoay vòng; trần tuyệt đối của phiên
  tokenHash    String    @unique // SHA-256 hex
  expiresAt    DateTime // = min(now + REFRESH_TOKEN_TTL_DAYS, familyCreatedAt + SESSION_ABSOLUTE_TTL)
  revokedAt    DateTime?
  replacedById String? // token mới sinh ra khi rotation
  userAgent    String?
  ip           String?
  createdAt    DateTime  @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@index([familyId])
  @@index([expiresAt])
}

model TwoFactorBackupCode {
  id        String    @id @default(cuid())
  userId    String
  codeHash  String // D-091: `bc1$<muối>$<HMAC-SHA256 (khóa HKDF từ TOTP_ENCRYPTION_KEY)>`; dòng cũ: SHA-256 hex của mã đã chuẩn hóa (legacy)
  usedAt    DateTime?
  createdAt DateTime  @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([userId, codeHash])
}

model TwoFactorChallenge {
  id        String    @id @default(cuid())
  userId    String
  tokenHash String    @unique
  attempts  Int       @default(0)
  usedAt    DateTime?
  expiresAt DateTime // now + 5 phút
  createdAt DateTime  @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@index([expiresAt])
}

model PasswordResetToken {
  id        String    @id @default(cuid())
  userId    String
  tokenHash String    @unique
  expiresAt DateTime // now + 30 phút
  usedAt    DateTime?
  createdAt DateTime  @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@index([expiresAt])
}

model EmailVerificationToken {
  id        String    @id @default(cuid())
  userId    String
  tokenHash String    @unique
  expiresAt DateTime // now + 24 giờ
  usedAt    DateTime?
  createdAt DateTime  @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@index([expiresAt])
}

// ───────────── Catalog ─────────────

model Category {
  id          String   @id @default(cuid())
  parentId    String?
  name        String
  slug        String   @unique
  description String?
  imageUrl    String?
  sortOrder   Int      @default(0)
  isActive    Boolean  @default(true)
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt

  parent   Category?  @relation("CategoryTree", fields: [parentId], references: [id], onDelete: Restrict)
  children Category[] @relation("CategoryTree")
  products Product[]

  @@index([parentId, sortOrder])
}

model Brand {
  id        String   @id @default(cuid())
  name      String
  slug      String   @unique
  logoUrl   String?
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  products Product[]
}

model Product {
  id          String        @id @default(cuid())
  categoryId  String
  brandId     String?
  name        String
  slug        String        @unique
  shortDesc   String        @default("")
  description String        @default("") // Markdown
  status      ProductStatus @default(DRAFT)
  isFeatured  Boolean       @default(false)
  tags        String[]      @default([])
  seoTitle    String?
  seoDesc     String?

  // Denormalized – xem mục 5
  searchText  String        @default("")
  minPrice    Int           @default(0)
  inStock     Boolean       @default(false)
  soldCount   Int           @default(0)
  ratingAvg   Float         @default(0)
  ratingCount Int           @default(0)

  deletedAt DateTime?
  createdAt DateTime  @default(now())
  updatedAt DateTime  @updatedAt

  category Category        @relation(fields: [categoryId], references: [id], onDelete: Restrict)
  brand    Brand?          @relation(fields: [brandId], references: [id], onDelete: SetNull)
  coffee   CoffeeProfile?
  images   ProductImage[]
  variants ProductVariant[]
  wishlist Wishlist[]
  orderItems OrderItem[]
  reviews  Review[]

  @@index([categoryId, status])
  @@index([brandId])
  @@index([status, createdAt])
  @@index([status, minPrice])
  @@index([status, soldCount])
  @@index([status, ratingAvg])
  @@index([isFeatured, status])
  @@index([deletedAt])
  // Tìm kiếm không dấu: GIN trigram. Cần CREATE EXTENSION pg_trgm trước (migration raw SQL đầu tiên).
  @@index([searchText(ops: raw("gin_trgm_ops"))], type: Gin)
}

model CoffeeProfile {
  productId     String         @id
  originCountry String? // lọc theo origin: "Việt Nam", "Ethiopia", "Colombia"...
  originRegion  String? // "Cầu Đất", "Yirgacheffe"...
  variety       String? // "Arabica", "Robusta", "Typica"...
  process       CoffeeProcess?
  roastLevel    RoastLevel?
  altitude      Int? // mét so với mực nước biển
  tastingNotes  String[]       @default([])
  brewMethods   BrewMethod[]   @default([])

  product Product @relation(fields: [productId], references: [id], onDelete: Cascade)

  @@index([roastLevel])
  @@index([originCountry])
  @@index([process])
}

model ProductImage {
  id        String   @id @default(cuid())
  productId String
  url       String
  alt       String   @default("")
  sortOrder Int      @default(0)
  isPrimary Boolean  @default(false)
  createdAt DateTime @default(now())

  product Product @relation(fields: [productId], references: [id], onDelete: Cascade)

  @@index([productId, sortOrder])
}

model ProductVariant {
  id                String    @id @default(cuid())
  productId         String
  sku               String    @unique
  name              String // "500 g - Xay phin"
  attributes        Json      @default("{}") // {"weight":"500g","grind":"phin"} | {"color":"Đen"}
  price             Int // giá niêm yết
  salePrice         Int? // giá khuyến mãi (< price)
  saleStart         DateTime?
  saleEnd           DateTime?
  stock             Int       @default(0)
  lowStockThreshold Int       @default(5)
  weightGram        Int       @default(0)
  roastDate         DateTime? @db.Date
  avgCost           Int? // D-078: giá vốn bình quân gia quyền di động (VND), null = chưa có; chỉ Admin thấy
  sortOrder         Int       @default(0)
  isActive          Boolean   @default(true)
  deletedAt         DateTime?
  createdAt         DateTime  @default(now())
  updatedAt         DateTime  @updatedAt

  product            Product             @relation(fields: [productId], references: [id], onDelete: Cascade)
  inventoryMovements InventoryMovement[]
  cartItems          CartItem[]
  orderItems         OrderItem[]

  @@index([productId, isActive])
  @@index([stock])
}

model InventoryMovement {
  id         String          @id @default(cuid())
  variantId  String
  change     Int // âm = xuất, dương = nhập
  stockAfter Int
  reason     InventoryReason
  orderId    String?
  actorId    String? // null = hệ thống (đặt hàng, job hết hạn)
  note       String?
  unitCost   Int? // D-078: đơn giá nhập (VND) của dòng RESTOCK có giá nhập
  createdAt  DateTime        @default(now())

  variant ProductVariant @relation(fields: [variantId], references: [id], onDelete: Restrict)
  order   Order?         @relation(fields: [orderId], references: [id], onDelete: SetNull)
  actor   User?          @relation(fields: [actorId], references: [id], onDelete: SetNull)

  @@index([variantId, createdAt])
  @@index([orderId])
}

// ───────────── Giỏ hàng & yêu thích ─────────────

model Cart {
  id             String   @id @default(cuid())
  userId         String?  @unique
  tokenHash      String?  @unique // SHA-256 của cart token (giỏ guest)
  couponCode     String?
  lastActivityAt DateTime @default(now())
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt

  user  User?      @relation(fields: [userId], references: [id], onDelete: Cascade)
  items CartItem[]

  @@index([lastActivityAt])
}

model CartItem {
  id               String   @id @default(cuid())
  cartId           String
  variantId        String
  quantity         Int
  unitPriceAtAdd   Int // giá hiệu lực lúc thêm, để cảnh báo đổi giá (FR-CART-07)
  createdAt        DateTime @default(now())
  updatedAt        DateTime @updatedAt

  cart    Cart           @relation(fields: [cartId], references: [id], onDelete: Cascade)
  variant ProductVariant @relation(fields: [variantId], references: [id], onDelete: Cascade)

  @@unique([cartId, variantId])
  @@index([variantId])
}

model Wishlist {
  userId    String
  productId String
  createdAt DateTime @default(now())

  user    User    @relation(fields: [userId], references: [id], onDelete: Cascade)
  product Product @relation(fields: [productId], references: [id], onDelete: Cascade)

  @@id([userId, productId])
  @@index([productId])
}

// ───────────── Đơn hàng & thanh toán ─────────────

model Order {
  id              String         @id @default(cuid())
  code            String         @unique // BB-YYMMDD-XXXX
  userId          String? // null = khách vãng lai
  contactEmail    String // luôn có: guest nhập, user lấy từ tài khoản/form
  contactPhone    String // dạng chuẩn hóa 0xxxxxxxxx (D-007); khóa tra cứu đơn guest (D-005)
  status          OrderStatus    @default(PENDING)
  paymentStatus   PaymentStatus  @default(UNPAID)
  paymentMethod   PaymentMethod
  shippingMethod  ShippingMethod
  shippingAddress Json // snapshot: fullName, phone, provinceCode/Name, wardCode/Name, line1
  totalWeightGram Int            @default(0)
  subtotal        Int
  discountTotal   Int            @default(0) // giảm trên hàng hóa (mã PERCENT/FIXED)
  shippingFee     Int // phí ship gốc, đã gồm phụ phí khối lượng
  shippingDiscount Int           @default(0) // freeship ngưỡng / mã FREESHIP
  grandTotal      Int
  couponId        String?
  couponCode      String?
  note            String?
  trackingNumber  String?   @unique // D-068: NULL được phép nhiều bản
  carrier         String?
  cancelReason    String?
  etaFrom         DateTime? @db.Date // D-062: ngày giao dự kiến sớm nhất (ngày lịch VN), snapshot lúc đặt
  etaTo           DateTime? @db.Date // D-062: ngày giao dự kiến muộn nhất; null = đơn cũ
  expiresAt       DateTime? // hạn thanh toán của PENDING_PAYMENT
  paidAt          DateTime?
  transferClaimedAt DateTime? // D-061: khách báo đã chuyển khoản (chưa phải đã thanh toán)
  confirmedAt     DateTime?
  deliveredAt     DateTime?
  cancelledAt     DateTime?
  idempotencyKey     String @unique
  requestFingerprint String // SHA-256 của payload chuẩn hóa, phát hiện cùng key khác nội dung
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt

  user       User?                @relation(fields: [userId], references: [id], onDelete: SetNull)
  coupon     Coupon?              @relation(fields: [couponId], references: [id], onDelete: SetNull)
  items      OrderItem[]
  history    OrderStatusHistory[]
  notes      OrderNote[]
  payments   Payment[]
  movements  InventoryMovement[]
  redemption CouponRedemption?

  @@index([userId, createdAt])
  @@index([status, createdAt])
  @@index([status, expiresAt])
  @@index([paymentStatus])
  @@index([paidAt]) // m10_analytics_indexes
  @@index([contactEmail])
  @@index([contactPhone])
  @@index([createdAt])
}

model OrderItem {
  id          String  @id @default(cuid())
  orderId     String
  productId   String
  variantId   String
  productName String
  variantName String
  sku         String
  imageUrl    String?
  weightGram  Int     @default(0)
  unitPrice   Int // giá hiệu lực tại thời điểm đặt
  quantity    Int
  lineTotal   Int
  unitCost    Int? // D-078: snapshot giá vốn bình quân của biến thể lúc đặt; null = chưa có/đơn cũ

  order   Order          @relation(fields: [orderId], references: [id], onDelete: Cascade)
  product Product        @relation(fields: [productId], references: [id], onDelete: Restrict)
  variant ProductVariant @relation(fields: [variantId], references: [id], onDelete: Restrict)
  review  Review?

  @@index([orderId])
  @@index([productId])
  @@index([variantId])
}

model OrderStatusHistory {
  id         String       @id @default(cuid())
  orderId    String
  fromStatus OrderStatus? // null = lúc tạo đơn
  toStatus   OrderStatus
  note       String?
  actorId    String? // null = hệ thống hoặc khách vãng lai
  createdAt  DateTime     @default(now())

  order Order @relation(fields: [orderId], references: [id], onDelete: Cascade)
  actor User? @relation(fields: [actorId], references: [id], onDelete: SetNull)

  @@index([orderId, createdAt])
}

/// D-071: ghi chú nội bộ của nhân viên trên đơn. Append-only (không sửa); không bao giờ xuất ra API khách/guest.
model OrderNote {
  id        String   @id @default(cuid())
  orderId   String
  authorId  String? // null = tài khoản tác giả đã bị xóa
  body      String // <= 2000 ký tự
  createdAt DateTime @default(now())

  order  Order @relation(fields: [orderId], references: [id], onDelete: Cascade)
  author User? @relation(fields: [authorId], references: [id], onDelete: SetNull)

  @@index([orderId, createdAt])
}

model Payment {
  id            String           @id @default(cuid())
  orderId       String
  provider      PaymentProvider
  providerTxnId String? // vnp_TransactionNo / Stripe payment_intent id
  providerRef   String? // vnp_TxnRef / Stripe checkout session id
  amount        Int
  status        PaymentTxnStatus @default(PENDING)
  rawPayload    Json? // đã bỏ trường chữ ký; không trả ra API
  refundedAt    DateTime? // m5_payment_refund: admin ghi nhận hoàn tiền thủ công
  refundNote    String?
  refundedById  String?
  createdAt     DateTime         @default(now())
  updatedAt     DateTime         @updatedAt

  order      Order @relation(fields: [orderId], references: [id], onDelete: Restrict)
  refundedBy User? @relation("PaymentRefunds", fields: [refundedById], references: [id], onDelete: SetNull)

  @@unique([provider, providerTxnId])
  @@index([orderId])
  @@index([providerRef])
  @@index([status])
  @@index([refundedAt]) // m10_analytics_indexes
}

// ───────────── Khuyến mãi ─────────────

model Coupon {
  id           String     @id @default(cuid())
  code         String     @unique // lưu UPPERCASE; so khớp không phân biệt hoa thường
  description  String?
  type         CouponType
  value        Int // PERCENT: 1-100; FIXED: số tiền VND; FREESHIP: 0
  maxDiscount  Int? // PERCENT: trần giảm; FREESHIP: trần giảm phí ship (null = miễn toàn bộ)
  minOrder     Int        @default(0)
  startsAt     DateTime?
  endsAt       DateTime?
  usageLimit   Int?
  perUserLimit Int?
  usedCount    Int        @default(0)
  scope        Json? // {"categoryIds":[...],"productIds":[...]}; null/rỗng = toàn bộ
  isActive     Boolean    @default(true)
  createdAt    DateTime   @default(now())
  updatedAt    DateTime   @updatedAt

  orders      Order[]
  redemptions CouponRedemption[]

  @@index([isActive, endsAt])
}

model CouponRedemption {
  id         String    @id @default(cuid())
  couponId   String
  orderId    String    @unique
  userId     String?
  email      String // định danh lượt dùng của guest (perUserLimit)
  releasedAt DateTime? // đơn bị hủy -> hoàn lượt
  createdAt  DateTime  @default(now())

  coupon Coupon @relation(fields: [couponId], references: [id], onDelete: Restrict)
  order  Order  @relation(fields: [orderId], references: [id], onDelete: Cascade)
  user   User?  @relation(fields: [userId], references: [id], onDelete: SetNull)

  @@index([couponId, userId])
  @@index([couponId, email])
}

// ───────────── Đánh giá, cấu hình, audit ─────────────

model Review {
  id          String       @id @default(cuid())
  productId   String
  userId      String
  orderItemId String       @unique
  rating      Int // 1..5
  content     String       @default("")
  images      String[]     @default([])
  status      ReviewStatus @default(PUBLISHED)
  reply       String?
  repliedAt   DateTime?
  createdAt   DateTime     @default(now())
  updatedAt   DateTime     @updatedAt

  product   Product   @relation(fields: [productId], references: [id], onDelete: Cascade)
  user      User      @relation(fields: [userId], references: [id], onDelete: Restrict)
  orderItem OrderItem @relation(fields: [orderItemId], references: [id], onDelete: Restrict)

  @@unique([userId, productId]) // m6_slug_redirect: 1 đánh giá/user/sản phẩm (D-017), chặn gửi đồng thời
  @@index([productId, status, createdAt])
  @@index([userId])
  @@index([status, createdAt]) // m6_slug_redirect: danh sách duyệt của admin
}

model Setting {
  key       String   @id
  value     Json
  updatedAt DateTime @updatedAt
}

model AuditLog {
  id        String   @id @default(cuid())
  actorId   String?
  action    String // "product.update", "order.status", "user.role"...
  entity    String
  entityId  String?
  diff      Json?
  ip        String?
  createdAt DateTime @default(now())

  actor User? @relation(fields: [actorId], references: [id], onDelete: SetNull)

  @@index([entity, entityId])
  @@index([actorId, createdAt])
  @@index([createdAt])
}

// ───────────── Redirect slug (m6_slug_redirect, D-018) ─────────────

enum SlugEntity {
  PRODUCT
  CATEGORY
}

// Không có FK vì đa hình (targetId trỏ Product hoặc Category tùy entity).
model SlugRedirect {
  id        String     @id @default(cuid())
  entity    SlugEntity
  fromSlug  String
  targetId  String
  createdAt DateTime   @default(now())

  @@unique([entity, fromSlug])
  @@index([entity, targetId])
}

// ───────────── Liên hệ (m6b_contact_message, D-023) ─────────────

enum ContactStatus {
  NEW
  IN_PROGRESS
  RESOLVED
  SPAM
}

model ContactMessage {
  id          String        @id @default(cuid())
  userId      String?
  name        String
  email       String
  phone       String?
  subject     String?
  message     String
  status      ContactStatus @default(NEW)
  adminNote   String?
  handledById String?
  handledAt   DateTime?
  createdAt   DateTime      @default(now())
  updatedAt   DateTime      @updatedAt

  user      User? @relation("ContactMessageUser", fields: [userId], references: [id], onDelete: SetNull)
  handledBy User? @relation("ContactMessageHandler", fields: [handledById], references: [id], onDelete: SetNull)

  @@index([status, createdAt])
  @@index([createdAt])
}
```

## 3. Giải thích model

| Model                                          | Mục đích / ghi chú                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `User`                                         | Tài khoản. `failedLoginCount/lastFailedLoginAt/lockedUntil` phục vụ khóa tạm (FR-AUTH-08): sai quá 5 lần trong 15 phút -> `lockedUntil = now+15'`; đăng nhập đúng reset về 0. `status=DISABLED` do admin. `passwordHash` không bao giờ ra API                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `Address`                                      | Sổ địa chỉ 2 cấp (tỉnh/thành – phường/xã); tên được lưu kèm mã để hiển thị không cần tra lại. Tối đa 10 địa chỉ/user (service). Đúng 1 địa chỉ mặc định/user (xem §4)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `RefreshToken`                                 | Hash SHA-256 của refresh token, `familyId` để thu hồi cả chuỗi khi phát hiện reuse, `replacedById` truy vết rotation, `familyCreatedAt` (D-091) để chặn chuỗi sống quá `SESSION_ABSOLUTE_TTL`; `expiresAt` không bao giờ vượt `familyCreatedAt + SESSION_ABSOLUTE_TTL`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `PasswordResetToken`, `EmailVerificationToken` | Token dùng 1 lần (`usedAt`), hết hạn 30 phút / 24 giờ; tạo token mới thì vô hiệu token cũ chưa dùng                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `TwoFactorBackupCode`, `TwoFactorChallenge`    | 2FA (D-063). Mã dự phòng: 10 mã/lần tạo, chỉ lưu HMAC-SHA256 có muối (D-091; mã tạo trước đó là SHA-256 trần, vẫn kiểm được), đánh dấu `usedAt` bằng `updateMany` có điều kiện (dùng một lần); tạo lại thì xóa bộ cũ. Challenge: token đăng nhập bước 2, hết hạn 5 phút, tối đa 5 lần thử (`attempts` tăng trước khi kiểm), dùng một lần; job dọn dẹp xóa bản hết hạn                                                                                                                                                                                                                                                                                                                                                                                                              |
| `Category`                                     | Cây 2 cấp (service từ chối tạo cấp 3); `isActive` để ẩn khỏi storefront                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `Brand`                                        | Thương hiệu, tùy chọn trên sản phẩm                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `Product`                                      | Thông tin chung; các cột denormalize ở §5; `tags` và `description` (Markdown)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `CoffeeProfile`                                | 1-1 với Product loại cà phê hạt; `originCountry` là giá trị lọc `origin`; `brewMethods`/`tastingNotes` là mảng                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `ProductImage`                                 | Nhiều ảnh, đúng 1 ảnh `isPrimary` khi có ảnh (partial unique §4)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `ProductVariant`                               | SKU bán được: giá, giá sale theo khung giờ, tồn kho, giá vốn bình quân `avgCost` (D-078, null = chưa có), cân nặng, ngày rang theo lô. Giá hiệu lực = `salePrice` nếu `salePrice` không null và `now` trong `[saleStart, saleEnd]` (bound null = mở), ngược lại `price`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `InventoryMovement`                            | Sổ cái kho bất biến: mọi thay đổi `stock` đều ghi 1 dòng (`stockAfter` để đối soát). `ORDER_RESERVE` khi đặt, `ORDER_RELEASE` khi hủy/hết hạn. `unitCost` (D-078) chỉ có ở dòng `RESTOCK` do Admin nhập kèm đơn giá                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `Cart`, `CartItem`                             | Giỏ server-side. Giỏ user: `userId`; giỏ guest: `tokenHash`. `couponCode` lưu mã đang áp. `unique(cartId, variantId)`: thêm trùng thì cộng dồn                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `Wishlist`                                     | Khóa phức hợp (userId, productId). Tối đa 100 mục/user (service, `WISHLIST_LIMIT`); `createdAt` là `addedAt` ở API. Sản phẩm ẩn/xóa mềm không tự bị xóa khỏi bảng, chỉ không hiển thị (api-contract §14.2)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `Order`                                        | `userId` null = khách vãng lai. `contactEmail/contactPhone` luôn có (đã đồng bộ requirements §7). `shippingAddress` là snapshot JSON. Tách `discountTotal` (giảm hàng) và `shippingDiscount` (giảm ship) để `grandTotal = subtotal - discountTotal + shippingFee - shippingDiscount`. `expiresAt` chỉ dùng cho `PENDING_PAYMENT`. `idempotencyKey` unique; `requestFingerprint` phát hiện cùng key khác payload                                                                                                                                                                                                                                                                                                                                                                    |
| `OrderItem`                                    | Snapshot dòng hàng; `productId` kèm theo để review/báo cáo không cần join qua variant. `unitCost` (D-078) là snapshot giá vốn lúc đặt, chỉ analytics Admin đọc, không có ở API đơn hàng nào                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `OrderStatusHistory`                           | Mỗi lần đổi trạng thái 1 dòng (kể cả lúc tạo, `fromStatus=null`), có ai/khi nào/ghi chú                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `OrderNote`                                    | Ghi chú nội bộ của nhân viên trên đơn (D-071). Khác `Order.note` (ghi chú CỦA KHÁCH). Append-only: chỉ thêm và xóa (Admin), không sửa. `authorId` null khi tác giả bị xóa; xóa đơn xóa luôn ghi chú (cascade). Không có trong API khách/guest, `GET /me/export`; audit chỉ ghi id và độ dài                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `Payment`                                      | Mỗi lần thử thanh toán online 1 dòng. COD không tạo Payment (trạng thái nằm ở `Order.paymentStatus`, chuyển `PAID` khi giao thành công). `unique(provider, providerTxnId)` chống xử lý IPN/webhook trùng. `providerRef` = `Payment.id` (VNPay `vnp_TxnRef`) hoặc Stripe Checkout Session id. Máy trạng thái (`api-contract.md` §13.5): `PENDING -> SUCCEEDED \| FAILED`, `FAILED -> SUCCEEDED` (thành công muộn đã xác thực), `SUCCEEDED -> REFUNDED` (admin, ghi `refundedAt`, `refundNote`, `refundedById`). `needsRefund` KHÔNG lưu cột: tính khi đọc = `SUCCEEDED` và (đơn `CANCELLED` hoặc có Payment `SUCCEEDED` khác tạo trước cùng đơn). `@@index([status])` phục vụ job hết hạn và lọc đơn cần hoàn tiền. Một đơn có thể có nhiều Payment (mỗi lần bấm thanh toán 1 dòng) |
| `Coupon`                                       | `code` lưu UPPERCASE. `usedCount` denormalize; tăng ngay khi tạo đơn (UPDATE có điều kiện `usedCount < usageLimit`, cùng transaction với trừ kho) và giảm khi đơn `CANCELLED` (D-004; `api-contract.md` §9.2, §10 mục 4)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `CouponRedemption`                             | 1 dòng/đơn, tạo cùng lúc tạo đơn (sau khi giữ lượt thành công); `email` (lowercase) để áp `perUserLimit` cho guest; `releasedAt` đặt khi đơn `CANCELLED` (hủy, hết hạn, giao thất bại rồi hủy), đồng thời giảm `usedCount`; đếm lượt đã dùng = dòng có `releasedAt IS NULL`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `Review`                                       | `unique(orderItemId)` = mỗi dòng hàng đã mua tối đa 1 đánh giá. Từ M6 (api-contract §14.1, D-017): mỗi user tối đa 1 đánh giá/sản phẩm (service kiểm tra trong transaction có khóa Product; không có unique DB `(userId, productId)`); `orderItemId` do server gắn = dòng `DELIVERED` sớm nhất của user cho sản phẩm chưa có review; chỉ khi đơn `DELIVERED`; `status` mặc định `PUBLISHED`, staff ẩn sau; sửa trong 30 ngày kể từ `createdAt` (service); `images` luôn `[]` ở M6; `content` là văn bản thuần. Index `(status, createdAt)` phục vụ `GET /admin/reviews`                                                                                                                                                                                                            |
| `SlugRedirect`                                 | Slug cũ của sản phẩm/danh mục sau khi đổi slug: `(entity, fromSlug) -> targetId`. Không FK (đa hình): xóa vĩnh viễn danh mục thì service xóa redirect của nó; sản phẩm chỉ xóa mềm nên giữ. Lưu theo id nên không tạo chuỗi redirect (api-contract §14.5)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `ContactMessage`                               | Tin nhắn từ form liên hệ (D-023). Không lưu IP; `email` lowercase, `phone` chuẩn hóa D-007; nội dung text thuần; không xóa ở M6b; thời hạn lưu xem api-contract §15 mục 15                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `Setting`                                      | Key-value JSON (phí ship, ngưỡng freeship, banner...). Key whitelist và ràng buộc ở api-contract §14.9; đọc nới, ghi chặt                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `AuditLog`                                     | Nhật ký thao tác admin/staff (`diff` chỉ chứa trường thay đổi, không chứa dữ liệu nhạy cảm)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

## 4. Ràng buộc & index viết bằng raw SQL

Prisma không biểu diễn được các mục dưới đây; đặt trong migration raw SQL (migration đầu tiên có `CREATE EXTENSION` phải chạy **trước** migration tạo index GIN, vì schema khai báo `gin_trgm_ops`).

```sql
-- Migration 0000 (tạo bằng --create-only, chạy trước migration sinh bảng)
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Sau khi có bảng: CHECK constraints
ALTER TABLE "ProductVariant"
  ADD CONSTRAINT "ProductVariant_stock_nonneg"   CHECK ("stock" >= 0),
  ADD CONSTRAINT "ProductVariant_price_pos"      CHECK ("price" > 0),
  ADD CONSTRAINT "ProductVariant_sale_lt_price"  CHECK ("salePrice" IS NULL OR ("salePrice" > 0 AND "salePrice" < "price")),
  ADD CONSTRAINT "ProductVariant_sale_window"    CHECK ("saleStart" IS NULL OR "saleEnd" IS NULL OR "saleStart" < "saleEnd"),
  ADD CONSTRAINT "ProductVariant_weight_nonneg"  CHECK ("weightGram" >= 0);

ALTER TABLE "CartItem"
  ADD CONSTRAINT "CartItem_quantity_range" CHECK ("quantity" BETWEEN 1 AND 20);

ALTER TABLE "Cart"
  ADD CONSTRAINT "Cart_owner_present" CHECK ("userId" IS NOT NULL OR "tokenHash" IS NOT NULL);

ALTER TABLE "Order"
  ADD CONSTRAINT "Order_amounts_nonneg" CHECK (
    "subtotal" >= 0 AND "discountTotal" >= 0 AND "shippingFee" >= 0
    AND "shippingDiscount" >= 0 AND "grandTotal" >= 0),
  ADD CONSTRAINT "Order_discount_le_subtotal"  CHECK ("discountTotal" <= "subtotal"),
  ADD CONSTRAINT "Order_shipdiscount_le_fee"   CHECK ("shippingDiscount" <= "shippingFee"),
  ADD CONSTRAINT "Order_grand_total_formula"   CHECK (
    "grandTotal" = "subtotal" - "discountTotal" + "shippingFee" - "shippingDiscount");

ALTER TABLE "OrderItem"
  ADD CONSTRAINT "OrderItem_qty_pos"        CHECK ("quantity" > 0),
  ADD CONSTRAINT "OrderItem_price_nonneg"   CHECK ("unitPrice" >= 0),
  ADD CONSTRAINT "OrderItem_line_formula"   CHECK ("lineTotal" = "unitPrice" * "quantity");

ALTER TABLE "Coupon"
  ADD CONSTRAINT "Coupon_value_valid" CHECK (
    ("type" = 'PERCENT'  AND "value" BETWEEN 1 AND 100) OR
    ("type" = 'FIXED'    AND "value" > 0) OR
    ("type" = 'FREESHIP' AND "value" = 0)),
  ADD CONSTRAINT "Coupon_minorder_nonneg" CHECK ("minOrder" >= 0),
  ADD CONSTRAINT "Coupon_used_nonneg"     CHECK ("usedCount" >= 0),
  ADD CONSTRAINT "Coupon_window"          CHECK ("startsAt" IS NULL OR "endsAt" IS NULL OR "startsAt" < "endsAt");

ALTER TABLE "Review"
  ADD CONSTRAINT "Review_rating_range" CHECK ("rating" BETWEEN 1 AND 5);

-- Partial unique index
CREATE UNIQUE INDEX "Address_one_default_per_user" ON "Address" ("userId") WHERE "isDefault";
CREATE UNIQUE INDEX "ProductImage_one_primary"     ON "ProductImage" ("productId") WHERE "isPrimary";
```

Ghi chú:

- Index GIN trigram khai báo bằng `@@index([searchText(ops: raw("gin_trgm_ops"))], type: Gin)` trong schema để Prisma không đề xuất xóa nó ở lần `migrate dev` sau. Nếu phiên bản Prisma thực tế không chấp nhận cú pháp này, bỏ dòng đó khỏi schema và tạo index bằng raw SQL: `CREATE INDEX "Product_searchText_trgm" ON "Product" USING GIN ("searchText" gin_trgm_ops);`.
- Chưa chắc: CHECK constraint và partial unique index tạo thủ công có thể bị `prisma migrate dev` coi là drift (đề xuất DROP INDEX cho partial unique). **Task scaffold phải kiểm tra bằng cách chạy `migrate dev` lần 2**; nếu Prisma đòi xóa partial index thì ghi chú trong migration, dùng `prisma migrate deploy` ở môi trường thật, và vẫn enforce trong service (xem câu hỏi mở).
- **Kết quả kiểm tra drift (lịch sử, trước D-036: Prisma 6.19.3, Postgres 17, đã chạy):** cú pháp `gin_trgm_ops` trong schema được chấp nhận (index sinh ra trong migration init). Sau khi áp đủ 3 migration (`enable_pg_trgm`, `init`, `constraints_and_partial_indexes`), `prisma migrate dev` lần 2 báo "Already in sync" – **Prisma KHÔNG đòi DROP** partial unique index hay CHECK constraint. Raw SQL được giữ nguyên trong migration `constraints_and_partial_indexes`. Schema ở §2 không phải sửa gì (`prisma validate` pass nguyên văn).
- Các ràng buộc service (không có trong DB): Category tối đa 2 cấp; tối đa 10 địa chỉ/user; tối đa 1 đánh giá/user/sản phẩm; Wishlist tối đa 100 mục/user; đánh giá không có ảnh ở M6 (giới hạn 3 ảnh/review để dành cho bản sau); chỉ một `Coupon` áp mỗi đơn (đã đúng bởi cấu trúc `Order.couponId`).
- Tổng "không âm" và công thức `grandTotal` đã có CHECK; service vẫn tính trước, CHECK là lưới an toàn.

## 5. Quy tắc dữ liệu denormalize

Service phải cập nhật các cột này **trong cùng transaction** với thay đổi nguồn:

| Cột                             | Cập nhật khi                                                                                                                                                                                                          | Cách tính                                                                                                                                                                                                                                                                       |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Product.searchText`            | Tạo/sửa product (name, tags, shortDesc)                                                                                                                                                                               | `normalize(name + ' ' + tags.join(' ') + ' ' + shortDesc)`: lowercase, NFD, bỏ dấu kết hợp, `đ->d`, gộp khoảng trắng                                                                                                                                                            |
| `Product.minPrice`              | Tạo/sửa/xóa/bật tắt variant; đổi giá/sale; đổi trạng thái product; admin sửa giá/biến thể                                                                                                                             | Min giá hiệu lực của variant `isActive AND deletedAt IS NULL` (không loại variant hết hàng). Không có variant -> 0                                                                                                                                                              |
| `Product.inStock`               | Mỗi lần `stock` variant đổi (đặt đơn, hủy, nhập kho, điều chỉnh tồn kho admin)                                                                                                                                        | `EXISTS(variant active, chưa xóa, stock > 0)`                                                                                                                                                                                                                                   |
| `Product.soldCount`             | Đơn chuyển `DELIVERED` (+qty; khi admin chuyển DELIVERED); `RETURNED` (-qty)                                                                                                                                          | Tổng `quantity` theo `productId`                                                                                                                                                                                                                                                |
| `Product.ratingAvg/ratingCount` | Review tạo/sửa `rating`/ẩn/hiện (khóa dòng Product trong transaction)                                                                                                                                                 | Trung bình (làm tròn 1 chữ số khi trả API; lưu đủ độ chính xác theo kiểu cột) và số lượng review CHỈ `PUBLISHED`; `HIDDEN` không tính. Dữ liệu seed có giá trị giả cho dev; khi có review thật đầu tiên của sản phẩm, tính lại từ review thật (api-contract §14.1)              |
| `Coupon.usedCount`              | Tạo đơn có mã (+1, rồi tạo `CouponRedemption`); đơn `CANCELLED` (-1 nếu `UPDATE "CouponRedemption" SET "releasedAt" = now() WHERE "orderId" = $id AND "releasedAt" IS NULL` cập nhật được 1 dòng; idempotent) – D-004 | `UPDATE "Coupon" SET "usedCount" = "usedCount" + 1 WHERE "id" = $id AND "isActive" AND ("usageLimit" IS NULL OR "usedCount" < "usageLimit")`; 0 dòng -> rollback `COUPON_INVALID`. Sau đó đếm `CouponRedemption` chưa `releasedAt` theo `userId`/`email` để kiểm `perUserLimit` |

Hạn chế: `minPrice` không phản ánh realtime flash sale theo khung giờ (xem `architecture.md` §6). Từ D-080 job nền `jobs/saleRefresh.ts` đối soát và làm mới sản phẩm có `minPrice` lệch giá hiệu lực mỗi 10 phút (và 1 lần lúc khởi động), nên độ lệch tối đa ~10 phút sau mốc `saleStart`/`saleEnd`. Không đổi schema.

Mã đơn: `BB-` + `YYMMDD` (giờ Việt Nam, UTC+7) + `-` + 4 ký tự ngẫu nhiên từ `23456789ABCDEFGHJKMNPQRSTUVWXYZ` (bỏ `0 O 1 I L`; 31 ký tự). Dựa vào unique constraint `Order.code`, bắt lỗi trùng (Prisma `P2002` trên `code`) và thử lại tối đa 5 lần.

## 6. Seed

`backend/prisma/seed.ts` (idempotent: dùng `upsert` theo slug/sku/email/code; từ chối chạy khi `NODE_ENV=production`).

**Tài khoản** (mật khẩu đọc từ `.env`, giá trị dev đặt trong `.env.example`):

| Email                    | Vai trò                                                 | Mật khẩu từ biến         |
| ------------------------ | ------------------------------------------------------- | ------------------------ |
| `admin@beanbox.local`    | ADMIN                                                   | `SEED_ADMIN_PASSWORD`    |
| `staff@beanbox.local`    | STAFF                                                   | `SEED_STAFF_PASSWORD`    |
| `customer@beanbox.local` | CUSTOMER (kèm 2 địa chỉ, 1 mặc định – xem ghi chú dưới) | `SEED_CUSTOMER_PASSWORD` |

Địa chỉ mẫu của customer (`prisma/seed-data/addresses.ts`), chỉ tạo khi customer chưa có địa chỉ nào (idempotent, không đè dữ liệu người dùng); tên tỉnh/phường lấy qua `resolveLocation` từ danh mục: (a) Hà Nội `01` / `00070` Phường Hoàn Kiếm, "12 Hàng Bài", mặc định; (b) TP.HCM `79` / `26740` Phường Sài Gòn, "12 Lê Lợi".

Cả ba đã `emailVerifiedAt = now`. Mật khẩu dev phải thỏa chính sách (>= 8 ký tự, chữ + số); không dùng lại ở môi trường thật.

**Danh mục** (theo requirements §3.1; slug bỏ dấu): `ca-phe-hat` (specialty, ca-phe-viet, blend, decaf), `dung-cu-pha-che` (phin, pour-over, french-press-aeropress-moka-pot, may-xay, am-rot-can-nhiet-ke), `phu-kien` (giay-loc, ly-coc-binh-giu-nhiet, hop-bao-quan-ve-sinh), `qua-tang-combo`.

**Thương hiệu** (dữ liệu mẫu): BeanBox Roastery (nhãn riêng cho cà phê hạt), Hario, Kalita, Chemex, AeroPress, Bialetti, Timemore; sản phẩm phin/ly cốc phổ thông có thể để `brandId = null`.

**Sản phẩm (>= 30)**, mỗi sản phẩm có >= 1 ảnh placeholder (`/uploads/seed/<slug>.jpg`, file ảnh đặt trong repo hoặc dùng một ảnh chung), mô tả tiếng Việt tự nhiên, không bịa thông số kỹ thuật chưa kiểm chứng (chỉ dùng thông tin chung; ghi rõ đây là dữ liệu mẫu cho dev):

| Nhóm                                | Sản phẩm mẫu                                                                                          | Biến thể                                     |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Specialty (5)                       | Ethiopia Yirgacheffe Washed; Colombia Huila Natural; Kenya AA; Việt Nam Cầu Đất Honey; Brazil Cerrado | 250 g / 500 g × nguyên hạt / xay pour-over   |
| Cà phê Việt (5)                     | Robusta Buôn Ma Thuột; Arabica Cầu Đất Medium; Arabica Sơn La; Culi Rang Đậm; Moka Cầu Đất            | 250 g / 500 g / 1 kg × nguyên hạt / xay phin |
| Blend (3)                           | Blend Phin Truyền Thống; Blend Espresso Cân Bằng; Blend Cold Brew                                     | 250 g / 500 g × nguyên hạt / xay             |
| Decaf (2)                           | Decaf Colombia; Decaf Brazil                                                                          | 250 g                                        |
| Phin (2)                            | Phin nhôm 1 ngăn; Phin inox                                                                           | kích thước                                   |
| Pour-over (4)                       | Hario V60 02 (nhựa/sứ); Kalita Wave 185; Chemex 3 cup; Bộ phễu + ly chia                              | màu / dung tích                              |
| French press / AeroPress / Moka (3) | Bình French Press 600 ml; AeroPress Original; Bialetti Moka Express 3 cup                             | dung tích / màu                              |
| Máy xay (3)                         | Timemore C2 (tay); Máy xay tay inox phổ thông; Máy xay điện dùng gia đình                             | màu                                          |
| Ấm rót, cân, nhiệt kế (3)           | Ấm rót cổ ngỗng 600 ml; Cân điện tử pha cà phê; Nhiệt kế dùng cho pha chế                             | màu                                          |
| Giấy lọc (2)                        | Giấy lọc V60 02 (100 tờ); Giấy lọc Chemex                                                             | số lượng                                     |
| Ly, cốc, bình (2)                   | Ly sứ espresso; Bình giữ nhiệt 500 ml                                                                 | màu / dung tích                              |
| Hộp bảo quản, vệ sinh (2)           | Hộp bảo quản hạt có van một chiều; Bột vệ sinh máy xay                                                | dung tích                                    |
| Quà tặng & Combo (2)                | Gift box Pour-over Starter; Combo Phin + 250 g Robusta                                                | cố định                                      |

Tổng >= 38 sản phẩm. Các trường hợp cần có để test UI/logic (cố định, không ngẫu nhiên):

- Ít nhất 3 variant `stock = 0` (hiển thị "Hết hàng"), 3 variant `stock <= lowStockThreshold`, còn lại 10–80.
- 2 variant có `salePrice` đang hiệu lực, 1 variant có sale đã hết hạn, 1 variant có sale chưa bắt đầu.
- 1 sản phẩm `DRAFT`, 1 `ARCHIVED`, 1 xóa mềm (không hiện ở storefront); 6 sản phẩm `isFeatured`.
- Cà phê hạt có `CoffeeProfile` đủ (origin, roast, process, notes, brew methods) để test mọi bộ lọc; `roastDate` trong 30 ngày gần nhất.
- `soldCount`, `ratingAvg`, `ratingCount` điền giá trị mẫu để sắp xếp có kết quả khác nhau (đánh dấu là dữ liệu giả cho dev).
- `searchText`, `minPrice`, `inStock` tính bằng cùng hàm service (không viết tay).

**Mã giảm giá mẫu:** `WELCOME10` (PERCENT 10%, tối đa 50.000đ, đơn tối thiểu 200.000đ), `FREESHIP30` (FREESHIP, giảm phí ship tối đa 30.000đ), `GIAM50K` (FIXED 50.000đ, đơn tối thiểu 500.000đ), `HETHAN` (đã hết hạn, để test lỗi).

**Setting mặc định** (§5.3 requirements):

```json
{
  "shipping.rates": {
    "inner": { "STANDARD": 20000, "EXPRESS": 35000 },
    "other": { "STANDARD": 35000, "EXPRESS": 55000 }
  },
  "shipping.eta": {
    "inner": {
      "STANDARD": { "minDays": 1, "maxDays": 2 },
      "EXPRESS": { "minDays": 0, "maxDays": 1 }
    },
    "other": {
      "STANDARD": { "minDays": 3, "maxDays": 5 },
      "EXPRESS": { "minDays": 1, "maxDays": 3 }
    }
  },
  "shipping.innerCityProvinceCodes": ["01", "79"],
  "shipping.innerCityWardCodes": [],
  "shipping.freeShippingThreshold": 500000,
  "shipping.weightSurcharge": {
    "freeGram": 2000,
    "stepGram": 1000,
    "feePerStep": 5000
  },
  "order.paymentExpiryMinutes": 15,
  "store.contact": {
    "name": "BeanBox",
    "phone": "",
    "email": "hello@beanbox.local",
    "address": ""
  },
  "payment.bankTransfer": {
    "bankBin": "999999",
    "bankName": "Ngân hàng demo (không có thật)",
    "accountNo": "0123456789",
    "accountName": "BEANBOX DEMO"
  },
  "home.banners": []
}
```

`payment.bankTransfer` (D-061) không được seed: thiếu key thì dùng mặc định trên (BIN `999999` không tồn tại, nên mã QR không chuyển được tiền thật).

Ràng buộc khi ghi các key này (qua admin) nằm ở api-contract §14.9.

Dữ liệu địa chỉ **không** nằm trong DB: `backend/data/provinces-wards.json` (dữ liệu hành chính 2 cấp từ 01/07/2025, nguồn ghi trong `backend/data/README.md`), nạp vào bộ nhớ khi khởi động (fail-fast nếu thiếu/sai; kiểm 34 tỉnh / 3.321 phường). File **do chủ dự án cung cấp**; developer không tự sửa/bịa dữ liệu (D-006). Server phục vụ `/locations` và đối chiếu mã khi lưu địa chỉ.

## 7. Câu hỏi mở / Giả định

1. **`Order.contactEmail/contactPhone` luôn bắt buộc** thay cho `guestEmail?/guestPhone?` trong requirements §7: cần email để gửi xác nhận cho cả user lẫn guest, và SĐT (dạng chuẩn hóa) để tra cứu/hủy đơn guest (D-005, D-007). **Đã chốt / đã đồng bộ** requirements §7 (2026-11-10).
2. **Phân biệt giảm hàng vs. giảm ship:** thêm `Order.shippingDiscount` (requirements chỉ có `discountTotal`, `shippingFee`). Công thức `grandTotal` ghi rõ ở trên.
3. **`ProductStatus` không có trạng thái "hết hàng"** – hết hàng suy ra từ tồn kho (`inStock`).
4. **Đã chốt D-006 – Mã tỉnh / vùng nội thành:** "nội thành" = toàn bộ Hà Nội (`"01"`) và TP.HCM (`"79"`) qua `shipping.innerCityProvinceCodes`; **đã đối chiếu 2026-11-11** với file nguồn: `01` = Thành phố Hà Nội, `79` = Thành phố Hồ Chí Minh (mã khớp, không đổi setting). Rủi ro phạm vi của `79` sau sáp nhập: **đã chốt 2026-11-11 (M3)** giữ nguyên cho MVP như hạn chế đã biết; muốn thu hẹp thì bỏ `"79"` khỏi `innerCityProvinceCodes` và liệt kê mã phường vào `shipping.innerCityWardCodes` (không sửa code), xem D-006.
5. **Thiếu trong requirements:** bảng liên hệ đã thêm ở M6b (`m6b_contact_message`, D-023); bảng newsletter (FR-CNT-03, mức S) vẫn chưa có, blog (v2) chưa có; thêm ở milestone tương ứng. `Subscription` để v2 theo chỉ đạo.
6. **Xóa user:** chưa có luồng xóa tài khoản; nếu cần sẽ ẩn danh hóa thay vì hard-delete (FK `Restrict` ở Review).
7. **Partial index/CHECK vs Prisma drift** (§4): cần kiểm chứng khi scaffold; phương án dự phòng là chỉ enforce trong service.
8. **Review thêm ràng buộc "1 đánh giá/sản phẩm/đơn"** (FR-REV-02): `unique(orderItemId)` chỉ chặn trùng theo dòng hàng; nếu đơn có 2 variant của cùng sản phẩm thì service phải chặn đánh giá lần 2 (chưa có unique trong DB).
9. **Phân quyền `Setting`/`Coupon` đọc công khai:** giá trị setting chỉ lộ qua endpoint `GET /settings/public` (whitelist key), không lộ toàn bảng.
