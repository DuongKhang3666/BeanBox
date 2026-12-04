import { createRequire } from 'node:module';
import pino, { type DestinationStream, type Logger } from 'pino';
import { env } from '../config/env.js';
import { serializeErrForLog } from './logSafe.js';

/** pino-pretty là devDependency: image runtime (chỉ dependency production) không có, nên kiểm trước khi bật (D-066). */
function hasPinoPretty(): boolean {
  try {
    createRequire(import.meta.url).resolve('pino-pretty');
    return true;
  } catch {
    return false;
  }
}

/**
 * Tạo logger với cấu hình chuẩn của app. Tách ra để test được cấu hình thật bằng đích ghi tiêm vào
 * (D-096: `err` đi qua `serializeErrForLog`, không ghi message/giá trị người dùng của Prisma, mailer...).
 */
export function createLogger(destination?: DestinationStream, level?: string): Logger {
  const options = {
    level: level ?? env.LOG_LEVEL ?? (env.NODE_ENV === 'test' ? 'silent' : 'info'),
    redact: {
      paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
      censor: '[REDACTED]',
    },
    serializers: { err: serializeErrForLog },
  };
  if (destination) return pino(options, destination);
  return pino({
    ...options,
    ...(env.NODE_ENV === 'development' && hasPinoPretty()
      ? { transport: { target: 'pino-pretty', options: { colorize: true } } }
      : {}),
  });
}

export const logger = createLogger();
