import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { env, parseEnv, sessionTtlToMs } from '../src/config/env.js';
import { prisma } from '../src/lib/prisma.js';
import { API, bearer, emailOf, refreshWith, registerUser, rtOf } from './authHelpers.js';

/** D-091 (PH-02): trần tuyệt đối của chuỗi refresh token (SESSION_ABSOLUTE_TTL). Thời gian giả lập bằng cách lùi mốc trong DB, không ngủ. */

const app = createApp({ generalRateLimit: 100_000, authRateLimit: 100_000 });
const DAY = 86_400_000;
const ORIGINAL_TTL = env.sessionAbsoluteTtlMs;
const em = (k: string) => emailOf(`abs-${k}`);

const cleanup = () => prisma.user.deleteMany({ where: { email: { startsWith: 'tm2a-abs-' } } });
beforeAll(cleanup);
afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});
afterEach(() => {
  env.sessionAbsoluteTtlMs = ORIGINAL_TTL;
});

/** Lùi thời điểm tạo chuỗi của user `ageDays` ngày (giữ expiresAt của token ở tương lai). */
const ageFamily = (userId: string, ageDays: number) =>
  prisma.refreshToken.updateMany({
    where: { userId },
    data: { familyCreatedAt: new Date(Date.now() - ageDays * DAY) },
  });

