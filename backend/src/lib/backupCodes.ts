import { createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { sha256Hex } from './tokens.js';

/**
 * Mã dự phòng 2FA (D-063): 10 mã, mỗi mã 10 ký tự dạng `XXXXX-XXXXX`.
 * Bảng chữ cái bỏ ký tự dễ nhầm (I, L, O, 0, 1): 31 ký tự -> ~49,5 bit entropy/mã,
 * Mỗi mã chỉ dùng một lần. Cách lưu (D-091, PH-03): HMAC-SHA256 có muối riêng từng mã, khóa dẫn xuất
 * (HKDF) từ `TOTP_ENCRYPTION_KEY`; lộ riêng DB không cho phép dò ngược 49,5 bit. Dạng cũ (D-063,
 * SHA-256 không muối) vẫn kiểm được để không khóa người dùng hiện có.
 */

export const BACKUP_CODE_COUNT = 10;
export const BACKUP_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const HALF = 5;
const LENGTH = HALF * 2;

export function generateBackupCode(): string {
  let s = '';
  for (let i = 0; i < LENGTH; i++)
    s += BACKUP_CODE_ALPHABET[randomInt(BACKUP_CODE_ALPHABET.length)];
  return `${s.slice(0, HALF)}-${s.slice(HALF)}`;
}

export function generateBackupCodes(count: number = BACKUP_CODE_COUNT): string[] {
  const set = new Set<string>();
  while (set.size < count) set.add(generateBackupCode());
  return [...set];
}

/** Bỏ khoảng trắng và "-", viết hoa. Trả null nếu không đúng 10 ký tự trong bảng chữ cái. */
export function normalizeBackupCode(input: string): string | null {
  const s = input.replace(/[\s-]/g, '').toUpperCase();
  if (s.length !== LENGTH) return null;
  for (const ch of s) if (!BACKUP_CODE_ALPHABET.includes(ch)) return null;
  return s;
}

// ───────────── Lưu và kiểm (D-091, PH-03) ─────────────

/** Tiền tố phiên bản của dạng lưu mới: `bc1$<muối hex>$<HMAC hex>`. */
export const BACKUP_HASH_PREFIX = 'bc1$';
const SALT_BYTES = 16;
const HKDF_INFO = 'beanbox/2fa-backup-code/v1';
const LEGACY_HASH = /^[0-9a-f]{64}$/;
const NEW_HASH = /^bc1\$([0-9a-f]{32})\$([0-9a-f]{64})$/;

/** Khóa HMAC 32 byte dẫn xuất từ khóa chủ (cùng `TOTP_ENCRYPTION_KEY`), tách mục đích bằng `info`. */
export function deriveBackupCodeKey(masterKey: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', masterKey, Buffer.alloc(0), HKDF_INFO, 32));
}

const mac = (key: Buffer, salt: Buffer, normalized: string): Buffer =>
  createHmac('sha256', key).update(salt).update(normalized, 'utf8').digest();

/** Băm mã đã chuẩn hóa thành chuỗi lưu DB (muối ngẫu nhiên mới mỗi lần gọi). */
export function hashBackupCode(normalized: string, masterKey: Buffer): string {
  const salt = randomBytes(SALT_BYTES);
  const digest = mac(deriveBackupCodeKey(masterKey), salt, normalized);
  return `${BACKUP_HASH_PREFIX}${salt.toString('hex')}$${digest.toString('hex')}`;
}

/** SHA-256 không muối của D-063 (chỉ để kiểm mã cũ; không dùng để tạo mã mới). */
export const isLegacyBackupHash = (stored: string): boolean => LEGACY_HASH.test(stored);

/** So khớp hằng thời gian một mã đã chuẩn hóa với một chuỗi lưu (dạng mới hoặc cũ). */
export function verifyBackupCode(normalized: string, stored: string, masterKey: Buffer): boolean {
  const fresh = NEW_HASH.exec(stored);
  if (fresh) {
    const expected = Buffer.from(fresh[2]!, 'hex');
    const actual = mac(deriveBackupCodeKey(masterKey), Buffer.from(fresh[1]!, 'hex'), normalized);
    return timingSafeEqual(expected, actual);
  }
  if (isLegacyBackupHash(stored)) {
    return timingSafeEqual(Buffer.from(stored, 'hex'), Buffer.from(sha256Hex(normalized), 'hex'));
  }
  return false;
}

/**
 * Tìm trong các mã chưa dùng của một user mã khớp. Duyệt HẾT danh sách (không dừng sớm) để thời gian
 * không tiết lộ vị trí khớp; trả `id` dòng khớp hoặc null.
 */
export function findMatchingBackupCode(
  normalized: string,
  rows: ReadonlyArray<{ id: string; codeHash: string }>,
  masterKey: Buffer,
): string | null {
  let found: string | null = null;
  for (const row of rows) {
    if (verifyBackupCode(normalized, row.codeHash, masterKey) && found === null) found = row.id;
  }
  return found;
}
