import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { PaymentConfig } from '../src/config/payments.js';
import { prisma } from '../src/lib/prisma.js';
import { base32Decode, totpAt } from '../src/lib/totp.js';
import { API, login, PW } from './authHelpers.js';
import { createFixtures, dataOf, errOf, DANANG, type Who } from './checkoutHelpers.js';
import { placeUserOrder } from './orderTestHelpers.js';

/**
 * Đợt 6 (D-086): IDOR chéo người dùng cho các route mới của Đợt 2-4 (D-060..D-083).
 * Mỗi khẳng định kiểm: status theo contract, KHÔNG rò dữ liệu trong body, KHÔNG đổi trạng thái.
 * Bảng route -> test nằm ở docs/security.md (T-26, V8.2.x) và docs/testing.md.
 */

const PREFIX = 'tw6i-';
const BIG = 100_000;
const SECRET = 'khoa-mock-0123456789abcdef';
const GUEST_PHONE = '0901234567';
const OWNER_PHONE = '0912345678'; // SĐT mà placeUserOrder gắn cho đơn của user
const CONFIG: PaymentConfig = {
  vnpay: {
    tmnCode: 'BEANBOXDEMO',
    hashSecret: SECRET,
    paymentUrl: 'http://localhost:3000/cong-thanh-toan-gia-lap/vnpay',
    returnUrl: 'http://localhost:3000/thanh-toan/ket-qua?provider=vnpay',
  },
  stripe: null,
  momo: {
    partnerCode: 'BEANBOXMOMODEMO',
    secret: SECRET,
    paymentUrl: 'http://localhost:3000/cong-thanh-toan-gia-lap/momo',
    returnUrl: 'http://localhost:3000/thanh-toan/ket-qua?provider=momo',
  },
  bankTransfer: { holdHours: 24 },
  mocksEnabled: true,
};

let app: Express;
const fx = createFixtures(() => app, PREFIX);

type Acct = { id: string; email: string; who: Who };
let alice: Acct;
let bob: Acct;
let carol: Acct;
let admin: Acct;
let staffA: Acct;
let staffB: Acct;
let staffC: Acct;
let variantId = '';

const NOTE = 'GHI-CHU-NOI-BO-TUYET-MAT-W6';
const MISSING = 'BB-261111-ZZZZ';
const anon: Who = {};

interface Placed {
  code: string;
  [k: string]: unknown;
}
let aliceBank: Placed;
let aliceVnpay: Placed;
let aliceMomo: Placed;
let aliceCod: Placed;
let guestBank: Placed;
let guestVnpay: Placed;
let guestMomo: Placed;

async function cleanAll() {
  const orders = await prisma.order.findMany({
    where: { contactEmail: { startsWith: PREFIX } },
    select: { id: true },
  });
  const ids = orders.map((o) => o.id);
  await prisma.auditLog.deleteMany({ where: { entity: 'Order', entityId: { in: ids } } });
  await prisma.payment.deleteMany({ where: { orderId: { in: ids } } });
  const users = await prisma.user.findMany({
    where: { email: { startsWith: PREFIX } },
    select: { id: true },
  });
  const uids = users.map((u) => u.id);
  await prisma.auditLog.deleteMany({
    where: { OR: [{ actorId: { in: uids } }, { entityId: { in: uids } }] },
  });
  await fx.clean();
}

