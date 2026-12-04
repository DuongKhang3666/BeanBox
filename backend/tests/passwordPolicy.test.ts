import { describe, expect, it } from 'vitest';
import {
  hashPassword,
  passwordEmailError,
  passwordSchema,
  verifyPassword,
} from '../src/lib/password.js';
import {
  BLOCKLIST_SIZE,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MESSAGES,
  getPasswordPolicyError,
  isCommonPassword,
  matchesEmail,
  normalizePassword,
} from '../src/lib/passwordPolicy.js';
import { BLOCKLIST_RAW } from '../src/lib/passwordBlocklist.data.js';
import argon2 from 'argon2';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** D-090: chính sách mật khẩu ASVS 5.0 (V6.2.1, V6.2.4, V6.2.5, V6.2.9). */

describe('danh sách mật khẩu phổ biến (offline)', () => {
  it('đủ lớn (>= 3000 mục dài từ 8 ký tự, ASVS V6.2.4) và mọi mục là chữ thường, không trùng', () => {
    const lines = BLOCKLIST_RAW.split('\n').filter((l) => l.trim() !== '');
    expect(lines.length).toBeGreaterThanOrEqual(3000);
    expect(new Set(lines).size).toBe(lines.length);
    for (const l of lines) {
      expect(l.length).toBeGreaterThanOrEqual(8);
      expect(l).toBe(l.toLowerCase());
    }
    expect(BLOCKLIST_SIZE).toBeGreaterThanOrEqual(lines.length);
  });

  it.each([
    'password1',
    'Password1',
    'PASSWORD1',
    'qwerty123',
    'Qwerty123',
    '12345678',
    '123456789',
    'iloveyou',
    'ILoveYou',
    'beanbox',
    'BeanBox',
    'caphe',
    'cafe',
    'matkhau',
    'MatKhau',
    'abc12345',
  ])('chặn %s (không phân biệt hoa thường)', (pw) => {
    expect(isCommonPassword(pw)).toBe(true);
  });

  it.each(['beanbox2026', 'BeanBox@123', 'caphe123', 'Cafe2026!', 'matkhau123', 'Matkhau123'])(
    'chặn từ khóa ngữ cảnh kèm đuôi số/ký hiệu: %s',
    (pw) => {
      expect(isCommonPassword(pw)).toBe(true);
    },
  );

  it.each([
    'Cafe-Dalat-Rang-26',
    'Demo-only-Admin-2026',
    'Demo-only-Customer-2026',
    'Admin12345',
    'Staff12345',
    'Customer12345',
    'ca phe sua da buoi sang',
    'x7Kp2mQz',
  ])('không chặn mật khẩu thường dùng cho seed/demo hoặc ngẫu nhiên: %s', (pw) => {
    expect(isCommonPassword(pw)).toBe(false);
  });
});

describe('getPasswordPolicyError', () => {
  it('độ dài biên 7/8 và 128/129', () => {
    expect(getPasswordPolicyError('x7Kp2mQ')).toBe(PASSWORD_MESSAGES.tooShort);
    expect(getPasswordPolicyError('x7Kp2mQz')).toBeNull();
    expect(getPasswordPolicyError('k'.repeat(PASSWORD_MAX_LENGTH))).toBeNull();
    expect(getPasswordPolicyError('k'.repeat(PASSWORD_MAX_LENGTH + 1))).toBe(
      PASSWORD_MESSAGES.tooLong,
    );
  });

  it('không có quy tắc thành phần: chỉ chữ hoặc chỉ số đều hợp lệ nếu không phổ biến', () => {
    expect(getPasswordPolicyError('zxqvbnmlkj')).toBeNull();
    expect(getPasswordPolicyError('58204716')).toBeNull();
    expect(getPasswordPolicyError('hạt cà phê rang mộc')).toBeNull();
  });

  it('mật khẩu phổ biến -> thông báo tiếng Việt', () => {
    expect(getPasswordPolicyError('Password1')).toBe(
      'Mật khẩu này quá phổ biến, hãy chọn mật khẩu khác',
    );
  });

  it('trùng email hoặc phần trước @ (không phân biệt hoa thường) bị chặn', () => {
    expect(
      getPasswordPolicyError('khach.hang@example.test', { email: 'Khach.Hang@Example.test' }),
    ).toBe(PASSWORD_MESSAGES.sameAsEmail);
    expect(getPasswordPolicyError('Khach.Hang.88', { email: 'khach.hang.88@example.test' })).toBe(
      PASSWORD_MESSAGES.sameAsEmail,
    );
    expect(
      getPasswordPolicyError('khach.hang.88x', { email: 'khach.hang.88@example.test' }),
    ).toBeNull();
  });

  it('matchesEmail xử lý chuỗi rỗng và email không có @', () => {
    expect(matchesEmail('', 'a@b.c')).toBe(false);
    expect(matchesEmail('abc', '')).toBe(false);
    expect(matchesEmail('khachhang', 'khachhang')).toBe(true);
  });

  it('passwordEmailError chỉ báo lỗi trùng email, không báo lỗi khác', () => {
    expect(passwordEmailError('tm2a-pol-x', 'tm2a-pol-x@example.test')).toBe(
      PASSWORD_MESSAGES.sameAsEmail,
    );
    expect(passwordEmailError('Password1', 'tm2a-pol-x@example.test')).toBeNull();
    expect(passwordEmailError('ngan', 'tm2a-pol-x@example.test')).toBeNull();
  });
});

