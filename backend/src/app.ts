import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { env } from './config/env.js';
import { getPaymentConfig, type PaymentConfig } from './config/payments.js';
import { UPLOADS_DIR } from './config/paths.js';
import { logger } from './lib/logger.js';
import {
  createTurnstileVerifier,
  getCaptchaConfig,
  type CaptchaConfig,
  type TurnstileVerifier,
} from './lib/turnstile.js';
import { errorHandler } from './middlewares/errorHandler.js';
import { ipKeyGenerator } from 'express-rate-limit';
import { createRateLimiter, isTrustedInternalRequest } from './middlewares/rateLimit.js';
import { notFound } from './middlewares/notFound.js';
import { requestId } from './middlewares/requestId.js';
import { createAdminRouter } from './modules/admin/admin.routes.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { createTwoFactorRouter } from './modules/twoFactor/twoFactor.routes.js';
import { createCspRouter } from './modules/csp/csp.routes.js';
import { createContactRouter } from './modules/contact/contact.routes.js';
import { createCartRouter } from './modules/cart/cart.routes.js';
import { catalogRouter } from './modules/catalog/catalog.routes.js';
import { createCheckoutRouter } from './modules/checkout/checkout.routes.js';
import { healthRouter } from './modules/health/health.routes.js';
import { createOrdersRouter } from './modules/orders/orders.routes.js';
import { loadLocations } from './modules/locations/locations.data.js';
import { locationsRouter } from './modules/locations/locations.routes.js';
import { createMeRouter } from './modules/me/me.routes.js';
import { createPaymentsRouter } from './modules/payments/payments.routes.js';
import { createMockGatewayRouter } from './modules/payments/mockGateway.js';
import { createReviewsRouter } from './modules/reviews/reviews.routes.js';
import type { StripeHttp } from './modules/payments/stripe.js';
import { settingsRouter } from './modules/settings/settings.routes.js';
import { wishlistRouter } from './modules/wishlist/wishlist.routes.js';

import { rejectNul } from './middlewares/rejectNul.js';
import { OrderLookupLock } from './lib/orderLookupLock.js';

const API_PREFIX = '/api/v1';

const REDACTED = '[REDACTED]';

/**
 * Tên tham số query có giá trị nhạy cảm (PII, token, chữ ký). So khớp không phân biệt hoa thường và
 * bỏ `_`/`-` (nên `vnp_SecureHash`, `session_id`, `sessionId` đều khớp).
 */
const SENSITIVE_PARAM =
  /^(phone|email|code|sig|sign|sessionid|otp|pass|pwd)$|token|signature|securehash|secret|password/;

function isSensitiveParam(rawName: string): boolean {
  let name = rawName;
  try {
    name = decodeURIComponent(rawName.replace(/\+/g, ' '));
  } catch {
    // tên tham số sai mã hóa: dùng nguyên bản
  }
  return SENSITIVE_PARAM.test(name.toLowerCase().replace(/[_\-\s]/g, ''));
}

/**
 * Che giá trị query trước khi log (D-091, PH-05; §13.3): `/payments/*` che cả query (chứa chữ ký và dữ liệu
 * giao dịch); mọi path khác che giá trị của tham số nhạy cảm (`phone`, `email`, `code`, `token`, chữ ký,
 * `sessionId`...) nhưng GIỮ tên tham số để còn debug.
 */
