import { BLOCKLIST_RAW } from './passwordBlocklist.data.js';

/**
 * Chính sách mật khẩu theo ASVS 5.0 (D-090): độ dài, không quy tắc thành phần ký tự (V6.2.5),
 * chặn mật khẩu phổ biến (V6.2.4) và mật khẩu trùng email. Chỉ áp khi ĐẶT mật khẩu mới
 * (đăng ký, đổi, đặt lại); đăng nhập không kiểm, nên tài khoản cũ không bị ảnh hưởng.
 */

export const PASSWORD_MIN_LENGTH = 8;
/**
 * argon2 không bị giới hạn 72 byte như bcrypt; ASVS V6.2.9 yêu cầu cho phép tối thiểu 64 ký tự.
 * 128 đủ cho cụm từ dài, vẫn chặn đầu vào lớn làm tốn CPU hash (body JSON đã giới hạn 100 KB).
 */
export const PASSWORD_MAX_LENGTH = 128;

export const PASSWORD_MESSAGES = {
  tooShort: `Mật khẩu phải có ít nhất ${PASSWORD_MIN_LENGTH} ký tự`,
  tooLong: `Mật khẩu tối đa ${PASSWORD_MAX_LENGTH} ký tự`,
  common: 'Mật khẩu này quá phổ biến, hãy chọn mật khẩu khác',
  sameAsEmail: 'Mật khẩu không được trùng với email của bạn',
} as const;

/** Chuẩn hóa NFKC: cùng một chữ gõ bằng tổ hợp khác nhau (vd. tiếng Việt NFC/NFD) thành một chuỗi. */
export const normalizePassword = (plain: string): string => plain.normalize('NFKC');

/**
 * Từ khóa theo ngữ cảnh BeanBox (tự viết): tên cửa hàng, từ chủ đề cà phê và biến thể tiếng Việt
 * hay gặp. Khớp cả dạng "từ khóa + vài chữ số/ký tự cuối" (vd. `beanbox2026`, `caphe123!`).
 */
const CONTEXT_KEYWORDS: readonly string[] = [
  'beanbox',
  'bean-box',
  'bean_box',
  'beanboxvn',
  'caphe',
  'cafe',
  'coffee',
  'cphe',
  'capheden',
  'caphesua',
  'cafesua',
  'cafeden',
  'cafebeanbox',
  'hatcaphe',
  'banhmi',
  'matkhau',
  'matkhauu',
  'matkhaumoi',
  'mat khau',
  'mat-khau',
  'mat_khau',
  'mật khẩu',
  'matkhaucuatoi',
  'taikhoan',
  'dangnhap',
  'password',
  'passw0rd',
  'p@ssword',
  'p@ssw0rd',
  'admin',
  'administrator',
  'quantri',
  'quantrivien',
  'nhanvien',
  'khachhang',
  'customer',
  'staff',
  'vietnam',
  'saigon',
  'hanoi',
  'hochiminh',
  'iloveyou',
  'yeuem',
  'anhyeuem',
  'emyeuanh',
  'ilovecoffee',
  'letmein',
  'welcome',
  'qwertyuiop',
  'qwerty',
  'azerty',
  'asdfghjkl',
  'zxcvbnm',
  '12345678',
  '123456789',
  '1234567890',
  '87654321',
  '11111111',
  '00000000',
  'abcd1234',
  'abc12345',
];

/**
 * Từ khóa đặc trưng (tên cửa hàng, chủ đề cà phê, "mật khẩu") bị chặn cả khi gắn đuôi số/ký hiệu.
 * Cố ý KHÔNG gồm admin/staff/customer: các từ đó đã có trong danh sách SecLists ở dạng đầy đủ,
 * còn mật khẩu seed mẫu (`Admin12345`...) phải còn hợp lệ.
 */
const DECORATED_KEYWORDS: ReadonlySet<string> = new Set([
  'beanbox',
  'beanboxvn',
  'caphe',
  'cafe',
  'coffee',
  'hatcaphe',
  'matkhau',
  'matkhaumoi',
  'matkhaucuatoi',
  'password',
  'passw0rd',
  'qwerty',
  'qwertyuiop',
  'iloveyou',
  'welcome',
  'letmein',
  'yeuem',
  'anhyeuem',
]);

/** Chữ số và dấu câu thường gắn cuối từ khóa; tối đa 6 ký tự. */
const TRAILING_DECORATION = /[0-9!@#$%^&*._-]{1,6}$/;

function loadBlocklist(): ReadonlySet<string> {
  const set = new Set<string>();
  for (const line of BLOCKLIST_RAW.split('\n')) {
    const w = line.trim().toLowerCase();
    if (w !== '') set.add(w);
  }
  for (const w of CONTEXT_KEYWORDS) set.add(w);
  return set;
}

/** Nạp một lần khi import module; không gọi mạng. */
const BLOCKLIST: ReadonlySet<string> = loadBlocklist();

/** Số mục trong danh sách chặn (dùng cho test/tài liệu). */
export const BLOCKLIST_SIZE = BLOCKLIST.size;

/** Mật khẩu có nằm trong danh sách phổ biến hoặc là "từ khóa đặc trưng + đuôi số/ký hiệu"? Không phân biệt hoa thường. */
export function isCommonPassword(plain: string): boolean {
  const p = normalizePassword(plain).trim().toLowerCase();
  if (BLOCKLIST.has(p)) return true;
  const stripped = p.replace(TRAILING_DECORATION, '');
  return stripped !== p && stripped !== '' && DECORATED_KEYWORDS.has(stripped);
}

/** Trùng email đầy đủ hoặc phần trước `@` (không phân biệt hoa thường). */
export function matchesEmail(plain: string, email: string): boolean {
  const p = normalizePassword(plain).trim().toLowerCase();
  const e = email.trim().toLowerCase();
  if (p === '' || e === '') return false;
  const local = e.split('@')[0] ?? '';
  return p === e || (local !== '' && p === local);
}

/**
 * Lý do mật khẩu bị từ chối (thông báo tiếng Việt) hoặc null nếu hợp lệ.
 * Độ dài tính trên chuỗi đã chuẩn hóa NFKC.
 */
export function getPasswordPolicyError(
  plain: string,
  opts: { email?: string } = {},
): string | null {
  const p = normalizePassword(plain);
  if (p.length < PASSWORD_MIN_LENGTH) return PASSWORD_MESSAGES.tooShort;
  if (plain.length > PASSWORD_MAX_LENGTH) return PASSWORD_MESSAGES.tooLong;
  if (opts.email !== undefined && matchesEmail(p, opts.email)) return PASSWORD_MESSAGES.sameAsEmail;
  if (isCommonPassword(p)) return PASSWORD_MESSAGES.common;
  return null;
}
