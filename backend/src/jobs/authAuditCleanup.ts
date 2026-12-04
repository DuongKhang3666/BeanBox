import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';

/**
 * Job dọn sự kiện xác thực cũ trong AuditLog (D-089). Chỉ xóa action bắt đầu bằng `auth.` quá
 * `AUTH_AUDIT_RETENTION_DAYS` ngày; audit thao tác quản trị (D-019) và `user.2fa.*` KHÔNG bao giờ bị xóa.
 */

/** Khóa advisory riêng cho job này ("BBAUTH" dạng số), tránh nhiều instance chạy cùng lúc. */
export const AUTH_AUDIT_CLEANUP_LOCK_KEY = 6_661_000_004n;
export const AUTH_AUDIT_ACTION_PREFIX = 'auth.';
const DAY_MS = 24 * 60 * 60 * 1000;

export type AuthAuditCleanupResult = { skipped: true } | { skipped: false; deleted: number };

/** `now` và `retentionDays` tiêm được để test tất định; `retentionDays = 0` nghĩa là tắt (không xóa gì). */
export async function runAuthAuditCleanupOnce(
  now: Date = new Date(),
  retentionDays: number = env.AUTH_AUDIT_RETENTION_DAYS,
): Promise<AuthAuditCleanupResult> {
  if (retentionDays <= 0) return { skipped: true };
  const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
  const result = await prisma.$transaction(async (tx): Promise<AuthAuditCleanupResult> => {
    const rows = await tx.$queryRaw<Array<{ locked: boolean }>>`
      SELECT pg_try_advisory_xact_lock(${AUTH_AUDIT_CLEANUP_LOCK_KEY}::bigint) AS locked`;
    if (!rows[0]?.locked) return { skipped: true };
    const deleted = await tx.auditLog.deleteMany({
      where: { action: { startsWith: AUTH_AUDIT_ACTION_PREFIX }, createdAt: { lt: cutoff } },
    });
    return { skipped: false, deleted: deleted.count };
  });
  if (!result.skipped && result.deleted > 0) {
    logger.info(
      `Job dọn audit xác thực: đã xóa ${result.deleted} bản ghi cũ hơn ${retentionDays} ngày`,
    );
  }
  return result;
}
