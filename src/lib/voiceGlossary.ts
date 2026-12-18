/**
 * Pure offline DCC domain glossary post-processor for local voice transcripts (#99).
 *
 * - Normalizes casing and spelling of built-in DCC/pipeline terms and user-added terms.
 * - Corrects common phonetic, spacing, and mixed Chinese/English ASR misrecognitions
 *   (e.g. "queue mesh" -> "CueMesh", "who deeny" -> "Houdini",
 *   "pole vector constraint" -> "poleVectorConstraint", "u s d stage" -> "USD Stage").
 * - Runs 100% locally in memory with zero network or LLM calls.
 * - Bundled lexicon data is original MIT-licensed work by the DCC-MCP Team
 *   (see `docs/voice-glossary-license.md`).
 */

export interface GlossaryEntry {
  canonical: string;
  aliases?: readonly string[];
  /** Enable fuzzy single-token typo correction when length >= 5. */
  fuzzy?: boolean;
}

export const BUILTIN_DCC_GLOSSARY: readonly GlossaryEntry[] = [
  { canonical: 'CueMesh', aliases: ['queue mesh', 'q mesh', 'qmesh', 'cuemash', 'cue mash', '酷麦什'], fuzzy: true },
  { canonical: 'DCC Buddy', aliases: ['dcc buddy', 'd c c buddy', 'dcc body'], fuzzy: false },
  { canonical: 'DCC-MCP', aliases: ['dcc mcp', 'd c c m c p', 'dccmcp'], fuzzy: false },
  { canonical: 'DCC-CUA', aliases: ['dcc cua', 'd c c c u a', 'dcccua'], fuzzy: false },
  { canonical: 'AuroraView', aliases: ['aurora view', 'auroraview', '极光视图'], fuzzy: true },
  { canonical: 'StageCut', aliases: ['stage cut', 'stagecut'], fuzzy: true },
  { canonical: 'Maya', aliases: ['maya', '玛雅'], fuzzy: false },
  { canonical: 'Blender', aliases: ['blender', 'blendr', 'blendar', '布兰德', '布莱德'], fuzzy: false },
  { canonical: 'Houdini', aliases: ['houdini', 'who deeny', 'hu dini', '胡迪尼', '胡迪妮'], fuzzy: true },
  { canonical: 'Unreal Engine', aliases: ['unreal engine', 'unreal', '虚幻引擎'], fuzzy: false },
  { canonical: '3ds Max', aliases: ['3ds max', '3dsmax', '3d max', '3dmax', '三d max', '三ds max'], fuzzy: false },
  { canonical: 'SpeedTree', aliases: ['speed tree', 'speedtree'], fuzzy: true },
  { canonical: 'Nuke', aliases: ['nuke'], fuzzy: false },
  { canonical: 'ZBrush', aliases: ['zbrush', 'z brush'], fuzzy: true },
  { canonical: 'Substance Painter', aliases: ['substance painter', 'substance'], fuzzy: false },
  { canonical: 'USD Stage', aliases: ['usd stage', 'u s d stage'], fuzzy: false },
  { canonical: 'OpenUSD', aliases: ['open usd', 'openusd'], fuzzy: true },
  { canonical: 'Alembic', aliases: ['alembic', 'alam bic', 'alembik'], fuzzy: true },
  { canonical: 'Arnold', aliases: ['arnold', '阿诺德'], fuzzy: true },
  { canonical: 'V-Ray', aliases: ['vray', 'v ray', 'v-ray'], fuzzy: false },
  { canonical: 'Redshift', aliases: ['redshift', 'red shift'], fuzzy: true },
  { canonical: 'KineFX', aliases: ['kinefx', 'kine fx', 'kind fx'], fuzzy: true },
  { canonical: 'AgX Punchy', aliases: ['agx punchy', 'a g x punchy'], fuzzy: false },
  { canonical: 'poleVectorConstraint', aliases: ['pole vector constraint', 'polevectorconstraint', '极向量约束'], fuzzy: false },
  { canonical: 'IK/FK', aliases: ['ik fk', 'ik/fk', 'i k f k'], fuzzy: false },
  { canonical: 'BlendShape', aliases: ['blend shape', 'blendshape', '混合变形'], fuzzy: true },
  { canonical: 'UV Map', aliases: ['uv map', 'u v map'], fuzzy: false },
  { canonical: 'Lookdev', aliases: ['lookdev', 'look dev'], fuzzy: true },
  { canonical: 'Rigging', aliases: ['rigging'], fuzzy: false },
  { canonical: 'P0 YieldOverlay', aliases: ['p0 yield overlay', 'p0 yieldoverlay', 'yield overlay'], fuzzy: false },
];

