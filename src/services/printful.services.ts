import axios from 'axios';
import { PrismaClient } from '@prisma/client';
import slugify from 'slugify';
import { printfulConfigured } from '../utils/checkoutConfig';
import { clothingTypeOf } from '../utils/catalog';


const prisma = new PrismaClient();

const PRINTFUL_API_KEY = process.env.PRINTFUL_API_KEY;
const PRINTFUL_URL = process.env.PRINTFUL_BASE_URL

const printful = axios.create({
  baseURL: PRINTFUL_URL,
  timeout: 20000,
  headers: {
    Authorization: `Bearer ${PRINTFUL_API_KEY}`,
  },
});

type Draft = {
  external_id:string;
  shipping?:string;
  recipient:Record<string,string>;
  items:{sync_variant_id:number;quantity:number}[];
};

export class UndeliverableError extends Error {}

type QuoteItem = {variant_id:number;quantity:number};
type QuoteRecipient = {address1:string;address2?:string;city:string;state_code:string;country_code:string;zip:string};

// What Printful charges to ship these items to this address, in US cents. Read-only.
export async function quoteShipping(recipient:QuoteRecipient, items:QuoteItem[]) {
  let rates:any;
  try {
    rates=(await printful.post('/shipping/rates',{recipient,items,currency:'USD'})).data?.result;
  } catch (error) {
    const status=axios.isAxiosError(error) ? error.response?.status : undefined;
    console.warn('Printful shipping quote failed',status || 'network');
    // Printful answers these when it can't ship to the address.
    if(status===400 || status===404 || status===422) throw new UndeliverableError();
    throw new Error('Shipping quote failed');
  }
  const usable=(Array.isArray(rates) ? rates : [])
    .map(r=>({method:String(r.id),cents:Math.round(Number(r.rate)*100),currency:r.currency}))
    .filter(r=>r.currency==='USD' && Number.isSafeInteger(r.cents) && r.cents>=0);
  if(!usable.length) throw new UndeliverableError();
  const {method,cents}=usable.find(r=>r.method==='STANDARD')
    ?? usable.reduce((best,r)=>r.cents<best.cents ? r : best);
  return {method,cents};
}

export type SubmitMode = 'simulate' | 'test-draft' | 'live-draft' | 'live-confirm';

// Printful statuses of an order it has accepted. 'failed' and 'canceled' need a person.
const ACCEPTED=['inreview','pending','inprocess','onhold','partial','fulfilled'];

// Only a live payment can be confirmed, which is when Printful charges the store.
// No external writes by default.
export async function submitOrder(body:Draft, mode:SubmitMode='simulate') {
  if(mode==='simulate') return {state:'SIMULATED'};
  let step='configuration';
  try {
  if(!printfulConfigured()) throw new Error('Invalid Printful configuration');
  step='lookup';
  const previous=await printful.get('/orders/@'+body.external_id,{
    validateStatus:code=>code===200 || code===404
  });
  step='create';
  const response=previous.status===404
    ? await printful.post('/orders',body,{params:{confirm:0}})
    : previous;
  step='readback';
  let order=previous.status===404
    ? (await printful.get('/orders/@'+body.external_id)).data?.result
    : response.data?.result;
  step='order status';
  // A live draft may already have been approved by hand in Printful.
  const expected=mode==='test-draft' ? ['draft'] : ['draft',...ACCEPTED];
  if(!order?.id || !expected.includes(order.status) || order.external_id!==body.external_id)
    throw new Error('Unexpected order response');
  step='line verification';
  if(order.items?.length!==body.items.length || !body.items.every(item=>order.items.some(
    saved=>Number(saved.sync_variant_id)===item.sync_variant_id && saved.quantity===item.quantity)))
    throw new Error('Order line mismatch');
  if(mode==='live-confirm' && order.status==='draft') {
    step='confirm';
    await printful.post(`/orders/${order.id}/confirm`);
    step='confirm readback';
    order=(await printful.get('/orders/@'+body.external_id)).data?.result;
    if(!ACCEPTED.includes(order?.status)) throw new Error('Order was not accepted');
  }
  return {state:order.status==='draft' ? 'DRAFT' : 'SUBMITTED',printfulId:String(order.id)};
  } catch (error) {
    const status=axios.isAxiosError(error) ? error.response?.status || 'network' : 'validation';
    console.warn('Printful order step failed',step,status);
    if(status===401 || status===403) {
      try {
        const {data}=await printful.get('/oauth/scopes');
        const scopes=Array.isArray(data.result) ? data.result : data.result?.scopes;
        if(Array.isArray(scopes)) {
          const names=scopes.map(s=>typeof s==='string'?s:s.scope);
          console.info('Printful scope check: catalog',names.includes('sync_products/read') || names.includes('sync_products'),
            'order write',names.includes('orders'),'order read',names.includes('orders/read'));
        }
      } catch { console.warn('Printful scope check unavailable'); }
    }
    throw new Error('Printful order verification failed');
  }
}

