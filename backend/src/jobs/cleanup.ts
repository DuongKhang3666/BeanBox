import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import type { PaymentConfig } from '../config/payments.js';
import { cancelOrderTx, failPendingPaymentsTx } from '../modules/orders/orders.cancel.js';
import { notifyOrderStatusChange } from '../modules/orders/orders.statusEmails.js';
import { expireStripeSessionsBestEffort } from '../modules/payments/payments.expire.js';
import type { StripeHttp } from '../modules/payments/stripe.js';
import { runAuthAuditCleanupOnce } from './authAuditCleanup.js';
import { runSaleRefreshOnce } from './saleRefresh.js';

/**
 * Job nền (architecture §7). Chạy trong tiến trình API:
 * - dọn dẹp mỗi 60 phút (advisory lock `CLEANUP_LOCK_KEY`);
 * - hủy đơn PENDING_PAYMENT quá hạn mỗi 60 giây (advisory lock `EXPIRE_PAYMENTS_LOCK_KEY`, §13.6);
 * - hủy đơn COD của khách vãng lai quá hạn xác nhận cùng nhịp đó (cùng khóa, §11 #4, D-057).
 */

/** Khóa advisory cố định cho job dọn dẹp ("BBCLEAN1" dạng số), tránh nhiều instance chạy cùng lúc. */
export const CLEANUP_LOCK_KEY = 6_661_000_001n;
/** Khóa advisory riêng cho job hết hạn thanh toán. */
export const EXPIRE_PAYMENTS_LOCK_KEY = 6_661_000_002n;
const EXPIRE_BATCH_SIZE = 50;
const EXPIRE_INTERVAL_MS = 60 * 1000;
const GUEST_CART_TTL_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const INTERVAL_MS = 60 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 30_000;
const SALE_REFRESH_INTERVAL_MS = 10 * 60 * 1000;
const AUTH_AUDIT_INTERVAL_MS = DAY_MS;
const AUTH_AUDIT_FIRST_RUN_DELAY_MS = 90_000;

export type CleanupResult =
  | { skipped: true }
  | {
      skipped: false;
      guestCarts: number;
      refreshTokens: number;
      passwordResetTokens: number;
      emailVerificationTokens: number;
      twoFactorChallenges: number;
      contactMessages: number;
    };

export interface CleanupOptions {
  /** Số ngày giữ tin liên hệ RESOLVED/SPAM (mặc định env.CONTACT_RETENTION_DAYS; 0 = không xóa). */
  contactRetentionDays?: number;
}

export async function runCleanupOnce(
  now: Date = new Date(),
  opts: CleanupOptions = {},
): Promise<CleanupResult> {
  const retentionDays = opts.contactRetentionDays ?? env.CONTACT_RETENTION_DAYS;
  const result = await prisma.$transaction(
    async (tx): Promise<CleanupResult> => {
      const rows = await tx.$queryRaw<Array<{ locked: boolean }>>`
        SELECT pg_try_advisory_xact_lock(${CLEANUP_LOCK_KEY}::bigint) AS locked`;
      if (!rows[0]?.locked) return { skipped: true };

      const cartCutoff = new Date(now.getTime() - GUEST_CART_TTL_DAYS * DAY_MS);
      const guestCarts = await tx.cart.deleteMany({
        where: { userId: null, lastActivityAt: { lt: cartCutoff } }, // CartItem xóa theo cascade
      });
      const expired = { expiresAt: { lt: now } };
      const refreshTokens = await tx.refreshToken.deleteMany({ where: expired });
      const passwordResetTokens = await tx.passwordResetToken.deleteMany({ where: expired });
      const emailVerificationTokens = await tx.emailVerificationToken.deleteMany({
        where: expired,
      });
      // D-063: thử thách đăng nhập 2 bước hết hạn (sống 5 phút).
      const twoFactorChallenges = await tx.twoFactorChallenge.deleteMany({ where: expired });
      // D-029: chỉ tin đã xử lý xong (RESOLVED/SPAM); NEW/IN_PROGRESS không bao giờ bị xóa.
      const contactMessages =
        retentionDays > 0
          ? await tx.contactMessage.deleteMany({
              where: {
                status: { in: ['RESOLVED', 'SPAM'] },
                createdAt: { lt: new Date(now.getTime() - retentionDays * DAY_MS) },
              },
            })
          : { count: 0 };
      return {
        skipped: false,
        contactMessages: contactMessages.count,
        guestCarts: guestCarts.count,
        refreshTokens: refreshTokens.count,
        passwordResetTokens: passwordResetTokens.count,
        emailVerificationTokens: emailVerificationTokens.count,
        twoFactorChallenges: twoFactorChallenges.count,
      };
    },
    { timeout: 60_000, maxWait: 10_000 },
  );

  if (result.skipped) {
    logger.debug('Job dọn dẹp: instance khác đang chạy, bỏ qua');
  } else {
    logger.info(
      `Job dọn dẹp: xóa ${result.guestCarts} giỏ guest, ${result.refreshTokens} refresh token, ` +
        `${result.passwordResetTokens} token đặt lại mật khẩu, ` +
        `${result.emailVerificationTokens} token xác minh email, ` +
        `${result.twoFactorChallenges} thử thách 2FA hết hạn, ` +
        `${result.contactMessages} tin liên hệ cũ`,
    );
  }
  return result;
}

