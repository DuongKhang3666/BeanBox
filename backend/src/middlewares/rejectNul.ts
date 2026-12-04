import type { RequestHandler } from 'express';
import { AppError } from '../lib/errors.js';

/**
 * D-095 (fuzz API): ký tự NUL (U+0000) trong chuỗi không lưu được ở PostgreSQL (`invalid byte sequence ... 0x00`)
 * và làm Prisma ném lỗi 500. Không có đầu vào hợp lệ nào cần NUL, nên từ chối sớm bằng 400 `VALIDATION_ERROR` ở
 * đường dẫn (`%00`), query và body JSON (cả khóa lẫn giá trị); `details[0].field` là đường dẫn tới giá trị
 * (`message`, `items.0.note`, `query.q`, `path`). Body thô (Buffer, webhook Stripe) được bỏ qua.
 */
const MAX_DEPTH = 64;
const NUL = '\u0000';

/** Trả đường dẫn tới giá trị/khóa đầu tiên chứa NUL, hoặc null nếu không có. */
function findNul(value: unknown, path: string, depth = 0): string | null {
  if (typeof value === 'string') return value.includes(NUL) ? path : null;
  if (depth > MAX_DEPTH || typeof value !== 'object' || value === null || Buffer.isBuffer(value)) {
    return null;
  }
  const join = (k: string) => (path === '' ? k : `${path}.${k}`);
  if (Array.isArray(value)) {
    for (const [i, v] of value.entries()) {
      const hit = findNul(v, join(String(i)), depth + 1);
      if (hit !== null) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(value)) {
    if (k.includes(NUL)) return join(k);
    const hit = findNul(v, join(k), depth + 1);
    if (hit !== null) return hit;
  }
  return null;
}

/** Phần đường dẫn của URL (trước `?`); query được kiểm riêng sau khi parse. */
const pathOf = (url: string): string => url.split('?', 1)[0] ?? '';

export const rejectNul: RequestHandler = (req, _res, next) => {
  let field: string | null = null;
  if (/%00/i.test(pathOf(req.url)) || req.url.includes(NUL)) field = 'path';
  else field = findNul(req.query, 'query') ?? findNul(req.body, '');
  if (field === null) {
    next();
    return;
  }
  next(
    new AppError(400, 'VALIDATION_ERROR', 'Dữ liệu không hợp lệ', [
      { field, message: 'Không được chứa ký tự NUL' },
    ]),
  );
};