export function redactUrlForLog(url: string | undefined): string | undefined {
  if (!url) return url;
  const q = url.indexOf('?');
  if (q < 0) return url;
  const path = url.slice(0, q);
  if (/\/payments\//.test(path)) return `${path}?${REDACTED}`;
  const query = url.slice(q + 1);
  const hash = query.indexOf('#');
  const body = hash < 0 ? query : query.slice(0, hash);
  const tail = hash < 0 ? '' : query.slice(hash);
  const redacted = body
    .split('&')
    .map((pair) => {
      const eq = pair.indexOf('=');
      const name = eq < 0 ? pair : pair.slice(0, eq);
      if (!isSensitiveParam(name)) return pair;
      return `${name}=${REDACTED}`;
    })
    .join('&');
  return `${path}?${redacted}${tail}`;
}

/**
 * GET/HEAD công khai, không phụ thuộc người dùng -> được phép cache (route tự quyết Cache-Control;
 * Next ISR dựa vào đó cho trang catalog). Path tính theo mount `/api/v1`.
 * `/products/:slug/reviews/me` cần đăng nhập nên KHÔNG nằm trong danh sách này.
 */
const PUBLIC_CACHEABLE =
  /^\/(?:categories(?:\/[^/]+)?|brands|products(?:\/[^/]+(?:\/(?:reviews|bought-together))?)?|search\/suggest|locations(?:\/.*)?|settings\/public|health(?:\/.*)?)\/?$/i;

export function isPublicCacheable(method: string, path: string): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  return PUBLIC_CACHEABLE.test(path);
}

/** Mặc định `no-store` cho mọi response API; chỉ GET công khai ở trên được bỏ qua. */
export const apiCacheControl: express.RequestHandler = (req, res, next) => {
  if (!isPublicCacheable(req.method, req.path)) res.setHeader('Cache-Control', 'no-store');
  next();
};

/** Tên file upload do server sinh: 32 hex ngẫu nhiên + đuôi ảnh (uploads.service) -> nội dung không bao giờ đổi. */
const RANDOM_UPLOAD_NAME = /^[0-9a-f]{32}\.(?:jpg|png|webp)$/;

/** D-075: tên ngẫu nhiên -> immutable 1 năm; tên cố định (ảnh seed) -> 1 ngày. */
export function uploadCacheControl(filePath: string): string {
  const base = filePath.split(/[\\/]/).pop() ?? '';
  return RANDOM_UPLOAD_NAME.test(base)
    ? 'public, max-age=31536000, immutable'
    : 'public, max-age=86400';
}

