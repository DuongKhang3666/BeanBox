import argon2 from 'argon2';
import { z } from 'zod';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MESSAGES,
  getPasswordPolicyError,
  normalizePassword,
} from './passwordPolicy.js';

/**
 * Mật khẩu MỚI (đăng ký, đổi, đặt lại; D-090): chỉ độ dài + danh sách chặn, không quy tắc thành phần.
 * Việc "trùng email" cần biết email nên kiểm riêng ở schema/dịch vụ có email (`passwordEmailError`).
 */
export const passwordSchema = z.string().superRefine((value, ctx) => {
  const error = getPasswordPolicyError(value);
  if (error !== null) ctx.addIssue({ code: 'custom', message: error });
});

/** Thông báo nếu mật khẩu trùng email (đầy đủ hoặc phần trước @), ngược lại null. */
export function passwordEmailError(password: string, email: string): string | null {
  const error = getPasswordPolicyError(password, { email });
  return error === PASSWORD_MESSAGES.sameAsEmail ? error : null;
}

export { PASSWORD_MAX_LENGTH };

/** Băm bản đã chuẩn hóa NFKC (hash cũ tạo từ chuỗi gốc vẫn kiểm được qua `verifyPassword`). */
export function hashPassword(plain: string): Promise<string> {
  return argon2.hash(normalizePassword(plain), { type: argon2.argon2id });
}

async function safeVerify(hash: string, plain: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}

/**
 * Kiểm mật khẩu: thử bản NFKC (mật khẩu đặt từ D-090), rồi bản gốc nếu khác (hash cũ chưa chuẩn hóa)
 * để không khóa người dùng cũ. Chuỗi đã ở dạng NFKC (đa số trường hợp) chỉ tốn một lần verify.
 */
export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  const normalized = normalizePassword(plain);
  if (await safeVerify(hash, normalized)) return true;
  return normalized !== plain && (await safeVerify(hash, plain));
}

let dummyHash: Promise<string> | undefined;

/** Chạy verify trên hash giả để đăng nhập email không tồn tại tốn thời gian tương đương. */
export async function verifyDummyPassword(plain: string): Promise<void> {
  dummyHash ??= hashPassword('dummy-password-for-timing-0');
  await verifyPassword(await dummyHash, plain);
}
