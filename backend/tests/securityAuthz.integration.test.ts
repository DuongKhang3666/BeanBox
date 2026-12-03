import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { PaymentConfig } from '../src/config/payments.js';
import { prisma } from '../src/lib/prisma.js';
import { MOMO_REQUEST_KEYS, buildMomoIpn, pickMomoParams } from '../src/modules/payments/momo.js';
import { signVnpay } from '../src/modules/payments/vnpay.js';
import { API, bearer } from './authHelpers.js';
import { createFixtures, dataOf, errOf, type Who } from './checkoutHelpers.js';
import { placeGuestOrder, placeUserOrder } from './orderTestHelpers.js';

/**
 * M6 (D-020) + Đợt 6 (D-086): ma trận phân quyền tự động. Duyệt router stack của app thật; MỌI route
 * phát hiện được phải nằm trong bảng phân loại tường minh `CLASSES` (và ngược lại). Route mới chưa
 * phân loại, hoặc mục trong bảng không còn route, làm test ĐỎ kèm danh sách route thiếu/thừa.
 */

const PREFIX = 'tm6s-';
const BIG = 100_000;
const MOCK_SECRET = 'test-mock-secret-0123456789';
const WHSEC = 'whsec_test_authz_0123456789';
let app: Express;
/** App bật cổng giả (PAYMENT_MOCKS_ENABLED, D-060) + Stripe có webhook secret: để duyệt cả /mock-gateway/*. */
let appMocks: Express;
/** App mà fixture `fx` đang gọi (mặc định `app`; test cổng giả đổi sang `appMocks`). */
let current: Express;
const fx = createFixtures(() => current, PREFIX);

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
interface RouteInfo {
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

function discoverRoutes(a: Express): RouteInfo[] {
  const router = (a as unknown as { _router: { stack: Layer[] } })._router;
  const out: RouteInfo[] = [];
  walk(router.stack, '', out);
  return out;
}

const concrete = (p: string) => p.replace(/:[A-Za-z]+/g, 'x');

// --- Bảng phân loại tường minh ---------------------------------------------------------------

type RouteClass =
  | 'PUBLIC' //        không cần đăng nhập (có rate limit / validate)
  | 'OPTIONAL_AUTH' // khách (X-Cart-Token / SĐT) hoặc user; token sai -> 401
  | 'AUTH' //          bắt buộc đăng nhập, mọi role
  | 'STAFF' //         Staff + Admin (CUSTOMER -> 403)
  | 'ADMIN' //         chỉ Admin (STAFF -> 403)
  | 'COOKIE_ORIGIN' // cookie bb_rt + kiểm Origin chính xác
  | 'SIGNED'; //       xác thực bằng chữ ký (webhook, IPN, return, cổng giả)

const A = `${API}`;
const CLASSES: Record<RouteClass, string[]> = {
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
const CLASS_NAMES = Object.keys(CLASSES) as RouteClass[];

/** Đối chiếu route phát hiện được với bảng phân loại (hàm thuần, có test riêng bên dưới). */
function diffClassification(discovered: string[], table: Record<RouteClass, string[]>) {
  const seen = new Map<string, RouteClass[]>();
  for (const cls of Object.keys(table) as RouteClass[]) {
    for (const k of table[cls]) seen.set(k, [...(seen.get(k) ?? []), cls]);
  }
  const found = new Set(discovered);
  return {
    unclassified: [...found].filter((k) => !seen.has(k)).sort(),
    stale: [...seen.keys()].filter((k) => !found.has(k)).sort(),
    duplicated: [...seen.entries()]
      .filter(([, c]) => c.length > 1)
      .map(([k]) => k)
      .sort(),
  };
}

const classOf = new Map<string, RouteClass>();
for (const cls of CLASS_NAMES) for (const k of CLASSES[cls]) classOf.set(k, cls);

const ADMIN_PREFIX = `${API}/admin/`;
const isAdminRoute = (r: RouteInfo) => r.path.startsWith(ADMIN_PREFIX);

let routes: RouteInfo[] = [];
let routesNoMocks: RouteInfo[] = [];
const inClass = (...c: RouteClass[]) => routes.filter((r) => c.includes(classOf.get(r.key)!));

let admin: { id: string; who: Who };
let staff: { id: string; who: Who };
let alice: { id: string; email: string; who: Who };
let bob: { id: string; email: string; who: Who };
let dave: { id: string; email: string; who: Who };

const send = (r: RouteInfo, who: Who = {}, headers: Record<string, string> = {}) => {
  // Route chỉ có khi bật cờ (mock-gateway) phải gọi vào app bật cờ.
  const target = routesNoMocks.some((x) => x.key === r.key) ? app : appMocks;
  let req = request(target)[r.method](concrete(r.path)).set(headers);
  if (who.auth) req = req.set(who.auth);
  return req;
};

async function cleanReviews() {
  await prisma.review.deleteMany({ where: { user: { email: { startsWith: PREFIX } } } });
}

async function cleanPayments() {
  const orders = await prisma.order.findMany({
    where: { contactEmail: { startsWith: PREFIX } },
    select: { id: true },
  });
  const ids = orders.map((o) => o.id);
  await prisma.auditLog.deleteMany({ where: { entity: 'Order', entityId: { in: ids } } });
  await prisma.payment.deleteMany({ where: { orderId: { in: ids } } });
}

const limits = {
  generalRateLimit: BIG,
  authRateLimit: BIG,
  guestCancelRateLimit: BIG,
  trackRateLimit: BIG,
  couponRateLimit: BIG,
  quoteRateLimit: BIG,
  orderRateLimit: BIG,
  uploadRateLimit: BIG,
  reviewRateLimit: BIG,
  contactRateLimit: BIG,
  cspReportRateLimit: BIG,
  paymentCreateRateLimit: BIG,
  paymentReturnRateLimit: BIG,
  paymentSyncRateLimit: BIG,
  mockGatewayRateLimit: BIG,
  bankTransferRateLimit: BIG,
  dataExportRateLimit: BIG,
};

const MOCKS_CONFIG: PaymentConfig = {
  vnpay: {
    tmnCode: 'BEANBOXDEMO',
    hashSecret: MOCK_SECRET,
    paymentUrl: 'http://localhost:3000/cong-thanh-toan-gia-lap/vnpay',
    returnUrl: 'http://localhost:3000/thanh-toan/ket-qua?provider=vnpay',
  },
  stripe: { secretKey: 'sk_test_x', webhookSecret: WHSEC },
  momo: {
    partnerCode: 'BEANBOXMOMODEMO',
    secret: MOCK_SECRET,
    paymentUrl: 'http://localhost:3000/cong-thanh-toan-gia-lap/momo',
    returnUrl: 'http://localhost:3000/thanh-toan/ket-qua?provider=momo',
  },
  bankTransfer: { holdHours: 24 },
  mocksEnabled: true,
};

beforeAll(async () => {
  app = createApp(limits);
  appMocks = createApp({ ...limits, paymentConfig: MOCKS_CONFIG });
  current = app;
  routesNoMocks = discoverRoutes(app);
  const onlyMocks = discoverRoutes(appMocks).filter(
    (r) => !routesNoMocks.some((x) => x.key === r.key),
  );
  routes = [...routesNoMocks, ...onlyMocks];
  await cleanReviews();
  await fx.setup();
  admin = await fx.mkUser('admin');
  await prisma.user.update({ where: { id: admin.id }, data: { role: 'ADMIN' } });
  staff = await fx.mkUser('staff');
  await prisma.user.update({ where: { id: staff.id }, data: { role: 'STAFF' } });
  alice = await fx.mkUser('alice');
  bob = await fx.mkUser('bob');
  dave = await fx.mkUser('dave');
});
afterAll(async () => {
  await cleanReviews();
  await prisma.wishlist.deleteMany({ where: { user: { email: { startsWith: PREFIX } } } });
  await fx.restoreSettings();
  await cleanPayments();
  await fx.clean();
  await prisma.$disconnect();
});

describe('khám phá và phân loại route (D-086)', () => {
  it('thấy đủ route của app (không rỗng, không trùng)', () => {
    expect(routes.length).toBeGreaterThan(80);
    expect(new Set(routes.map((r) => r.key)).size).toBe(routes.length);
    expect(routes.some((r) => r.key === `GET ${A}/admin/orders`)).toBe(true);
    expect(routes.some((r) => r.key === `POST ${A}/admin/uploads`)).toBe(true);
  });

  it('mọi route phát hiện được đều nằm trong bảng phân loại; bảng không có mục thừa/trùng', () => {
    const d = diffClassification(
      routes.map((r) => r.key),
      CLASSES,
    );
    expect(
      d.unclassified,
      `Route CHƯA PHÂN LOẠI (thêm vào CLASSES trong securityAuthz.integration.test.ts):\n${d.unclassified.join('\n')}`,
    ).toEqual([]);
    expect(
      d.stale,
      `Mục THỪA trong CLASSES (route không còn tồn tại):\n${d.stale.join('\n')}`,
    ).toEqual([]);
    expect(d.duplicated, `Route nằm trong nhiều lớp:\n${d.duplicated.join('\n')}`).toEqual([]);
  });

  it('hàm đối chiếu báo đúng route thiếu / thừa / trùng (mô phỏng)', () => {
    const table = { ...CLASSES, PUBLIC: [...CLASSES.PUBLIC, 'GET /api/v1/da-xoa'] };
    const d = diffClassification(
      [...Object.values(CLASSES).flat(), 'POST /api/v1/admin/moi-them'],
      {
        ...table,
        AUTH: [...table.AUTH, `GET ${A}/health`],
      },
    );
    expect(d.unclassified).toEqual(['POST /api/v1/admin/moi-them']);
    expect(d.stale).toEqual(['GET /api/v1/da-xoa']);
    expect(d.duplicated).toEqual([`GET ${A}/health`]);
  });

  it('lớp khớp vị trí: /admin/* chỉ STAFF/ADMIN; STAFF/ADMIN chỉ ở /admin hoặc /me/2fa; public/optional không ở /admin, /me', () => {
    for (const r of routes) {
      const cls = classOf.get(r.key)!;
      if (isAdminRoute(r)) expect(['STAFF', 'ADMIN'], r.key).toContain(cls);
      if (cls === 'STAFF' || cls === 'ADMIN') {
        expect(isAdminRoute(r) || r.path.startsWith(`${API}/me/2fa/`), r.key).toBe(true);
      }
      if (cls === 'PUBLIC' || cls === 'OPTIONAL_AUTH') {
        expect(r.path, r.key).not.toMatch(/\/(admin|me)(\/|$)/);
      }
      if (r.path.includes('/mock-gateway/')) expect(cls, r.key).toBe('SIGNED');
    }
    expect(inClass('COOKIE_ORIGIN').map((r) => r.key)).toEqual(CLASSES.COOKIE_ORIGIN);
  });
});

describe('ẩn danh và token sai', () => {
  it('lớp AUTH / STAFF / ADMIN: không token -> 401 UNAUTHORIZED, không có data', async () => {
    const protectedRoutes = inClass('AUTH', 'STAFF', 'ADMIN');
    expect(protectedRoutes.length).toBeGreaterThan(50);
    const failures: string[] = [];
    for (const r of protectedRoutes) {
      const res = await send(r);
      if (res.status !== 401 || errOf(res)?.code !== 'UNAUTHORIZED' || 'data' in res.body) {
        failures.push(`${r.key} -> ${res.status}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('token rác / sai chữ ký / alg=none -> 401 trên MỌI route lớp AUTH/STAFF/ADMIN', async () => {
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(
      JSON.stringify({ sub: admin.id, role: 'ADMIN', sid: 'x' }),
    ).toString('base64url')}.`;
    for (const t of ['garbage', 'a.b.c', none]) {
      for (const r of inClass('AUTH', 'STAFF', 'ADMIN')) {
        const res = await send(r, { auth: bearer(t) });
        expect(res.status, `${r.key} với token ${t.slice(0, 8)}`).toBe(401);
      }
    }
  });

  it('lớp OPTIONAL_AUTH: token sai -> 401 (không âm thầm coi là khách)', async () => {
    for (const r of inClass('OPTIONAL_AUTH')) {
      const res = await send(r, { auth: bearer('a.b.c') });
      expect(res.status, r.key).toBe(401);
    }
  });

  it('lớp COOKIE_ORIGIN (refresh/logout): thiếu hoặc sai Origin -> 403 INVALID_ORIGIN', async () => {
    for (const r of inClass('COOKIE_ORIGIN')) {
      for (const h of [{}, { Origin: 'null' }, { Origin: 'https://evil.example' }] as Array<
        Record<string, string>
      >) {
        const res = await send(r, {}, h);
        expect(res.status, `${r.key} ${JSON.stringify(h)}`).toBe(403);
        expect(errOf(res).code).toBe('INVALID_ORIGIN');
      }
    }
  });
});

describe('theo vai trò: CUSTOMER / STAFF / ADMIN', () => {
  it('lớp AUTH: CUSTOMER, STAFF, ADMIN đều qua tầng quyền (không 401, không 5xx)', async () => {
    for (const r of inClass('AUTH')) {
      // Xóa tài khoản chỉ CUSTOMER (D-065): STAFF/ADMIN có test riêng bên dưới.
      const whos = r.key === `DELETE ${A}/me` ? [dave.who] : [dave.who, staff.who, admin.who];
      for (const who of whos) {
        const res = await send(r, who);
        expect([401, 403], r.key).not.toContain(res.status);
        expect(res.status, r.key).toBeLessThan(500);
      }
    }
  });

  it('lớp STAFF và ADMIN: CUSTOMER -> 403 FORBIDDEN, body chỉ có error', async () => {
    const rs = inClass('STAFF', 'ADMIN');
    expect(rs.length).toBeGreaterThanOrEqual(35);
    for (const r of rs) {
      const res = await send(r, alice.who);
      expect(res.status, r.key).toBe(403);
      expect(errOf(res).code).toBe('FORBIDDEN');
      expect(Object.keys(res.body as object), r.key).toEqual(['error']);
    }
  });

  it('lớp ADMIN: STAFF -> 403; ADMIN qua tầng quyền (không 401/403/5xx)', async () => {
    for (const r of inClass('ADMIN')) {
      const s = await send(r, staff.who);
      expect(s.status, `${r.key} (STAFF)`).toBe(403);
      expect(Object.keys(s.body as object), r.key).toEqual(['error']);
      const a = await send(r, admin.who);
      expect([401, 403], `${r.key} (ADMIN)`).not.toContain(a.status);
      expect(a.status, r.key).toBeLessThan(500);
    }
  });

  it('lớp STAFF: STAFF và ADMIN qua tầng quyền (không 401/403/5xx)', async () => {
    for (const r of inClass('STAFF')) {
      for (const who of [staff.who, admin.who]) {
        const res = await send(r, who);
        expect([401, 403], r.key).not.toContain(res.status);
        expect(res.status, r.key).toBeLessThan(500);
      }
    }
  });

  it('DELETE /me: STAFF/ADMIN -> 403 FORBIDDEN dù body hợp lệ (D-065); GET /me/export mở cho mọi role', async () => {
    const del = routes.find((r) => r.key === `DELETE ${A}/me`)!;
    for (const who of [staff.who, admin.who]) {
      const res = await send(del, who).send({
        password: 'Matkhau123',
        confirmText: 'XOA TAI KHOAN',
      });
      expect(res.status).toBe(403);
      expect(errOf(res).code).toBe('FORBIDDEN');
    }
    const exp = routes.find((r) => r.key === `GET ${A}/me/export`)!;
    for (const who of [alice.who, staff.who, admin.who]) {
      expect((await send(exp, who)).status).toBe(200);
    }
  });

  it('response admin (kể cả 401/403) không được cache', async () => {
    const r = routes.find((x) => x.key === `GET ${A}/admin/orders`)!;
    for (const who of [{}, alice.who]) {
      expect((await send(r, who)).headers['cache-control']).toBe('no-store');
    }
  });
});

describe('lớp SIGNED và /mock-gateway (D-060, D-086)', () => {
  const setCurrent = (a: Express) => {
    current = a;
  };

  /** Gọi vào app bật cổng giả + Stripe có webhook secret (để không dính 503 "chưa cấu hình"). */
  const onMocks = (r: RouteInfo) => request(appMocks)[r.method](concrete(r.path));

  /** Bị từ chối đúng cách: 4xx, hoặc IPN VNPay trả 200 + RspCode 97 theo giao thức; không bao giờ 2xx thành công/5xx. */
  const rejected = (res: request.Response) =>
    (res.status >= 400 && res.status < 500) ||
    (res.status === 200 && (res.body as { RspCode?: string }).RspCode === '97');

  it('cờ cổng giả tắt: route /mock-gateway/* không tồn tại -> 404 NOT_FOUND (không mount)', async () => {
    expect(routesNoMocks.filter((r) => r.path.includes('/mock-gateway'))).toEqual([]);
    for (const p of ['vnpay', 'momo']) {
      for (const m of ['post', 'get'] as const) {
        const res = await request(app)[m](`${API}/mock-gateway/${p}/complete`).send({});
        expect(res.status, `${m} ${p}`).toBe(404);
        expect(errOf(res).code).toBe('NOT_FOUND');
      }
    }
  });

  it('cờ bật: đúng 2 route mock-gateway được thêm và cả hai thuộc lớp SIGNED', () => {
    const mocks = routes.filter((r) => r.path.includes('/mock-gateway'));
    expect(mocks.map((r) => r.key).sort()).toEqual([
      `POST ${A}/mock-gateway/momo/complete`,
      `POST ${A}/mock-gateway/vnpay/complete`,
    ]);
    for (const r of mocks) expect(classOf.get(r.key)).toBe('SIGNED');
  });

  it('mọi route SIGNED: thiếu chữ ký / chữ ký rác -> bị từ chối, không 5xx, không có data', async () => {
    for (const r of inClass('SIGNED')) {
      const variants: Array<[string, request.Test]> = [
        ['rỗng', onMocks(r).send({})],
        [
          'chữ ký rác',
          onMocks(r)
            .query({ vnp_SecureHash: 'a'.repeat(128), signature: 'a'.repeat(64) })
            .send({
              signature: 'a'.repeat(64),
              params: { vnp_SecureHash: 'x' },
              result: 'success',
            }),
        ],
      ];
      for (const [name, p] of variants) {
        const res = await p;
        expect(rejected(res), `${r.key} (${name}) -> ${res.status}`).toBe(true);
        expect(JSON.stringify(res.body), `${r.key} (${name})`).not.toContain('"data"');
      }
    }
  });

  describe('chữ ký giả trên giao dịch thật không đổi trạng thái', () => {
    const snap = async (code: string) =>
      JSON.stringify(
        await prisma.order.findUniqueOrThrow({
          where: { code },
          include: { payments: { orderBy: { createdAt: 'asc' } }, history: true },
        }),
      );

    const place = async (method: 'VNPAY' | 'MOMO', key: string) => {
      const v = await fx.mkVariant(key, { price: 100000, stock: 50 });
      const who = await fx.guestWith([[v.id, 1]]);
      const res = await fx.postOrder(who, fx.guestOrderBody({ paymentMethod: method }));
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const code = dataOf(res).code as string;
      const s = await fx.call(
        'post',
        `/payments/${method === 'VNPAY' ? 'vnpay' : 'momo'}/create`,
        {},
        { code, phone: '0901234567' },
      );
      expect(s.status, JSON.stringify(s.body)).toBe(200);
      const url = new URL(dataOf(s).redirectUrl as string);
      return { code, params: Object.fromEntries(url.searchParams) as Record<string, string> };
    };

    it('VNPay + MoMo: mọi kiểu giả mạo bị từ chối (4xx/97), đơn và thanh toán giữ nguyên; chữ ký thật thì chạy', async () => {
      setCurrent(appMocks);
      try {
        const vn = await place('VNPAY', 'mock-vn');
        const mo = await place('MOMO', 'mock-mo');
        const before = [await snap(vn.code), await snap(mo.code)];
        const post = (p: string, body: unknown) =>
          request(appMocks)
            .post(`${API}${p}`)
            .send(body as object);
        const get = (p: string, q: Record<string, string>) =>
          request(appMocks).get(`${API}${p}`).query(q);

        // --- VNPay ---
        const { vnp_SecureHash: realHash, ...vnBase } = vn.params;
        expect(realHash).toBeTruthy();
        const vnTampered = { ...vn.params, vnp_Amount: '1' };
        const vnWrongSecret = { ...vnBase, vnp_SecureHash: signVnpay(vnBase, 'sai-khoa-khac') };
        const evilTmn = { ...vnBase, vnp_TmnCode: 'EVIL' };
        const vnEvilTmn = { ...evilTmn, vnp_SecureHash: signVnpay(evilTmn, MOCK_SECRET) };
        const vnForgedCb = {
          vnp_Amount: vn.params.vnp_Amount!,
          vnp_ResponseCode: '00',
          vnp_TransactionStatus: '00',
          vnp_TxnRef: vn.params.vnp_TxnRef!,
          vnp_TransactionNo: '999',
          vnp_SecureHash: 'a'.repeat(128),
        };
        const responses: request.Response[] = [];
        for (const params of [vnTampered, vnBase, vnWrongSecret, vnEvilTmn]) {
          responses.push(await post('/mock-gateway/vnpay/complete', { params, result: 'success' }));
        }
        responses.push(
          await post('/mock-gateway/vnpay/complete', { params: vn.params, result: 'refund' }),
          await get('/payments/vnpay/ipn', vnForgedCb),
          await get('/payments/vnpay/return', vnForgedCb),
        );

        // --- MoMo ---
        const momoCfg = MOCKS_CONFIG.momo!;
        const moReq = pickMomoParams(mo.params, MOMO_REQUEST_KEYS)!;
        const ipn = buildMomoIpn(moReq, 'success', momoCfg, new Date()) as unknown as Record<
          string,
          string | number
        >;
        const moTampered = { ...mo.params, amount: '1' };
        const moNoSig = Object.fromEntries(
          Object.entries(mo.params).filter(([k]) => k !== 'signature'),
        );
        for (const params of [moTampered, moNoSig]) {
          responses.push(await post('/mock-gateway/momo/complete', { params, result: 'success' }));
        }
        responses.push(
          await post('/payments/momo/ipn', { ...ipn, signature: 'a'.repeat(64) }),
          await post('/payments/momo/ipn', { ...ipn, amount: 1 }),
          await get('/payments/momo/return', {
            ...(ipn as Record<string, string>),
            signature: 'a'.repeat(64),
          }),
          await request(appMocks)
            .post(`${API}/payments/stripe/webhook`)
            .set('Content-Type', 'application/json')
            .set('Stripe-Signature', 't=1,v1=' + 'a'.repeat(64))
            .send('{"id":"evt_x","type":"checkout.session.completed","data":{}}'),
        );

        for (const [i, res] of responses.entries()) {
          expect(rejected(res), `#${i} -> ${res.status} ${JSON.stringify(res.body)}`).toBe(true);
          expect(res.status, `#${i}`).toBeLessThan(500);
        }
        expect([await snap(vn.code), await snap(mo.code)]).toEqual(before);

        // Đối chứng: cùng đường đi với tham số THẬT thì chạy (để các từ chối ở trên có ý nghĩa).
        const ok = await post('/mock-gateway/vnpay/complete', {
          params: vn.params,
          result: 'failed',
        });
        expect(ok.status, JSON.stringify(ok.body)).toBe(200);
        expect(await snap(vn.code)).not.toBe(before[0]);
      } finally {
        setCurrent(app);
      }
    });
  });
});

describe('IDOR: user B truy cập tài nguyên của user A', () => {
  it('địa chỉ: sửa/xóa/đặt mặc định -> 404, dữ liệu không đổi', async () => {
    const addr = await fx.mkAddress(alice.id);
    const before = await prisma.address.findUniqueOrThrow({ where: { id: addr.id } });

    const patch = await fx.call('patch', `/me/addresses/${addr.id}`, bob.who, {
      fullName: 'Kẻ xấu',
    });
    const del = await fx.call('delete', `/me/addresses/${addr.id}`, bob.who);
    const def = await fx.call('post', `/me/addresses/${addr.id}/default`, bob.who);
    for (const res of [patch, del, def]) {
      expect(res.status).toBe(404);
      expect(errOf(res).code).toBe('NOT_FOUND');
    }
    const after = await prisma.address.findUniqueOrThrow({ where: { id: addr.id } });
    expect(after).toEqual(before);

    // B không thấy địa chỉ của A trong danh sách
    const list = await fx.call('get', '/me/addresses', bob.who);
    expect(dataOf(list)).toEqual([]);
  });

  it('đơn hàng: xem/hủy -> 404 (kể cả STAFF/ADMIN xem /orders/:code), đơn không bị hủy', async () => {
    const v = await fx.mkVariant('idor-order', { stock: 20 });
    const order = await placeUserOrder(fx, alice, [[v.id, 1]]);

    for (const who of [bob.who, staff.who, admin.who]) {
      const get = await fx.call('get', `/orders/${order.code}`, who);
      expect(get.status).toBe(404);
      expect(errOf(get).code).toBe('NOT_FOUND');
      const cancel = await fx.call('post', `/orders/${order.code}/cancel`, who, {
        phone: '0912345678', // dù biết SĐT đơn, user đăng nhập khác vẫn chỉ hủy đơn của chính mình
      });
      expect(cancel.status).toBe(404);
      // D-077: không mua lại được đơn người khác, giỏ của người đó không đổi
      const again = await fx.call('post', `/me/orders/${order.code}/reorder`, who);
      expect(again.status).toBe(404);
      expect(errOf(again).code).toBe('NOT_FOUND');
    }
    const row = await prisma.order.findUniqueOrThrow({ where: { code: order.code as string } });
    expect(row.status).not.toBe('CANCELLED');

    // Danh sách đơn của B không có đơn của A
    const mine = await fx.call('get', '/me/orders', bob.who);
    expect(JSON.stringify(dataOf(mine))).not.toContain(order.code as string);

    // Khách vãng bằng SĐT cũng không hủy được đơn gắn tài khoản
    const guestCancel = await fx.call(
      'post',
      `/orders/${order.code}/cancel`,
      {},
      {
        phone: '0912345678',
      },
    );
    expect(guestCancel.status).toBe(404);
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { code: order.code as string } })).status,
    ).not.toBe('CANCELLED');
  });

  it('review: B sửa review của A -> 404, nội dung giữ nguyên', async () => {
    const v = await fx.mkVariant('idor-review');
    const product = await prisma.product.findUniqueOrThrow({
      where: { id: v.productId },
      select: { id: true, slug: true },
    });
    const order = await prisma.order.create({
      data: {
        code: `BB-T6S1-${randomUUID().slice(0, 6)}`,
        userId: alice.id,
        contactEmail: alice.email,
        contactPhone: '0912345678',
        status: 'DELIVERED',
        paymentMethod: 'COD',
        shippingMethod: 'STANDARD',
        shippingAddress: {},
        subtotal: 100000,
        shippingFee: 0,
        grandTotal: 100000,
        idempotencyKey: randomUUID(),
        requestFingerprint: 'x',
        items: {
          create: [
            {
              productId: product.id,
              variantId: v.id,
              productName: 'SP',
              variantName: 'BT',
              sku: 'SKU',
              unitPrice: 100000,
              quantity: 1,
              lineTotal: 100000,
            },
          ],
        },
      },
    });
    expect(order.id).toBeTruthy();
    const created = await fx.call('post', `/products/${product.slug}/reviews`, alice.who, {
      rating: 5,
      content: 'Rất tốt',
    });
    expect(created.status).toBe(201);
    const id = dataOf(created).id as string;

    const patch = await fx.call('patch', `/reviews/${id}`, bob.who, { rating: 1, content: 'xấu' });
    expect(patch.status).toBe(404);
    const row = await prisma.review.findUniqueOrThrow({ where: { id } });
    expect(row.rating).toBe(5);
    expect(row.content).toBe('Rất tốt');

    // B không có đánh giá của chính mình trên sản phẩm này
    const mine = await fx.call('get', `/products/${product.slug}/reviews/me`, bob.who);
    expect(JSON.stringify(mine.body)).not.toContain(id);
  });

  it('dòng giỏ: user B và khách khác không sửa/xóa được dòng giỏ của A', async () => {
    const v = await fx.mkVariant('idor-cart');
    const added = await fx.add(alice.who, v.id, 2);
    expect(added.status).toBe(201);
    const itemId = (dataOf(added).items as Array<{ id: string }>)[0]!.id;

    const guest = await fx.guestWith([[v.id, 1]]);
    for (const who of [bob.who, guest]) {
      const patch = await fx.call('patch', `/cart/items/${itemId}`, who, { quantity: 9 });
      const del = await fx.call('delete', `/cart/items/${itemId}`, who);
      expect(patch.status).toBe(404);
      expect(del.status).toBe(404);
    }
    const row = await prisma.cartItem.findUniqueOrThrow({ where: { id: itemId } });
    expect(row.quantity).toBe(2);
  });

  it('wishlist: B xóa mục của A không ảnh hưởng; danh sách tách riêng', async () => {
    const v = await fx.mkVariant('idor-wish');
    expect(
      (await fx.call('post', '/me/wishlist', alice.who, { productId: v.productId })).status,
    ).toBeLessThan(300);

    const del = await fx.call('delete', `/me/wishlist/${v.productId}`, bob.who);
    expect([200, 204, 404]).toContain(del.status);
    expect(
      await prisma.wishlist.count({ where: { userId: alice.id, productId: v.productId } }),
    ).toBe(1);
    const bobIds = await fx.call('get', '/me/wishlist/ids', bob.who);
    expect(dataOf(bobIds).productIds).toEqual([]);
  });

  it('khách tra cứu/hủy đơn sai SĐT -> 404 cùng thông báo với đơn không tồn tại', async () => {
    const v = await fx.mkVariant('idor-guest', { stock: 20 });
    const { order } = await placeGuestOrder(fx, [[v.id, 1]], {}, '0901234567');
    const code = order.code as string;

    const trackWrong = await fx.call('get', `/orders/track?code=${code}&phone=0912345678`);
    const trackMissing = await fx.call('get', '/orders/track?code=BB-261111-ZZZZ&phone=0912345678');
    const cancelWrong = await fx.call(
      'post',
      `/orders/${code}/cancel`,
      {},
      { phone: '0912345678' },
    );
    const cancelMissing = await fx.call(
      'post',
      '/orders/BB-261111-ZZZZ/cancel',
      {},
      { phone: '0912345678' },
    );
    for (const res of [trackWrong, trackMissing, cancelWrong, cancelMissing]) {
      expect(res.status).toBe(404);
    }
    expect(errOf(trackWrong)).toEqual(errOf(trackMissing));
    expect(errOf(cancelWrong)).toEqual(errOf(cancelMissing));
    expect(errOf(trackWrong)).toEqual(errOf(cancelWrong));
    expect((await prisma.order.findUniqueOrThrow({ where: { code } })).status).not.toBe(
      'CANCELLED',
    );
  });
});