const CUSTOM_GLOSSARY_STORAGE_KEY = 'dcc_buddy_voice_custom_glossary_v1';

export function loadCustomGlossaryTerms(): string[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CUSTOM_GLOSSARY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => String(item ?? '').trim())
      .filter((item, idx, arr) => item.length > 0 && arr.indexOf(item) === idx);
  } catch {
    return [];
  }
}

export function saveCustomGlossaryTerms(terms: readonly string[]): string[] {
  const cleaned = terms
    .map((item) => item.trim())
    .filter((item, idx, arr) => item.length > 0 && arr.indexOf(item) === idx)
    .slice(0, 200);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(CUSTOM_GLOSSARY_STORAGE_KEY, JSON.stringify(cleaned));
    } catch {
      // Ignore quota failures.
    }
  }
  return cleaned;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isAsciiWordLike(text: string): boolean {
  return /^[A-Za-z0-9]/.test(text) && /[A-Za-z0-9]$/.test(text);
}

/** Bounded Damerau-Levenshtein distance for single-token typo correction. */
function damerauLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 2) return 3;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = best;
    }
  }
  return dp[m][n];
}

export interface GlossaryCorrectionResult {
  text: string;
  replacements: Array<{ from: string; to: string }>;
}

/**
 * Post-process a local speech transcript using the built-in DCC glossary and optional
 * user-defined custom terms. Executes synchronously and strictly offline.
 */
export function applyDccVoiceGlossary(
  rawText: string,
  customTerms: readonly string[] = [],
): GlossaryCorrectionResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { text: '', replacements: [] };
  }

  const entries: GlossaryEntry[] = [
    ...customTerms
      .map((term) => term.trim())
      .filter(Boolean)
      .map((canonical) => ({
        canonical,
        aliases: [canonical.toLowerCase()],
        fuzzy: canonical.length >= 6 && !/\s/.test(canonical),
      })),
    ...BUILTIN_DCC_GLOSSARY,
  ];

  // Build ordered alias patterns (longest first so multi-word terms win over sub-terms).
  const aliasPairs: Array<{ alias: string; canonical: string }> = [];
  for (const entry of entries) {
    aliasPairs.push({ alias: entry.canonical, canonical: entry.canonical });
    for (const alias of entry.aliases ?? []) {
      const clean = alias.trim();
      if (clean) aliasPairs.push({ alias: clean, canonical: entry.canonical });
    }
  }
  aliasPairs.sort((a, b) => b.alias.length - a.alias.length);

  let text = trimmed;
  const replacements: Array<{ from: string; to: string }> = [];

  for (const { alias, canonical } of aliasPairs) {
    const escaped = escapeRegExp(alias);
    const pattern = isAsciiWordLike(alias)
      ? new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`, 'gi')
      : new RegExp(escaped, 'gi');
    text = text.replace(pattern, (matched) => {
      if (matched !== canonical) {
        replacements.push({ from: matched, to: canonical });
      }
      return canonical;
    });
  }

  // Fuzzy single-token pass for close spelling/phonetic typos (distance 1 for len 5..7, <= 2 for len >= 8).
  const fuzzyTargets = entries.filter(
    (e) => e.fuzzy && /^[A-Za-z][A-Za-z0-9_-]{4,}$/.test(e.canonical),
  );
  if (fuzzyTargets.length > 0) {
    text = text.replace(/\b[A-Za-z][A-Za-z0-9_-]{4,}\b/g, (token) => {
      const lower = token.toLowerCase();
      // Skip tokens that already match any canonical entry case-insensitively.
      if (entries.some((e) => e.canonical.toLowerCase() === lower)) {
        return token;
      }
      let bestMatch: string | null = null;
      let bestDist = 3;
      for (const target of fuzzyTargets) {
        const canonLower = target.canonical.toLowerCase();
        // Require matching first character to avoid false positives on unrelated English words.
        if (lower[0] !== canonLower[0]) continue;
        const maxDist = canonLower.length >= 8 ? 2 : 1;
        const dist = damerauLevenshtein(lower, canonLower);
        if (dist > 0 && dist <= maxDist && dist < bestDist) {
          bestDist = dist;
          bestMatch = target.canonical;
        }
      }
      if (bestMatch) {
        replacements.push({ from: token, to: bestMatch });
        return bestMatch;
      }
      return token;
    });
  }

  return { text, replacements };
}