/** Copies one product, as Printful returns it from /store/products/:id, into the shop. Null when it can't be used. */
export async function importProduct(details: any, { hideNew }: { hideNew: boolean }) {
  const productName = details.sync_product?.name;
  const image = details.sync_product?.thumbnail_url || '';

  if (!productName || !details.sync_product?.id) {
    console.warn(`⏭️ Skipping invalid product ${details.sync_product?.id}:`, productName);
    return null;
  }

  const printfulId = details.sync_product.id;
  const slug = slugify(productName, { lower: true, strict: true }) + '-' + printfulId;

  let savedProduct = await prisma.product.upsert({
    where: { printfulId },
    update: {
      name: productName,
      externalId: details.sync_product?.external_id,
      thumbnailUrl: image,
      slug,
      synced: true,
    },
    create: {
      printfulId,
      name: productName,
      externalId: details.sync_product?.external_id,
      description: details.sync_product?.description || '',
      thumbnailUrl: image,
      slug,
      synced: true,
      hidden: hideNew,
    },
  });

  const syncVariantIds: number[] = [];
  const garment = details.sync_variants?.[0]?.product?.name;
  if (!savedProduct.type && garment) {
    savedProduct = await prisma.product.update({
      where: { id: savedProduct.id },
      data: { type: clothingTypeOf(garment) },
    });
  }

  const priced = await prisma.variant.findMany({
    where: { productId: savedProduct.id, ownPrice: { not: null } },
    select: { syncVariantId: true, ownPrice: true },
  });
  const ownPrices = new Map(priced.map((v) => [String(v.syncVariantId), v.ownPrice]));

  for (const variant of details.sync_variants) {
    const price = parseFloat(variant.retail_price || '0');
    const orderableVariantId = variant.variant_id;
    const ownPrice = ownPrices.get(String(variant.id));

   
    const defaultFile = variant.files.find((f: { type: string; }) => f.type === 'default');
    const previewFile = variant.files.find((f: { type: string; }) => f.type === 'preview');
    
    const designFileId = defaultFile?.id;
    
 
    const thumbnailUrl = previewFile?.preview_url || defaultFile?.preview_url || '';

    if (!variant.id || !orderableVariantId || !Number.isFinite(price) || price <= 0) {
      console.warn(`⏭️ Skipping variant with no orderable ID: ${variant.name}`);
      continue;
    }

    await prisma.variant.upsert({
      where: { syncVariantId: variant.id },
      update: {
        printfulId: orderableVariantId,
        productId: savedProduct.id,
        designFileId: designFileId,
        name: variant.name,
        sku: variant.sku || String(variant.id),
        // The shop shows retailPrice and checkout charges price, so they always change together.
        retailPrice: ownPrice === undefined ? variant.retail_price : ownPrice.toFixed(2),
        price: ownPrice ?? price,
        thumbnailUrl: thumbnailUrl, 
        size: variant.size,
        color: variant.color,
        availabilityStatus: variant.availability_status || 'unknown',
      },
      create: {
        syncVariantId: variant.id,
        printfulId: orderableVariantId,
        productId: savedProduct.id,
        designFileId: designFileId, 
        name: variant.name,
        sku: variant.sku || String(variant.id),
        retailPrice: variant.retail_price,
        price,
        thumbnailUrl: thumbnailUrl,
        size: variant.size,
        color: variant.color,
        availabilityStatus: variant.availability_status || 'unknown',
      },
    });

    syncVariantIds.push(variant.id);
  }
  return { product: savedProduct, syncVariantIds };
}

// New products start hidden, so an admin can add a collection and description before shoppers see them.
export const syncPrintfulProducts = async ({ hideNew = true } = {}) => {
  try {
    const products: any[] = [];
    for (;;) {
      const { data } = await printful.get('/store/products', {
        params: { limit: 100, offset: products.length }
      });
      if (!Array.isArray(data.result)) throw new Error('Invalid product list');
      products.push(...data.result);
      if (!data.result.length || products.length >= data.paging.total) break;
    }
    // An empty list more likely means the wrong store or token than an empty shop.
    if (!products.length) throw new Error('Printful returned no products');
    const variantIds: number[] = [];
    let productCount = 0;

    for (const product of products) {
      const productDetails = await printful.get(`/store/products/${product.id}`);
      const imported = await importProduct(productDetails.data.result, { hideNew });
      if (!imported) continue;
      variantIds.push(...imported.syncVariantIds);
      productCount++;
    }

    // Only reached after a complete import. Past orders still point at these rows, so hide
    // what Printful no longer has instead of deleting it.
    const hidden = await prisma.product.updateMany({
      where: { synced: true, printfulId: { notIn: products.map(p => p.id) } },
      data: { synced: false },
    });
    await prisma.variant.updateMany({
      where: {
        availabilityStatus: { not: 'discontinued' },
        OR: [{ syncVariantId: null }, { syncVariantId: { notIn: variantIds } }],
      },
      data: { availabilityStatus: 'discontinued' },
    });

    console.log('Hid %d products that are no longer in Printful', hidden.count);
    console.log('Synced %d products and %d variants', productCount, variantIds.length);
  } catch (error) {
    const code = axios.isAxiosError(error) ? error.response?.status || error.code : error?.code;
    console.error('Printful catalog sync failed', code || 'unknown');
    throw new Error('Catalog import failed');
  }
};

export async function seedEmptyCatalog() {
  if (await prisma.variant.count() === 0) await syncPrintfulProducts({ hideNew: false });
}