// ---------------------------------------------------------------------------
// Job hết hạn thanh toán (api-contract §13.6, D-015)

export interface ExpiredOrder {
  id: string;
  code: string;
  userId: string | null;
  contactEmail: string;
  /** Checkout Session Stripe của các Payment PENDING vừa đặt FAILED (để expire phiên sau commit). */
  stripeSessionIds: string[];
}

export type ExpirePaymentsResult =
  { skipped: true } | { skipped: false; cancelled: ExpiredOrder[]; errors: number };

export const EXPIRE_REASON = 'Quá hạn thanh toán';
/** Lý do hủy đơn COD khách vãng lai quá `GUEST_COD_HOLD_HOURS` chưa được xác nhận (D-057). */
export const GUEST_COD_EXPIRE_REASON = 'Quá hạn xác nhận đơn';

/** Hủy 1 đơn trong transaction riêng; trả null nếu đã đổi trạng thái/được gia hạn. */
async function expireOneOrder(orderId: string, now: Date): Promise<ExpiredOrder | null> {
  return prisma.$transaction(
    async (tx) => {
      // Khóa Order rồi Payment (cùng thứ tự với applyPaymentResult).
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: {
          id: true,
          code: true,
          userId: true,
          contactEmail: true,
          status: true,
          paymentStatus: true,
          expiresAt: true,
        },
      });
      if (
        !order ||
        order.status !== 'PENDING_PAYMENT' ||
        order.paymentStatus === 'PAID' ||
        !order.expiresAt ||
        order.expiresAt.getTime() >= now.getTime()
      ) {
        return null;
      }
      const stripeSessionIds = await failPendingPaymentsTx(tx, orderId);
      await cancelOrderTx(tx, {
        orderId,
        from: 'PENDING_PAYMENT',
        actor: 'SYSTEM',
        actorId: null,
        reason: EXPIRE_REASON,
        now,
      });
      return {
        id: order.id,
        code: order.code,
        userId: order.userId,
        contactEmail: order.contactEmail,
        stripeSessionIds,
      };
    },
    { timeout: 30_000, maxWait: 10_000 },
  );
}

/**
 * Hủy tối đa 50 đơn PENDING_PAYMENT có expiresAt < now (kể cả paymentStatus FAILED).
 * Advisory lock giữ trong 1 transaction "khóa" (không đụng dòng nào) suốt lượt chạy; mỗi đơn xử lý
 * trong transaction riêng nên lỗi một đơn không chặn đơn khác.
 */
export async function runExpirePendingPaymentsOnce(
  now: Date = new Date(),
): Promise<ExpirePaymentsResult> {
  return prisma.$transaction(
    async (lockTx): Promise<ExpirePaymentsResult> => {
      const rows = await lockTx.$queryRaw<Array<{ locked: boolean }>>`
        SELECT pg_try_advisory_xact_lock(${EXPIRE_PAYMENTS_LOCK_KEY}::bigint) AS locked`;
      if (!rows[0]?.locked) return { skipped: true };

      const candidates = await lockTx.order.findMany({
        where: { status: 'PENDING_PAYMENT', expiresAt: { lt: now } },
        orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
        take: EXPIRE_BATCH_SIZE,
        select: { id: true },
      });

      const cancelled: ExpiredOrder[] = [];
      let errors = 0;
      for (const { id } of candidates) {
        try {
          const done = await expireOneOrder(id, now);
          if (done) cancelled.push(done);
        } catch (err) {
          errors++;
          logger.error({ err, orderId: id }, 'Hủy đơn quá hạn thanh toán thất bại');
        }
      }
      return { skipped: false, cancelled, errors };
    },
    { timeout: 120_000, maxWait: 10_000 },
  );
}

