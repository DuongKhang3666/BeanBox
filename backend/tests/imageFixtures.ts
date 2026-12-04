import sharp, { type Sharp } from 'sharp';

/**
 * Ảnh mẫu tất định cho test upload (D-093): sinh bằng sharp với tham số cố định, không ngẫu nhiên.
 * Nửa trái đỏ, nửa phải xanh để kiểm hướng xoay theo từng điểm ảnh.
 */
async function twoToneBase(width: number, height: number): Promise<Sharp> {
  const half = Math.floor(width / 2);
  const blue = await sharp({
    create: { width: width - half, height, channels: 3, background: { r: 0, g: 0, b: 255 } },
  })
    .png()
    .toBuffer();
  return sharp({
    create: { width, height, channels: 3, background: { r: 255, g: 0, b: 0 } },
  }).composite([{ input: blue, left: half, top: 0 }]);
}

export const tinyJpeg = async (width = 16, height = 8): Promise<Buffer> =>
  (await twoToneBase(width, height)).jpeg({ quality: 90 }).toBuffer();

export const tinyPng = async (width = 16, height = 8): Promise<Buffer> =>
  (await twoToneBase(width, height)).png().toBuffer();

export const tinyWebp = async (width = 16, height = 8): Promise<Buffer> =>
  (await twoToneBase(width, height)).webp({ lossless: true }).toBuffer();

export const EXIF_MARKER = 'bb-test-camera-owner-7f3a';

/** JPEG 40x20, EXIF Orientation=6 (xoay 90 độ CW khi hiển thị), có GPS và chuỗi nhận dạng trong EXIF. */
export async function jpegWithExif(): Promise<Buffer> {
  return (await twoToneBase(40, 20))
    .jpeg({ quality: 95 })
    .withMetadata({ orientation: 6 })
    .withExif({
      IFD0: { Artist: EXIF_MARKER },
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLatitude: '10/1 46/1 0/1',
        GPSLongitudeRef: 'E',
        GPSLongitude: '106/1 40/1 0/1',
      },
    })
    .toBuffer();
}

/** Ảnh 7000x6000 = 42 MP (> 40 MP) nhưng chỉ ~1 MB vì đồng màu: giả lập bom giải nén. */
export const hugePixelPng = (): Promise<Buffer> =>
  sharp({ create: { width: 7000, height: 6000, channels: 3, background: '#ffffff' } })
    .png({ compressionLevel: 1 })
    .toBuffer();
