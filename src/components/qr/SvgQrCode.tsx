import { useMemo } from 'react';

/**
 * Pure ISO/IEC 18004 Byte-Mode QR Code Matrix Encoder (Versions 1..20, ECC Level M).
 * Zero external runtime dependencies; selects the optimal mask via ISO penalty scoring
 * and renders crisp vector SVG with the ISO-mandated 4-module white quiet zone so
 * mobile cameras, WeChat, and Enterprise WeChat scan reliably across dark/light themes.
 */

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    EXP[i] = EXP[i - 255]!;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return EXP[LOG[a]! + LOG[b]!]!;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]!;
      next[j + 1] ^= gfMul(poly[j]!, root);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        rem[j] ^= gfMul(gen[j + 1]!, factor);
      }
    }
  }
  return rem;
}

// ISO/IEC 18004 Table 9 — ECC Level M (15% recovery, format indicator 0b00), Versions 1..20.
const MAX_VERSION = 20;
const ECC_M_FORMAT_BITS = 0;
const ECC_M_PER_BLOCK: readonly number[] = [
  0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26,
];
const ECC_M_NUM_BLOCKS: readonly number[] = [
  0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16,
];

function getAlignmentCenters(ver: number): number[] {
  if (ver === 1) return [];
  const numAlign = Math.floor(ver / 7) + 2;
  const step =
    ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (numAlign * 2 - 2)) * 2;
  const result = [6];
  for (let pos = ver * 4 + 10; result.length < numAlign; pos -= step) {
    result.splice(1, 0, pos);
  }
  return result;
}

function getNumRawDataModules(ver: number): number {
  let result = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const numAlign = Math.floor(ver / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (ver >= 7) result -= 36;
  }
  return result;
}

function getVersionCapacityBytes(ver: number): {
  totalCodewords: number;
  totalData: number;
  ecPerBlock: number;
  numBlocks: number;
  maxPayloadBytes: number;
} {
  const totalCodewords = Math.floor(getNumRawDataModules(ver) / 8);
  const ecPerBlock = ECC_M_PER_BLOCK[ver]!;
  const numBlocks = ECC_M_NUM_BLOCKS[ver]!;
  const totalData = totalCodewords - ecPerBlock * numBlocks;
  // Byte mode header: 4-bit mode indicator + 8-bit (v1..9) or 16-bit (v10..20) count.
  const headerBits = 4 + (ver >= 10 ? 16 : 8);
  const maxPayloadBytes = Math.floor((totalData * 8 - headerBits) / 8);
  return { totalCodewords, totalData, ecPerBlock, numBlocks, maxPayloadBytes };
}

