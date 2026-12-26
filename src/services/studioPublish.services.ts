import axios from 'axios';
import { createHash } from 'node:crypto';
import type { Product } from '@prisma/client';
import { prisma } from '../prisma';
import { importProduct } from './printful.services';
import { getGarment, isGarmentKey, type Garment } from './printfulCatalog.services';

/** An error whose message is written for the person using the studio. */
export class StudioError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const printful = async (method: 'get' | 'post', url: string, data?: unknown) => {
  const response = await axios.request({
    method,
    url,
    data,
    baseURL: process.env.PRINTFUL_BASE_URL,
    timeout: 60000,
    headers: { Authorization: `Bearer ${process.env.PRINTFUL_API_KEY}` },
  });
  return response.data.result;
};

// ---- Print files ----

const PNG_START = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

export async function saveFile(bytes: unknown): Promise<string> {
  if (!Buffer.isBuffer(bytes) || bytes.length < 33 || !bytes.subarray(0, 16).equals(PNG_START)) {
    throw new StudioError(400, 'That print file isn’t a PNG.');
  }
  const id = createHash('sha256').update(bytes).digest('hex');
  const file = { id, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), bytes: new Uint8Array(bytes) };
  await prisma.studioFile.upsert({ where: { id }, create: file, update: {} });
  return id;
}

export const findFile = (id: string) => prisma.studioFile.findUnique({ where: { id } });

const FILE_PATH = '/studio-files/';

const siteUrl = () => {
  const site = process.env.RENDER_EXTERNAL_URL?.replace(/\/$/, '');
  if (!site) throw new StudioError(503, 'The server doesn’t know its own web address, so Printful couldn’t fetch the print files.');
  return site;
};

/** Printful downloads the file from here. The id is a hash of the file, so nobody can guess the address. */
const fileUrl = (id: string) => `${siteUrl()}${FILE_PATH}${id}.png`;

// ---- The request ----

type Draft = {
  externalId: string;
  name: string;
  garment: Garment;
  thumbnail: string;
  sizes: { variantId: number; price: number; files: Record<string, string> }[];
  threads: Record<string, string[]>;
};

const MIN_PRICE = 1;
const MAX_PRICE = 1000;
const MAX_THREADS = 6;
const MAX_NAME = 120;
const NOT_VALID = 'Something in the design didn’t arrive correctly. Reload the studio and try again.';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const check: (ok: unknown, message?: string) => asserts ok = (ok, message = NOT_VALID) => {
  if (!ok) throw new StudioError(400, message);
};

/** Checks everything against Printful's catalog, so a stale or changed page can't create a wrong product. */
async function readDraft(body: unknown): Promise<Draft> {
  check(isRecord(body));
  const { externalId, thumbnail, garment: key, color: colorName, sizes, threads = {} } = body;
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  check(typeof externalId === 'string' && /^[0-9a-f]{32}$/.test(externalId));
  check(name && name.length <= MAX_NAME, `Give the product a name of up to ${MAX_NAME} characters.`);
  check(typeof key === 'string' && isGarmentKey(key));
  check(Array.isArray(sizes) && sizes.length, 'Set a price for at least one size.');
  check(isRecord(threads) && typeof thumbnail === 'string');

  const garment = await getGarment(key);
  const color = garment.colors.find((item) => item.name === colorName);
  check(color, 'Printful no longer offers that color.');

  const wanted = new Set<string>([thumbnail]);
  for (const item of sizes) {
    check(isRecord(item) && isRecord(item.files));
    for (const id of Object.values(item.files)) {
      check(typeof id === 'string');
      wanted.add(id);
    }
  }
  const saved = await prisma.studioFile.findMany({
    where: { id: { in: [...wanted] } },
    select: { id: true, width: true, height: true },
  });
  const files = new Map(saved.map((file) => [file.id, file]));
  check(files.size === wanted.size, 'A print file is missing. Try again.');

  const used = new Set<string>();
  const seen = new Set<unknown>();
  const checked = sizes.map((item) => {
    const size = color.sizes.find((option) => option.size === item.size);
    check(size && !seen.has(item.size), 'Printful no longer offers one of those sizes.');
    seen.add(item.size);
    const { price } = item;
    check(typeof price === 'number' && price >= MIN_PRICE && price <= MAX_PRICE, `Prices must be between $${MIN_PRICE} and $${MAX_PRICE}.`);
    const sides = Object.entries<string>(item.files);
    check(sides.length, 'Add artwork to the garment first.');
    for (const [placement, id] of sides) {
      const shown = garment.placements.find((side) => side.id === placement)?.printFile;
      const expected = size.printFiles && placement in size.printFiles ? size.printFiles[placement] : shown;
      const file = files.get(id);
      check(expected, 'Printful can’t print on one of those sides.');
      check(file.width === expected.width && file.height === expected.height, 'A print file is the wrong size. Reload the studio and try again.');
      used.add(placement);
    }
    return { variantId: size.variantId, price: Math.round(price * 100) / 100, files: item.files };
  });

  const palette = garment.threadColors.map(({ code }) => code);
  const checkedThreads: Record<string, string[]> = {};
  if (palette.length) {
    for (const placement of used) {
      const codes = threads[placement];
      check(Array.isArray(codes) && codes.length >= 1 && codes.length <= MAX_THREADS && codes.every((code) => palette.includes(code)),
        `Pick 1 to ${MAX_THREADS} thread colors for each embroidered side.`);
      checkedThreads[placement] = codes;
    }
  }
  return { externalId, name, garment, thumbnail, sizes: checked, threads: checkedThreads };
}

