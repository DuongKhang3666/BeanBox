import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import {
  AUTH_AUDIT_CLEANUP_LOCK_KEY,
  runAuthAuditCleanupOnce,
} from '../src/jobs/authAuditCleanup.js';
import { prisma } from '../src/lib/prisma.js';
import {
  API,
  PW,
  bearer,
  clearTestOutbox,
  emailOf,
  login,
  refreshWith,
  registerUser,
  tokenFromMail,
  waitForMail,
} from './authHelpers.js';

/** D-089: sự kiện xác thực vào AuditLog (api-contract §12.0). */

const app = createApp({ generalRateLimit: 100_000, authRateLimit: 100_000 });
const em = (k: string) => emailOf(`aud-${k}`);
const NEW_PW = 'Arabica-Rang-Moi-77';

type Role = 'CUSTOMER' | 'STAFF' | 'ADMIN';

async function mk(key: string, role: Role = 'CUSTOMER') {
  const email = em(key);
  const r = await registerUser(app, email);
  expect(r.res.status).toBe(201);
  if (role !== 'CUSTOMER') await prisma.user.update({ where: { id: r.userId }, data: { role } });
  return { email, id: r.userId, token: r.accessToken, rt: r.rt };
}

const authRows = (userId: string, action?: string) =>
  prisma.auditLog.findMany({
    where: { entityId: userId, action: action ?? { startsWith: 'auth.' } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
const countAuth = () => prisma.auditLog.count({ where: { action: { startsWith: 'auth.' } } });

/** Bản ghi không được chứa mật khẩu, token hay email nhập vào. */
function expectNoSecrets(rows: unknown, extra: string[] = []) {
  const json = JSON.stringify(rows);
  for (const secret of [PW, NEW_PW, 'Sai-mat-khau-1', 'tm2a-aud-', '@example.test', ...extra]) {
    expect(json).not.toContain(secret);
  }
}

const cleanup = async () => {
  const users = await prisma.user.findMany({
    where: { email: { startsWith: 'tm2a-aud-' } },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  await prisma.auditLog.deleteMany({
    where: { OR: [{ actorId: { in: ids } }, { entityId: { in: ids } }] },
  });
  await prisma.auditLog.deleteMany({ where: { entityId: { startsWith: 'tm2a-aud-' } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
};

beforeAll(cleanup);
afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});

describe('đăng nhập sai và khóa tài khoản', () => {
  it('sai mật khẩu của user thật: ghi auth.login.failed có ip, không chứa mật khẩu/email', async () => {
    const u = await mk('fail1');
    const r = await login(app, u.email, 'Sai-mat-khau-1');
    expect(r.status).toBe(401);
    const rows = await authRows(u.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'auth.login.failed',
      entity: 'User',
      entityId: u.id,
      actorId: u.id,
      diff: { failedLoginCount: [0, 1] },
    });
    expect(rows[0]!.ip).toBeTruthy();
    expectNoSecrets(rows);
  });

  it('email không tồn tại (hoặc tài khoản đã xóa): KHÔNG ghi audit, response vẫn như cũ', async () => {
    const before = await countAuth();
    const r = await login(app, em('khong-ton-tai'), 'Sai-mat-khau-1');
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(await countAuth()).toBe(before);

    const gone = await mk('deleted');
    await prisma.user.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
    const r2 = await login(app, gone.email, 'Sai-mat-khau-1');
    expect(r2.status).toBe(401);
    expect(await countAuth()).toBe(before);
  });

  it('5 lần sai: 5 auth.login.failed + 1 auth.account.locked (lockedUntil); lần bị chặn không ghi thêm', async () => {
    const u = await mk('lock1');
    for (let i = 0; i < 5; i++)
      expect((await login(app, u.email, 'Sai-mat-khau-1')).status).toBe(401);
    const rows = await authRows(u.id);
    expect(rows.map((r) => r.action)).toEqual([
      'auth.login.failed',
      'auth.login.failed',
      'auth.login.failed',
      'auth.login.failed',
      'auth.login.failed',
      'auth.account.locked',
    ]);
    expect(
      rows.slice(0, 5).map((r) => (r.diff as { failedLoginCount: number[] }).failedLoginCount),
    ).toEqual([
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
    ]);
    const locked = rows[5]!;
    const until = (locked.diff as { lockedUntil: [null, string] }).lockedUntil[1];
    const u2 = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(new Date(until).getTime()).toBe(u2.lockedUntil!.getTime());
    expect(locked.ip).toBeTruthy();
    expectNoSecrets(rows);

    // đang khóa: đăng nhập (kể cả đúng mật khẩu) bị chặn và KHÔNG ghi thêm audit (tránh bị làm phình bảng)
    expect((await login(app, u.email, PW)).status).toBe(403);
    expect((await login(app, u.email, 'Sai-mat-khau-1')).status).toBe(403);
    expect(await authRows(u.id)).toHaveLength(6);
  });
});

describe('đăng nhập thành công', () => {
  it('khách (CUSTOMER) không ghi; STAFF và ADMIN ghi auth.login.succeeded kèm ip', async () => {
    const cust = await mk('ok-cust');
    const staff = await mk('ok-staff', 'STAFF');
    const admin = await mk('ok-admin', 'ADMIN');
    for (const u of [cust, staff, admin]) expect((await login(app, u.email)).status).toBe(200);

    expect(await authRows(cust.id)).toHaveLength(0);
    for (const u of [staff, admin]) {
      const rows = await authRows(u.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        action: 'auth.login.succeeded',
        entity: 'User',
        entityId: u.id,
        actorId: u.id,
        diff: { method: [null, 'password'] },
      });
      expect(rows[0]!.ip).toBeTruthy();
      expectNoSecrets(rows);
    }
  });
});

describe('đặt lại và đổi mật khẩu', () => {
  it('reset-password hoàn tất: auth.password.reset, không chứa token/mật khẩu', async () => {
    const u = await mk('reset1');
    clearTestOutbox();
    expect(
      (await request(app).post(`${API}/auth/forgot-password`).send({ email: u.email })).status,
    ).toBe(200);
    const token = tokenFromMail((await waitForMail(u.email)).text);
    // yêu cầu quên mật khẩu chưa phải sự kiện ghi audit
    expect(await authRows(u.id)).toHaveLength(0);
    const r = await request(app)
      .post(`${API}/auth/reset-password`)
      .send({ token, newPassword: NEW_PW });
    expect(r.status).toBe(200);
    const rows = await authRows(u.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'auth.password.reset',
      entity: 'User',
      entityId: u.id,
      diff: { revokedTokens: [null, 1] },
    });
    expect(rows[0]!.ip).toBeTruthy();
    expectNoSecrets(rows, [token]);
  });

  it('reset thất bại (mật khẩu trùng email hoặc phổ biến): không ghi audit và không tiêu thụ token', async () => {
    const u = await mk('reset2');
    clearTestOutbox();
    await request(app).post(`${API}/auth/forgot-password`).send({ email: u.email });
    const token = tokenFromMail((await waitForMail(u.email)).text);
    const same = await request(app)
      .post(`${API}/auth/reset-password`)
      .send({ token, newPassword: 'tm2a-aud-reset2' });
    expect(same.status).toBe(400);
    expect(same.body.error.code).toBe('VALIDATION_ERROR');
    expect(same.body.error.details).toEqual([
      { field: 'newPassword', message: 'Mật khẩu không được trùng với email của bạn' },
    ]);
    const common = await request(app)
      .post(`${API}/auth/reset-password`)
      .send({ token, newPassword: 'Password123' });
    expect(common.status).toBe(400);
    expect(common.body.error.details).toEqual([
      { field: 'newPassword', message: 'Mật khẩu này quá phổ biến, hãy chọn mật khẩu khác' },
    ]);
    expect(await authRows(u.id)).toHaveLength(0);
    // token còn dùng được sau các lần bị từ chối
    const ok = await request(app)
      .post(`${API}/auth/reset-password`)
      .send({ token, newPassword: NEW_PW });
    expect(ok.status).toBe(200);
  });

  it('change-password: auth.password.changed; sai mật khẩu hiện tại hoặc trùng email thì không ghi', async () => {
    const u = await mk('chg1');
    const post = (body: Record<string, unknown>) =>
      request(app).post(`${API}/auth/change-password`).set(bearer(u.token)).send(body);
    expect((await post({ currentPassword: 'Sai-mat-khau-1', newPassword: NEW_PW })).status).toBe(
      400,
    );
    const same = await post({ currentPassword: PW, newPassword: 'TM2A-AUD-CHG1' });
    expect(same.status).toBe(400);
    expect(same.body.error.details).toEqual([
      { field: 'newPassword', message: 'Mật khẩu không được trùng với email của bạn' },
    ]);
    expect(await authRows(u.id)).toHaveLength(0);

    expect((await post({ currentPassword: PW, newPassword: NEW_PW })).status).toBe(204);
    const rows = await authRows(u.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'auth.password.changed',
      entity: 'User',
      entityId: u.id,
      actorId: u.id,
    });
    expect(rows[0]!.ip).toBeTruthy();
    expectNoSecrets(rows);
  });
});

describe('dùng lại refresh token', () => {
  it('token đã xoay bị dùng lại: auth.refresh.reuse_detected (familyId, số token thu hồi), không chứa token', async () => {
    const u = await mk('reuse1');
    const rotated = await refreshWith(app, u.rt);
    expect(rotated.status).toBe(200);
    const again = await refreshWith(app, u.rt); // token cũ
    expect(again.status).toBe(401);
    const rows = await authRows(u.id);
    expect(rows).toHaveLength(1);
    const family = (await prisma.refreshToken.findFirstOrThrow({ where: { userId: u.id } }))
      .familyId;
    expect(rows[0]).toMatchObject({
      action: 'auth.refresh.reuse_detected',
      entity: 'User',
      entityId: u.id,
      diff: { familyId: [null, family], reason: [null, 'reuse'], revokedTokens: [null, 1] },
    });
    expect(rows[0]!.ip).toBeTruthy();
    expectNoSecrets(rows, [u.rt!]);
  });

  it('refresh hợp lệ không ghi audit', async () => {
    const u = await mk('reuse2');
    expect((await refreshWith(app, u.rt)).status).toBe(200);
    expect(await authRows(u.id)).toHaveLength(0);
  });
});

describe('job dọn audit xác thực (D-089)', () => {
  // Thời gian cố định, không phụ thuộc đồng hồ thật.
  const NOW = new Date('2026-12-04T03:00:00.000Z');
  const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);
  const TAG = 'tm2a-aud-job';

  const seed = async (action: string, createdAt: Date) =>
    (
      await prisma.auditLog.create({
        data: { action, entity: 'User', entityId: `${TAG}-${action}`, createdAt },
        select: { id: true },
      })
    ).id;

  it('chỉ xóa auth.* quá hạn; giữ auth.* còn hạn và mọi audit thao tác khác', async () => {
    const oldFailed = await seed('auth.login.failed', daysAgo(91));
    const oldLocked = await seed('auth.account.locked', daysAgo(400));
    const oldReuse = await seed('auth.refresh.reuse_detected', daysAgo(120));
    const edge = await seed('auth.password.reset', daysAgo(90)); // đúng 90 ngày: chưa quá hạn
    const fresh = await seed('auth.login.succeeded', daysAgo(10));
    const adminOld = await seed('product.update', daysAgo(500));
    const twoFaOld = await seed('user.2fa.enable', daysAgo(500));
    const lookalike = await seed('authx.something', daysAgo(500)); // không bắt đầu bằng "auth."

    const r = await runAuthAuditCleanupOnce(NOW, 90);
    expect(r).toEqual({ skipped: false, deleted: 3 });

    const left = await prisma.auditLog.findMany({
      where: {
        id: { in: [oldFailed, oldLocked, oldReuse, edge, fresh, adminOld, twoFaOld, lookalike] },
      },
      select: { id: true },
    });
    expect(new Set(left.map((x) => x.id))).toEqual(
      new Set([edge, fresh, adminOld, twoFaOld, lookalike]),
    );

    // chạy lại ngay: không còn gì để xóa
    expect(await runAuthAuditCleanupOnce(NOW, 90)).toEqual({ skipped: false, deleted: 0 });
  });

  it('retentionDays = 0 là tắt: không xóa gì', async () => {
    const old = await seed('auth.login.failed', daysAgo(5000));
    expect(await runAuthAuditCleanupOnce(NOW, 0)).toEqual({ skipped: true });
    expect(await prisma.auditLog.count({ where: { id: old } })).toBe(1);
  });

  it('retentionDays ngắn hơn: xóa theo đúng mốc', async () => {
    const a = await seed('auth.login.failed', daysAgo(8));
    const b = await seed('auth.login.failed', daysAgo(6));
    const r = await runAuthAuditCleanupOnce(NOW, 7);
    expect(r.skipped).toBe(false);
    expect(await prisma.auditLog.count({ where: { id: a } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { id: b } })).toBe(1);
  });

  it('instance khác đang giữ khóa advisory thì bỏ qua và không xóa', async () => {
    const old = await seed('auth.login.failed', daysAgo(1000));
    await prisma.$transaction(async (tx) => {
      const held = await tx.$queryRaw<Array<{ locked: boolean }>>`
        SELECT pg_try_advisory_xact_lock(${AUTH_AUDIT_CLEANUP_LOCK_KEY}::bigint) AS locked`;
      expect(held[0]?.locked).toBe(true);
      expect(await runAuthAuditCleanupOnce(NOW, 90)).toEqual({ skipped: true });
    });
    expect(await prisma.auditLog.count({ where: { id: old } })).toBe(1);
    await runAuthAuditCleanupOnce(NOW, 90);
    expect(await prisma.auditLog.count({ where: { id: old } })).toBe(0);
  });
});
