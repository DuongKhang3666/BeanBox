import type { Express } from 'express';
import { API } from './authHelpers.js';

/**
 * Duyệt router stack của app thật và bảng phân loại route tường minh (D-086). Dùng chung cho test phân quyền
 * (securityAuthz.integration.test.ts) và fuzz API (tests/fuzz). Route mới chưa phân loại làm test phân quyền ĐỎ.
 */

export type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
export interface RouteInfo {
  method: Method;
  /** Đường dẫn đầy đủ (có tiền tố mount), đã bỏ dấu `/` cuối. */
  path: string;
  key: string; // "METHOD /path"
}

// --- Duyệt router stack (Express 4) ---------------------------------------------------------

interface Layer {
  route?: { path: unknown; methods: Record<string, boolean> };
  name: string;
  regexp: RegExp & { fast_slash?: boolean };
  handle: { stack?: Layer[] };
}

function mountPathOf(layer: Layer): string {
  if (layer.regexp.fast_slash) return '';
  const m = /^\^((?:\\\/[\w-]+)+)\\\/\?\(\?=\\\/\|\$\)$/.exec(layer.regexp.source);
  if (!m?.[1]) throw new Error(`Không đọc được mount path từ ${layer.regexp.source}`);
  return m[1].replace(/\\\//g, '/');
}

function walk(stack: Layer[], prefix: string, out: RouteInfo[]): void {
  for (const layer of stack) {
    if (layer.route) {
      const p = layer.route.path;
      if (typeof p !== 'string') throw new Error('Route path không phải chuỗi');
      const full = (prefix + p).replace(/(.)\/+$/, '$1');
      for (const method of Object.keys(layer.route.methods) as Method[]) {
        out.push({ method, path: full, key: `${method.toUpperCase()} ${full}` });
      }
    } else if (layer.name === 'router' && layer.handle.stack) {
      walk(layer.handle.stack, prefix + mountPathOf(layer), out);
    }
  }
}

export function discoverRoutes(a: Express): RouteInfo[] {
  const router = (a as unknown as { _router: { stack: Layer[] } })._router;
  const out: RouteInfo[] = [];
  walk(router.stack, '', out);
  return out;
}

export const concrete = (p: string) => p.replace(/:[A-Za-z]+/g, 'x');

// --- Bảng phân loại tường minh ---------------------------------------------------------------

export type RouteClass =
  | 'PUBLIC' //        không cần đăng nhập (có rate limit / validate)
  | 'OPTIONAL_AUTH' // khách (X-Cart-Token / SĐT) hoặc user; token sai -> 401
  | 'AUTH' //          bắt buộc đăng nhập, mọi role
  | 'STAFF' //         Staff + Admin (CUSTOMER -> 403)
  | 'ADMIN' //         chỉ Admin (STAFF -> 403)
  | 'COOKIE_ORIGIN' // cookie bb_rt + kiểm Origin chính xác
  | 'SIGNED'; //       xác thực bằng chữ ký (webhook, IPN, return, cổng giả)

export const A = `${API}`;
export const CLASSES: Record<RouteClass, string[]> = {
  /** Public thật sự: track/forgot... có rate limit; không có dữ liệu theo người dùng. */
  PUBLIC: [
    `GET ${A}/health`,
    `GET ${A}/health/live`,
    `GET ${A}/categories`,
    `GET ${A}/categories/:slug`,
    `GET ${A}/brands`,
    `GET ${A}/products`,
    `GET ${A}/products/compare`,
    `GET ${A}/products/:slug`,
    `GET ${A}/products/:slug/bought-together`,
    `GET ${A}/search/suggest`,
    `GET ${A}/products/:slug/reviews`,
    `GET ${A}/locations/provinces`,
    `GET ${A}/locations/provinces/:code/wards`,
    `GET ${A}/orders/track`,
    `GET ${A}/settings/public`,
    `POST ${A}/csp-report`,
    `POST ${A}/auth/register`,
    `POST ${A}/auth/login`,
    // D-063: bước 2 của đăng nhập; xác thực bằng challengeToken (ngẫu nhiên 32 byte) + mã TOTP/dự phòng.
    `POST ${A}/auth/login/2fa`,
    `POST ${A}/auth/forgot-password`,
    `POST ${A}/auth/reset-password`,
    `POST ${A}/auth/verify-email`,
    // Tự hỏi Stripe server-to-server theo sessionId; không tin dữ liệu từ client (§13.4).
    `POST ${A}/payments/stripe/sync`,
  ],
  /** Chủ đơn hoặc khách vãng lai + SĐT (không khớp -> 404, D-061/D-076). */
  OPTIONAL_AUTH: [
    `GET ${A}/cart`,
    `DELETE ${A}/cart`,
    `POST ${A}/cart/items`,
    `PATCH ${A}/cart/items/:itemId`,
    `DELETE ${A}/cart/items/:itemId`,
    `POST ${A}/cart/apply-coupon`,
    `DELETE ${A}/cart/coupon`,
    `POST ${A}/checkout/quote`,
    `POST ${A}/orders`,
    `POST ${A}/orders/:code/cancel`,
    `POST ${A}/payments/vnpay/create`,
    `POST ${A}/payments/stripe/create-session`,
    `POST ${A}/payments/momo/create`,
    `GET ${A}/orders/:code/bank-transfer`,
    `POST ${A}/orders/:code/bank-transfer/claim`,
    `POST ${A}/contact`,
  ],
  AUTH: [
    `GET ${A}/me`,
    `PATCH ${A}/me`,
    // D-065: xóa tài khoản (chỉ CUSTOMER, kiểm ở bên dưới) và xuất dữ liệu cá nhân (mọi role).
    `DELETE ${A}/me`,
    `GET ${A}/me/export`,
    `GET ${A}/me/addresses`,
    `POST ${A}/me/addresses`,
    `PATCH ${A}/me/addresses/:id`,
    `DELETE ${A}/me/addresses/:id`,
    `POST ${A}/me/addresses/:id/default`,
    `GET ${A}/me/orders`,
    // D-077: mua lại chỉ đơn của chính mình (đơn người khác -> 404).
    `POST ${A}/me/orders/:code/reorder`,
    `GET ${A}/orders/:code`,
    `POST ${A}/cart/merge`,
    `PATCH ${A}/reviews/:id`,
    `POST ${A}/products/:slug/reviews`,
    `GET ${A}/products/:slug/reviews/me`,
    `GET ${A}/me/wishlist`,
    `GET ${A}/me/wishlist/ids`,
    `POST ${A}/me/wishlist`,
    `DELETE ${A}/me/wishlist/:productId`,
    `POST ${A}/auth/change-password`,
    `POST ${A}/auth/resend-verification`,
  ],
  STAFF: [
    // D-063: 2FA chỉ Staff+ (CUSTOMER -> 403).
    `POST ${A}/me/2fa/setup`,
    `POST ${A}/me/2fa/enable`,
    `POST ${A}/me/2fa/disable`,
    `POST ${A}/me/2fa/backup-codes`,
    // Quản trị cửa hàng: Staff+ (CUSTOMER -> 403). Thao tác nhạy cảm hơn nằm ở lớp ADMIN.
    `DELETE ${A}/admin/products/:id/images/:imageId`,
    `DELETE ${A}/admin/reviews/:id/reply`,
    `DELETE ${A}/admin/variants/:id`,
    `GET ${A}/admin/brands`,
    `GET ${A}/admin/categories`,
    `GET ${A}/admin/contact-messages`,
    `GET ${A}/admin/contact-messages/:id`,
    `GET ${A}/admin/coupons`,
    `GET ${A}/admin/coupons/:id`,
    `GET ${A}/admin/dashboard`,
    `GET ${A}/admin/inventory`,
    `GET ${A}/admin/inventory/movements`,
    `GET ${A}/admin/orders`,
    `GET ${A}/admin/orders/:code`,
    `GET ${A}/admin/orders/:code/notes`,
    `GET ${A}/admin/orders/print`,
    `GET ${A}/admin/products`,
    `GET ${A}/admin/products/:id`,
    `GET ${A}/admin/reviews`,
    `PATCH ${A}/admin/brands/:id`,
    `PATCH ${A}/admin/categories/:id`,
    `PATCH ${A}/admin/contact-messages/:id`,
    `PATCH ${A}/admin/coupons/:id`,
    `PATCH ${A}/admin/orders/:code/status`,
    `PATCH ${A}/admin/products/:id`,
    `PATCH ${A}/admin/products/:id/images/:imageId`,
    `PATCH ${A}/admin/reviews/:id`,
    `PATCH ${A}/admin/variants/:id`,
    `POST ${A}/admin/brands`,
    `POST ${A}/admin/categories`,
    `POST ${A}/admin/coupons`,
    `POST ${A}/admin/inventory/adjust`,
    `POST ${A}/admin/orders/:code/bank-transfer/confirm`,
    `POST ${A}/admin/orders/:code/notes`,
    `POST ${A}/admin/products`,
    `POST ${A}/admin/products/:id/images`,
    `POST ${A}/admin/products/:id/variants`,
    `POST ${A}/admin/uploads`,
    `PUT ${A}/admin/products/:id/images/order`,
    `PUT ${A}/admin/reviews/:id/reply`,
  ],
  ADMIN: [
    `DELETE ${A}/admin/products/:id`,
    `DELETE ${A}/admin/categories/:id`,
    `DELETE ${A}/admin/brands/:id`,
    `DELETE ${A}/admin/coupons/:id`,
    `POST ${A}/admin/products/:id/restore`,
    `POST ${A}/admin/orders/:code/refunds`,
    // D-071: Staff+ đọc/thêm ghi chú, chỉ Admin xóa. D-073: xuất/nhập CSV sản phẩm chỉ Admin.
    `DELETE ${A}/admin/orders/:code/notes/:noteId`,
    `GET ${A}/admin/products/export`,
    `POST ${A}/admin/products/import/preview`,
    `POST ${A}/admin/products/import/commit`,
    `GET ${A}/admin/analytics/overview`,
    `GET ${A}/admin/analytics/breakdown`,
    `GET ${A}/admin/analytics/top-products`,
    `GET ${A}/admin/analytics/top-customers`,
    `GET ${A}/admin/analytics/customers`,
    `GET ${A}/admin/analytics/operations`,
    `GET ${A}/admin/analytics/inventory`,
    `GET ${A}/admin/analytics/coupons`,
    `GET ${A}/admin/analytics/export`,
    `GET ${A}/admin/audit-logs`,
    `GET ${A}/admin/settings`,
    `PUT ${A}/admin/settings`,
    `GET ${A}/admin/users`,
    `GET ${A}/admin/users/:id`,
    `PATCH ${A}/admin/users/:id/status`,
    `PATCH ${A}/admin/users/:id/role`,
    `POST ${A}/admin/users/:id/2fa/reset`,
  ],
  /** Dùng cookie bb_rt, bảo vệ bằng kiểm Origin (không có Origin -> 403 INVALID_ORIGIN). */
  COOKIE_ORIGIN: [`POST ${A}/auth/refresh`, `POST ${A}/auth/logout`],
  /** Không có phiên người dùng; chữ ký (HMAC/Stripe) là bằng chứng quyền. */
  SIGNED: [
    `GET ${A}/payments/vnpay/ipn`,
    `GET ${A}/payments/vnpay/return`,
    `POST ${A}/payments/stripe/webhook`,
    // MoMo giả (D-060): IPN xác thực bằng chữ ký; return chỉ đọc trạng thái sau khi kiểm chữ ký.
    `POST ${A}/payments/momo/ipn`,
    `GET ${A}/payments/momo/return`,
    // Cổng giả (D-060): chỉ mount khi bật cờ; kiểm chữ ký yêu cầu rồi gọi đúng hàm xử lý IPN thật.
    `POST ${A}/mock-gateway/vnpay/complete`,
    `POST ${A}/mock-gateway/momo/complete`,
  ],
};
