import fc from 'fast-check';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { PaymentConfig } from '../../src/config/payments.js';
import type { StripeHttp } from '../../src/modules/payments/stripe.js';
import { prisma } from '../../src/lib/prisma.js';
import { API, ORIGIN } from '../authHelpers.js';
import { createFixtures, type Who } from '../checkoutHelpers.js';
import { FUZZ_SEED } from '../fcConfig.js';
import { CLASSES, discoverRoutes, type RouteClass, type RouteInfo } from '../routeCatalog.js';

/**
 * D-095: fuzz API với seed cố định. Lấy danh sách route từ bảng phân loại của test phân quyền (routeCatalog.ts),
 * gửi payload biến dạng sinh bằng fast-check (seed cố định => lặp lại được) với vai trò phù hợp và khẳng định:
 *  1. không bao giờ 5xx;
 *  2. mọi lỗi 4xx đều là JSON `{ error: { code, message } }` đúng contract và không lộ chi tiết nội bộ;
 *  3. `Object.prototype`/`Array.prototype` không bị ô nhiễm;
 *  4. request bị từ chối (4xx) không làm đổi số bản ghi ở các bảng chính và tổng tồn kho;
 *  5. ẩn danh/customer không bao giờ nhận 2xx ở route Staff/Admin.
 * Chạy trên DB test cô lập. Bỏ qua route phá hủy: xóa tài khoản (DELETE /me).
 */

const PREFIX = 'tm6f-';
const BIG = 100_000;
const PAYLOADS_PRIMARY = 40;
const PAYLOADS_SECONDARY = 6;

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
  exportRateLimit: BIG,
  importRateLimit: BIG,
};

/** Bảng chính phải không đổi khi request bị từ chối. Bảng ghi sự kiện bảo mật (AuditLog, token) cố ý bị loại. */
const TABLES = [
  'User',
  'Address',
  'Category',
  'Brand',
  'Product',
  'ProductImage',
  'ProductVariant',
  'InventoryMovement',
  'Cart',
  'CartItem',
  'Wishlist',
  'Order',
  'OrderItem',
  'OrderStatusHistory',
  'OrderNote',
  'Payment',
  'Coupon',
  'CouponRedemption',
  'Review',
  'Setting',
  'SlugRedirect',
  'ContactMessage',
];
const SNAPSHOT_SQL = `SELECT json_build_object(${TABLES.map((t) => `'${t}', (SELECT count(*)::int FROM "${t}")`).join(', ')}, 'stock', (SELECT COALESCE(SUM(stock), 0)::int FROM "ProductVariant")) AS s`;
const snapshot = async (): Promise<string> => {
  const rows = await prisma.$queryRawUnsafe<{ s: unknown }[]>(SNAPSHOT_SQL);
  return JSON.stringify(rows[0]?.s);
};

// ───────────── Sinh payload (seed cố định) ─────────────

const KEYS = [
  'email',
  'password',
  'fullName',
  'phone',
  'quantity',
  'variantId',
  'productId',
  'code',
  'slug',
  'name',
  'status',
  'role',
  'price',
  'stock',
  'items',
  'contact',
  'shippingAddress',
  'shippingMethod',
  'paymentMethod',
  'acceptTerms',
  'rating',
  'comment',
  'title',
  'page',
  'limit',
  'sort',
  'q',
  'from',
  'to',
  'id',
  'note',
  'reason',
  'amount',
  'value',
  'type',
  'categoryId',
  'brandId',
  'images',
  'variants',
  'currentPassword',
  'newPassword',
  'token',
  'otp',
  'challengeToken',
  'sessionId',
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'hasOwnProperty',
  '$where',
  'a.b',
  '',
];
const keyArb = fc.oneof(
  { weight: 5, arbitrary: fc.constantFrom(...KEYS) },
  { weight: 1, arbitrary: fc.string({ unit: 'grapheme', maxLength: 12 }) },
);

