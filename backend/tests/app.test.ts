import express from 'express';
import request from 'supertest';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createApp, redactUrlForLog } from '../src/app.js';
import { AppError } from '../src/lib/errors.js';
import { prisma } from '../src/lib/prisma.js';
import { asyncHandler } from '../src/lib/asyncHandler.js';
import { errorHandler } from '../src/middlewares/errorHandler.js';
import { notFound } from '../src/middlewares/notFound.js';
import { requestId } from '../src/middlewares/requestId.js';
import { validate } from '../src/middlewares/validate.js';

const app = createApp();

afterAll(async () => {
  await prisma.$disconnect();
});

describe('GET /api/v1/health', () => {
  it('trả 200 đúng contract khi DB hoạt động', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'ok', db: 'up', version: '0.1.0' });
    expect(typeof res.body.data.uptimeSec).toBe('number');
    expect(new Date(res.body.data.time).toISOString()).toBe(res.body.data.time);
  });

  it('không bị rate limit chung', async () => {
    for (let i = 0; i < 5; i++) {
      const res = await request(app).get('/api/v1/health');
      expect(res.status).toBe(200);
      expect(res.headers['ratelimit-limit']).toBeUndefined();
    }
  });
});

describe('X-Request-Id', () => {
  it('luôn có trong response', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('dùng lại id hợp lệ client gửi, thay id không hợp lệ', async () => {
    const ok = await request(app).get('/api/v1/health').set('X-Request-Id', 'client-req-12345');
    expect(ok.headers['x-request-id']).toBe('client-req-12345');
    const bad = await request(app).get('/api/v1/health').set('X-Request-Id', 'x"<script>');
    expect(bad.headers['x-request-id']).not.toBe('x"<script>');
    expect(bad.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('route không tồn tại', () => {
  it('trả 404 NOT_FOUND đúng format và vẫn có X-Request-Id', async () => {
    const res = await request(app).get('/api/v1/khong-ton-tai');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: { code: 'NOT_FOUND', message: expect.any(String) },
    });
    expect(res.headers['x-request-id']).toBeTruthy();
  });
});

describe('CORS', () => {
  it('cho origin trong whitelist kèm credentials, không cho origin lạ', async () => {
    const ok = await request(app).get('/api/v1/health').set('Origin', 'http://localhost:3000');
    expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(ok.headers['access-control-allow-credentials']).toBe('true');
    const bad = await request(app).get('/api/v1/health').set('Origin', 'http://evil.example');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('errorHandler (app thử nghiệm)', () => {
  const t = express();
  t.use(requestId);
  t.use(express.json({ limit: '100kb' }));
  t.post(
    '/validate',
    validate(
      z.object({ email: z.email('Email không đúng định dạng'), qty: z.number().int().min(1) }),
    ),
    (_req, res) => {
      res.json({ data: 'ok' });
    },
  );
  t.get('/app-error', () => {
    throw new AppError(409, 'OUT_OF_STOCK', 'Không đủ tồn kho', { items: [] });
  });
  t.get(
    '/boom',
    asyncHandler(async () => {
      throw new Error('chi tiết nội bộ bí mật');
    }),
  );
  t.use(notFound);
  t.use(errorHandler);

  it('ZodError -> 400 VALIDATION_ERROR kèm details[{field,message}]', async () => {
    const res = await request(t).post('/validate').send({ email: 'abc', qty: 0 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.message).toBe('Dữ liệu không hợp lệ');
    const fields = res.body.error.details.map((d: { field: string }) => d.field).sort();
    expect(fields).toEqual(['email', 'qty']);
    expect(res.body.error.details[0]).toHaveProperty('message');
  });

  it('hợp lệ thì đi tiếp', async () => {
    const res = await request(t).post('/validate').send({ email: 'a@b.vn', qty: 2 });
    expect(res.status).toBe(200);
  });

  it('JSON hỏng -> 400 VALIDATION_ERROR', async () => {
    const res = await request(t)
      .post('/validate')
      .set('Content-Type', 'application/json')
      .send('{"email":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('AppError giữ nguyên status/code/details', async () => {
    const res = await request(t).get('/app-error');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: { code: 'OUT_OF_STOCK', message: 'Không đủ tồn kho', details: { items: [] } },
    });
  });

  it('lỗi lạ -> 500 INTERNAL_ERROR, không lộ chi tiết/stack', async () => {
    const res = await request(t).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('bí mật');
    expect(JSON.stringify(res.body)).not.toContain('at ');
  });
});

describe('rate limit chung', () => {
  it('vượt 100 req/phút -> 429 RATE_LIMITED + Retry-After', async () => {
    const limited = createApp();
    let last = await request(limited).get('/api/v1/x');
    for (let i = 0; i < 100; i++) last = await request(limited).get('/api/v1/x');
    expect(last.status).toBe(429);
    expect(last.body.error.code).toBe('RATE_LIMITED');
    expect(Number(last.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('health khi DB lỗi', () => {
  it('trả 503 SERVICE_UNAVAILABLE', async () => {
    const spy = vi.spyOn(prisma, '$queryRaw').mockRejectedValueOnce(new Error('db down'));
    const res = await request(app).get('/api/v1/health');
    spy.mockRestore();
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
  });
});

describe('redactUrlForLog', () => {
  it('ẩn query của /payments/* (chữ ký VNPay), giữ nguyên URL khác', () => {
    expect(redactUrlForLog('/api/v1/payments/vnpay/ipn?vnp_SecureHash=abc&vnp_Amount=1')).toBe(
      '/api/v1/payments/vnpay/ipn?[REDACTED]',
    );
    expect(redactUrlForLog('/api/v1/payments/vnpay/ipn')).toBe('/api/v1/payments/vnpay/ipn');
    expect(redactUrlForLog('/api/v1/products?q=a')).toBe('/api/v1/products?q=a');
    expect(redactUrlForLog(undefined)).toBeUndefined();
  });

  it('PH-05: che giá trị phone/code của /orders/track nhưng giữ tên tham số', () => {
    expect(redactUrlForLog('/api/v1/orders/track?code=BB-261110-K7QP&phone=0901234567')).toBe(
      '/api/v1/orders/track?code=[REDACTED]&phone=[REDACTED]',
    );
  });

  it('PH-05: che email, token, chữ ký, sessionId ở MỌI path; tham số khác giữ nguyên', () => {
    expect(redactUrlForLog('/api/v1/x?email=a%40b.c&page=2')).toBe(
      '/api/v1/x?email=[REDACTED]&page=2',
    );
    expect(redactUrlForLog('/api/v1/auth/verify?token=abc123&next=/')).toBe(
      '/api/v1/auth/verify?token=[REDACTED]&next=/',
    );
    expect(redactUrlForLog('/api/v1/y?refreshToken=r&access_token=a&challengeToken=c')).toBe(
      '/api/v1/y?refreshToken=[REDACTED]&access_token=[REDACTED]&challengeToken=[REDACTED]',
    );
    expect(redactUrlForLog('/api/v1/z?signature=s1&sig=s2&vnp_SecureHash=h&Signature=s3')).toBe(
      '/api/v1/z?signature=[REDACTED]&sig=[REDACTED]&vnp_SecureHash=[REDACTED]&Signature=[REDACTED]',
    );
    expect(redactUrlForLog('/api/v1/z?sessionId=cs_test_1&session_id=cs_test_2')).toBe(
      '/api/v1/z?sessionId=[REDACTED]&session_id=[REDACTED]',
    );
    expect(redactUrlForLog('/api/v1/z?password=hunter2&secret=s&apiSecret=t')).toBe(
      '/api/v1/z?password=[REDACTED]&secret=[REDACTED]&apiSecret=[REDACTED]',
    );
  });

  it('PH-05: tên tham số viết hoa/mã hóa phần trăm/lặp đều bị che; tham số không giá trị giữ nguyên', () => {
    expect(redactUrlForLog('/a?PHONE=1&Phone=2&%70hone=3')).toBe(
      '/a?PHONE=[REDACTED]&Phone=[REDACTED]&%70hone=[REDACTED]',
    );
    expect(redactUrlForLog('/a?phone=1&phone=2')).toBe('/a?phone=[REDACTED]&phone=[REDACTED]');
    expect(redactUrlForLog('/a?flag&q=1')).toBe('/a?flag&q=1');
    expect(redactUrlForLog('/a?')).toBe('/a?');
    expect(redactUrlForLog('/a?%E0%A4%A=1&email=x')).toBe('/a?%E0%A4%A=1&email=[REDACTED]');
  });

  it('PH-05: không che tham số thường (q, page, sort, slug, categoryId)', () => {
    const url = '/api/v1/products?q=ca+phe&page=2&sort=price&category=hat&minPrice=1000';
    expect(redactUrlForLog(url)).toBe(url);
  });

  it('PH-05: giá trị chứa & được mã hóa không làm lộ phần sau; fragment được giữ', () => {
    expect(redactUrlForLog('/a?phone=090%261&q=1#top')).toBe('/a?phone=[REDACTED]&q=1#top');
  });
});
