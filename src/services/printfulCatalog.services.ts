import axios from 'axios';
import { printfulConfigured } from '../utils/checkoutConfig';

// Read-only. Nothing in this file may create, change or delete anything in Printful.
const get = async (path: string, params?: Record<string, string>) => {
  const { data } = await axios.get(path, {
    baseURL: process.env.PRINTFUL_BASE_URL,
    timeout: 20000,
    params,
    headers: { Authorization: `Bearer ${process.env.PRINTFUL_API_KEY}` },
  });
  return data.result;
};

const statusOf = (error: unknown) => (axios.isAxiosError(error) ? error.response?.status : undefined);

export type PrintfulStatus = {
  configured: boolean;
  /** False when Printful refused the key. Null when Printful couldn't be reached. */
  keyAccepted: boolean | null;
  /** Null when the key isn't allowed to list stores. */
  stores: { id: number; name: string; type: string }[] | null;
  /** Null when Printful didn't say what the key may do. */
  canWriteProducts: boolean | null;
};

export async function getPrintfulStatus(): Promise<PrintfulStatus> {
  if (!printfulConfigured()) {
    return { configured: false, keyAccepted: null, stores: null, canWriteProducts: null };
  }
  const [scopes, stores] = await Promise.allSettled([get('/oauth/scopes'), get('/stores')]);
  const results = [scopes, stores];
  const refused = results.some((result) => result.status === 'rejected' && statusOf(result.reason) === 401);
  // Any other answer, even "not allowed", means Printful knows the key.
  const answered = results.some((result) => result.status === 'fulfilled' || statusOf(result.reason) === 403);

  const granted = scopes.status === 'fulfilled' ? scopes.value?.scopes : undefined;
  const listed = stores.status === 'fulfilled' ? stores.value : undefined;
  return {
    configured: true,
    keyAccepted: refused ? false : answered ? true : null,
    stores: Array.isArray(listed) ? listed.map(({ id, name, type }) => ({ id, name, type })) : null,
    canWriteProducts: Array.isArray(granted) ? granted.some(({ scope }) => scope === 'sync_products') : null,
  };
}

/**
 * The blanks the studio offers, by Printful catalog product id. All can be printed with DTG.
 * Keep the keys in step with GARMENT_KEYS in the frontend's src/studio/types.ts.
 */
const GARMENTS = {
  tee: 71, // Bella + Canvas 3001
  'heavy-tee': 586, // Comfort Colors 1717
  'boxy-tee': 1592, // Bella + Canvas 3010
  'long-sleeve': 356, // Bella + Canvas 3501
  tank: 248, // Bella + Canvas 3480
  crewneck: 145, // Gildan 18000
  hoodie: 146, // Gildan 18500
  'zip-hoodie': 692, // Gildan 18600
  sweatpants: 412, // Cotton Heritage M7580
  'heavy-sweatpants': 1398, // Lane Seven LS16006
  shorts: 482, // Independent IND20SRT
} as const;
export type GarmentKey = keyof typeof GARMENTS;
export const isGarmentKey = (key: string): key is GarmentKey => Object.prototype.hasOwnProperty.call(GARMENTS, key);

const TECHNIQUE = 'DTG';
const PLACEMENTS = [
  'front', 'back', 'sleeve_left', 'sleeve_right',
  'leg_front_left', 'leg_front_right', 'leg_back_left', 'leg_back_right',
];

export type Garment = {
  key: GarmentKey;
  printfulId: number;
  title: string;
  minDpi: number;
  colors: {
    name: string;
    code: string;
    sizes: { size: string; variantId: number; price: number; inStock: boolean }[];
    /** Template id for each placement. */
    templates: Record<string, number>;
  }[];
  placements: {
    id: string;
    title: string;
    /** Null when Printful lists no price for this placement. */
    additionalPrice: number | null;
    /** The print file for the size shown in the studio. */
    printFile: { width: number; height: number; dpi: number };
    /** True when other sizes need a different print file. */
    variesBySize: boolean;
  }[];
  templates: Record<string, {
    imageUrl: string;
    backgroundUrl: string | null;
    backgroundColor: string | null;
    isImageOnTop: boolean;
    width: number;
    height: number;
    printArea: { x: number; y: number; width: number; height: number };
  }>;
};