const textArb = fc.oneof(
  fc.string({ unit: 'grapheme', maxLength: 40 }),
  fc.string({ unit: 'binary', maxLength: 40 }),
  fc.constantFrom(
    '',
    'ZQMARK',
    '\u0000',
    'a\u0000b',
    '😀'.repeat(40),
    '<script>alert(1)</script>',
    "' OR 1=1 --",
    '../../etc/passwd',
    '${7*7}',
    '{{7*7}}',
    '‮',
    '\ud800',
    ' '.repeat(100),
    '0'.repeat(400),
    '2026-02-30',
    '0000-00-00',
    'null',
    'undefined',
    'true',
    '-1',
    'NaN',
    'Infinity',
    '1e999',
  ),
  fc.integer({ min: 1000, max: 20000 }).map((n) => 'x'.repeat(n)),
);
const scalarArb = fc.oneof(
  fc.constant(null),
  fc.boolean(),
  fc.integer(),
  fc.constantFrom(
    -1,
    0,
    -0,
    1e21,
    1e308,
    -1e308,
    Number.MAX_SAFE_INTEGER,
    2 ** 53 + 2,
    1.5,
    0.1 + 0.2,
  ),
  textArb,
);
const valueArb = fc.letrec<{ v: unknown }>((tie) => ({
  v: fc.oneof(
    { depthSize: 'small', maxDepth: 3 },
    scalarArb,
    fc.array(tie('v'), { maxLength: 5 }),
    fc.array(fc.tuple(keyArb, tie('v')), { maxLength: 5 }).map((e) => Object.fromEntries(e)),
  ),
})).v;

/** encodeURIComponent ném URIError với surrogate lẻ; thay bằng U+FFFD trước khi mã hóa. */
const wellFormed = (s: string): string => {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const n = s.charCodeAt(i + 1);
    if (c >= 0xd800 && c <= 0xdbff && n >= 0xdc00 && n <= 0xdfff) {
      out += s.slice(i, i + 2);
      i++;
    } else if (c >= 0xd800 && c <= 0xdfff) out += '�';
    else out += s.charAt(i);
  }
  return out;
};

const deep = (n: number, open: string, close: string) => `${open.repeat(n)}1${close.repeat(n)}`;

interface Payload {
  desc: string;
  contentType: string | null;
  body: string | null;
  query: string;
  /** Giá trị thay cho mọi `:param` trong đường dẫn (đã mã hóa). */
  param: string;
}

const bodyArb: fc.Arbitrary<Pick<Payload, 'desc' | 'contentType' | 'body'>> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.array(fc.tuple(keyArb, valueArb), { maxLength: 8 }).map((e) => ({
      desc: 'json-object',
      contentType: 'application/json',
      body: JSON.stringify(Object.fromEntries(e)),
    })),
  },
  {
    weight: 2,
    arbitrary: valueArb.map((v) => ({
      desc: 'json-toplevel',
      contentType: 'application/json',
      body: JSON.stringify(v) ?? 'null',
    })),
  },
  {
    weight: 3,
    arbitrary: fc
      .constantFrom(
        '{',
        '{"a":',
        '[',
        'NaN',
        '{"a":NaN}',
        '{"a":Infinity}',
        '{"a":-Infinity}',
        '',
        ' ',
        'null',
        '[]',
        '"s"',
        '123',
        '{"__proto__":{"polluted":"yes"}}',
        '{"constructor":{"prototype":{"polluted":"yes"}}}',
        '{"a":{"__proto__":{"polluted":"yes"}}}',
        '{"items":[{"__proto__":{"polluted":"yes"},"variantId":"x","quantity":1}],"__proto__":{"polluted":"yes"}}',
        '{"a":1,"a":2}',
        '{"a":"\\u0000"}',
        '{"a":"\\ud800"}',
        '﻿{"a":1}',
      )
      .map((b) => ({ desc: `raw ${b.slice(0, 30)}`, contentType: 'application/json', body: b })),
  },
  {
    weight: 2,
    arbitrary: fc.integer({ min: 20, max: 3000 }).chain((n) =>
      fc.constantFrom(
        {
          desc: `deep-object-${n}`,
          contentType: 'application/json',
          body: deep(n, '{"a":', '}'),
        },
        { desc: `deep-array-${n}`, contentType: 'application/json', body: deep(n, '[', ']') },
      ),
    ),
  },
  {
    weight: 1,
    arbitrary: fc.constantFrom(90_000, 99_000).map((n) => ({
      desc: `big-string-${n}`,
      contentType: 'application/json',
      body: JSON.stringify({ name: 'x'.repeat(n) }),
    })),
  },
  {
    weight: 2,
    arbitrary: fc
      .tuple(
        fc.constantFrom(
          'text/plain',
          'application/x-www-form-urlencoded',
          'multipart/form-data; boundary=----fz',
          'application/xml',
        ),
        textArb,
      )
      .map(([ct, t]) => ({
        desc: `other-content-type ${ct.split(';')[0]}`,
        contentType: ct,
        body: ct.startsWith('multipart')
          ? `------fz\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n${t}\r\n------fz--`
          : `a=1&a=2&${encodeURIComponent(wellFormed(t.slice(0, 50)))}=${encodeURIComponent(wellFormed(t.slice(0, 50)))}`,
      })),
  },
  { weight: 1, arbitrary: fc.constant({ desc: 'no-body', contentType: null, body: null }) },
);

