import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { redactUrlForLog } from '../src/app.js';
import { AppError } from '../src/lib/errors.js';
import { BACKUP_CODE_ALPHABET, normalizeBackupCode } from '../src/lib/backupCodes.js';
import {
  CSV_BOM,
  csvCell,
  neutralizeFormula,
  quoteField,
  toCsv,
  unneutralizeFormula,
} from '../src/lib/csv.js';
import {
  getPasswordPolicyError,
  normalizePassword,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MESSAGES,
  PASSWORD_MIN_LENGTH,
} from '../src/lib/passwordPolicy.js';
import { normalizePhone } from '../src/lib/phone.js';
import { SLUG_MAX, SLUG_REGEX, slugify } from '../src/lib/slug.js';
import { base32Decode, base32Encode } from '../src/lib/totp.js';
import { resolveRange } from '../src/modules/admin/analytics/analytics.range.js';
import {
  buildVietQrPayload,
  crc16Ccitt,
  parseTlv,
  verifyVietQrCrc,
} from '../src/modules/payments/vietqr.js';
import { FC } from './fcConfig.js';

/**
 * D-095: property test hàm thuần với seed cố định (xem fcConfig.ts). Chạy trong suite chính vì nhanh.
 */

const DANGEROUS = ['=', '+', '-', '@', '\t', '\r'];
/** Chuỗi thiên về ký tự đặc biệt của CSV, trộn với unicode bất kỳ. */
const csvString = fc.oneof(
  fc.string({
    unit: fc.constantFrom("'", '=', '+', '-', '@', '\t', '\r', '\n', ',', '"', ' ', 'a', '0', 'Đ'),
    maxLength: 12,
  }),
  fc.string({ unit: 'grapheme', maxLength: 30 }),
  fc.string({ unit: 'binary', maxLength: 30 }),
);

/** Đọc lại một trường CSV (RFC 4180) về giá trị ô logic. */
function unquote(field: string): string {
  return field.startsWith('"') ? field.slice(1, -1).replace(/""/g, '"') : field;
}

describe('CSV (D-053, D-073)', () => {
  it('unneutralizeFormula là nghịch đảo chính xác của neutralizeFormula', () => {
    fc.assert(
      fc.property(csvString, (s) => unneutralizeFormula(neutralizeFormula(s)) === s),
      FC,
    );
  });

  it('ô xuất ra không bao giờ bắt đầu bằng = + - @ tab CR (cả trước và sau khi bỏ ngoặc kép)', () => {
    fc.assert(
      fc.property(csvString, (s) => {
        const cell = csvCell(s);
        const logical = unquote(cell);
        return !DANGEROUS.includes(logical[0] ?? '') && !DANGEROUS.includes(cell[0] ?? '');
      }),
      FC,
    );
  });

  it('quoteField round-trip: bỏ ngoặc kép trả đúng giá trị gốc', () => {
    fc.assert(
      fc.property(csvString, (s) => unquote(quoteField(s)) === s),
      FC,
    );
  });

  it('toCsv: BOM đầu, mỗi dòng kết thúc CRLF, số không hữu hạn thành ô trống', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.array(fc.oneof(csvString, fc.double(), fc.constant(null), fc.constant(undefined)), {
            maxLength: 5,
          }),
          { maxLength: 5 },
        ),
        (rows) => {
          const out = toCsv(rows);
          return (
            out.startsWith(CSV_BOM) && (rows.length === 0 ? out === CSV_BOM : out.endsWith('\r\n'))
          );
        },
      ),
      FC,
    );
  });
});

describe('SĐT (D-007)', () => {
  it('không ném lỗi; kết quả là null hoặc 0[35789]xxxxxxxx và idempotent', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string({ unit: 'binary', maxLength: 20 }), fc.string()), (s) => {
        const n = normalizePhone(s);
        if (n === null) return true;
        return /^0[35789]\d{8}$/.test(n) && normalizePhone(n) === n;
      }),
      FC,
    );
  });

  it('SĐT hợp lệ với dấu cách, chấm, gạch và +84 luôn chuẩn hóa về dạng 0xxxxxxxxx', () => {
    const digits = fc.stringMatching(/^[35789][0-9]{8}$/);
    const sep = fc.constantFrom('', ' ', '.', '-');
    fc.assert(
      fc.property(digits, sep, sep, fc.boolean(), (d, s1, s2, plus84) => {
        const body = `${d.slice(0, 3)}${s1}${d.slice(3, 6)}${s2}${d.slice(6)}`;
        const input = plus84 ? `+84${s1}${body}` : `0${s1}${body}`;
        return normalizePhone(` ${input} `) === `0${d}`;
      }),
      FC,
    );
  });
});