function formatBitsFor(eccFormatBits: number, maskId: number): number {
  const data = (eccFormatBits << 3) | maskId;
  let rem = data;
  for (let i = 0; i < 10; i++) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function versionBitsFor(ver: number): number {
  let rem = ver;
  for (let i = 0; i < 12; i++) {
    rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  }
  return (ver << 12) | rem;
}

function maskBit(maskId: number, r: number, c: number): boolean {
  switch (maskId) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function writeFormatInfo(modules: boolean[][], size: number, maskId: number): void {
  const bits = formatBitsFor(ECC_M_FORMAT_BITS, maskId);
  const bitAt = (pos: number) => ((bits >>> pos) & 1) !== 0;

  // ISO/IEC 18004 Figure 25 — MSB (bit 14) at (8,0) and (size-1,8), LSB (bit 0) at (0,8) and (8,size-1).
  for (let i = 0; i <= 5; i++) modules[8]![i] = bitAt(14 - i);
  modules[8]![7] = bitAt(8);
  modules[8]![8] = bitAt(7);
  modules[7]![8] = bitAt(6);
  for (let i = 0; i <= 5; i++) modules[5 - i]![8] = bitAt(5 - i);

  // Second copy: 7 bits vertically beside bottom-left finder (bits 14..8),
  // leaving the fixed dark module at (size - 8, 8) untouched, and 8 bits horizontally
  // under top-right finder (bits 7..0).
  for (let i = 0; i < 7; i++) modules[size - 1 - i]![8] = bitAt(14 - i);
  for (let i = 0; i < 8; i++) modules[8]![size - 8 + i] = bitAt(7 - i);
}

function computePenalty(modules: boolean[][]): number {
  const size = modules.length;
  let penalty = 0;

  // N1: Adjacent modules in row/column of same color (5+ => 3 + (len - 5)).
  for (let r = 0; r < size; r++) {
    let runColor = modules[r]![0]!;
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      if (modules[r]![c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r]![c]!;
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c++) {
    let runColor = modules[0]![c]!;
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      if (modules[r]![c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r]![c]!;
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // N2: 2x2 blocks of same color (+3 each).
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const col = modules[r]![c];
      if (
        col === modules[r]![c + 1] &&
        col === modules[r + 1]![c] &&
        col === modules[r + 1]![c + 1]
      ) {
        penalty += 3;
      }
    }
  }

  // N3: Finder-like 1:1:3:1:1 patterns preceded or followed by 4 light modules (+40 each).
  const checkFinderLike = (line: boolean[]) => {
    for (let i = 0; i <= line.length - 11; i++) {
      const p1 =
        line[i] &&
        !line[i + 1] &&
        line[i + 2] &&
        line[i + 3] &&
        line[i + 4] &&
        !line[i + 5] &&
        line[i + 6] &&
        !line[i + 7] &&
        !line[i + 8] &&
        !line[i + 9] &&
        !line[i + 10];
      const p2 =
        !line[i] &&
        !line[i + 1] &&
        !line[i + 2] &&
        !line[i + 3] &&
        line[i + 4] &&
        !line[i + 5] &&
        line[i + 6] &&
        line[i + 7] &&
        line[i + 8] &&
        !line[i + 9] &&
        line[i + 10];
      if (p1 || p2) penalty += 40;
    }
  };
  for (let r = 0; r < size; r++) checkFinderLike(modules[r]!);
  for (let c = 0; c < size; c++) {
    const col: boolean[] = [];
    for (let r = 0; r < size; r++) col.push(modules[r]![c]!);
    checkFinderLike(col);
  }

  // N4: Balance of dark vs light modules.
  let darkCount = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r]![c]) darkCount++;
    }
  }
  const total = size * size;
  const k = Math.floor(Math.abs(darkCount * 20 - total * 10) / total);
  penalty += k * 10;

  return penalty;
}

