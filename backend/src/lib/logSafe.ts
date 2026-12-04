/**
 * Serializer lỗi cho log (D-096, ASVS V16.2.5, T-50). Mặc định của pino ghi nguyên `message` và mọi thuộc tính của
 * lỗi; với Prisma (PrismaClientValidationError chứa cả tham số truy vấn, lỗi driver pg như `invalid input syntax
 * ... "<giá trị>"`) hay lỗi mailer thì message có thể mang email, SĐT hoặc giá trị người dùng nhập.
 *
 * Quy tắc: chỉ log tên lỗi, mã lỗi (`code`), meta không nhạy cảm của Prisma (tên model, cột vi phạm) và các frame
 * của stack (không kèm dòng message). Với lỗi khác, giữ message nhưng che email và dãy chữ số dài (SĐT, số thẻ).
 * Giá trị không phải `Error` (vd. bản tóm tắt đã soạn sẵn) giữ nguyên.
 */

const EMAIL_RE = /[^\s@"'<>()[\]]+@[^\s@"'<>()[\]]+\.[^\s@"'<>()[\]]+/g;
const DIGITS_RE = /\d{9,}/g;
const MAX_MESSAGE = 300;
const MAX_FRAMES = 15;

export function scrubText(text: string): string {
  const s = text.replace(EMAIL_RE, '[email]').replace(DIGITS_RE, '[digits]');
  return s.length > MAX_MESSAGE ? `${s.slice(0, MAX_MESSAGE)}...` : s;
}

const isPrismaLike = (e: Error): boolean =>
  e.name.startsWith('PrismaClient') ||
  e.name === 'DriverAdapterError' ||
  typeof (e as { clientVersion?: unknown }).clientVersion === 'string';

/** Chỉ các khóa meta mô tả cấu trúc (không phải giá trị): model, cột, ràng buộc. */
const SAFE_META_KEYS = ['modelName', 'target', 'field_name', 'column', 'constraint'] as const;

function safeMeta(meta: unknown): Record<string, unknown> | undefined {
  if (typeof meta !== 'object' || meta === null) return undefined;
  const out: Record<string, unknown> = {};
  for (const k of SAFE_META_KEYS) {
    const v = (meta as Record<string, unknown>)[k];
    if (typeof v === 'string') out[k] = scrubText(v);
    else if (Array.isArray(v) && v.every((x) => typeof x === 'string')) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Chỉ các dòng `    at ...` (bỏ dòng đầu chứa message). */
function framesOf(stack: unknown): string | undefined {
  if (typeof stack !== 'string') return undefined;
  const frames = stack.split('\n').filter((l) => /^\s+at /.test(l));
  return frames.length > 0 ? frames.slice(0, MAX_FRAMES).join('\n') : undefined;
}

export function serializeErrForLog(err: unknown, depth = 0): unknown {
  if (!(err instanceof Error)) return err;
  const code = (err as { code?: unknown }).code;
  const base: Record<string, unknown> = { type: err.name };
  if (typeof code === 'string' || typeof code === 'number') base.code = code;
  if (err.name === 'ZodError') {
    const issues = (err as { issues?: { path?: unknown[]; code?: string }[] }).issues ?? [];
    base.message = 'ZodError';
    base.issues = issues.slice(0, 10).map((i) => ({
      path: (i.path ?? []).join('.'),
      code: i.code,
    }));
  } else if (isPrismaLike(err)) {
    base.message = typeof code === 'string' ? `${err.name} ${code}` : err.name;
    const meta = safeMeta((err as { meta?: unknown }).meta);
    if (meta) base.meta = meta;
  } else {
    base.message = scrubText(err.message);
  }
  const frames = framesOf(err.stack);
  if (frames) base.stack = frames;
  const cause = (err as { cause?: unknown }).cause;
  if (cause instanceof Error && depth < 2) base.cause = serializeErrForLog(cause, depth + 1);
  return base;
}
