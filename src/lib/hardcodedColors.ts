/**
 * Hardcoded color ratchet scanner.
 *
 * Detects raw hex/rgb/rgba literals and Tailwind palette utilities outside
 * semantic `--dcc-*` design tokens so the matte dark/light token system never
 * regresses across PRs.
 */

export interface HardcodedColorHit {
  line: number;
  match: string;
  rule: 'arbitrary-color' | 'palette-utility' | 'css-literal';
}

const SKIPPED_PATH_PATTERNS = [
  /\.test\.[jt]sx?$/i,
  /\.spec\.[jt]sx?$/i,
  /tokens\.css$/i,
  /index\.css$/i,
  /DccBrandLogo\.tsx$/i,
  /ModelProviderLogo\.tsx$/i,
  /BotGeometricAvatar\.tsx$/i,
  /VoxyMascot\.tsx$/i,
  /SvgQrCode\.tsx$/i,
  /hardcodedColors\.ts$/i,
];

// Arbitrary Tailwind color literals like bg-[#1f2937], text-[#ef4444]/80, border-[rgba(0,0,0,0.2)]
const ARBITRARY_COLOR_RE =
  /\b(?:bg|text|border|ring|fill|stroke|from|via|to|shadow|outline|decoration|accent|caret|divide)-\[(?:#[0-9a-fA-F]{3,8}|rgba?\([^)]+\)|hsla?\([^)]+\)|[^\]]*rgba?\([^)]+\)[^\]]*)\]/g;

// Tailwind built-in color palettes (e.g. text-amber-500, bg-emerald-400/20)
const PALETTE_UTILITY_RE =
  /\b(?:bg|text|border|ring|fill|stroke|from|via|to|outline|decoration|accent|caret|divide)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|100|200|300|400|500|600|700|800|900|950)\b/g;

// CSS stylesheet literal colors outside CSS custom property declarations (`--dcc-...:`)
const CSS_LITERAL_RE = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/g;

export function isColorScannedFile(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/');
  if (!/\.(?:tsx|css)$/i.test(normalized)) return false;
  return !SKIPPED_PATH_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function findHardcodedColors(relativePath: string, source: string): HardcodedColorHit[] {
  const normalized = relativePath.replace(/\\/g, '/');
  const isCss = normalized.endsWith('.css');
  const hits: HardcodedColorHit[] = [];
  const lines = source.split(/\r?\n/);

  lines.forEach((rawLine, index) => {
    const lineNo = index + 1;
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
      return;
    }

    if (isCss) {
      // Only semantic `--dcc-*` design tokens may declare raw color values.
      if (/^--dcc-[a-z0-9-]+\s*:/i.test(trimmed)) return;
      const withoutComments = rawLine.replace(/\/\*[\s\S]*?\*\//g, '');
      const colonIdx = withoutComments.indexOf(':');
      if (colonIdx === -1) return;
      const valuePart = withoutComments.slice(colonIdx + 1);
      CSS_LITERAL_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = CSS_LITERAL_RE.exec(valuePart)) !== null) {
        hits.push({ line: lineNo, match: match[0], rule: 'css-literal' });
      }
      return;
    }

    ARBITRARY_COLOR_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = ARBITRARY_COLOR_RE.exec(rawLine)) !== null) {
      hits.push({ line: lineNo, match: match[0], rule: 'arbitrary-color' });
    }

    PALETTE_UTILITY_RE.lastIndex = 0;
    while ((match = PALETTE_UTILITY_RE.exec(rawLine)) !== null) {
      hits.push({ line: lineNo, match: match[0], rule: 'palette-utility' });
    }
  });

  return hits;
}

/**
 * Compare current per-file hardcoded color counts against the committed baseline.
 * Fails on any increase (new hardcoded colors) AND on stale baseline entries
 * once existing hardcoded colors have been cleaned up (ratchet down only).
 */
export function compareWithBaseline(
  current: Readonly<Record<string, number>>,
  baseline: Readonly<Record<string, number>>,
): string[] {
  const violations: string[] = [];
  const allFiles = new Set([...Object.keys(current), ...Object.keys(baseline)]);

  for (const file of [...allFiles].sort()) {
    const nowCount = current[file] ?? 0;
    const baseCount = baseline[file] ?? 0;
    if (nowCount > baseCount) {
      violations.push(
        `${file}: ${nowCount} hardcoded colors, baseline allows ${baseCount}. Use a --dcc-* token.`,
      );
    } else if (nowCount < baseCount) {
      if (nowCount === 0) {
        violations.push(`${file}: now clean. Remove it from hardcoded-colors.baseline.json.`);
      } else {
        violations.push(
          `${file}: down to ${nowCount} (baseline ${baseCount}). Lower its entry in hardcoded-colors.baseline.json.`,
        );
      }
    }
  }

  return violations;
}
