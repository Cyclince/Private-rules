import { inflateSync } from 'node:zlib';
import { encode } from 'uqr';
import { describe, expect, it } from 'vitest';
import {
  deflateWithCompressionStream,
  deflateWithNodeZlib,
  renderQrPng,
  type QrPngOptions,
} from '../../src/domain/qr/png';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

type PngChunk = { type: string; data: Buffer; crc: number };

/** Minimal PNG reader: validates the signature and every chunk CRC (no image library). */
function parsePng(bytes: Uint8Array): { width: number; height: number; chunks: PngChunk[] } {
  const buffer = Buffer.from(bytes);
  expect([...buffer.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunks: PngChunk[] = [];
  let offset = 8;
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    const crc = buffer.readUInt32BE(offset + 8 + length);
    expect(crc, `${type} CRC`).toBe(crc32(buffer.subarray(offset + 4, offset + 8 + length)));
    chunks.push({ type, data, crc });
    offset += 12 + length;
  }
  const ihdr = chunks.find((chunk) => chunk.type === 'IHDR');
  expect(ihdr).toBeTruthy();
  expect(ihdr!.data.length).toBe(13);
  return { width: ihdr!.data.readUInt32BE(0), height: ihdr!.data.readUInt32BE(4), chunks };
}

async function expectValidQrPng(url: string, options: QrPngOptions = {}) {
  const png = await renderQrPng(url, options);
  expect(png).not.toBeNull();
  const parsed = parsePng(png!);
  const border = options.border ?? 4;
  const scale = options.scale ?? 8;
  const expectedSide = (encode(url, { ecc: 'M', border: 0 }).size + border * 2) * scale;
  expect(parsed.width).toBe(expectedSide);
  expect(parsed.height).toBe(expectedSide);
  expect(parsed.chunks.map((chunk) => chunk.type)).toEqual(['IHDR', 'IDAT', 'IEND']);
  const raw = inflateSync(Buffer.from(parsed.chunks.find((chunk) => chunk.type === 'IDAT')!.data));
  expect(raw.length).toBe((expectedSide + 1) * expectedSide);
  // Every scanline starts with filter byte 0 (no filtering).
  for (let row = 0; row < expectedSide; row += 1) expect(raw[row * (expectedSide + 1)]).toBe(0);
  // Quiet zone is white, and the code itself contains black modules.
  expect(raw[1]).toBe(255);
  expect(raw.includes(0)).toBe(true);
  return png!;
}

describe('B4-W13a server-side QR PNG (no third-party service, no new dependency)', () => {
  it('writes a valid uqr-derived PNG with correct signature, CRCs, and dimensions', async () => {
    const png = await expectValidQrPng('https://rules.example.com/t/token/ai/mihomo.yaml');
    expect(await renderQrPng('   ')).toBeNull();
    const other = await expectValidQrPng('https://rules.example.com/t/token/netflix/singbox.json');
    expect(Buffer.from(png).equals(Buffer.from(other))).toBe(false);
  });

  it('runs on both runtimes: node:zlib and CompressionStream produce the same PNG pixels', async () => {
    const url = 'https://rules.example.com/t/secret/ai/mihomo.yaml';
    const nodePng = await expectValidQrPng(url, { deflate: deflateWithNodeZlib });
    const workersPng = await expectValidQrPng(url, { deflate: deflateWithCompressionStream });
    const idat = (png: Uint8Array) => parsePng(png).chunks.find((chunk) => chunk.type === 'IDAT')!.data;
    expect(inflateSync(Buffer.from(idat(workersPng))).equals(inflateSync(Buffer.from(idat(nodePng))))).toBe(true);
    expect(nodePng.length).toBeGreaterThan(100);
  });
});