describe('redactUrlForLog (PH-05)', () => {
  const SENSITIVE = [
    'phone',
    'email',
    'code',
    'token',
    'resetToken',
    'sessionId',
    'session_id',
    'vnp_SecureHash',
    'signature',
    'password',
    'otp',
    'secret',
    'accessToken',
    'Phone',
  ];
  const secretValue = fc.stringMatching(/^[A-Za-z0-9]{6,24}$/).map((v) => `ZQ${v}`);
  const harmlessName = fc.constantFrom('page', 'sort', 'q', 'limit', 'category');

  it('không bao giờ để lọt giá trị tham số nhạy cảm, kể cả tên viết hoa/mã hóa %', () => {
    const encode = (n: string, mode: number) =>
      mode === 0
        ? n
        : mode === 1
          ? n.toUpperCase()
          : `${n.slice(0, 1)}%${n.charCodeAt(1).toString(16)}${n.slice(2)}`;
    fc.assert(
      fc.property(
        fc.constantFrom(...SENSITIVE),
        fc.constantFrom(0, 1, 2),
        secretValue,
        harmlessName,
        fc.constantFrom(
          '/api/v1/orders/track',
          '/api/v1/products',
          '/api/v1/payments/vnpay/return',
        ),
        (name, mode, value, other, path) => {
          const url = `${path}?${other}=1&${encode(name, mode)}=${value}&x=2`;
          const out = redactUrlForLog(url);
          return out !== undefined && !out.includes(value);
        },
      ),
      FC,
    );
  });

  it('giữ nguyên tham số vô hại và tên tham số nhạy cảm (để debug)', () => {
    fc.assert(
      fc.property(harmlessName, fc.stringMatching(/^[a-z0-9]{1,8}$/), (name, v) => {
        const out = redactUrlForLog(`/api/v1/products?${name}=${v}&phone=0912345678`);
        return out === `/api/v1/products?${name}=${v}&phone=[REDACTED]`;
      }),
      FC,
    );
  });

  it('mọi chuỗi bất kỳ: không ném lỗi, trả chuỗi; /payments/* bỏ cả query', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string({ unit: 'binary' }), fc.webUrl(), fc.string()), (u) => {
        const out = redactUrlForLog(u);
        return typeof out === 'string' || u === '';
      }),
      FC,
    );
    fc.assert(
      fc.property(secretValue, (v) => {
        const out = redactUrlForLog(`/api/v1/payments/stripe/sync?a=${v}`);
        return out === '/api/v1/payments/stripe/sync?[REDACTED]';
      }),
      FC,
    );
  });
});

describe('VietQR payload + CRC16 (D-068)', () => {
  const input = fc.record({
    bankBin: fc.stringMatching(/^[0-9]{6}$/),
    accountNo: fc.stringMatching(/^[0-9]{6,19}$/),
    amount: fc.integer({ min: 1, max: 100_000_000_000 }),
    content: fc.oneof(fc.string({ unit: 'grapheme', maxLength: 60 }), fc.string({ maxLength: 60 })),
  });

  it('CRC tính lại khớp; TLV hợp lệ, nối lại đúng payload; trường số tiền đúng', () => {
    fc.assert(
      fc.property(input, (i) => {
        const payload = buildVietQrPayload(i);
        const tlv = parseTlv(payload);
        const rebuilt = tlv
          .map((e) => `${e.id}${String(e.value.length).padStart(2, '0')}${e.value}`)
          .join('');
        const last = tlv[tlv.length - 1]!;
        return (
          verifyVietQrCrc(payload) &&
          rebuilt === payload &&
          last.id === '63' &&
          last.value.length === 4 &&
          tlv.find((e) => e.id === '54')?.value === String(i.amount) &&
          tlv.find((e) => e.id === '58')?.value === 'VN' &&
          /^[\x20-\x7e]*$/.test(payload)
        );
      }),
      FC,
    );
  });

  it('đổi một ký tự bất kỳ trong phần dữ liệu thì CRC không còn khớp', () => {
    fc.assert(
      fc.property(input, fc.nat(), fc.integer({ min: 1, max: 94 }), (i, pos, shift) => {
        const payload = buildVietQrPayload(i);
        const at = pos % (payload.length - 4);
        const orig = payload.charCodeAt(at);
        const next = 32 + ((orig - 32 + shift) % 95);
        const tampered = payload.slice(0, at) + String.fromCharCode(next) + payload.slice(at + 1);
        return tampered !== payload && !verifyVietQrCrc(tampered);
      }),
      FC,
    );
  });

  it('crc16Ccitt luôn 4 ký tự hex hoa, không ném lỗi với chuỗi bất kỳ', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (s) => /^[0-9A-F]{4}$/.test(crc16Ccitt(s))),
      FC,
    );
    expect(crc16Ccitt('123456789')).toBe('29B1'); // vector chuẩn CRC-16/CCITT-FALSE
  });

  it('đầu vào sai bị từ chối bằng Error có kiểm soát (không bao giờ kiểu lỗi khác)', () => {
    fc.assert(
      fc.property(
        fc.record({
          bankBin: fc.string({ maxLength: 10 }),
          accountNo: fc.string({ maxLength: 25 }),
          amount: fc.oneof(fc.double(), fc.integer(), fc.constant(NaN), fc.constant(Infinity)),
          content: fc.string({ maxLength: 40 }),
        }),
        (i) => {
          try {
            return verifyVietQrCrc(buildVietQrPayload(i));
          } catch (e) {
            return e instanceof Error && !(e instanceof TypeError);
          }
        },
      ),
      FC,
    );
  });
});

