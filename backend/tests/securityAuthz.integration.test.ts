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
import {
  A,
  CLASSES,
  concrete,
  discoverRoutes,
  type RouteClass,
  type RouteInfo,
} from './routeCatalog.js';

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
        password: 'Cafe-Dalat-Rang-26',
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