describe('SESSION_ABSOLUTE_TTL', () => {
  it('mặc định 30 ngày; token đăng nhập có familyCreatedAt = lúc đăng nhập và hạn = 7 ngày', async () => {
    expect(ORIGINAL_TTL).toBe(30 * DAY);
    const before = Date.now();
    const u = await registerUser(app, em('basic'));
    const row = await prisma.refreshToken.findFirstOrThrow({ where: { userId: u.userId } });
    expect(row.familyCreatedAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(row.familyCreatedAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeCloseTo(7 * DAY, -4);
  });

  it('xoay vòng giữ nguyên familyCreatedAt qua nhiều lần', async () => {
    const u = await registerUser(app, em('rotate'));
    await ageFamily(u.userId, 10);
    const created = (await prisma.refreshToken.findFirstOrThrow({ where: { userId: u.userId } }))
      .familyCreatedAt;
    let rt = u.rt;
    for (let i = 0; i < 3; i++) {
      const r = await refreshWith(app, rt);
      expect(r.status).toBe(200);
      rt = rtOf(r);
    }
    const rows = await prisma.refreshToken.findMany({ where: { userId: u.userId } });
    expect(rows).toHaveLength(4);
    for (const r of rows) expect(r.familyCreatedAt.getTime()).toBe(created.getTime());
  });

  it('chuỗi còn hạn (29 ngày tuổi) vẫn xoay vòng được; hạn token bị chặn ở mốc tuyệt đối (còn ~1 ngày)', async () => {
    const u = await registerUser(app, em('alive'));
    await ageFamily(u.userId, 29);
    const r = await refreshWith(app, u.rt);
    expect(r.status).toBe(200);
    const next = await prisma.refreshToken.findFirstOrThrow({
      where: { userId: u.userId, revokedAt: null },
    });
    const deadline = next.familyCreatedAt.getTime() + 30 * DAY;
    expect(next.expiresAt.getTime()).toBe(deadline);
    expect(deadline - Date.now()).toBeGreaterThan(0.9 * DAY);
    expect(deadline - Date.now()).toBeLessThan(1.1 * DAY);
    // access token mới dùng được
    const access = (r.body as { data: { accessToken: string } }).data.accessToken;
    expect((await request(app).get(`${API}/me`).set(bearer(access))).status).toBe(200);
  });

  it('chuỗi quá 30 ngày: refresh -> 401 INVALID_REFRESH_TOKEN, cookie bị xóa, cả chuỗi bị thu hồi, access token cũ vô hiệu', async () => {
    const u = await registerUser(app, em('expired'));
    await ageFamily(u.userId, 31);
    const r = await refreshWith(app, u.rt);
    expect(r.status).toBe(401);
    expect((r.body as { error: { code: string } }).error.code).toBe('INVALID_REFRESH_TOKEN');
    const cookie = (r.headers['set-cookie'] as unknown as string[] | undefined)?.find((c) =>
      c.startsWith('bb_rt='),
    );
    expect(cookie).toMatch(/^bb_rt=;/);
    const rows = await prisma.refreshToken.findMany({ where: { userId: u.userId } });
    expect(rows.every((x) => x.revokedAt !== null)).toBe(true);
    // access token của chuỗi này mất hiệu lực ngay
    expect((await request(app).get(`${API}/me`).set(bearer(u.accessToken))).status).toBe(401);
    // không sinh token mới
    expect(rows).toHaveLength(1);
  });

  it('đúng mốc: tuổi = hạn thì bị từ chối; thiếu 1 giây thì còn xoay được', async () => {
    const edge = await registerUser(app, em('edge'));
    await prisma.refreshToken.updateMany({
      where: { userId: edge.userId },
      data: { familyCreatedAt: new Date(Date.now() - 30 * DAY) },
    });
    expect((await refreshWith(app, edge.rt)).status).toBe(401);

    const near = await registerUser(app, em('near'));
    await prisma.refreshToken.updateMany({
      where: { userId: near.userId },
      data: { familyCreatedAt: new Date(Date.now() - 30 * DAY + 60_000) },
    });
    expect((await refreshWith(app, near.rt)).status).toBe(200);
  });

  it('cấu hình ngắn hơn (1 giờ) được áp dụng: chuỗi 2 giờ tuổi bị từ chối', async () => {
    env.sessionAbsoluteTtlMs = 3_600_000;
    const u = await registerUser(app, em('short'));
    // token đăng nhập mới bị chặn hạn ở 1 giờ
    const row = await prisma.refreshToken.findFirstOrThrow({ where: { userId: u.userId } });
    expect(row.expiresAt.getTime() - row.familyCreatedAt.getTime()).toBe(3_600_000);
    await ageFamily(u.userId, 2 / 24);
    expect((await refreshWith(app, u.rt)).status).toBe(401);
  });

  it('dòng cũ trước migration (familyCreatedAt = mốc backfill) vẫn xoay được khi còn hạn', async () => {
    const u = await registerUser(app, em('legacy'));
    // mô phỏng backfill: chuỗi tạo 5 ngày trước, token chưa được giới hạn theo mốc tuyệt đối
    await ageFamily(u.userId, 5);
    const r = await refreshWith(app, u.rt);
    expect(r.status).toBe(200);
  });
});

describe('parseEnv: SESSION_ABSOLUTE_TTL', () => {
  const base = {
    DATABASE_URL: 'x',
    JWT_ACCESS_SECRET: 'Zq7' + 'k9'.repeat(20),
  } as NodeJS.ProcessEnv;

  function rejected(source: NodeJS.ProcessEnv): string {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('exit');
    }) as never);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(() => parseEnv(source)).toThrow('exit');
      return String(err.mock.calls[0]?.[0] ?? '');
    } finally {
      exit.mockRestore();
      err.mockRestore();
    }
  }

  it('mặc định 30d = 30 ngày; chấp nhận m/h/d', () => {
    expect(parseEnv({ ...base }).sessionAbsoluteTtlMs).toBe(30 * DAY);
    expect(parseEnv({ ...base, SESSION_ABSOLUTE_TTL: '12h' }).sessionAbsoluteTtlMs).toBe(
      12 * 3_600_000,
    );
    expect(parseEnv({ ...base, SESSION_ABSOLUTE_TTL: '90m' }).sessionAbsoluteTtlMs).toBe(
      90 * 60_000,
    );
    expect(sessionTtlToMs('7d')).toBe(7 * DAY);
  });

  it('định dạng sai, 0, âm -> lỗi nêu tên biến', () => {
    for (const v of ['30', 'abc', '0d', '-1d', '1.5d', '30s', 'd']) {
      expect(rejected({ ...base, SESSION_ABSOLUTE_TTL: v })).toContain('SESSION_ABSOLUTE_TTL');
    }
    expect(() => sessionTtlToMs('xyz')).toThrow('SESSION_ABSOLUTE_TTL');
  });

  it('AUTH_AUDIT_RETENTION_DAYS: mặc định 90, 0 hợp lệ, sai -> lỗi', () => {
    expect(parseEnv({ ...base }).AUTH_AUDIT_RETENTION_DAYS).toBe(90);
    expect(parseEnv({ ...base, AUTH_AUDIT_RETENTION_DAYS: '0' }).AUTH_AUDIT_RETENTION_DAYS).toBe(0);
    expect(parseEnv({ ...base, AUTH_AUDIT_RETENTION_DAYS: '3650' }).AUTH_AUDIT_RETENTION_DAYS).toBe(
      3650,
    );
    for (const v of ['-1', '1.5', 'abc', '3651']) {
      expect(rejected({ ...base, AUTH_AUDIT_RETENTION_DAYS: v })).toContain(
        'AUTH_AUDIT_RETENTION_DAYS',
      );
    }
  });
});