describe('passwordSchema', () => {
  it('trả lỗi đầu tiên đúng thông báo (không trộn nhiều lỗi)', () => {
    const r = passwordSchema.safeParse('Password1');
    expect(r.success).toBe(false);
    if (!r.success)
      expect(r.error.issues.map((i) => i.message)).toEqual([PASSWORD_MESSAGES.common]);
    const short = passwordSchema.safeParse('abc');
    if (!short.success)
      expect(short.error.issues.map((i) => i.message)).toEqual([PASSWORD_MESSAGES.tooShort]);
    expect(passwordSchema.safeParse('x7Kp2mQz').success).toBe(true);
  });
});

describe('chuẩn hóa NFKC và tương thích hash cũ', () => {
  // "ế" dạng tổ hợp (NFD) và dựng sẵn (NFC) là hai chuỗi khác nhau nhưng cùng một chữ.
  const nfc = 'cà phê Huế ếm 2026'.normalize('NFC');
  const nfd = nfc.normalize('NFD');

  it('NFC và NFD cho cùng kết quả chuẩn hóa nhưng khác chuỗi gốc', () => {
    expect(nfc).not.toBe(nfd);
    expect(normalizePassword(nfd)).toBe(normalizePassword(nfc));
  });

  it('hash mới: gõ NFC hay NFD đều đăng nhập được', async () => {
    const h = await hashPassword(nfd);
    expect(await verifyPassword(h, nfc)).toBe(true);
    expect(await verifyPassword(h, nfd)).toBe(true);
    expect(await verifyPassword(h, nfc + 'x')).toBe(false);
  });

  it('hash cũ (tạo từ chuỗi gốc, chưa chuẩn hóa) vẫn kiểm được dù gõ lại đúng chuỗi đó', async () => {
    const legacyHash = await argon2.hash(nfd, { type: argon2.argon2id });
    expect(await verifyPassword(legacyHash, nfd)).toBe(true);
    expect(await verifyPassword(legacyHash, nfc)).toBe(false); // khác chuỗi gốc: đúng như trước D-090
  });

  it('độ dài tối thiểu tính trên chuỗi đã chuẩn hóa (ligature "ﬁ" nở thành "fi")', () => {
    expect('ﬁﬁﬁﬁ'.length).toBe(4);
    expect(getPasswordPolicyError('ﬁﬁﬁﬁ')).toBeNull(); // NFKC = 8 ký tự
    expect(getPasswordPolicyError('ﬁﬁﬁ')).toBe(PASSWORD_MESSAGES.tooShort); // NFKC = 6 ký tự
  });
});

describe('mật khẩu seed/demo/CI/E2E trong repo không bị danh sách chặn (D-090)', () => {
  const root = path.resolve(process.cwd(), '..');
  const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');

  /** Giá trị gán cho SEED_*_PASSWORD (dạng KEY=value hoặc KEY: value) trong một tệp. */
  const seedValues = (text: string): string[] =>
    [...text.matchAll(/SEED_(?:ADMIN|STAFF|CUSTOMER)_PASSWORD\s*[=:]\s*([^\s#'"$]+)/g)].map(
      (m) => m[1]!,
    );

  const sources: Array<[string, string[]]> = [
    ['backend/.env.example', seedValues(read('backend/.env.example'))],
    ['docker-compose.demo.yml', seedValues(read('docker-compose.demo.yml'))],
    ['.github/workflows/ci.yml', seedValues(read('.github/workflows/ci.yml'))],
    [
      '.zap/active-scan.sh',
      [...read('.zap/active-scan.sh').matchAll(/PASS='([^']+)'/g)].map((m) => m[1]!),
    ],
  ];
  const e2eDir = path.join(root, 'frontend', 'e2e');
  for (const f of readdirSync(e2eDir).filter((n) => n.endsWith('.ts'))) {
    const vals = [...read(`frontend/e2e/${f}`).matchAll(/const PASSWORD = "([^"]+)"/g)].map(
      (m) => m[1]!,
    );
    if (vals.length > 0) sources.push([`frontend/e2e/${f}`, vals]);
  }

  it('đã đọc được mật khẩu từ mọi nguồn (không quét rỗng)', () => {
    for (const [name, values] of sources) expect(values.length, name).toBeGreaterThan(0);
    expect(sources.length).toBeGreaterThanOrEqual(5);
  });

  it.each(sources)('%s', (_name, values) => {
    for (const v of values) expect(getPasswordPolicyError(v), 'mật khẩu bị chặn').toBeNull();
  });
});