const placeAs = async (u: Acct, method: 'COD' | 'BANK_TRANSFER' | 'VNPAY' | 'MOMO') => {
  const addr = await fx.mkAddress(u.id, DANANG, { phone: OWNER_PHONE });
  expect((await fx.add(u.who, variantId, 1)).status).toBe(201);
  const res = await fx.postOrder(u.who, {
    addressId: addr.id,
    shippingMethod: 'STANDARD',
    paymentMethod: method,
    acceptTerms: true,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return dataOf(res) as Placed;
};

const placeGuest = async (method: 'COD' | 'BANK_TRANSFER' | 'VNPAY' | 'MOMO') => {
  const who = await fx.guestWith([[variantId, 1]]);
  const res = await fx.postOrder(who, fx.guestOrderBody({ paymentMethod: method }));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return dataOf(res) as Placed;
};

beforeAll(async () => {
  app = createApp({
    generalRateLimit: BIG,
    authRateLimit: BIG,
    guestCancelRateLimit: BIG,
    trackRateLimit: BIG,
    couponRateLimit: BIG,
    quoteRateLimit: BIG,
    orderRateLimit: BIG,
    paymentCreateRateLimit: BIG,
    paymentReturnRateLimit: BIG,
    mockGatewayRateLimit: BIG,
    bankTransferRateLimit: BIG,
    dataExportRateLimit: BIG,
    exportRateLimit: BIG,
    importRateLimit: BIG,
    paymentConfig: CONFIG,
  });
  await cleanAll();
  await fx.setup();
  const role = async (key: string, r: 'STAFF' | 'ADMIN' | null) => {
    const u = await fx.mkUser(key);
    if (r) await prisma.user.update({ where: { id: u.id }, data: { role: r } });
    return u;
  };
  alice = await role('alice', null);
  bob = await role('bob', null);
  carol = await role('carol', null);
  admin = await role('admin', 'ADMIN');
  staffA = await role('staffa', 'STAFF');
  staffB = await role('staffb', 'STAFF');
  staffC = await role('staffc', 'STAFF');
  variantId = (await fx.mkVariant('idor24', { stock: 500 })).id;

  aliceBank = await placeAs(alice, 'BANK_TRANSFER');
  aliceVnpay = await placeAs(alice, 'VNPAY');
  aliceMomo = await placeAs(alice, 'MOMO');
  aliceCod = await placeAs(alice, 'COD');
  guestBank = await placeGuest('BANK_TRANSFER');
  guestVnpay = await placeGuest('VNPAY');
  guestMomo = await placeGuest('MOMO');
  // Hành trình vận chuyển: đặt mã vận đơn lên đơn COD của Alice.
  await prisma.order.update({
    where: { code: aliceCod.code },
    data: {
      status: 'SHIPPING',
      trackingNumber: 'BBL-20261112-IDOR24',
      carrier: 'BeanBox Logistics (giả lập)',
    },
  });
});
afterAll(async () => {
  await fx.restoreSettings();
  await cleanAll();
  await prisma.$disconnect();
});

/** Phản hồi "không thấy" chuẩn để so sánh: 404 của mã không tồn tại (gọi bằng user đăng nhập, không bị đếm khóa). */
async function missingError(path: (code: string) => string, method: 'get' | 'post', body?: object) {
  const res = await fx.call(method, path(MISSING), bob.who, body as Record<string, unknown>);
  expect(res.status).toBe(404);
  return errOf(res);
}

const orderRow = (code: string) => prisma.order.findUniqueOrThrow({ where: { code } });
const paymentCount = (code: string) => prisma.payment.count({ where: { order: { code } } });

describe('chuyển khoản / VietQR (D-061): GET và claim chỉ cho chủ đơn hoặc guest + SĐT', () => {
  const bt = (code: string) => `/orders/${code}/bank-transfer`;

  it('đối chứng: chủ đơn và guest đúng SĐT xem được; response có thông tin tài khoản', async () => {
    const own = await fx.call('get', bt(aliceBank.code), alice.who);
    expect(own.status).toBe(200);
    expect(dataOf(own).accountNo).toBeTruthy();
    const guest = await fx.call('get', `${bt(guestBank.code)}?phone=${GUEST_PHONE}`, anon);
    expect(guest.status).toBe(200);
  });

  it('user khác / staff / admin / khách không đúng SĐT: 404 như mã không tồn tại, không lộ dữ liệu, không đổi claim', async () => {
    const expected = await missingError(bt, 'get');
    const probes: Array<[string, Who, string]> = [
      ['bob', bob.who, ''],
      ['bob + SĐT chủ', bob.who, `?phone=${OWNER_PHONE}`],
      ['staff', staffA.who, `?phone=${OWNER_PHONE}`],
      ['admin', admin.who, `?phone=${OWNER_PHONE}`],
      ['ẩn danh + SĐT chủ (đơn của tài khoản không dùng SĐT)', anon, `?phone=${OWNER_PHONE}`],
    ];
    for (const [name, who, q] of probes) {
      const res = await fx.call('get', `${bt(aliceBank.code)}${q}`, who);
      expect(res.status, name).toBe(404);
      expect(errOf(res), name).toEqual(expected);
      for (const k of ['accountNo', 'qrPayload', 'qrDataUrl', 'accountName', 'amount']) {
        expect(JSON.stringify(res.body), `${name}: ${k}`).not.toContain(k);
      }
      const claim = await fx.call('post', `${bt(aliceBank.code)}/claim`, who, {
        phone: OWNER_PHONE,
      });
      expect(claim.status, `claim ${name}`).toBe(404);
      expect(JSON.stringify(claim.body)).not.toContain('claimedAt');
    }
    expect((await orderRow(aliceBank.code)).transferClaimedAt).toBeNull();
  });

  it('đơn guest: sai SĐT, thiếu SĐT, hoặc user đăng nhập (dù đúng SĐT) -> không lộ, không đổi claim', async () => {
    const expected = await missingError(bt, 'get');
    const wrong = await fx.call('get', `${bt(guestBank.code)}?phone=0987654321`, anon);
    expect(wrong.status).toBe(404);
    expect(errOf(wrong)).toEqual(expected);
    const none = await fx.call('get', bt(guestBank.code), anon);
    expect(none.status).toBe(400);
    expect(JSON.stringify(none.body)).not.toContain('accountNo');
    const viaUser = await fx.call('get', `${bt(guestBank.code)}?phone=${GUEST_PHONE}`, bob.who);
    expect(viaUser.status).toBe(404);
    expect(errOf(viaUser)).toEqual(expected);
    const claimWrong = await fx.call('post', `${bt(guestBank.code)}/claim`, anon, {
      phone: '0987654321',
    });
    const claimUser = await fx.call('post', `${bt(guestBank.code)}/claim`, bob.who, {
      phone: GUEST_PHONE,
    });
    expect(claimWrong.status).toBe(404);
    expect(claimUser.status).toBe(404);
    expect((await orderRow(guestBank.code)).transferClaimedAt).toBeNull();
    expect((await orderRow(guestBank.code)).paymentStatus).toBe('UNPAID');
  });
});

describe('tạo thanh toán VNPay / MoMo giả (D-060): chỉ chủ đơn hoặc guest + SĐT', () => {
  for (const [provider, owned, guest] of [
    ['vnpay', () => aliceVnpay, () => guestVnpay],
    ['momo', () => aliceMomo, () => guestMomo],
  ] as const) {
    it(`/payments/${provider}/create: người khác -> 404, không tạo Payment, không lộ redirectUrl`, async () => {
      const path = `/payments/${provider}/create`;
      const own = owned();
      const g = guest();
      const probes: Array<[string, Who, Placed, string]> = [
        ['bob', bob.who, own, OWNER_PHONE],
        ['bob không SĐT', bob.who, own, ''],
        ['staff', staffA.who, own, OWNER_PHONE],
        ['ẩn danh + SĐT chủ', anon, own, OWNER_PHONE],
        ['ẩn danh sai SĐT (guest)', anon, g, '0987654321'],
        ['user đăng nhập + đúng SĐT guest', bob.who, g, GUEST_PHONE],
      ];
      for (const [name, who, order, phone] of probes) {
        const body = phone ? { code: order.code, phone } : { code: order.code };
        const res = await fx.call('post', path, who, body);
        expect(res.status, name).toBe(404);
        expect(JSON.stringify(res.body), name).not.toMatch(/redirectUrl|paymentId|vnp_|signature/);
      }
      expect(await paymentCount(own.code)).toBe(0);
      expect(await paymentCount(g.code)).toBe(0);
      expect((await orderRow(own.code)).status).toBe('PENDING_PAYMENT');
      // Đối chứng: đúng chủ / đúng SĐT thì tạo được.
      const ok = await fx.call('post', path, owned() === own ? alice.who : anon, {
        code: own.code,
      });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      const okGuest = await fx.call('post', path, anon, { code: g.code, phone: GUEST_PHONE });
      expect(okGuest.status, JSON.stringify(okGuest.body)).toBe(200);
    });
  }
});

describe('vận chuyển giả / hành trình (D-062): mã vận đơn chỉ lộ cho chủ đơn hoặc đúng SĐT', () => {
  const TRACKING = 'BBL-20261112-IDOR24';

  it('GET /orders/:code (chủ đơn): thấy hành trình; user khác/staff/admin/ẩn danh: không lộ mã vận đơn', async () => {
    const own = await fx.call('get', `/orders/${aliceCod.code}`, alice.who);
    expect(own.status).toBe(200);
    expect(JSON.stringify(own.body)).toContain(TRACKING);
    for (const who of [bob.who, staffA.who, admin.who]) {
      const res = await fx.call('get', `/orders/${aliceCod.code}`, who);
      expect(res.status).toBe(404);
      expect(JSON.stringify(res.body)).not.toMatch(/BBL-|Logistics|trackingNumber|events/);
    }
    expect((await fx.call('get', `/orders/${aliceCod.code}`, anon)).status).toBe(401);
  });

  it('GET /orders/track: sai SĐT -> 404 không lộ; đúng SĐT -> bản rút gọn không có dữ liệu cá nhân', async () => {
    const wrong = await fx.call(
      'get',
      `/orders/track?code=${aliceCod.code}&phone=0987654321`,
      anon,
    );
    expect(wrong.status).toBe(404);
    expect(JSON.stringify(wrong.body)).not.toMatch(/BBL-|Logistics/);
    const ok = await fx.call(
      'get',
      `/orders/track?code=${aliceCod.code}&phone=${OWNER_PHONE}`,
      anon,
    );
    expect(ok.status).toBe(200);
    expect(dataOf(ok).trackingNumber).toBe(TRACKING);
    const text = JSON.stringify(ok.body);
    for (const pii of [
      alice.email,
      'Trần Thị Bình',
      '45 Nguyễn Huệ',
      OWNER_PHONE,
      alice.id,
      'contactEmail',
    ]) {
      expect(text, pii).not.toContain(pii);
    }
  });

  it('đơn guest không xem được qua route đăng nhập (GET /orders/:code) và không nằm trong /me/orders của ai', async () => {
    const res = await fx.call('get', `/orders/${guestBank.code}`, bob.who);
    expect(res.status).toBe(404);
    const mine = await fx.call('get', '/me/orders', bob.who);
    expect(JSON.stringify(mine.body)).not.toContain(guestBank.code);
    expect(JSON.stringify(mine.body)).not.toContain(aliceBank.code);
  });
});

describe('mua lại (D-077): chỉ đơn của chính mình, giỏ người khác không đổi', () => {
  const cartItems = async (userId: string) =>
    prisma.cartItem.count({ where: { cart: { userId } } });

  it('đơn của người khác / đơn guest / không tồn tại -> 404 cùng thông báo; ẩn danh -> 401; không đổi giỏ nào', async () => {
    const beforeA = await cartItems(alice.id);
    const beforeB = await cartItems(bob.id);
    const expected = await missingError((c) => `/me/orders/${c}/reorder`, 'post');
    for (const code of [aliceBank.code, aliceCod.code, guestBank.code]) {
      const res = await fx.call('post', `/me/orders/${code}/reorder`, bob.who, {
        userId: alice.id,
      });
      expect(res.status, code).toBe(404);
      expect(errOf(res), code).toEqual(expected);
      expect(JSON.stringify(res.body)).not.toMatch(/Sản phẩm|variantId|added/);
    }
    expect((await fx.call('post', `/me/orders/${aliceBank.code}/reorder`, anon)).status).toBe(401);
    expect(await cartItems(alice.id)).toBe(beforeA);
    expect(await cartItems(bob.id)).toBe(beforeB);
  });

  it('đơn của chính mình + userId chèn vào body/query: chỉ giỏ của người gọi bị đổi', async () => {
    const own = await placeUserOrder(fx, carol, [[variantId, 1]]);
    const aliceBefore = await prisma.cartItem.count({ where: { cart: { userId: alice.id } } });
    const res = await request(app)
      .post(`${API}/me/orders/${own.code}/reorder`)
      .query({ userId: alice.id })
      .set(carol.who.auth!)
      .send({ userId: alice.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await prisma.cartItem.count({ where: { cart: { userId: carol.id } } })).toBe(1);
    expect(await prisma.cartItem.count({ where: { cart: { userId: alice.id } } })).toBe(
      aliceBefore,
    );
  });
});

describe('/me/*: chỉ tác động lên chính mình, không tham số nào trỏ sang user khác', () => {
  it('GET /me/export?userId=...: luôn là dữ liệu của người gọi, không chứa dữ liệu của người khác', async () => {
    const res = await request(app)
      .get(`${API}/me/export`)
      .query({ userId: alice.id, id: alice.id, email: alice.email })
      .set('X-User-Id', alice.id)
      .set(bob.who.auth!);
    expect(res.status).toBe(200);
    const body = res.body as { profile: { id: string; email: string } };
    expect(body.profile.id).toBe(bob.id);
    expect(res.text).not.toContain(alice.email);
    expect(res.text).not.toContain(alice.id);
    expect(res.text).not.toContain(aliceBank.code);
  });

  it('PATCH /me với id/userId/email của người khác: người khác không đổi', async () => {
    const before = await prisma.user.findUniqueOrThrow({ where: { id: alice.id } });
    const res = await request(app)
      .patch(`${API}/me`)
      .query({ userId: alice.id })
      .set(bob.who.auth!)
      .send({ fullName: 'Bob đổi tên', id: alice.id, userId: alice.id, email: alice.email });
    expect(res.status).toBe(200);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: alice.id } });
    expect(after).toEqual(before);
    const me = await prisma.user.findUniqueOrThrow({ where: { id: bob.id } });
    expect(me.email).toBe(bob.email);
  });

  it('DELETE /me: userId trong body không làm xóa người khác; mật khẩu người khác không dùng được', async () => {
    const victimBefore = await prisma.user.findUniqueOrThrow({ where: { id: alice.id } });
    const wrongPw = await request(app)
      .delete(`${API}/me`)
      .set(bob.who.auth!)
      .send({ password: 'Mat-khau-khac-1', confirmText: 'XOA TAI KHOAN', userId: alice.id });
    expect(wrongPw.status).toBe(400);
    expect(errOf(wrongPw).code).toBe('INVALID_PASSWORD');
    expect(await prisma.user.findUniqueOrThrow({ where: { id: bob.id } })).toMatchObject({
      deletedAt: null,
    });
    const victim = await prisma.user.findUniqueOrThrow({ where: { id: alice.id } });
    expect(victim).toEqual(victimBefore);
    expect(victim.deletedAt).toBeNull();
    // Người gọi (user tạm) xóa chính mình; không có route nào nhận id đích.
    const tmp = await fx.mkUser('selfdel');
    const res = await request(app)
      .delete(`${API}/me`)
      .set(tmp.who.auth!)
      .send({ password: PW, confirmText: 'XOA TAI KHOAN', userId: alice.id });
    expect(res.status).toBe(204);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: alice.id } })).toEqual(victimBefore);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: tmp.id } })).deletedAt,
    ).not.toBeNull();
  });
});

