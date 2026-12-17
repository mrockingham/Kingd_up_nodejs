import axios from 'axios';
import { PrismaClient } from '@prisma/client';
import slugify from 'slugify';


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
  recipient:Record<string,string>;
  items:{sync_variant_id:number;quantity:number}[];
};

// Never confirm a Printful order from the sandbox. No external writes by default.
export async function submitDraft(body:Draft, authorized=false) {
  if(!authorized) return {state:'SIMULATED'};
  let step='configuration';
  try {
  if(!PRINTFUL_API_KEY || !/^https:\/\/api\.printful\.com\/?$/.test(PRINTFUL_URL || ''))
    throw new Error('Invalid draft configuration');
  step='lookup';
  const previous=await printful.get('/orders/@'+body.external_id,{
    validateStatus:code=>code===200 || code===404
  });
  step='create';
  const response=previous.status===404
    ? await printful.post('/orders',body,{params:{confirm:0}})
    : previous;
  step='readback';
  const order=previous.status===404
    ? (await printful.get('/orders/@'+body.external_id)).data?.result
    : response.data?.result;
  step='draft status';
  if(!order?.id || order.status!=='draft' || order.external_id!==body.external_id)
    throw new Error('Unexpected draft response');
  step='line verification';
  if(order.items?.length!==body.items.length || !body.items.every(item=>order.items.some(
    saved=>Number(saved.sync_variant_id)===item.sync_variant_id && saved.quantity===item.quantity)))
    throw new Error('Draft line mismatch');
  return {state:'DRAFT',printfulId:String(order.id)};
  } catch (error) {
    const status=axios.isAxiosError(error) ? error.response?.status || 'network' : 'validation';
    console.warn('Printful draft step failed',step,status);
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
    throw new Error('Printful draft verification failed');
  }
}

export const syncPrintfulProducts = async () => {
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
    let productCount = 0;
    let variantCount = 0;

    for (const product of products) {
      const productDetails = await printful.get(`/store/products/${product.id}`);
      const details = productDetails.data.result;

      const productName = details.sync_product?.name;
      const image = details.sync_product?.thumbnail_url || '';

      if (!productName || !details.sync_product?.id) {
        console.warn(`⏭️ Skipping invalid product ${product.id}:`, productName);
        continue;
      }

      const slug = slugify(productName, { lower: true, strict: true }) + '-' + product.id;

      const savedProduct = await prisma.product.upsert({
        where: { printfulId: product.id },
        update: {
          name: productName,
          externalId: details.sync_product?.external_id,
          description: details.sync_product?.description || '',
          thumbnailUrl: image,
          slug,
          synced: true,
        },
        create: {
          printfulId: product.id,
          name: productName,
          externalId: details.sync_product?.external_id,
          description: details.sync_product?.description || '',
          thumbnailUrl: image,
          slug,
          synced: true,
        },
      });

      productCount++;

      for (const variant of details.sync_variants) {
        const price = parseFloat(variant.retail_price || '0');
        const orderableVariantId = variant.variant_id;

       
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
            retailPrice: variant.retail_price,
            price,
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

        variantCount++;
      }
    }

    console.log('Synced %d products and %d variants', productCount, variantCount);
  } catch (error) {
    const code = axios.isAxiosError(error) ? error.response?.status || error.code : error?.code;
    console.error('Printful catalog sync failed', code || 'unknown');
    throw new Error('Catalog import failed');
  }
};

export async function seedEmptyCatalog() {
  if (await prisma.variant.count() === 0) await syncPrintfulProducts();
}