const QUERY_KEYS = [
  'page',
  'limit',
  'sort',
  'q',
  'from',
  'to',
  'status',
  'category',
  'brand',
  'minPrice',
  'maxPrice',
  'granularity',
  'a',
  'a[]',
  'a[b]',
  'a[__proto__]',
  '__proto__[polluted]',
  'constructor[prototype][polluted]',
  'phone',
  'code',
  'ids',
  'slugs',
  'email',
  'type',
  'format',
];
const queryValueArb = fc.oneof(
  textArb.map((t) => t.slice(0, 300)),
  fc.constantFrom(
    '-1',
    '0',
    'NaN',
    'Infinity',
    '1e999',
    '99999999999999999999',
    '2026-13-45',
    '%00',
    'null',
    '[]',
    '{}',
  ),
);
const queryArb = fc
  .array(fc.tuple(fc.constantFrom(...QUERY_KEYS), queryValueArb), { maxLength: 6 })
  .chain((pairs) =>
    fc
      .constantFrom('', '&a=1&a=2', '&a=1&a=2&a=3', '&%E0%A4%A=1', '&x=%zz', '&=&&=')
      .map((extra) => {
        const q =
          pairs
            .map(
              ([k, v]) =>
                `${encodeURIComponent(wellFormed(k)).replace(/%5B/g, '[').replace(/%5D/g, ']')}=${encodeURIComponent(wellFormed(v))}`,
            )
            .join('&') + extra;
        return q.length > 0 ? `?${q.replace(/^&/, '')}` : '';
      }),
  );

const paramArb = fc.constantFrom(
  'x',
  '0',
  '-1',
  '00000000-0000-4000-8000-000000000000',
  '%00',
  '%F0%9F%98%80',
  'a'.repeat(300),
  '..%2F..%2Fetc%2Fpasswd',
  '%E0%A4%A',
  'null',
  'undefined',
  '__proto__',
  'constructor',
  'NaN',
  '1e999',
  encodeURIComponent('<script>'),
  '%2e%2e',
  'ZQMARK',
);

const payloadArb: fc.Arbitrary<Payload> = fc
  .tuple(bodyArb, queryArb, paramArb)
  .map(([b, query, param]) => ({ ...b, query, param }));

// ───────────── Hạ tầng test ─────────────

/**
 * Bật VNPay + Stripe (webhook secret) để fuzz cả IPN/return/webhook thật. Stripe dùng HTTP giả luôn trả 404:
 * KHÔNG bao giờ gọi mạng. Cổng giả (mock-gateway) tắt: route đó tạo hiệu ứng đổi trạng thái đơn.
 */
