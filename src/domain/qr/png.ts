import { encode } from 'uqr';

/**
 * B4-W13a: server-side QR code PNG for Telegram (design §C.5).
 *
 * Telegram does not render SVG, and the image must never go through a third-party
 * service. `uqr` already ships the QR matrix (browser + server), so the only missing
 * piece is a minimal PNG encoder: IHDR + one IDAT + IEND, 8-bit grayscale, no filters.
 *
 * Compression runs on both runtimes without adding a dependency:
 *   - Workers: `CompressionStream('deflate')` (zlib wrapper, exactly what PNG IDAT expects).
 *   - Node: `node:zlib` `deflateSync`, loaded dynamically so the Worker bundle never
 *     imports a Node builtin at module scope.
 */

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export type QrPngOptions = {
  /** Quiet zone in modules; 4 is the QR spec minimum. */
  border?: number;
  /** Pixels per module. */
  scale?: number;
  /** Test seam: override the deflate implementation. */
  deflate?: (data: Uint8Array) => Promise<Uint8Array>;
};

/** True on Cloudflare Workers (including `nodejs_compat`), false in Node. */
function isWorkersRuntime(): boolean {
  return typeof WebSocketPair !== 'undefined';
}

/** Workers path: Web Streams compression, zlib-wrapped `deflate`. */
export async function deflateWithCompressionStream(data: Uint8Array): Promise<Uint8Array> {
  const compressed = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(compressed).arrayBuffer());
}

/** Node path: `node:zlib`; dynamic import keeps it out of the Worker module graph. */
export async function deflateWithNodeZlib(data: Uint8Array): Promise<Uint8Array> {
  const { deflateSync } = await import('node:zlib');
  return new Uint8Array(deflateSync(data));
}

export function deflateForRuntime(data: Uint8Array): Promise<Uint8Array> {
  return isWorkersRuntime() ? deflateWithCompressionStream(data) : deflateWithNodeZlib(data);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function writeUint32(target: Uint8Array, offset: number, value: number) {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  writeUint32(chunk, 0, data.length);
  for (let index = 0; index < 4; index += 1) chunk[4 + index] = type.charCodeAt(index);
  chunk.set(data, 8);
  writeUint32(chunk, 8 + data.length, crc32(chunk.subarray(4, 8 + data.length)));
  return chunk;
}

/** Raw 8-bit grayscale scanlines: filter byte 0 followed by one byte per pixel. */
function renderScanlines(matrix: readonly (readonly boolean[])[], border: number, scale: number): Uint8Array {
  const modules = matrix.length + border * 2;
  const width = modules * scale;
  const raw = new Uint8Array((width + 1) * width);
  for (let y = 0; y < width; y += 1) {
    const rowOffset = y * (width + 1);
    raw[rowOffset] = 0;
    const moduleY = Math.floor(y / scale) - border;
    for (let x = 0; x < width; x += 1) {
      const moduleX = Math.floor(x / scale) - border;
      const black =
        moduleY >= 0 && moduleY < matrix.length && moduleX >= 0 && moduleX < matrix.length
          ? Boolean(matrix[moduleY]?.[moduleX])
          : false;
      raw[rowOffset + 1 + x] = black ? 0 : 255;
    }
  }
  return raw;
}

function ihdr(width: number, height: number): Uint8Array {
  const data = new Uint8Array(13);
  writeUint32(data, 0, width);
  writeUint32(data, 4, height);
  data[8] = 8; // bit depth
  data[9] = 0; // color type: grayscale
  data[10] = 0; // compression
  data[11] = 0; // filter
  data[12] = 0; // interlace
  return data;
}

/** Encodes a QR PNG for `value`. Returns `null` for an empty/blank value. */
export async function renderQrPng(value: string, options: QrPngOptions = {}): Promise<Uint8Array | null> {
  if (!value.trim()) return null;
  const border = Math.max(0, Math.min(16, Math.trunc(options.border ?? 4)));
  const scale = Math.max(1, Math.min(32, Math.trunc(options.scale ?? 8)));
  const matrix = encode(value, { ecc: 'M', border: 0 }).data;
  const width = (matrix.length + border * 2) * scale;
  const raw = renderScanlines(matrix, border, scale);
  const compressed = await (options.deflate ?? deflateForRuntime)(raw);
  return concatBytes([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr(width, width)),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}