// Printful calls the front of a garment "default" in a product's files.
const fileType = (placement: string) => (placement === 'front' ? 'default' : placement);

const toPrintful = ({ externalId, name, thumbnail, sizes, threads }: Draft) => ({
  sync_product: { external_id: externalId, name, thumbnail: fileUrl(thumbnail) },
  sync_variants: sizes.map(({ variantId, price, files }) => ({
    variant_id: variantId,
    retail_price: price.toFixed(2),
    files: Object.entries(files).map(([placement, id]) => ({ type: fileType(placement), url: fileUrl(id) })),
    options: Object.keys(files)
      .filter((placement) => threads[placement])
      .map((placement) => ({ id: placement.replace(/^embroidery_/, 'thread_colors_'), value: threads[placement] })),
  })),
});

// ---- The product ----

const findRemote = async (externalId: string) => {
  try {
    return await printful('get', `/store/products/@${externalId}`);
  } catch (error) {
    if (axios.isAxiosError(error) && error.response?.status === 404) return null;
    throw error;
  }
};

export type Published = {
  /** The shop's own id for the product. */
  id: number;
  name: string;
  hidden: boolean;
  /** Printful checks each print file after the product is made. */
  files: 'waiting' | 'ok' | 'failed';
  /** True once Printful has drawn the design on the garment for every size. */
  hasPictures: boolean;
};

const describe = (product: Product, details: any): Published => {
  const files: any[] = details.sync_variants.flatMap((variant) => variant.files);
  const printed = files.filter(({ type }) => type !== 'preview');
  return {
    id: product.id,
    name: product.name,
    hidden: product.hidden,
    files: printed.some(({ status }) => status === 'failed') ? 'failed'
      : printed.length && printed.every(({ status }) => status === 'ok') ? 'ok' : 'waiting',
    hasPictures: details.sync_variants.every((variant) =>
      variant.files.some(({ type, preview_url: url }) => type === 'preview' && url)),
  };
};

/** Copies the product from Printful into the shop and drops print files Printful has taken over. */
async function bringIntoShop(details: any): Promise<Published> {
  const imported = await importProduct(details, { hideNew: true });
  if (!imported?.syncVariantIds.length) throw new Error('Printful returned a product without usable sizes');
  const published = describe(imported.product, details);
  if (published.files === 'ok') {
    const ids = details.sync_variants.flatMap((variant) => variant.files)
      .map(({ url }) => String(url ?? '').split(FILE_PATH)[1]?.replace(/\.png$/, ''))
      .filter(Boolean);
    await prisma.studioFile.deleteMany({ where: { id: { in: [...new Set<string>(ids)] } } });
  }
  return published;
}

const running = new Map<string, Promise<Published>>();

async function create(draft: Draft): Promise<Published> {
  // An earlier try may have reached Printful without its answer reaching us.
  let details = await findRemote(draft.externalId);
  if (!details) {
    await printful('post', '/store/products', toPrintful(draft));
    details = await findRemote(draft.externalId);
    if (!details) throw new Error('The new product can’t be found in Printful');
  }
  return bringIntoShop(details);
}

/**
 * Makes the product in Printful and a hidden copy in the shop. The external id stands for one design,
 * so sending the same design again returns the product it already has. It never places an order.
 */
export async function publishDesign(body: unknown): Promise<Published> {
  const draft = await readDraft(body);
  const key = draft.externalId;
  const current = running.get(key) ?? create(draft).finally(() => running.delete(key));
  running.set(key, current);
  return current;
}

/** How far Printful is with a published design. Also brings its newest pictures into the shop. */
export async function checkPublished(externalId: string): Promise<Published> {
  const details = await findRemote(externalId);
  if (!details) throw new StudioError(404, 'That product isn’t in Printful any more.');
  return bringIntoShop(details);
}

/** The products made from any version of one design. Their external ids share their first 16 characters. */
export const productsOfDesign = (design: string) =>
  prisma.product.findMany({
    where: { externalId: { startsWith: design }, synced: true },
    select: { id: true, name: true, externalId: true, hidden: true },
    orderBy: { createdAt: 'desc' },
  });