const PAYMENTS: PaymentConfig = {
  vnpay: {
    tmnCode: 'BEANBOXFUZZ',
    hashSecret: 'fuzz-vnpay-secret-0123456789',
    paymentUrl: 'http://localhost:3000/vnpay',
    returnUrl: 'http://localhost:3000/thanh-toan/ket-qua?provider=vnpay',
  },
  stripe: { secretKey: 'sk_test_fuzz_unused', webhookSecret: 'whsec_fuzz_0123456789' },
  bankTransfer: { holdHours: 24 },
  mocksEnabled: false,
};
const noNetworkStripe: StripeHttp = {
  request: () => Promise.resolve({ status: 404, json: { error: { message: 'no such session' } } }),
};
const makeApp = () =>
  createApp({ ...limits, paymentConfig: PAYMENTS, stripeHttp: noNetworkStripe });

let app: Express;
const fx = createFixtures(() => app, PREFIX);
const anon: Who = {};
let customer: Who = {};
let admin: Who = {};
const realIds: string[] = [];
const polluted = () =>
  ({}).hasOwnProperty.call(Object.prototype, 'polluted') ||
  ({} as Record<string, unknown>).polluted !== undefined;
const protoKeysBefore = JSON.stringify(Object.getOwnPropertyNames(Object.prototype).sort());
const arrayProtoKeysBefore = JSON.stringify(Object.getOwnPropertyNames(Array.prototype).sort());

/** Route không đưa vào fuzz (phá hủy / đổi phiên thật). */
const EXCLUDED = new Set([`DELETE ${API}/me`]);

const roleFor = (cls: RouteClass): { primary: [string, Who]; secondary: [string, Who][] } => {
  const A: [string, Who] = ['anon', anon];
  const C: [string, Who] = ['customer', customer];
  const D: [string, Who] = ['admin', admin];
  switch (cls) {
    case 'STAFF':
    case 'ADMIN':
      return { primary: D, secondary: [C, A] };
    case 'AUTH':
      return { primary: C, secondary: [A] };
    case 'OPTIONAL_AUTH':
      return { primary: A, secondary: [C] };
    default:
      return { primary: A, secondary: [] };
  }
};

const classOf = new Map<string, RouteClass>();
for (const cls of Object.keys(CLASSES) as RouteClass[])
  for (const k of CLASSES[cls]) classOf.set(k, cls);

const LEAK =
  /prisma|node_modules|PrismaClient|\bat .+\(.+:\d+:\d+\)|SELECT |INSERT |postgres|ECONN|stack/i;

const stats = { requests: 0, byClass: {} as Record<string, number> };

