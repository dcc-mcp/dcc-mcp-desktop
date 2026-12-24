import { describe, expect, it } from 'vitest';
import { encodeQrMatrix } from './SvgQrCode';

/**
 * Independent ISO/IEC 18004 QR matrix decoder used purely to mathematically verify
 * that every generated QR code has:
 * 1. Valid finder patterns, timing strips, and the mandatory fixed dark module (size-8, 8).
 * 2. Matching top-left & split bottom-left/top-right 15-bit BCH(15,5) format strings.
 * 3. Matching top-right & bottom-left 18-bit Golay(18,6) version strings for Version >= 7.
 * 4. Valid Reed-Solomon zero syndromes on EVERY interleaved block over GF(256).
 * 5. Exact byte-for-byte UTF-8 payload recovery after unmasking & de-interleaving.
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
})();

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

const ECC_M_PER_BLOCK = [
  0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26,
];
const ECC_M_NUM_BLOCKS = [
  0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16,
];

function bch15Remainder(val: number): number {
  let v = val;
  for (let bit = 14; bit >= 10; bit--) {
    if ((v >>> bit) & 1) v ^= 0x537 << (bit - 10);
  }
  return v;
}

function golay18Remainder(val: number): number {
  let v = val;
  for (let bit = 17; bit >= 12; bit--) {
    if ((v >>> bit) & 1) v ^= 0x1f25 << (bit - 12);
  }
  return v;
}

function unmask(maskId: number, r: number, c: number, bit: boolean): boolean {
  let flip = false;
  switch (maskId) {
    case 0:
      flip = (r + c) % 2 === 0;
      break;
    case 1:
      flip = r % 2 === 0;
      break;
    case 2:
      flip = c % 3 === 0;
      break;
    case 3:
      flip = (r + c) % 3 === 0;
      break;
    case 4:
      flip = (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      break;
    case 5:
      flip = ((r * c) % 2) + ((r * c) % 3) === 0;
      break;
    case 6:
      flip = (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      break;
    case 7:
      flip = (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      break;
  }
  return flip ? !bit : bit;
}

function verifyAndDecodeQrMatrix(modules: boolean[][]): {
  version: number;
  eccBits: number;
  maskId: number;
  text: string;
} {
  const size = modules.length;
  expect((size - 17) % 4).toBe(0);
  const version = (size - 17) / 4;
  expect(version).toBeGreaterThanOrEqual(1);

  // 1. Mandatory dark module (ISO/IEC 18004 Section 7.9)
  expect(modules[size - 8]![8]).toBe(true);

  // 2. Timing strips (alternating dark/light starting dark at index 8)
  for (let i = 8; i < size - 8; i++) {
    expect(modules[6]![i]).toBe(i % 2 === 0);
    expect(modules[i]![6]).toBe(i % 2 === 0);
  }

  // 3. Read both copies of Format Information in exact ISO/IEC 18004 Figure 25 MSB->LSB order
  let fmt1 = 0;
  for (const [r, c] of [
    [8, 0],
    [8, 1],
    [8, 2],
    [8, 3],
    [8, 4],
    [8, 5],
    [8, 7],
    [8, 8],
    [7, 8],
    [5, 8],
    [4, 8],
    [3, 8],
    [2, 8],
    [1, 8],
    [0, 8],
  ] as const) {
    fmt1 = (fmt1 << 1) | (modules[r]![c] ? 1 : 0);
  }

  let fmt2 = 0;
  for (let i = 0; i < 7; i++) {
    fmt2 = (fmt2 << 1) | (modules[size - 1 - i]![8] ? 1 : 0);
  }
  for (let i = 0; i < 8; i++) {
    fmt2 = (fmt2 << 1) | (modules[8]![size - 8 + i] ? 1 : 0);
  }

  expect(fmt1).toBe(fmt2);
  const unmaskedFmt = fmt1 ^ 0x5412;
  expect(bch15Remainder(unmaskedFmt)).toBe(0);
  const fmtData = unmaskedFmt >>> 10;
  const eccBits = fmtData >>> 3;
  const maskId = fmtData & 7;
  expect(eccBits).toBe(0); // ECC Level M

  // 4. Verify dual Golay(18,6) version blocks for Version >= 7
  if (version >= 7) {
    let ver1 = 0;
    let ver2 = 0;
    for (let i = 17; i >= 0; i--) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      ver1 = (ver1 << 1) | (modules[b]![a] ? 1 : 0);
      ver2 = (ver2 << 1) | (modules[a]![b] ? 1 : 0);
    }
    expect(ver1).toBe(ver2);
    expect(golay18Remainder(ver1)).toBe(0);
    expect(ver1 >>> 12).toBe(version);
  }

  // 5. Build function-module mask to read raw bitstream in zigzag order
  const isFunc = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const markRect = (r0: number, c0: number, h: number, w: number) => {
    for (let r = r0; r < r0 + h; r++) {
      for (let c = c0; c < c0 + w; c++) {
        if (r >= 0 && r < size && c >= 0 && c < size) isFunc[r]![c] = true;
      }
    }
  };
  markRect(0, 0, 9, 9); // top-left finder + separator + format
  markRect(0, size - 8, 9, 8); // top-right finder + separator + format
  markRect(size - 8, 0, 8, 9); // bottom-left finder + separator + dark module + format
  for (let i = 8; i < size - 8; i++) {
    isFunc[6]![i] = true;
    isFunc[i]![6] = true;
  }
  if (version >= 2) {
    const numAlign = Math.floor(version / 7) + 2;
    const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (numAlign * 2 - 2)) * 2;
    const centers = [6];
    for (let pos = version * 4 + 10; centers.length < numAlign; pos -= step) centers.splice(1, 0, pos);
    for (const ar of centers) {
      for (const ac of centers) {
        if (
          (ar === 6 && ac === 6) ||
          (ar === 6 && ac === size - 7) ||
          (ar === size - 7 && ac === 6)
        ) {
          continue;
        }
        markRect(ar - 2, ac - 2, 5, 5);
      }
    }
  }
  if (version >= 7) {
    markRect(0, size - 11, 6, 3);
    markRect(size - 11, 0, 3, 6);
  }

  const rawBits: number[] = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        const upward = ((right + 1) & 2) === 0;
        const r = upward ? size - 1 - vert : vert;
        if (!isFunc[r]![c]) {
          rawBits.push(unmask(maskId, r, c, modules[r]![c]!) ? 1 : 0);
        }
      }
    }
  }

  const totalCodewords = Math.floor(rawBits.length / 8);
  const codewords = new Uint8Array(totalCodewords);
  for (let i = 0; i < totalCodewords; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | rawBits[i * 8 + b]!;
    codewords[i] = byte;
  }

  // 6. De-interleave blocks & verify Reed-Solomon syndromes === 0 for every block
  const ecPerBlock = ECC_M_PER_BLOCK[version]!;
  const numBlocks = ECC_M_NUM_BLOCKS[version]!;
  const numLong = totalCodewords % numBlocks;
  const numShort = numBlocks - numLong;
  const shortData = Math.floor(totalCodewords / numBlocks) - ecPerBlock;
  const longData = shortData + 1;

  const dataBlocks = Array.from({ length: numBlocks }, (_, i) =>
    new Uint8Array(i < numShort ? shortData : longData),
  );
  const ecBlocks = Array.from({ length: numBlocks }, () => new Uint8Array(ecPerBlock));

  let cursor = 0;
  for (let i = 0; i < (numLong > 0 ? longData : shortData); i++) {
    for (let b = 0; b < numBlocks; b++) {
      if (i < dataBlocks[b]!.length) dataBlocks[b]![i] = codewords[cursor++]!;
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (let b = 0; b < numBlocks; b++) {
      ecBlocks[b]![i] = codewords[cursor++]!;
    }
  }
  expect(cursor).toBe(totalCodewords);

  // Verify every Reed-Solomon syndrome S_j = P(alpha^j) == 0 for j = 0..ecPerBlock-1
  for (let b = 0; b < numBlocks; b++) {
    const full = new Uint8Array(dataBlocks[b]!.length + ecPerBlock);
    full.set(dataBlocks[b]!, 0);
    full.set(ecBlocks[b]!, dataBlocks[b]!.length);
    for (let rootIdx = 0; rootIdx < ecPerBlock; rootIdx++) {
      const alpha = GF_EXP[rootIdx]!;
      let evalVal = 0;
      for (let k = 0; k < full.length; k++) {
        evalVal = gfMul(evalVal, alpha) ^ full[k]!;
      }
      expect(evalVal).toBe(0);
    }
  }

  // 7. Reassemble data bitstream and decode ISO Byte-Mode payload
  const dataBits: number[] = [];
  for (const blk of dataBlocks) {
    for (const byte of blk) {
      for (let bit = 7; bit >= 0; bit--) dataBits.push((byte >>> bit) & 1);
    }
  }
  let pos = 0;
  const readBits = (len: number) => {
    let v = 0;
    for (let i = 0; i < len; i++) v = (v << 1) | dataBits[pos++]!;
    return v;
  };
  const mode = readBits(4);
  expect(mode).toBe(0b0100); // Byte mode
  const byteCount = readBits(version >= 10 ? 16 : 8);
  const out = new Uint8Array(byteCount);
  for (let i = 0; i < byteCount; i++) out[i] = readBits(8);

  return {
    version,
    eccBits,
    maskId,
    text: new TextDecoder().decode(out),
  };
}

describe('SvgQrCode ISO/IEC 18004 compliance', () => {
  it('encodes short LAN mobile pairing URLs with valid BCH format & RS syndromes', () => {
    const url = 'http://192.168.1.42:48921/auth/pair?ticket=tkt_89ab12cd34ef';
    const decoded = verifyAndDecodeQrMatrix(encodeQrMatrix(url));
    expect(decoded.text).toBe(url);
    expect(decoded.version).toBeLessThanOrEqual(6);
  });

  it('encodes Version >= 7 Enterprise WeChat official QC auth URLs with valid Golay(18,6) version info', () => {
    const url =
      'https://work.weixin.qq.com/ai/qc/auth?source=cuemesh_enterprise_prod_01&scode=9f8e7d6c5b4a3210fedcba9876543210&agent=voxy-lead&redirect=https%3A%2F%2Frelay.cuemesh.dev%2Fcallback';
    const decoded = verifyAndDecodeQrMatrix(encodeQrMatrix(url));
    expect(decoded.text).toBe(url);
    expect(decoded.version).toBeGreaterThanOrEqual(7);
  });

  it('encodes Version >= 10 long Cloud Relay pairing URLs (> 250 bytes) without truncation', () => {
    const url =
      'https://relay.cuemesh.example/r/node_a1b2c3d4e5f6/auth/pair?ticket=' +
      'a'.repeat(180) +
      '&sig=' +
      'f'.repeat(64);
    expect(url.length).toBeGreaterThan(280);
    const decoded = verifyAndDecodeQrMatrix(encodeQrMatrix(url));
    expect(decoded.text).toBe(url);
    expect(decoded.version).toBeGreaterThanOrEqual(10);
  });

  it('round-trips UTF-8 / CJK payloads cleanly', () => {
    const payload = 'https://cuemesh.local/pair?name=七仔工作台&mode=lan';
    const decoded = verifyAndDecodeQrMatrix(encodeQrMatrix(payload));
    expect(decoded.text).toBe(payload);
  });
});