export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  let ver = 1;
  while (ver < MAX_VERSION && bytes.length > getVersionCapacityBytes(ver).maxPayloadBytes) {
    ver++;
  }

  const { totalCodewords, totalData, ecPerBlock, numBlocks, maxPayloadBytes } =
    getVersionCapacityBytes(ver);
  const payload = bytes.slice(0, maxPayloadBytes);

  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Byte mode indicator (0100) + character count
  pushBits(0b0100, 4);
  pushBits(payload.length, ver >= 10 ? 16 : 8);
  for (const b of payload) pushBits(b, 8);
  pushBits(0, Math.min(4, totalData * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const dataWords = new Uint8Array(totalData);
  const usedBytes = bits.length / 8;
  for (let i = 0; i < usedBytes; i++) {
    let w = 0;
    for (let b = 0; b < 8; b++) w = (w << 1) | bits[i * 8 + b]!;
    dataWords[i] = w;
  }
  let padToggle = true;
  for (let i = usedBytes; i < totalData; i++) {
    dataWords[i] = padToggle ? 0xec : 0x11;
    padToggle = !padToggle;
  }

  // Split into RS blocks (short blocks first, long blocks second per ISO/IEC 18004 Section 7.5.2).
  const numLongBlocks = totalCodewords % numBlocks;
  const numShortBlocks = numBlocks - numLongBlocks;
  const shortDataLen = Math.floor(totalCodewords / numBlocks) - ecPerBlock;
  const longDataLen = shortDataLen + 1;

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < numBlocks; b++) {
    const blkLen = b < numShortBlocks ? shortDataLen : longDataLen;
    const blk = dataWords.slice(offset, offset + blkLen);
    offset += blkLen;
    dataBlocks.push(blk);
    ecBlocks.push(rsRemainder(blk, ecPerBlock));
  }

  const finalCodewords: number[] = [];
  const maxBlkLen = numLongBlocks > 0 ? longDataLen : shortDataLen;
  for (let i = 0; i < maxBlkLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) finalCodewords.push(blk[i]!);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const blk of ecBlocks) {
      finalCodewords.push(blk[i]!);
    }
  }

  const size = ver * 4 + 17;
  const baseModules: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const isFunc: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    baseModules[r]![c] = dark;
    isFunc[r]![c] = true;
  };

  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onRing = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(top + dr, left + dc, inOuter && (onRing || inCore));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  const alignCenters = getAlignmentCenters(ver);
  for (const ar of alignCenters) {
    for (const ac of alignCenters) {
      if (
        (ar === 6 && ac === 6) ||
        (ar === 6 && ac === size - 7) ||
        (ar === size - 7 && ac === 6)
      ) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(ar + dr, ac + dc, dist !== 1);
        }
      }
    }
  }

  // Reserve format information areas and set mandatory fixed dark module at (size - 8, 8).
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      isFunc[8]![i] = true;
      isFunc[i]![8] = true;
    }
    if (i < 8) {
      isFunc[8]![size - 1 - i] = true;
      isFunc[size - 1 - i]![8] = true;
    }
  }
  setFunc(size - 8, 8, true);

  if (ver >= 7) {
    const vBits = versionBitsFor(ver);
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) !== 0;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(b, a, bit);
      setFunc(a, b, bit);
    }
  }

  // Place unmasked codewords in zigzag order (right-to-left, 2-column vertical strips, skipping col 6).
  let bitIdx = 0;
  const totalBits = finalCodewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        const upward = ((right + 1) & 2) === 0;
        const r = upward ? size - 1 - vert : vert;
        if (!isFunc[r]![c]) {
          let dark = false;
          if (bitIdx < totalBits) {
            dark = ((finalCodewords[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1) !== 0;
            bitIdx++;
          }
          baseModules[r]![c] = dark;
        }
      }
    }
  }

  // Evaluate all 8 ISO/IEC 18004 mask patterns and pick the lowest-penalty matrix.
  let bestModules: boolean[][] | null = null;
  let bestPenalty = Number.POSITIVE_INFINITY;
  for (let maskId = 0; maskId < 8; maskId++) {
    const candidate = baseModules.map((row, r) =>
      row.map((val, c) => (isFunc[r]![c] ? val : maskBit(maskId, r, c) ? !val : val)),
    );
    writeFormatInfo(candidate, size, maskId);
    const penalty = computePenalty(candidate);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestModules = candidate;
    }
  }

  return bestModules!;
}

export function SvgQrCode({
  value,
  size = 184,
  label = 'Pairing QR Code',
}: {
  value: string;
  size?: number;
  label?: string;
}) {
  const matrix = useMemo(() => encodeQrMatrix(value || 'https://work.weixin.qq.com'), [value]);
  const n = matrix.length;
  // ISO/IEC 18004 Section 6.2 requires at least a 4-module quiet zone around the symbol.
  const quiet = 4;
  const viewSize = n + quiet * 2;

  const pathD = useMemo(() => {
    const cmds: string[] = [];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (matrix[r]![c]) {
          cmds.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
        }
      }
    }
    return cmds.join('');
  }, [matrix, n]);

  return (
    <div
      className="inline-flex items-center justify-center rounded-[12px] border border-black/10 bg-white p-2.5 shadow-sm"
      data-testid="wecom-qr-plate"
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${viewSize} ${viewSize}`}
        shapeRendering="crispEdges"
        role="img"
        aria-label={label}
      >
        <rect width={viewSize} height={viewSize} fill="#ffffff" />
        <path d={pathD} fill="#000000" />
      </svg>
    </div>
  );
}
