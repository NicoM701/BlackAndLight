// Runs the image pipeline on small generated images. No server, no network.
require('./register-ts.cjs');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const sharp = require('sharp');
const { transformImage, analyzeImage, renderFrameFromAnalysis } = require('../lib/pipeline.ts');
const { PRESET_LIST } = require('../lib/presets.ts');

// A gradient with a bright disc: smooth areas plus one clear edge.
function scene(width, height) {
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inDisc = Math.hypot(x - width / 2, y - height / 2) < Math.min(width, height) / 4;
      data.fill(inDisc ? 230 : Math.round((x / width) * 90 + (y / height) * 60), (y * width + x) * 3, (y * width + x + 1) * 3);
    }
  }
  return sharp(data, { raw: { width, height, channels: 3 } });
}

for (const { id: presetId } of PRESET_LIST) {
  test(`${presetId}: output is pure black and white and repeatable`, async () => {
    const input = await scene(160, 120).png().toBuffer();
    const result = await transformImage(input, { presetId });
    const pixels = await sharp(result.png).raw().toBuffer();
    assert.ok(pixels.every((value) => value === 0 || value === 255));
    assert.ok(result.metrics.whiteRatio > 0 && result.metrics.whiteRatio < 0.5);
    assert.ok((await transformImage(input, { presetId })).png.equals(result.png));
  });
}

test('sizes: shrinks to 1024, never enlarges, follows the EXIF rotation', async () => {
  const size = async (image) => {
    const { width, height } = await transformImage(await image.toBuffer(), { presetId: 'neon-contour' });
    return [width, height];
  };
  assert.deepEqual(await size(scene(1600, 800).jpeg()), [1024, 512]);
  assert.deepEqual(await size(scene(60, 40).png()), [60, 40]);
  assert.deepEqual(await size(scene(60, 40).withMetadata({ orientation: 6 }).jpeg()), [40, 60]);
});

test('handles the usual PNG, JPEG and WebP variants', async () => {
  const variants = {
    'grey JPEG': scene(90, 60).toColourspace('b-w').jpeg(),
    'CMYK JPEG': scene(90, 60).toColourspace('cmyk').jpeg(),
    'progressive JPEG': scene(90, 60).jpeg({ progressive: true }),
    'transparent PNG': scene(90, 60).ensureAlpha(0.5).png(),
    'palette PNG': scene(90, 60).png({ palette: true }),
    '16-bit PNG': scene(90, 60).toColourspace('rgb16').png(),
    '16-bit P3 ICC PNG': scene(90, 60).toColourspace('rgb16').withIccProfile('p3').png(),
    'lossless WebP': scene(90, 60).webp({ lossless: true }),
    'transparent WebP': scene(90, 60).ensureAlpha(0.5).webp()
  };
  for (const [name, image] of Object.entries(variants)) {
    const { width, height, metrics } = await transformImage(await image.toBuffer(), { presetId: 'neon-contour' });
    assert.deepEqual([width, height], [90, 60], name);
    assert.ok(metrics.whiteRatio > 0 && metrics.whiteRatio < 0.5, name);
  }
});

test('handles all 8 EXIF orientations for JPEG and WebP and motion frame rendering', async () => {
  for (let orientation = 1; orientation <= 8; orientation += 1) {
    const expected = orientation >= 5 ? [40, 60] : [60, 40];
    for (const [label, buf] of [
      [`jpeg-ori-${orientation}`, await scene(60, 40).withMetadata({ orientation }).jpeg().toBuffer()],
      [`webp-ori-${orientation}`, await scene(60, 40).withMetadata({ orientation }).webp({ lossless: true }).toBuffer()]
    ]) {
      const { width, height } = await transformImage(buf, { presetId: 'neon-contour' });
      assert.deepEqual([width, height], expected, label);
    }
  }
  const input = await scene(80, 60).png().toBuffer();
  const analysis = await analyzeImage(input, { presetId: 'topo-stroke' });
  const f0 = await renderFrameFromAnalysis(analysis, { phase: 0, flowStrength: 0, jitter: 0 });
  const direct = await transformImage(input, { presetId: 'topo-stroke' });
  assert.ok(f0.png.equals(direct.png));
});

test('component statistics handle many isolated pixels without exceeding the argument limit', () => {
  const { connectedComponents } = require('../lib/metrics.ts');
  const width = 1024, height = 1024;
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) data[y * width + x] = 1;
  }
  const stats = connectedComponents({ width, height, data });
  assert.equal(stats.count, 262144);
  assert.equal(stats.maxArea, 1);
  assert.equal(stats.meanArea, 1);
});

test('component maximum covers empty images and differently sized regions', () => {
  const { connectedComponents } = require('../lib/metrics.ts');
  const image = { width: 4, height: 2, data: new Uint8Array(8) };
  assert.equal(connectedComponents(image).maxArea, 0);
  image.data.set([1, 0, 1, 1, 0, 0, 0, 1]);
  const stats = connectedComponents(image);
  assert.deepEqual(stats.areas, [1, 3]);
  assert.equal(stats.maxArea, 3);
  assert.equal(stats.meanArea, 2);
});
