// 画像を圧縮する（長辺1920px・WebP画質0.8）
// Galaxy（Chrome）はブラウザ標準のWebP変換を使う。
// iPad（Safari）は標準でWebPにできんから、変換ライブラリ（jSquash）を使う。
// 戻り値：{ blob, width, height }（幅と高さはファイル名に入れて、表示前に形を決めるのに使う）

const WEBP_ENCODER_URL = 'https://cdn.jsdelivr.net/npm/@jsquash/webp@1.5.0/encode.js';

export const MAX_SIZE = 1920;
export const QUALITY = 0.8;

// 画像を読み込む（createImageBitmap が使えんときは <img> で読む）
async function loadSource(file) {
  try {
    const bitmap = await createImageBitmap(file);
    return { source: bitmap, width: bitmap.width, height: bitmap.height, done: () => bitmap.close() };
  } catch {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    try {
      await img.decode();
    } catch (e) {
      URL.revokeObjectURL(url);
      throw new Error('この画像は読み込めんかった');
    }
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, done: () => URL.revokeObjectURL(url) };
  }
}

export async function compressImage(file, maxSize = MAX_SIZE, quality = QUALITY) {
  const src = await loadSource(file);

  // 縮小率（小さい画像は拡大しない）
  const scale = Math.min(1, maxSize / Math.max(src.width, src.height));
  const width = Math.max(1, Math.round(src.width * scale));
  const height = Math.max(1, Math.round(src.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(src.source, 0, 0, width, height);
  src.done();

  // まずブラウザ標準でWebPにする（Galaxyはこっちで終わり）
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
  if (blob && blob.type === 'image/webp') {
    return { blob, width, height };
  }

  // iPadのSafariは標準でWebPにできんから、変換ライブラリを使う
  const { default: encodeWebP } = await import(WEBP_ENCODER_URL);
  const imageData = ctx.getImageData(0, 0, width, height);
  const buffer = await encodeWebP(imageData, { quality: Math.round(quality * 100) });
  return { blob: new Blob([buffer], { type: 'image/webp' }), width, height };
}