async function fire(r: RouteInfo, who: Who, p: Payload, cls: RouteClass): Promise<string[]> {
  const problems: string[] = [];
  const realParam = r.method !== 'delete' && !/\/(users|me)\//.test(r.path) && realIds.length > 0;
  const param = realParam && p.param === 'x' ? realIds[p.query.length % realIds.length]! : p.param;
  const path = r.path.replace(/:[A-Za-z]+/g, param) + p.query;
  const tag = `${r.key} [${who === admin ? 'admin' : who === customer ? 'customer' : 'anon'}] ${p.desc} param=${param.slice(0, 30)} query=${p.query.slice(0, 80)}`;
  const mutating = r.method !== 'get';
  const before = mutating ? await snapshot() : '';
  let req = request(app)[r.method](path).set('Origin', ORIGIN);
  if (who.auth) req = req.set(who.auth);
  if (cls === 'COOKIE_ORIGIN') req = req.set('Cookie', 'bb_rt=ZQMARKgarbage');
  if (r.method !== 'get' && p.contentType) {
    req = req.set('Content-Type', p.contentType);
    if (p.body !== null) req = req.send(p.body);
  }
  stats.requests++;
  let res: request.Response;
  try {
    res = await req;
  } catch (e) {
    // Lỗi phía client HTTP (vd. Node từ chối URL) không phải lỗi của server: ghi nhận để không im lặng.
    return [`${tag} -> lỗi gửi request: ${(e as Error).message}`];
  }
  stats.byClass[`${Math.floor(res.status / 100)}xx`] =
    (stats.byClass[`${Math.floor(res.status / 100)}xx`] ?? 0) + 1;
  if (res.status >= 500) problems.push(`${tag} -> ${res.status} ${res.text.slice(0, 160)}`);
  if (res.status >= 400) {
    const body = res.body as { error?: { code?: unknown; message?: unknown } };
    const okShape =
      /json/.test(String(res.headers['content-type'])) &&
      typeof body.error?.code === 'string' &&
      typeof body.error?.message === 'string';
    if (!okShape)
      problems.push(`${tag} -> ${res.status} sai schema lỗi: ${res.text.slice(0, 160)}`);
    if (LEAK.test(res.text))
      problems.push(`${tag} -> ${res.status} lộ chi tiết nội bộ: ${res.text.slice(0, 160)}`);
    if (mutating && (await snapshot()) !== before)
      problems.push(`${tag} -> ${res.status} nhưng dữ liệu đã đổi`);
  }
  if (
    (cls === 'STAFF' || cls === 'ADMIN') &&
    who !== admin &&
    res.status >= 200 &&
    res.status < 300
  ) {
    problems.push(`${tag} -> ${res.status} vai trò không đủ quyền nhưng được chấp nhận`);
  }
  if (polluted()) problems.push(`${tag} -> Object.prototype bị ô nhiễm`);
  return problems;
}

beforeAll(async () => {
  app = makeApp();
  await fx.setup();
  const a = await fx.mkUser('admin');
  await prisma.user.update({ where: { id: a.id }, data: { role: 'ADMIN' } });
  admin = a.who;
  customer = (await fx.mkUser('cust')).who;
  const v = await fx.mkVariant('fz');
  realIds.push(v.productId, v.id);
});

afterAll(async () => {
  process.stdout.write(
    `[fuzz] seed=${FUZZ_SEED} routes=${targets.length} requests=${stats.requests} status=${JSON.stringify(stats.byClass)}
`,
  );
  await fx.restoreSettings();
  await fx.clean();
  await prisma.$disconnect();
});

const routes = discoverRoutes(makeApp()).filter((r) => !EXCLUDED.has(r.key));
const targets = routes.map((r, i) => ({
  r,
  i,
  cls: classOf.get(r.key) ?? ('PUBLIC' as RouteClass),
}));

describe('fuzz API (D-095)', () => {
  it('bảng phân loại bao phủ mọi route và đủ số route để có ý nghĩa', () => {
    expect(targets.length).toBeGreaterThan(80);
    expect(targets.every((t) => classOf.has(t.r.key))).toBe(true);
  });

  it.each(targets.map((t) => [t.r.key, t] as const))('%s', async (_key, t) => {
    const { primary, secondary } = roleFor(t.cls);
    const seedBase = FUZZ_SEED + t.i * 7919;
    const problems: string[] = [];
    const run = async (who: Who, n: number, salt: number) => {
      const payloads = fc.sample(payloadArb, { seed: seedBase + salt, numRuns: n });
      for (const p of payloads) problems.push(...(await fire(t.r, who, p, t.cls)));
    };
    await run(primary[1], PAYLOADS_PRIMARY, 0);
    let salt = 1;
    for (const [, who] of secondary) await run(who, PAYLOADS_SECONDARY, salt++);
    expect(problems.slice(0, 10)).toEqual([]);
  });

  it('Object.prototype và Array.prototype không bị thay đổi sau toàn bộ lượt fuzz', () => {
    expect(JSON.stringify(Object.getOwnPropertyNames(Object.prototype).sort())).toBe(
      protoKeysBefore,
    );
    expect(JSON.stringify(Object.getOwnPropertyNames(Array.prototype).sort())).toBe(
      arrayProtoKeysBefore,
    );
    expect(polluted()).toBe(false);
  });
});