// The spec calls this a hex code but types it as an integer, so accept both.
const hexColor = (value: unknown): string | null => {
  const hex = typeof value === 'number' ? value.toString(16).padStart(6, '0') : String(value ?? '').replace('#', '');
  return /^[0-9a-f]{6}$/i.test(hex) ? `#${hex}` : null;
};

async function loadGarment(key: GarmentKey): Promise<Garment> {
  const id = GARMENTS[key];
  const [catalog, printfiles, layout] = await Promise.all([
    get(`/products/${id}`),
    get(`/mockup-generator/printfiles/${id}`, { technique: TECHNIQUE }),
    get(`/mockup-generator/templates/${id}`, { technique: TECHNIQUE }),
  ]);

  const filesOf = new Map<number, Record<string, number>>(
    printfiles.variant_printfiles.map((item) => [item.variant_id, item.placements]));
  const templatesOf = new Map<number, { placement: string; template_id: number }[]>(
    layout.variant_mapping.map((item) => [item.variant_id, item.templates]));

  const byColor = new Map<string, any[]>();
  for (const variant of catalog.variants) {
    // Skip variants that can't be printed this way.
    if (filesOf.has(variant.id)) byColor.set(variant.color, [...(byColor.get(variant.color) ?? []), variant]);
  }
  const shown = [...byColor.values()].map((variants) => variants.find((item) => item.size === 'M') ?? variants[0]);
  if (!shown.length) throw new Error(`Printful returned no printable variants for product ${id}`);

  const placements = PLACEMENTS.flatMap((placement) => {
    const fileId = shown.map((variant) => filesOf.get(variant.id)[placement]).find(Boolean);
    const file = printfiles.printfiles.find((item) => item.printfile_id === fileId);
    if (!file) return [];
    const price = catalog.product.files.find((item) => (item.type === 'default' ? 'front' : item.type) === placement);
    const allFiles = new Set([...filesOf.values()].map((item) => item[placement]).filter(Boolean));
    return [{
      id: placement,
      title: printfiles.available_placements[placement] ?? placement,
      additionalPrice: price ? Number(price.additional_price ?? 0) : null,
      printFile: { width: file.width, height: file.height, dpi: file.dpi },
      variesBySize: allFiles.size > 1,
    }];
  });

  const colors = shown.map((variant) => ({
    name: variant.color,
    code: hexColor(variant.color_code) ?? '#888888',
    sizes: byColor.get(variant.color).map((item) => ({
      size: item.size, variantId: item.id, price: Number(item.price), inStock: Boolean(item.in_stock),
    })),
    templates: Object.fromEntries((templatesOf.get(variant.id) ?? [])
      .filter((item) => placements.some(({ id }) => id === item.placement))
      .map((item) => [item.placement, item.template_id])),
  }));

  const used = new Set(colors.flatMap((color) => Object.values(color.templates)));
  return {
    key,
    printfulId: id,
    title: catalog.product.title,
    minDpi: layout.min_dpi,
    colors,
    placements,
    templates: Object.fromEntries(layout.templates.filter((item) => used.has(item.template_id)).map((item) => [
      item.template_id,
      {
        imageUrl: item.image_url,
        backgroundUrl: item.background_url ?? null,
        backgroundColor: hexColor(item.background_color),
        isImageOnTop: Boolean(item.is_template_on_front),
        width: item.template_width,
        height: item.template_height,
        printArea: {
          x: item.print_area_left, y: item.print_area_top,
          width: item.print_area_width, height: item.print_area_height,
        },
      },
    ])),
  };
}

// Printful limits how often it can be asked, and blanks rarely change. Prices and stock can be this old.
const CACHE_MS = 60 * 60 * 1000;
const cache = new Map<GarmentKey, { at: number; garment: Promise<Garment> }>();

export function getGarment(key: GarmentKey): Promise<Garment> {
  const saved = cache.get(key);
  if (saved && Date.now() - saved.at < CACHE_MS) return saved.garment;
  const garment = loadGarment(key);
  cache.set(key, { at: Date.now(), garment });
  // A failure isn't kept, so the next request tries again.
  garment.catch(() => cache.delete(key));
  return garment;
}
