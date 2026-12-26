// Calls the API route directly with small generated images. No server, no network.
require('./register-ts.cjs');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const sharp = require('sharp');
const { POST } = require('../app/api/transform/route.ts');
const { assertSupportedImage, MAX_INPUT_PIXELS, MAX_UPLOAD_BYTES } = require('../lib/upload.ts');

const URL = 'http://localhost/api/transform';
const picture = () => sharp({ create: { width: 48, height: 32, channels: 3, background: '#4080c0' } });

function upload(bytes, { name = 'image', type = '', presetId = 'neon-contour' } = {}) {
  const body = new FormData();
  if (bytes !== null) body.append('image', new File([bytes], name, { type }));
  body.append('presetId', presetId);
  return POST(new Request(URL, { method: 'POST', body }));
}

async function assertRejected(response, status, message) {
  assert.equal(response.status, status);
  assert.match((await response.json()).error, message);
}

// A tiny JPEG whose header states another size. Enough for a check that must not decode pixels.
async function jpegClaiming(width, height) {
  const jpeg = await picture().jpeg().toBuffer();
  const frame = jpeg.indexOf(Buffer.from([0xff, 0xc0]));
  jpeg.writeUInt16BE(height, frame + 5);
  jpeg.writeUInt16BE(width, frame + 7);
  return jpeg;
}

for (const format of ['png', 'jpeg', 'webp']) {
  test(`accepts ${format}`, async () => {
    const response = await upload(await picture().toFormat(format).toBuffer());
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.deepEqual([result.mimeType, result.width, result.height], ['image/png', 48, 32]);
  });
}

test('accepts an allowed image with a wrong name or type', async () => {
  const jpeg = await picture().jpeg().toBuffer();
  assert.equal((await upload(jpeg, { name: 'photo.png', type: 'image/png' })).status, 200);
  assert.equal((await upload(jpeg, { name: 'photo', type: 'application/octet-stream' })).status, 200);
});

for (const format of ['gif', 'tiff', 'avif']) {
  test(`rejects ${format}`, async () => {
    await assertRejected(await upload(await picture().toFormat(format).toBuffer()), 415, /PNG, JPEG or WebP/);
  });
}

test('switches the other decoders off for the whole process', async () => {
  const gif = await picture().gif().toBuffer();
  await assert.rejects(sharp(gif).metadata(), /unsupported image format/);
});

test('rejects other content, even when it is named like an image', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="32"/>';
  for (const content of [svg, 'plain text', '']) {
    await assertRejected(await upload(content, { name: 'a.png', type: 'image/png' }), 415, /PNG, JPEG or WebP/);
  }
});

test('accepts a file of exactly the maximum size and rejects one byte more', async () => {
  const jpeg = await picture().jpeg().toBuffer();
  const padded = (size) => Buffer.concat([jpeg, Buffer.alloc(size - jpeg.length)]);
  assert.equal((await upload(padded(MAX_UPLOAD_BYTES))).status, 200);
  await assertRejected(await upload(padded(MAX_UPLOAD_BYTES + 1)), 413, /limit is 16 MB/);
});

test('rejects a too large Content-Length without reading the body', async () => {
  const headers = { 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(MAX_UPLOAD_BYTES * 2) };
  const request = new Request(URL, { method: 'POST', headers, body: 'x' });
  await assertRejected(await POST(request), 413, /limit is 16 MB/);
  assert.equal(request.bodyUsed, false);
});

test('stops reading an endless body without Content-Length and keeps the connection usable', async () => {
  let sent = 0;
  const body = new Readable({
    read() {
      sent += 65536;
      this.push(Buffer.alloc(65536));
    }
  });
  const headers = { 'content-type': 'multipart/form-data; boundary=x' };
  await assertRejected(await POST(new Request(URL, { method: 'POST', headers, body, duplex: 'half' })), 413, /limit is 16 MB/);
  assert.ok(sent < MAX_UPLOAD_BYTES * 1.1, `read ${sent} bytes`);
  assert.equal(body.destroyed, false);
});

test('limits the number of pixels before decoding', async () => {
  const check = async (width, height) => assertSupportedImage(new File([await jpegClaiming(width, height)], 'a.jpg'));
  await check(12_000, 9_000); // 108-megapixel phone photo
  await check(MAX_INPUT_PIXELS / 10_000, 10_000);
  await assert.rejects(check(MAX_INPUT_PIXELS / 10_000 + 1, 10_000), { status: 413, message: /120 megapixels/ });
  await assert.rejects(check(20_000, 20_000), { status: 413, message: /120 megapixels/ }); // above sharp's own limit
});

test('keeps the existing checks', async () => {
  await assertRejected(await upload(null), 400, /Missing image file/);
  await assertRejected(await upload(await picture().png().toBuffer(), { presetId: 'nope' }), 400, /Unknown preset/);
});

test('rejects non-multipart requests and invalid multipart bodies with 400 and safe messages', async () => {
  const png = await picture().png().toBuffer();
  for (const [headers, body] of [
    [{ 'content-type': 'application/json' }, '{}'],
    [{ 'content-type': 'text/plain' }, 'hello'],
    [{ 'content-type': 'image/png' }, png],
    [{}, png],
    [{ 'content-type': 'multipart/form-data' }, '--x--']
  ]) {
    const req = new Request(URL, { method: 'POST', headers, body });
    await assertRejected(await POST(req), 400, /multipart\/form-data/);
    assert.equal(req.bodyUsed, false);
  }
  await assertRejected(
    await POST(new Request(URL, { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=abc' }, body: '' })),
    400,
    /Invalid multipart form upload/
  );
});

test('rejects prototype keys and non-string presetId values', async () => {
  const png = await picture().png().toBuffer();
  for (const presetId of ['toString', 'constructor', '__proto__']) {
    await assertRejected(await upload(png, { presetId }), 400, /Unknown preset/);
  }
  const form = new FormData();
  form.append('image', new File([png], 'a.png', { type: 'image/png' }));
  form.append('presetId', new File(['neon-contour'], 'p.txt', { type: 'text/plain' }));
  await assertRejected(await POST(new Request(URL, { method: 'POST', body: form })), 400, /Unknown preset/);
});

test('accepts UTF-8 filenames, legacy JPEG MIME aliases, and multipart charset parameters', async () => {
  const jpeg = await picture().jpeg().toBuffer();
  assert.equal((await upload(jpeg, { name: 'фото_日本語.jfif', type: 'image/pjpeg' })).status, 200);
  const b = 'SafeBoundary123';
  const body = Buffer.concat([
    Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="image"; filename="a.jpg"\r\nContent-Type: image/jpg\r\n\r\n`),
    jpeg,
    Buffer.from(`\r\n--${b}--\r\n`)
  ]);
  const res = await POST(new Request(URL, { method: 'POST', headers: { 'content-type': `multipart/form-data; boundary="${b}"; charset=utf-8` }, body }));
  assert.equal(res.status, 200);
});

test('returns a generic 500 error without leaking internal error details', async () => {
  const failingStream = new Readable({
    read() {
      this.destroy(new Error('internal secret path /srv/private/detail'));
    }
  });
  const res = await POST(
    new Request(URL, {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=x' },
      body: failingStream,
      duplex: 'half'
    })
  );
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: 'Transform failed' });
});