export interface AppOptions {
  /** Số request/phút/IP của rate limit chung (mặc định 100). Chỉ đổi trong test. */
  generalRateLimit?: number;
  /** Số request/phút/IP của limiter nhạy cảm (login, đăng ký, quên mật khẩu...). Mặc định 5. */
  authRateLimit?: number;
  /** Số request/phút/IP của POST /orders/:code/cancel khi không có Authorization (mặc định 5). */
  guestCancelRateLimit?: number;
  /** Số request/phút/IP của GET /orders/track (mặc định 10). */
  trackRateLimit?: number;
  /** Số request/phút/IP của POST /cart/apply-coupon (mặc định 10). Chỉ đổi trong test. */
  couponRateLimit?: number;
  /** Số request/phút/IP của POST /checkout/quote (mặc định 30). Chỉ đổi trong test. */
  quoteRateLimit?: number;
  /** Số request/phút/IP của POST /orders (mặc định 10). Chỉ đổi trong test. */
  orderRateLimit?: number;
  /** Số request/phút/IP của POST /admin/uploads (mặc định 30). Chỉ đổi trong test. */
  uploadRateLimit?: number;
  /** Số request/phút/IP của GET /admin/analytics/export (mặc định env EXPORT_RATE_LIMIT_PER_MIN = 10). Chỉ đổi trong test. */
  exportRateLimit?: number;
  /** Số request/phút/IP của POST /admin/products/import/* (mặc định 20). Chỉ đổi trong test. */
  importRateLimit?: number;
  /** Số lần/giờ/người dùng của GET /me/export (mặc định 5). Chỉ đổi trong test. */
  dataExportRateLimit?: number;
  /** Cấu hình thanh toán online (mặc định đọc từ env). Test tiêm cấu hình giả. */
  paymentConfig?: PaymentConfig;
  /** Số request/phút/IP của POST /payments/vnpay/create (mặc định 10). Chỉ đổi trong test. */
  paymentCreateRateLimit?: number;
  /** Số request/phút/IP của GET /payments/vnpay/return (mặc định 30). Chỉ đổi trong test. */
  paymentReturnRateLimit?: number;
  /** Số request/phút/IP của POST /payments/stripe/sync (mặc định 30). Chỉ đổi trong test. */
  paymentSyncRateLimit?: number;
  /** HTTP client Stripe (mặc định fetch tới api.stripe.com). Test tiêm bản giả, không đi qua mạng. */
  stripeHttp?: StripeHttp;
  /** Số request/phút/IP của POST /mock-gateway/*\/complete (mặc định 30). Chỉ đổi trong test. */
  mockGatewayRateLimit?: number;
  /** Số request/phút/IP của GET/POST /orders/:code/bank-transfer* (mặc định 30). Chỉ đổi trong test. */
  bankTransferRateLimit?: number;
  /** Số request/phút/IP của POST /products/:slug/reviews và PATCH /reviews/:id (mặc định 10). Chỉ đổi trong test. */
  reviewRateLimit?: number;
  /** Số request/10 phút/IP của POST /contact (mặc định 3). Chỉ đổi trong test. */
  contactRateLimit?: number;
  /** Số request/phút/IP của POST /csp-report (mặc định 20). Chỉ đổi trong test. */
  cspReportRateLimit?: number;
  /** Cấu hình captcha form liên hệ (D-028). Mặc định đọc từ env; `null` = tắt. Test tiêm giá trị giả. */
  captchaConfig?: CaptchaConfig | null;
  /** Hàm xác minh token Turnstile (mặc định gọi Cloudflare). Test tiêm bản giả, không đi qua mạng. */
  captchaVerify?: TurnstileVerifier;
  /** Đồng hồ (ms) cho khóa tạm theo mã đơn (D-076). Chỉ đổi trong test. */
  orderLookupNow?: () => number;
  /** Thư mục lưu/phục vụ ảnh upload (mặc định backend/uploads). Chỉ đổi trong test. */
  uploadsDir?: string;
}