// ---------------------------------------------------------------------------
// Job hủy đơn COD khách vãng lai quá hạn xác nhận (D-057)

export type ExpireGuestCodResult =
  { skipped: true } | { skipped: false; cancelled: ExpiredOrder[]; errors: number };

/**
 * Hủy 1 đơn trong transaction riêng (actor SYSTEM, actorId null); trả null nếu đã đổi trạng thái
 * (staff vừa xác nhận/khách vừa hủy) hoặc chưa quá hạn. Chạy 2 lần không hủy/hoàn kho lần hai.
 */
async function expireOneGuestCod(orderId: string, cutoff: Date, now: Date) {
  return prisma.$transaction(
    async (tx): Promise<ExpiredOrder | null> => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: {
          id: true,
          code: true,
          userId: true,
          contactEmail: true,
          status: true,
          paymentMethod: true,
          createdAt: true,
        },
      });
      if (
        !order ||
        order.status !== 'PENDING' ||
        order.userId !== null ||
        order.paymentMethod !== 'COD' ||
        order.createdAt.getTime() >= cutoff.getTime()
      ) {
        return null;
      }
      await cancelOrderTx(tx, {
        orderId,
        from: 'PENDING',
        actor: 'SYSTEM',
        actorId: null,
        reason: GUEST_COD_EXPIRE_REASON,
        now,
      });
      return {
        id: order.id,
        code: order.code,
        userId: order.userId,
        contactEmail: order.contactEmail,
        stripeSessionIds: [],
      };
    },
    { timeout: 30_000, maxWait: 10_000 },
  );
}

/**
 * Hủy tối đa 50 đơn COD khách vãng lai (`userId` null) `PENDING` tạo trước `now - GUEST_COD_HOLD_HOURS`
 * (index `[status, createdAt]`). Cùng advisory lock với job hết hạn thanh toán; mỗi đơn 1 transaction.
 * Không áp cho đơn của khách có tài khoản hay đơn online (đã có `expiresAt`).
 */