describe('2FA (D-063): chỉ tác động tài khoản của chính mình', () => {
  const post = (path: string, who: Who, body: Record<string, unknown>) =>
    request(app)
      .post(`${API}${path}`)
      .set(who.auth ?? {})
      .send(body);
  const codeFor = (secret: Buffer, off = 0) => totpAt(secret, Date.now() + off * 30_000);

  async function enable(a: Acct): Promise<Buffer> {
    const s = await post('/me/2fa/setup', a.who, { password: PW });
    expect(s.status).toBe(200);
    const secret = base32Decode(dataOf(s).secret as string);
    const e = await post('/me/2fa/enable', a.who, { code: codeFor(secret) });
    expect(e.status, JSON.stringify(e.body)).toBe(200);
    // enable thu hồi phiên khác, giữ phiên hiện tại; reset bước để test dùng lại mã.
    await prisma.user.update({ where: { id: a.id }, data: { twoFactorLastStep: null } });
    return secret;
  }

  const twoFa = (id: string) =>
    prisma.user.findUniqueOrThrow({
      where: { id },
      select: {
        twoFactorEnabledAt: true,
        twoFactorSecretEnc: true,
        twoFactorPendingSecretEnc: true,
        twoFactorLastStep: true,
        failedLoginCount: true,
      },
    });

  it('setup với userId của người khác trong body: chỉ secret chờ của người gọi được tạo', async () => {
    const aBefore = await twoFa(staffA.id);
    const res = await post('/me/2fa/setup', staffC.who, { password: PW, userId: staffA.id });
    expect(res.status).toBe(200);
    expect(await twoFa(staffA.id)).toEqual(aBefore);
    expect((await twoFa(staffC.id)).twoFactorPendingSecretEnc).not.toBeNull();
  });

  let secretA: Buffer;
  let secretB: Buffer;
  beforeAll(async () => {
    secretA = await enable(staffA);
    secretB = await enable(staffB);
  });

  it('disable/backup-codes bằng mã TOTP của người khác: bị từ chối (400), 2FA của cả hai giữ nguyên', async () => {
    const aBefore = await twoFa(staffA.id);
    expect(aBefore.twoFactorEnabledAt).not.toBeNull();
    const bBefore = await twoFa(staffB.id);

    // Mã của A không nằm trong cửa sổ hợp lệ của B (nếu trùng ngẫu nhiên thì bỏ qua, tránh flake).
    const win = new Set([-1, 0, 1].map((o) => codeFor(secretB, o)));
    const codeOfA = codeFor(secretA);
    if (!win.has(codeOfA)) {
      const bad = await post('/me/2fa/disable', staffB.who, {
        password: PW,
        code: codeOfA,
        userId: staffA.id,
      });
      expect(bad.status).toBe(400);
      expect(errOf(bad).code).toBe('TWO_FACTOR_INVALID');
      const regen = await post('/me/2fa/backup-codes', staffB.who, { password: PW, code: codeOfA });
      expect(regen.status).toBe(400);
      expect(JSON.stringify(regen.body)).not.toContain('backupCodes');
    }
    const aAfter = await twoFa(staffA.id);
    expect(aAfter.twoFactorEnabledAt).toEqual(aBefore.twoFactorEnabledAt);
    expect(aAfter.twoFactorSecretEnc).toBe(aBefore.twoFactorSecretEnc);
    expect(aAfter.twoFactorLastStep).toBe(aBefore.twoFactorLastStep);
    expect((await twoFa(staffB.id)).twoFactorEnabledAt).toEqual(bBefore.twoFactorEnabledAt);
  });

  it('bước 2 đăng nhập: challenge của A không hoàn tất được bằng mã TOTP của B; không có token/cookie', async () => {
    const l1 = await login(app, staffA.email);
    expect(l1.status).toBe(200);
    const challengeToken = dataOf(l1).challengeToken as string;
    expect(challengeToken).toBeTruthy();
    const win = new Set([-1, 0, 1].map((o) => codeFor(secretA, o)));
    const codeOfB = codeFor(secretB);
    if (!win.has(codeOfB)) {
      const bad = await request(app)
        .post(`${API}/auth/login/2fa`)
        .send({ challengeToken, code: codeOfB });
      expect(bad.status).toBe(401);
      expect(errOf(bad).code).toBe('TWO_FACTOR_INVALID');
      expect(JSON.stringify(bad.body)).not.toMatch(/accessToken|refresh/);
      expect(bad.headers['set-cookie']).toBeUndefined();
    }
    // challenge là bí mật ngẫu nhiên: đổi một ký tự -> không có phiên.
    const last = challengeToken.endsWith('A') ? 'B' : 'A';
    const forged = await request(app)
      .post(`${API}/auth/login/2fa`)
      .send({ challengeToken: `${challengeToken.slice(0, -1)}${last}`, code: codeFor(secretA) });
    expect(forged.status).toBe(401);
    expect(forged.headers['set-cookie']).toBeUndefined();
    expect(JSON.stringify(forged.body)).not.toMatch(/accessToken/);
  });

  it('POST /admin/users/:id/2fa/reset: STAFF/CUSTOMER -> 403, ẩn danh -> 401; 2FA của người kia còn nguyên', async () => {
    const before = await twoFa(staffA.id);
    const path = `${API}/admin/users/${staffA.id}/2fa/reset`;
    for (const [who, code] of [
      [staffB.who, 403],
      [bob.who, 403],
      [anon, 401],
    ] as const) {
      const res = await request(app)
        .post(path)
        .set(who.auth ?? {})
        .send({});
      expect(res.status).toBe(code);
      expect(Object.keys(res.body as object)).toEqual(['error']);
    }
    expect(await twoFa(staffA.id)).toEqual(before);
  });
});