export function createApp(options: AppOptions = {}): Express {
  const uploadsDir = options.uploadsDir ?? UPLOADS_DIR;
  loadLocations(); // fail-fast: thiếu/sai dữ liệu hành chính thì không khởi động
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY);
  const paymentConfig = options.paymentConfig ?? getPaymentConfig();
  const captchaConfig =
    options.captchaConfig === undefined ? getCaptchaConfig() : options.captchaConfig;
  app.locals.captchaConfig = captchaConfig;
  app.locals.captchaVerify =
    options.captchaVerify ??
    (captchaConfig ? createTurnstileVerifier(captchaConfig.secretKey) : undefined);
  app.locals.stripeHttp = options.stripeHttp;
  app.locals.orderLookupLock = new OrderLookupLock(
    options.orderLookupNow ? { now: options.orderLookupNow } : {},
  );
  app.locals.paymentConfig = paymentConfig; // controller checkout/orders đọc để tính enabled/canPay

  // Limiter nhạy cảm: KHÔNG bỏ qua request nội bộ; store riêng mỗi app.
  const limiters = {
    sensitive: createRateLimiter({
      windowMs: 60_000,
      limit: options.authRateLimit ?? env.AUTH_RATE_LIMIT_PER_MIN,
    }),
    // Store riêng cho mỗi limiter (không chung với login). Request có Bearer không bị tính.
    guestCancel: createRateLimiter({
      windowMs: 60_000,
      limit: options.guestCancelRateLimit ?? 5,
      skip: (req) => req.headers.authorization !== undefined,
    }),
    track: createRateLimiter({ windowMs: 60_000, limit: options.trackRateLimit ?? 10 }),
    // D-011: theo IP, tính mọi request (kể cả có Bearer / X-Internal-Secret), store riêng.
    coupon: createRateLimiter({
      windowMs: 60_000,
      limit: options.couponRateLimit ?? env.COUPON_RATE_LIMIT_PER_MIN,
    }),
    quote: createRateLimiter({
      windowMs: 60_000,
      limit: options.quoteRateLimit ?? env.QUOTE_RATE_LIMIT_PER_MIN,
    }),
    order: createRateLimiter({
      windowMs: 60_000,
      limit: options.orderRateLimit ?? env.ORDER_RATE_LIMIT_PER_MIN,
    }),
    // Thanh toán (§13.2, §13.3): store riêng, theo IP, đứng trước xác thực.
    paymentCreate: createRateLimiter({
      windowMs: 60_000,
      limit: options.paymentCreateRateLimit ?? 10,
    }),
    paymentReturn: createRateLimiter({
      windowMs: 60_000,
      limit: options.paymentReturnRateLimit ?? 30,
    }),
    paymentSync: createRateLimiter({
      windowMs: 60_000,
      limit: options.paymentSyncRateLimit ?? 30,
    }),
    // Cổng giả (D-060) và hướng dẫn chuyển khoản (D-061): store riêng, theo IP.
    mockGateway: createRateLimiter({ windowMs: 60_000, limit: options.mockGatewayRateLimit ?? 30 }),
    bankTransfer: createRateLimiter({
      windowMs: 60_000,
      limit: options.bankTransferRateLimit ?? 30,
      skip: (req) => req.headers.authorization !== undefined,
    }),
    // Ghi đánh giá (§14.1): store riêng, theo IP, đứng trước xác thực.
    reviewWrite: createRateLimiter({ windowMs: 60_000, limit: options.reviewRateLimit ?? 10 }),
    // Form liên hệ (§14.11): 3/10 phút/IP, store riêng, tính mọi request (kể cả honeypot/Bearer).
    contact: createRateLimiter({ windowMs: 600_000, limit: options.contactRateLimit ?? 3 }),
    // Báo cáo CSP (§14.12): 20/phút/IP, store riêng, đứng trước parser body.
    cspReport: createRateLimiter({ windowMs: 60_000, limit: options.cspReportRateLimit ?? 20 }),
    // Chỉ áp cho /admin/uploads (store riêng), đứng sau requireAuth/requireStaff.
    upload: createRateLimiter({ windowMs: 60_000, limit: options.uploadRateLimit ?? 30 }),
    // D-065: xuất dữ liệu cá nhân 5 lần/giờ, khóa theo userId (đứng sau requireAuth), fallback IP.
    dataExport: createRateLimiter({
      windowMs: 3_600_000,
      limit: options.dataExportRateLimit ?? 5,
      keyGenerator: (req) => (req.auth ? `u:${req.auth.userId}` : ipKeyGenerator(req.ip ?? '')),
    }),
    export: createRateLimiter({
      windowMs: 60_000,
      limit: options.exportRateLimit ?? env.EXPORT_RATE_LIMIT_PER_MIN,
    }),
    // D-073: nhập CSV sản phẩm (preview + commit), store riêng.
    import: createRateLimiter({ windowMs: 60_000, limit: options.importRateLimit ?? 20 }),
  };

  app.use(requestId);
  app.use(API_PREFIX, apiCacheControl);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).id,
      autoLogging: {
        ignore: (req) =>
          (req.url?.startsWith(`${API_PREFIX}/health`) || req.url?.startsWith('/uploads/')) ??
          false,
      },
      serializers: {
        // Không log header (Authorization/Cookie) – chỉ giữ thông tin cần thiết
        req: (req) => ({ id: req.id, method: req.method, url: redactUrlForLog(req.url) }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
    }),
  );
  app.use(helmet());
  app.use(
    cors({
      origin: env.FRONTEND_ORIGINS,
      credentials: true,
      exposedHeaders: ['X-Request-Id', 'Retry-After', 'X-Cart-Token', 'Content-Disposition'],
    }),
  );
  // Ảnh tĩnh đặt TRƯỚC rate limit: một trang danh sách tải hàng chục ảnh, nếu tính vào hạn mức
  // 100 req/phút của API thì người dùng bình thường cũng bị 429. File tĩnh rẻ và công khai.
  // Không tìm thấy / dotfile / đường dẫn lạ -> fallthrough xuống notFound (404 JSON chuẩn).
  app.use(
    '/uploads',
    express.static(uploadsDir, {
      index: false,
      redirect: false, // thư mục -> 404 thay vì 301
      dotfiles: 'deny',
      fallthrough: true,
      cacheControl: false, // D-075: tự đặt Cache-Control theo tên file ở setHeaders
      setHeaders: (res, filePath) => {
        res.setHeader('Cache-Control', uploadCacheControl(filePath));
      },
    }),
  );
  app.use(
    createRateLimiter({
      windowMs: 60_000,
      limit: options.generalRateLimit ?? env.GENERAL_RATE_LIMIT_PER_MIN,
      skip: (req) =>
        req.path === `${API_PREFIX}/health` ||
        req.path === `${API_PREFIX}/health/live` ||
        isTrustedInternalRequest(req),
    }),
  );
  // Webhook Stripe cần RAW body (chữ ký tính trên byte gốc): PHẢI đứng trước express.json().
  // body-parser bỏ qua request đã được parse (req._body) nên json() không đụng tới path này.
  app.use(
    `${API_PREFIX}/payments/stripe/webhook`,
    express.raw({ type: 'application/json', limit: '1mb' }),
  );
  // CSP report: parser riêng (nuốt mọi lỗi thành 204), PHẢI trước express.json() toàn cục.
  app.use(API_PREFIX, createCspRouter({ limiter: limiters.cspReport }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  // D-095: NUL trong đường dẫn/query/body làm Postgres lỗi (500); từ chối sớm bằng 400.
  app.use(rejectNul);

  app.use(API_PREFIX, healthRouter);
  app.use(API_PREFIX, createAuthRouter({ sensitiveLimiter: limiters.sensitive }));
  app.use(
    API_PREFIX,
    createMeRouter({
      sensitiveLimiter: limiters.sensitive,
      dataExportLimiter: limiters.dataExport,
    }),
  );
  app.use(API_PREFIX, createTwoFactorRouter({ sensitiveLimiter: limiters.sensitive }));
  app.use(API_PREFIX, wishlistRouter);
  app.use(API_PREFIX, catalogRouter);
  app.use(API_PREFIX, createReviewsRouter({ writeLimiter: limiters.reviewWrite }));
  app.use(API_PREFIX, createContactRouter({ contactLimiter: limiters.contact }));
  app.use(API_PREFIX, locationsRouter);
  app.use(API_PREFIX, settingsRouter);
  app.use(API_PREFIX, createCartRouter({ couponLimiter: limiters.coupon }));
  app.use(API_PREFIX, createCheckoutRouter({ quoteLimiter: limiters.quote }));
  app.use(
    API_PREFIX,
    createOrdersRouter({
      trackLimiter: limiters.track,
      guestCancelLimiter: limiters.guestCancel,
      orderLimiter: limiters.order,
      bankTransferLimiter: limiters.bankTransfer,
    }),
  );
  app.use(
    API_PREFIX,
    createPaymentsRouter({
      createLimiter: limiters.paymentCreate,
      returnLimiter: limiters.paymentReturn,
      syncLimiter: limiters.paymentSync,
    }),
  );
  // D-060: cổng giả chỉ tồn tại khi bật cờ; tắt -> không mount -> 404 chuẩn của notFound.
  if (paymentConfig.mocksEnabled) {
    app.use(
      `${API_PREFIX}/mock-gateway`,
      createMockGatewayRouter({ limiter: limiters.mockGateway }),
    );
  }
  app.use(
    `${API_PREFIX}/admin`,
    createAdminRouter({
      uploadLimiter: limiters.upload,
      exportLimiter: limiters.export,
      importLimiter: limiters.import,
      uploadsDir,
    }),
  );

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
