import { Writable } from 'node:stream';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../src/lib/logger.js';
import { scrubText, serializeErrForLog } from '../src/lib/logSafe.js';
import { errorHandler } from '../src/middlewares/errorHandler.js';

/** D-096 (T-50, V16.2.5): log lỗi không chứa giá trị người dùng; response 500 không lộ chi tiết nội bộ. */

const EMAIL = 'nguoi.dung.that@example.com';
const PHONE = '0901234567';

class FakePrismaValidationError extends Error {
  clientVersion = '7.10.1';
  constructor() {
    super(
      `Invalid \`prisma.user.create()\` invocation:\n{ data: { email: "${EMAIL}", phone: "${PHONE}" } }\nArgument x is missing.`,
    );
    this.name = 'PrismaClientValidationError';
  }
}

class FakePrismaKnownError extends Error {
  clientVersion = '7.10.1';
  code = 'P2002';
  meta = {
    modelName: 'User',
    target: ['email'],
    value: EMAIL,
    driverAdapterError: { cause: EMAIL },
  };
  constructor() {
    super(`Unique constraint failed on the fields: (\`email\`) for ${EMAIL}`);
    this.name = 'PrismaClientKnownRequestError';
  }
}

function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb) {
      lines.push(chunk.toString('utf8'));
      cb();
    },
  });
  return { lines, logger: createLogger(stream, 'info') };
}

describe('serializeErrForLog', () => {
  it('lỗi Prisma validation: chỉ tên, không có tham số truy vấn', () => {
    const out = JSON.stringify(serializeErrForLog(new FakePrismaValidationError()));
    expect(out).not.toContain(EMAIL);
    expect(out).not.toContain(PHONE);
    expect(out).toContain('PrismaClientValidationError');
  });

  it('lỗi Prisma known: giữ mã và cột, bỏ giá trị', () => {
    const out = serializeErrForLog(new FakePrismaKnownError()) as Record<string, unknown>;
    const json = JSON.stringify(out);
    expect(json).not.toContain(EMAIL);
    expect(out.code).toBe('P2002');
    expect(out.meta).toEqual({ modelName: 'User', target: ['email'] });
  });

  it('lỗi thường: che email và dãy số dài, vẫn giữ phần còn lại', () => {
    const out = serializeErrForLog(new Error(`Không gửi được tới ${EMAIL} (sdt 84901234567)`)) as {
      message: string;
    };
    expect(out.message).toBe('Không gửi được tới [email] (sdt [digits])');
  });

  it('stack chỉ còn các frame, không còn dòng message; cause được tóm tắt cùng quy tắc', () => {
    const err = new Error(`lỗi ${EMAIL}`, { cause: new FakePrismaValidationError() });
    const json = JSON.stringify(serializeErrForLog(err));
    expect(json).not.toContain(EMAIL);
    expect(json).toContain('"cause"');
  });

  it('giá trị không phải Error giữ nguyên; scrubText cắt chuỗi quá dài', () => {
    const summary = { type: 'X', code: 'EAUTH' };
    expect(serializeErrForLog(summary)).toBe(summary);
    expect(scrubText('a'.repeat(1000)).length).toBeLessThan(400);
  });
});

describe('logger thật và errorHandler', () => {
  it('logger.error({ err }) không ghi email/SĐT từ lỗi Prisma', () => {
    const { lines, logger } = capture();
    logger.error({ err: new FakePrismaValidationError() }, 'Lỗi');
    logger.error({ err: new FakePrismaKnownError(), requestId: 'r1' }, 'Lỗi');
    const all = lines.join('');
    expect(all).not.toContain(EMAIL);
    expect(all).not.toContain(PHONE);
    expect(all).toContain('P2002');
  });

  it('500 từ lỗi Prisma: response chỉ có mã chung, không lộ chi tiết nội bộ', async () => {
    const app = express();
    app.get('/boom', () => {
      throw new FakePrismaValidationError();
    });
    app.use(errorHandler);
    const res = await request(app).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Đã có lỗi xảy ra, vui lòng thử lại sau' },
    });
    expect(res.text).not.toContain(EMAIL);
    expect(res.text).not.toMatch(/prisma/i);
  });
});