describe('ghi chú nội bộ (D-071): khách không đọc/ghi, mọi response phía khách không chứa ghi chú', () => {
  it('CUSTOMER (kể cả chủ đơn) và người khác: GET/POST/DELETE ghi chú -> 403, không tạo/xóa', async () => {
    const created = await fx.call('post', `/admin/orders/${aliceBank.code}/notes`, staffA.who, {
      body: NOTE,
    });
    expect(created.status).toBe(201);
    const noteId = dataOf(created).id as string;
    const url = `/admin/orders/${aliceBank.code}/notes`;
    const count = () => prisma.orderNote.count({ where: { order: { code: aliceBank.code } } });
    const before = await count();
    for (const who of [alice.who, bob.who]) {
      const get = await fx.call('get', url, who);
      const post = await fx.call('post', url, who, { body: 'chen-ghi-chu' });
      const del = await fx.call('delete', `${url}/${noteId}`, who);
      for (const res of [get, post, del]) {
        expect(res.status).toBe(403);
        expect(JSON.stringify(res.body)).not.toContain(NOTE);
        expect(Object.keys(res.body as object)).toEqual(['error']);
      }
    }
    expect(await count()).toBe(before);
  });

  it('mọi route phía khách trả về đơn có ghi chú đều không chứa nội dung ghi chú', async () => {
    const seen: string[] = [];
    const push = (res: request.Response) => seen.push(res.text);
    push(await fx.call('get', `/orders/${aliceBank.code}`, alice.who));
    push(await fx.call('get', `/orders/${aliceBank.code}/bank-transfer`, alice.who));
    push(await fx.call('get', '/me/orders', alice.who));
    push(await fx.call('get', '/me/export', alice.who));
    push(await fx.call('get', `/orders/track?code=${aliceBank.code}&phone=${OWNER_PHONE}`, anon));
    const cancel = await fx.call('post', `/orders/${aliceBank.code}/cancel`, alice.who, {
      reason: 'test',
    });
    expect(cancel.status).toBe(200);
    push(cancel);
    // Phía staff thì có (đối chứng: ghi chú thật sự tồn tại).
    const staffView = await fx.call('get', `/admin/orders/${aliceBank.code}/notes`, staffB.who);
    expect(staffView.text).toContain(NOTE);
    expect(seen).toHaveLength(6);
    for (const [i, s] of seen.entries()) expect(s, `response #${i}`).not.toContain(NOTE);
  });
});

