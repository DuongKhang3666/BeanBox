import { randomBytes } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { writeAudit } from '../../../lib/audit.js';
import { AppError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';

export const UPLOAD_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type UploadType = (typeof UPLOAD_TYPES)[number];
export const MAX_UPLOAD_BYTES = '5mb';

const EXT: Record<UploadType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const INVALID_FILE_MSG = 'Chỉ chấp nhận ảnh JPG, PNG hoặc WebP';
export const invalidFile = () =>
  new AppError(400, 'VALIDATION_ERROR', 'Dữ liệu không hợp lệ', [
    { field: 'file', message: INVALID_FILE_MSG },
  ]);

/**
 * D-093: trần số điểm ảnh khi giải mã (chống bom giải nén: PNG/WebP vài trăm KB có thể bung thành
 * hàng trăm MB). 40 MP đủ cho ảnh máy ảnh phổ thông; ảnh dưới 5 MB mà vượt 40 MP gần như chỉ là ảnh trống/bom.
 */
export const MAX_INPUT_PIXELS = 40_000_000;
/** Cạnh dài tối đa của ảnh lưu (giảm dung lượng; cửa hàng không cần ảnh gốc lớn hơn). Không phóng to ảnh nhỏ. */
export const MAX_EDGE_PX = 2560;
const TOO_MANY_PIXELS_MSG = 'Ảnh có quá nhiều điểm ảnh (tối đa 40 megapixel)';

const SHARP_FORMAT: Record<UploadType, string> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/**
 * D-093: giải mã rồi MÃ HÓA LẠI ảnh, cùng định dạng. Kết quả không mang theo bất cứ byte nào của tệp gốc
 * ngoài điểm ảnh: không EXIF/GPS/ICC/XMP/comment, không dữ liệu nối sau (polyglot ZIP/HTML/PHP).
 * Lỗi giải mã hoặc định dạng thật lệch Content-Type -> 400 VALIDATION_ERROR (field file).
 */
export async function reencodeImage(buffer: Buffer, type: UploadType): Promise<Buffer> {
  try {
    // failOn mặc định 'warning': ảnh cụt/hỏng bị từ chối thay vì lưu bản vá lỗi.
    const input = sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'warning' });
    const meta = await input.metadata();
    if (meta.format !== SHARP_FORMAT[type]) throw invalidFile();
    // .rotate() không đối số: xoay theo EXIF Orientation rồi xóa thẻ này. Không gọi withMetadata/keepMetadata
    // nên đầu ra không có metadata; sharp đổi ảnh có ICC sang sRGB trước khi bỏ profile nên màu không lệch.
    const pipeline = input
      .rotate()
      .resize({ width: MAX_EDGE_PX, height: MAX_EDGE_PX, fit: 'inside', withoutEnlargement: true });
    switch (type) {
      case 'image/jpeg':
        return await pipeline.jpeg({ quality: 85, mozjpeg: false }).toBuffer();
      case 'image/png':
        return await pipeline.png({ compressionLevel: 9 }).toBuffer();
      case 'image/webp':
        return await pipeline.webp({ quality: 85 }).toBuffer();
    }
  } catch (e) {
    if (e instanceof AppError) throw e;
    if (e instanceof Error && /pixel limit/i.test(e.message)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Dữ liệu không hợp lệ', [
        { field: 'file', message: TOO_MANY_PIXELS_MSG },
      ]);
    }
    throw invalidFile();
  }
}

export function isUploadType(t: string | undefined): t is UploadType {
  return t !== undefined && (UPLOAD_TYPES as readonly string[]).includes(t);
}

const startsWith = (buf: Buffer, bytes: readonly number[], offset = 0) =>
  buf.length >= offset + bytes.length && bytes.every((b, i) => buf[offset + i] === b);

/** Magic bytes phải khớp Content-Type khai báo. */
export function matchesMagic(buf: Buffer, type: UploadType): boolean {
  switch (type) {
    case 'image/jpeg':
      return startsWith(buf, [0xff, 0xd8, 0xff]);
    case 'image/png':
      return startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/webp':
      return (
        startsWith(buf, [0x52, 0x49, 0x46, 0x46]) && // "RIFF"
        startsWith(buf, [0x57, 0x45, 0x42, 0x50], 8) // "WEBP"
      );
  }
}

export interface SaveUploadArgs {
  buffer: Buffer;
  contentType: UploadType;
  uploadsDir: string;
  actorId: string;
  ip: string | null;
}

export interface UploadResult {
  url: string;
  contentType: UploadType;
  size: number;
}

export async function saveUpload(args: SaveUploadArgs): Promise<UploadResult> {
  const { contentType, actorId, ip } = args;
  // Không bao giờ ghi bản gốc: chỉ ghi bản đã mã hóa lại (D-093). Làm TRƯỚC khi tạo thư mục/tệp.
  const buffer = await reencodeImage(args.buffer, contentType);
  const root = path.resolve(args.uploadsDir);
  const now = new Date();
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const rel = `products/${yyyy}/${mm}/${randomBytes(16).toString('hex')}.${EXT[contentType]}`;
  const abs = path.resolve(root, rel);
  if (!abs.startsWith(root + path.sep))
    throw new Error('Đường dẫn upload nằm ngoài thư mục uploads');

  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, buffer, { flag: 'wx' });

  const url = `/uploads/${rel}`;
  try {
    await prisma.$transaction(async (tx) => {
      await writeAudit(tx, {
        actorId,
        action: 'upload.create',
        entity: 'Upload',
        entityId: null,
        diff: { url: [null, url] },
        ip,
      });
    });
  } catch (e) {
    await unlink(abs).catch(() => undefined); // không để lại file mồ côi nếu audit lỗi
    throw e;
  }
  return { url, contentType, size: buffer.length };
}
