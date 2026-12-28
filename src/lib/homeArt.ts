export const scenes = ['winter', 'lunar', 'studio', 'cinema', 'sky', 'design', 'sound', 'computing'] as const;
export const palettes = ['ice', 'jade', 'ochre', 'vermilion'] as const;
export const layouts = ['arc', 'pair', 'cascade'] as const;
export const motifs = ['crystal', 'lantern', 'blossom', 'star', 'leaf', 'cloud', 'orbit', 'ribbon', 'frame'] as const;
export type ArtScene = typeof scenes[number];
export type Motif = typeof motifs[number];
export interface Composition {
  date: string;
  scene: ArtScene;
  palette: typeof palettes[number];
  layout: typeof layouts[number];
  accents: Motif[];
}
type Request = { operation: 'inspect' } | ({ operation: 'compose' } & Composition);

export const HOME_ART_SCHEMA = {
  oneOf: [
    { type: 'object', required: ['operation'], properties: { operation: { const: 'inspect' } }, additionalProperties: false },
    {
      type: 'object', additionalProperties: false,
      required: ['operation', 'date', 'scene', 'palette', 'layout', 'accents'],
      properties: {
        operation: { const: 'compose' },
        date: { type: 'string', format: 'date' },
        scene: { enum: scenes }, palette: { enum: palettes }, layout: { enum: layouts },
        accents: { type: 'array', uniqueItems: true, minItems: 1, maxItems: 3, items: { enum: motifs } },
      },
    },
  ],
} as const;

const designs: Record<ArtScene, [Composition['palette'], ...Motif[]]> = {
  winter: ['ice', 'crystal', 'star', 'ribbon', 'cloud'],
  lunar: ['vermilion', 'lantern', 'blossom', 'cloud', 'ribbon'],
  studio: ['jade', 'frame', 'leaf', 'star', 'ribbon'],
  cinema: ['ochre', 'frame', 'star', 'ribbon', 'orbit'],
  sky: ['ice', 'orbit', 'star', 'cloud', 'ribbon'],
  design: ['vermilion', 'leaf', 'frame', 'blossom', 'ribbon'],
  sound: ['ochre', 'ribbon', 'star', 'orbit', 'cloud'],
  computing: ['jade', 'frame', 'orbit', 'star', 'leaf'],
};

/** Daily art direction needs neither a prompt nor an unattended model request. */
export function createComposition(date: string, scene: ArtScene): Composition {
  const [palette, primary, ...options] = designs[scene];
  const day = Math.floor(Date.parse(date) / 86_400_000);
  const index = Math.abs(day);
  const start = Math.floor(index / layouts.length) % options.length;
  return {
    date, scene, palette, layout: layouts[index % layouts.length],
    accents: [primary, options[start], options[(start + 1) % options.length]],
  };
}

function oneOf<const T extends string>(items: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && items.some(item => item === value);
}

function civilDate(date: unknown): date is string {
  if (typeof date !== 'string' || !/^[1-9]\d{3}-\d\d-\d\d$/.test(date)) return false;
  const day = Date.parse(date);
  return Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === date;
}

/** Validate data again at the renderer boundary. Never accept markup, text, URLs or custom CSS. */
export function parseComposition(input: unknown): Composition | null {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 5) return null;
  const { date, scene, palette, layout, accents } = input as Record<string, unknown>;
  if (!civilDate(date) || !oneOf(scenes, scene) || !oneOf(palettes, palette) || !oneOf(layouts, layout) ||
      !Array.isArray(accents) || !accents.length || accents.length > 3 ||
      new Set(accents).size !== accents.length || !Array.from(accents).every(item => oneOf(motifs, item))) return null;
  return { date, scene, palette, layout, accents: [...accents] };
}

export function readArtRequest(params: unknown): Request | null {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return null;
  const { operation, ...payload } = params as Record<string, unknown>;
  if (operation === 'inspect' && !Object.keys(payload).length) return { operation };
  const art = operation === 'compose' && parseComposition(payload);
  return art ? { operation: 'compose', ...art } : null;
}