export async function runExpireGuestCodOnce(
  now: Date = new Date(),
  holdHours: number = env.GUEST_COD_HOLD_HOURS,
): Promise<ExpireGuestCodResult> {
  const cutoff = new Date(now.getTime() - holdHours * 3600 * 1000);
  return prisma.$transaction(
    async (lockTx): Promise<ExpireGuestCodResult> => {
      const rows = await lockTx.$queryRaw<Array<{ locked: boolean }>>`
        SELECT pg_try_advisory_xact_lock(${EXPIRE_PAYMENTS_LOCK_KEY}::bigint) AS locked`;
      if (!rows[0]?.locked) return { skipped: true };

      const candidates = await lockTx.order.findMany({
        where: {
          status: 'PENDING',
          userId: null,
          paymentMethod: 'COD',
          createdAt: { lt: cutoff },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: EXPIRE_BATCH_SIZE,
        select: { id: true },
      });

      const cancelled: ExpiredOrder[] = [];
      let errors = 0;
      for (const { id } of candidates) {
        try {
          const done = await expireOneGuestCod(id, cutoff, now);
          if (done) cancelled.push(done);
        } catch (err) {
          errors++;
          logger.error({ err, orderId: id }, 'Hủy đơn COD quá hạn xác nhận thất bại');
        }
      }
      return { skipped: false, cancelled, errors };
    },
    { timeout: 120_000, maxWait: 10_000 },
  );
}

export interface AfterExpiredOptions {
  paymentConfig?: PaymentConfig;
  /** HTTP client Stripe (test tiêm bản giả). */
  stripeHttp?: StripeHttp | undefined;
}

/**
 * Hook sau commit các đơn đã hủy vì quá hạn: gửi email hủy (§13.9) và best-effort expire phiên
 * Stripe còn mở (§13.6). Không bao giờ ném lỗi; lỗi chỉ log, không retry.
 */
export async function afterOrdersExpired(
  orders: readonly ExpiredOrder[],
  opts: AfterExpiredOptions = {},
): Promise<void> {
  if (orders.length === 0) return;
  logger.info(`Job hết hạn tự động: đã hủy ${orders.length} đơn`);
  for (const o of orders) {
    try {
      const row = await prisma.order.findUnique({ where: { id: o.id } });
      if (row) notifyOrderStatusChange(row);
    } catch (err) {
      logger.error({ err, orderId: o.id }, 'Gửi email hủy đơn quá hạn thất bại');
    }
    await expireStripeSessionsBestEffort(o.id, o.stripeSessionIds, {
      paymentConfig: opts.paymentConfig,
      stripeHttp: opts.stripeHttp,
    });
  }
}

async function safeRunExpire(): Promise<void> {
  try {
    const r = await runExpirePendingPaymentsOnce();
    if (!r.skipped) await afterOrdersExpired(r.cancelled);
  } catch (err) {
    logger.error({ err }, 'Job hết hạn thanh toán thất bại');
  }
  try {
    const g = await runExpireGuestCodOnce();
    if (!g.skipped) await afterOrdersExpired(g.cancelled);
  } catch (err) {
    logger.error({ err }, 'Job hủy đơn COD quá hạn xác nhận thất bại');
  }
}

async function safeRun(): Promise<void> {
  try {
    await runCleanupOnce();
  } catch (err) {
    logger.error({ err }, 'Job dọn dẹp thất bại');
  }
}

async function safeRunSaleRefresh(): Promise<void> {
  try {
    await runSaleRefreshOnce();
  } catch (err) {
    logger.error({ err }, 'Job làm mới giá theo mốc sale thất bại');
  }
}

async function safeRunAuthAuditCleanup(): Promise<void> {
  try {
    await runAuthAuditCleanupOnce();
  } catch (err) {
    logger.error({ err }, 'Job dọn audit xác thực thất bại');
  }
}

// ---------------------------------------------------------------------------
// Lịch chạy và tắt êm (D-079)

/** Lượt đang chạy: `stopBackgroundJobs` chờ chúng kết thúc trước khi đóng DB. */
const running = new Set<Promise<void>>();
let timers: Array<ReturnType<typeof setTimeout> | ReturnType<typeof setInterval>> = [];
let stopped = false;

function track(fn: () => Promise<void>): void {
  if (stopped) return;
  const p: Promise<void> = fn().finally(() => running.delete(p));
  running.add(p);
}

/**
 * Dọn dẹp: 1 lần sau ~30 giây, rồi mỗi 60 phút; hết hạn thanh toán: mỗi 60 giây;
 * làm mới giá theo mốc sale (D-080): 1 lần lúc khởi động rồi mỗi 10 phút;
 * dọn audit xác thực quá hạn lưu (D-089): sau ~90 giây rồi mỗi 24 giờ.
 * Không giữ process sống (unref). Dừng bằng `stopBackgroundJobs()`.
 */
export function startBackgroundJobs(): void {
  stopped = false;
  const first = setTimeout(() => track(safeRun), FIRST_RUN_DELAY_MS);
  const cleanup = setInterval(() => track(safeRun), INTERVAL_MS);
  const expire = setInterval(() => track(safeRunExpire), EXPIRE_INTERVAL_MS);
  const saleFirst = setTimeout(() => track(safeRunSaleRefresh), 0);
  const sale = setInterval(() => track(safeRunSaleRefresh), SALE_REFRESH_INTERVAL_MS);
  // D-089: dọn audit xác thực cũ: 1 lần sau ~90 giây, rồi mỗi 24 giờ.
  const authAuditFirst = setTimeout(
    () => track(safeRunAuthAuditCleanup),
    AUTH_AUDIT_FIRST_RUN_DELAY_MS,
  );
  const authAudit = setInterval(() => track(safeRunAuthAuditCleanup), AUTH_AUDIT_INTERVAL_MS);
  timers = [first, cleanup, expire, saleFirst, sale, authAuditFirst, authAudit];
  for (const t of timers) t.unref();
  logger.info(`Đã bật job nền (JOBS_ENABLED=${String(env.JOBS_ENABLED)})`);
}

/** Ngừng lên lịch, rồi CHỜ các lượt đang chạy kết thúc (không bao giờ ném lỗi). Gọi nhiều lần an toàn. */
export async function stopBackgroundJobs(): Promise<void> {
  stopped = true;
  for (const t of timers) {
    clearTimeout(t);
    clearInterval(t);
  }
  timers = [];
  await Promise.allSettled([...running]);
}