describe('in phiếu giao và xuất/nhập CSV (D-072, D-073): chỉ Staff/Admin theo contract', () => {
  it('GET /admin/orders/print: ẩn danh 401, CUSTOMER (kể cả chủ đơn) 403 không có dữ liệu; Staff 200 không có ghi chú', async () => {
    const url = `/admin/orders/print?codes=${aliceCod.code},${guestMomo.code}`;
    const before = await orderRow(aliceCod.code);
    expect((await fx.call('get', url, anon)).status).toBe(401);
    for (const who of [alice.who, bob.who]) {
      const res = await fx.call('get', url, who);
      expect(res.status).toBe(403);
      expect(Object.keys(res.body as object)).toEqual(['error']);
      expect(res.text).not.toContain(aliceCod.code);
    }
    const ok = await fx.call('get', url, staffA.who);
    expect(ok.status).toBe(200);
    expect(dataOf(ok).map((o: { code: string }) => o.code)).toEqual([
      aliceCod.code,
      guestMomo.code,
    ]);
    expect(ok.text).not.toContain(NOTE);
    expect((await orderRow(aliceCod.code)).updatedAt).toEqual(before.updatedAt);
  });

  it('CSV sản phẩm và xuất analytics (Admin): STAFF/CUSTOMER 403, ẩn danh 401, không có dữ liệu CSV', async () => {
    for (const path of ['/admin/products/export', '/admin/analytics/export?type=orders']) {
      expect((await fx.call('get', path, anon)).status, path).toBe(401);
      for (const who of [alice.who, staffA.who]) {
        const res = await fx.call('get', path, who);
        expect(res.status, path).toBe(403);
        expect(res.headers['content-type']).toMatch(/application\/json/);
        expect(res.headers['content-disposition']).toBeUndefined();
        expect(res.text).not.toMatch(/product_slug|variant_sku/);
      }
    }
  });

  it('nhập CSV (preview/commit): STAFF/CUSTOMER bị 403 và không tạo sản phẩm nào', async () => {
    const before = await prisma.product.count();
    const csv = 'product_slug,product_name\ntw6i-xam-nhap,Xâm nhập\n';
    for (const path of ['preview', 'commit?fingerprint=abc&filename=a.csv']) {
      for (const who of [alice.who, staffA.who]) {
        const res = await request(app)
          .post(`${API}/admin/products/import/${path}`)
          .set(who.auth!)
          .set('Content-Type', 'text/csv')
          .send(csv);
        expect(res.status, path).toBe(403);
        expect(Object.keys(res.body as object)).toEqual(['error']);
      }
      expect(
        (
          await request(app)
            .post(`${API}/admin/products/import/${path}`)
            .set('Content-Type', 'text/csv')
            .send(csv)
        ).status,
      ).toBe(401);
    }
    expect(await prisma.product.count()).toBe(before);
    expect(await prisma.product.count({ where: { slug: 'tw6i-xam-nhap' } })).toBe(0);
  });
});