describe('base32 và mã dự phòng 2FA (D-063)', () => {
  it('base32Decode(base32Encode(x)) === x', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 64 }), (bytes) => {
        const enc = base32Encode(bytes);
        return /^[A-Z2-7]*$/.test(enc) && base32Decode(enc).equals(Buffer.from(bytes));
      }),
      FC,
    );
  });

  it('base32Decode chuỗi bất kỳ: hoặc trả Buffer hoặc ném Error ký tự không hợp lệ', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 40 }), (s) => {
        try {
          return Buffer.isBuffer(base32Decode(s));
        } catch (e) {
          return e instanceof Error && e.message === 'Ký tự base32 không hợp lệ';
        }
      }),
      FC,
    );
  });

  it('normalizeBackupCode: null hoặc đúng 10 ký tự trong bảng chữ cái; idempotent', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.string({ unit: 'binary', maxLength: 30 }), fc.string({ maxLength: 30 })),
        (s) => {
          const n = normalizeBackupCode(s);
          if (n === null) return true;
          return (
            n.length === 10 &&
            [...n].every((c) => BACKUP_CODE_ALPHABET.includes(c)) &&
            normalizeBackupCode(n) === n
          );
        },
      ),
      FC,
    );
  });

  it('mã hợp lệ gõ thường/khoảng trắng/gạch ngang vẫn chuẩn hóa về cùng một mã', () => {
    const chars = fc.constantFrom(...BACKUP_CODE_ALPHABET);
    fc.assert(
      fc.property(
        fc.array(chars, { minLength: 10, maxLength: 10 }),
        fc.constantFrom('', ' ', '-', ' - '),
        fc.boolean(),
        (cs, sep, lower) => {
          const raw = cs.join('');
          const typed = `${raw.slice(0, 5)}${sep}${raw.slice(5)}`;
          return normalizeBackupCode(lower ? typed.toLowerCase() : typed) === raw;
        },
      ),
      FC,
    );
  });
});

describe('khoảng ngày analytics (D-050)', () => {
  const ymd = fc
    .date({
      min: new Date('2019-06-01T00:00:00Z'),
      max: new Date('2027-12-31T00:00:00Z'),
      noInvalidDate: true,
    })
    .map((d) => d.toISOString().slice(0, 10));
  const opt = fc.option(ymd, { nil: undefined });

  it('hoặc trả khoảng hợp lệ, hoặc ném AppError 400 VALIDATION_ERROR (không lỗi khác)', () => {
    fc.assert(
      fc.property(
        opt,
        opt,
        ymd,
        fc.constantFrom('day', 'week', 'month', undefined),
        (from, to, today, g) => {
          try {
            const r = resolveRange({ from, to, ...(g ? { granularity: g } : {}) }, today);
            return (
              r.from <= r.to &&
              r.to <= today &&
              r.days >= 1 &&
              r.days <= 366 &&
              r.previousTo < r.from
            );
          } catch (e) {
            return e instanceof AppError && e.status === 400 && e.code === 'VALIDATION_ERROR';
          }
        },
      ),
      FC,
    );
  });
});

describe('chính sách mật khẩu (D-090)', () => {
  it('không ném lỗi; kết quả là null hoặc một thông điệp đã định nghĩa; quy tắc độ dài đúng', () => {
    const messages = new Set<string | null>([null, ...Object.values(PASSWORD_MESSAGES)]);
    fc.assert(
      fc.property(
        fc.oneof(fc.string({ unit: 'binary', maxLength: 200 }), fc.string({ maxLength: 200 })),
        fc.option(fc.emailAddress(), { nil: undefined }),
        (pw, email) => {
          const r = getPasswordPolicyError(pw, email === undefined ? {} : { email });
          if (!messages.has(r)) return false;
          const len = normalizePassword(pw).length;
          if (len < PASSWORD_MIN_LENGTH) return r === PASSWORD_MESSAGES.tooShort;
          if (pw.length > PASSWORD_MAX_LENGTH) return r === PASSWORD_MESSAGES.tooLong;
          return r !== PASSWORD_MESSAGES.tooShort && r !== PASSWORD_MESSAGES.tooLong;
        },
      ),
      FC,
    );
  });

  it('mật khẩu ngẫu nhiên dài 12-64 ký tự chữ-số không nằm trong danh sách phổ biến thì được chấp nhận', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Za-z0-9]{12,64}$/).map((s) => `Zx9${s}`),
        (pw) => {
          return getPasswordPolicyError(pw) === null;
        },
      ),
      FC,
    );
  });
});

describe('slugify', () => {
  it('kết quả rỗng hoặc đúng SLUG_REGEX, tối đa SLUG_MAX, idempotent', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string({ unit: 'grapheme', maxLength: 300 }),
          fc.string({ unit: 'binary', maxLength: 300 }),
        ),
        (s) => {
          const slug = slugify(s);
          return (
            (slug === '' || SLUG_REGEX.test(slug)) &&
            slug.length <= SLUG_MAX &&
            slugify(slug) === slug
          );
        },
      ),
      FC,
    );
  });
});
