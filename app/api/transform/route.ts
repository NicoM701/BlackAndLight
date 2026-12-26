import { NextResponse } from 'next/server';
import { transformImage } from '@/lib/pipeline';
import { PRESETS, type PresetId } from '@/lib/presets';
import { assertSupportedImage, readUploadForm, UploadError } from '@/lib/upload';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function POST(req: Request) {
  try {
    const form = await readUploadForm(req);
    const file = form.get('image');
    const rawPreset = form.get('presetId');
    const presetId = rawPreset === null || rawPreset === '' ? 'neon-contour' : rawPreset;

    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: 'Missing image file' }, { status: 400 });
    }

    if (typeof presetId !== 'string' || !Object.hasOwn(PRESETS, presetId)) {
      return NextResponse.json({ error: 'Unknown preset' }, { status: 400 });
    }

    const bytes = await assertSupportedImage(file);
    const result = await transformImage(bytes, { presetId: presetId as PresetId });

    return NextResponse.json({
      imageBase64: result.png.toString('base64'),
      mimeType: 'image/png',
      width: result.width,
      height: result.height,
      metrics: result.metrics,
      preset: {
        id: result.preset.id,
        name: result.preset.name,
        description: result.preset.description
      }
    });
  } catch (error) {
    if (error instanceof UploadError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: 'Transform failed' }, { status: 500 });
  }
}
