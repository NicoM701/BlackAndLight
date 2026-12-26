import sharp from 'sharp';

// Upload limits for POST /api/transform. The README lists the same values.
export const MAX_UPLOAD_BYTES = 16 * 1024 * 1024;
export const MAX_INPUT_PIXELS = 120_000_000; // enough for 108-megapixel phone photos

const ALLOWED_FORMATS = ['jpeg', 'png', 'webp'];
const MULTIPART_OVERHEAD_BYTES = 64 * 1024; // boundaries, part headers and small text fields

// sharp can open many more formats. Switch off every decoder except the three we accept.
// This applies to the whole Node.js process.
sharp.block({ operation: ['VipsForeignLoad'] });
sharp.unblock({ operation: ['VipsForeignLoadJpeg', 'VipsForeignLoadPng', 'VipsForeignLoadWebp'] });

export class UploadError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

function fileTooLarge() {
  return new UploadError(`Image file is too large. The limit is ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`, 413);
}

// Like req.formData(), but stops reading once the body is larger than any allowed upload.
export async function readUploadForm(req: Request): Promise<FormData> {
  const maxBytes = MAX_UPLOAD_BYTES + MULTIPART_OVERHEAD_BYTES;
  if (Number(req.headers.get('content-length')) > maxBytes) throw fileTooLarge();

  const contentType = req.headers.get('content-type') ?? '';
  if (!/^\s*multipart\/form-data\s*;/i.test(contentType)) {
    throw new UploadError('Request must be a multipart/form-data upload.', 400);
  }

  // Chunked requests have no Content-Length, so count what arrives as well.
  const reader = req.body?.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    // Don't cancel the reader: that would close the connection before the client gets the error.
    if (received > maxBytes) throw fileTooLarge();
    chunks.push(value);
  }

  try {
    return await new Response(Buffer.concat(chunks), { headers: { 'content-type': contentType } }).formData();
  } catch {
    throw new UploadError('Invalid multipart form upload.', 400);
  }
}

async function readImageHeader(bytes: Buffer) {
  try {
    // Reads the header only. sharp's own pixel limit is off so that ours can give a clear error.
    return await sharp(bytes, { limitInputPixels: false }).metadata();
  } catch {
    return null;
  }
}

// Checks the real content. File names and browser-reported types are often wrong.
export async function assertSupportedImage(file: File): Promise<Buffer> {
  if (file.size > MAX_UPLOAD_BYTES) throw fileTooLarge();

  const bytes = Buffer.from(await file.arrayBuffer());
  const header = await readImageHeader(bytes);
  if (!header?.format || !ALLOWED_FORMATS.includes(header.format) || !header.width || !header.height) {
    throw new UploadError('Unsupported or unreadable image. Use a PNG, JPEG or WebP file.', 415);
  }
  if (header.width * header.height > MAX_INPUT_PIXELS) {
    throw new UploadError(`Image has too many pixels. The limit is ${MAX_INPUT_PIXELS / 1e6} megapixels.`, 413);
  }
  return bytes;
}
