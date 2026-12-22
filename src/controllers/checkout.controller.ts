import { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { PrismaClient } from '@prisma/client';
import { submitOrder } from '../services/printful.services';
import { canAccessCart } from '../utils/cartAccess';
import {
  autoConfirmPrintful, getCheckoutMode, liveStripe, shippingCents, stripeFor, testStripe
} from '../utils/checkoutConfig';

const db = new PrismaClient();
// Snapshot states that need no more work. The others are OPEN, PAID, SENDING and RETRY.
const FINISHED = ['SIMULATED','DRAFT','SUBMITTED','REFUNDED'];
const sessionPrefix = (live: boolean) => live ? 'cs_live_' : 'cs_test_';
type Line = {
  id: number; productId: number; variantId: number; quantity: number;
  cents: number; syncId: number; name: string; description: string; image: string;
};

export function getCheckoutConfig(_req: Request, res: Response) {
  const mode = getCheckoutMode();
  res.json({mode, shippingCents: mode === 'off' ? null : shippingCents(mode)});
}

export async function createCheckoutSession(req: Request, res: Response) {
  const mode = getCheckoutMode();
  if (mode === 'off') { res.status(503).json({error: 'Checkout is not available right now.'}); return; }
  const live = mode === 'live', stripe = stripeFor(live), shipping = shippingCents(mode);
  const cartId = req.body?.cartId;
  if (!Number.isSafeInteger(cartId) || cartId < 1) { res.sendStatus(400); return; }
  try {
    const cart = await db.cart.findUnique({where:{id:cartId},include:{
      items:{include:{product:true,variant:true},orderBy:{id:'asc'}}
    }});
    if (cart && !canAccessCart(req, cart)) { res.sendStatus(404); return; }
    if (!cart?.items.length || cart.items.length > 100 || cart.items.some(i =>
      !i.variant || !i.product.synced || i.variant.productId !== i.productId || !i.variant.syncVariantId ||
      !Number.isSafeInteger(Number(i.variant.syncVariantId)) || i.quantity < 1 || i.quantity > 99 ||
      !Number.isFinite(i.variant.price) || i.variant.price < 0.01 ||
      ['out_of_stock','temporary_out_of_stock','discontinued'].includes(i.variant.availabilityStatus))) {
      res.status(400).json({error:'Check the items in your cart before retrying.'}); return;
    }
    const lines: Line[] = cart.items.map(i=>({
      id:i.id, productId:i.productId, variantId:i.variant.id, quantity:i.quantity,
      cents:Math.round(i.variant.price*100), syncId:Number(i.variant.syncVariantId),
      name:i.product.name, description:[i.variant.color,i.variant.size].filter(Boolean).join(' / '),
      image:i.variant.thumbnailUrl || ''
    }));
    const subtotal=lines.reduce((n,i)=>n+i.quantity*i.cents,0);
    const id=randomUUID();
    await db.checkoutSnapshot.create({data:{id,cartId,userId:cart.userId,lines,subtotal,shipping}});
    const site=(process.env.FRONTEND_URL || 'https://www.kingdup.com').replace(/\/$/,'');
    const session=await stripe.checkout.sessions.create({
      mode:'payment',payment_method_types:['card'],metadata:{snapshot:id},
      line_items:lines.map(i=>({quantity:i.quantity,price_data:{currency:'usd',unit_amount:i.cents,
        product_data:{name:i.name,description:i.description || undefined,
          images:i.image.startsWith('https://')?[i.image]:undefined}}})),
      shipping_address_collection:{allowed_countries:['US','CA']},
      shipping_options:[{shipping_rate_data:{type:'fixed_amount',display_name:live ? 'Standard shipping' : 'Standard (test rate)',
        fixed_amount:{currency:'usd',amount:shipping}}}],
      success_url:site+'/order-success?session_id={CHECKOUT_SESSION_ID}',
      cancel_url:site+'/', expires_at:Math.floor(Date.now()/1000)+3600
    },{idempotencyKey:id});
    if(session.livemode!==live || !session.id.startsWith(sessionPrefix(live)) || !session.url)
      throw new Error('Unexpected checkout mode');
    await db.checkoutSnapshot.update({where:{id},data:{sessionId:session.id}});
    res.json({url:session.url});
  } catch (e) {
    console.error('Checkout unavailable',e instanceof Stripe.errors.StripeError ? e.type : 'internal');
    res.status(502).json({error:'Unable to start checkout.'});
  }
}

export async function settle(s: Stripe.Checkout.Session) {
  const live=s.livemode===true;
  if(!s.id.startsWith(sessionPrefix(live)) || s.mode!=='payment' ||
     s.payment_status!=='paid' || s.status!=='complete' || !s.metadata?.snapshot) return false;
  const id=s.metadata.snapshot;
  const snap=await db.checkoutSnapshot.findUnique({where:{id}});
  if(!snap || snap.sessionId!==s.id || s.currency!=='usd' || s.amount_subtotal!==snap.subtotal ||
    s.amount_total!==snap.subtotal+snap.shipping || s.shipping_cost?.amount_total!==snap.shipping)
    throw new Error('Checkout mismatch');
  if(FINISHED.includes(snap.state)) return true;
  const dest=s.collected_information?.shipping_details ?? (s as any).shipping_details;
  const a=dest?.address, email=s.customer_details?.email;
  if(!dest?.name || !email || !a?.line1 || !a.city || !a.state || !a.postal_code ||
    !['US','CA'].includes(a.country)) throw new Error('Incomplete delivery details');
  const lines=snap.lines as Line[];
  // Claim the snapshot and write every local change in one transaction.
  if(snap.state==='OPEN') await db.$transaction(async tx=>{
    const claim=await tx.checkoutSnapshot.updateMany({where:{id,state:'OPEN'},data:{state:'PAID'}});
    if(!claim.count) return;
    await tx.order.create({data:{
      stripeSessionId:s.id,status:live ? 'PAID' : 'TEST_PAID',total:s.amount_total/100,
      ...(snap.userId ? {user:{connect:{id:snap.userId}}} :
        {guest:{create:{name:dest.name,email,phone:s.customer_details.phone || ''}}}),
      shipping:{create:{line1:a.line1,line2:a.line2,city:a.city,state:a.state,zip:a.postal_code,country:a.country}},
      orderItems:{createMany:{data:lines.map(i=>({productId:i.productId,variantId:i.variantId,
        quantity:i.quantity,price:i.cents/100}))}}
    }});
    await tx.cartItem.deleteMany({where:{cartId:snap.cartId,OR:lines.map(i=>({
      id:i.id,quantity:i.quantity,variantId:i.variantId,productId:i.productId
    }))}});
  });
  // A retry can run days after the payment. Never ship an order that was refunded meanwhile.
  if(live && await isRefunded(s)) {
    await db.$transaction([
      db.checkoutSnapshot.updateMany({where:{id,state:{in:['PAID','RETRY']}},data:{state:'REFUNDED'}}),
      db.order.updateMany({where:{stripeSessionId:s.id},data:{status:'REFUNDED'}})
    ]);
    return true;
  }
  const claim=await db.checkoutSnapshot.updateMany({where:{id,OR:[{state:'PAID'},{state:'RETRY'},
    {state:'SENDING',updatedAt:{lt:new Date(Date.now()-120000)}}]},data:{state:'SENDING'}});
  if(!claim.count) {
    const current=await db.checkoutSnapshot.findUniqueOrThrow({where:{id}});
    if(!FINISHED.includes(current.state)) throw new Error('Retry in progress');
    return true;
  }
  try {
    const target=!live && process.env.PRINTFUL_DRAFT_TEST_ORDER_ID;
    const matching=target && await db.order.findUnique({where:{stripeSessionId:s.id},select:{id:true}});
    const testDraft=Boolean(matching && String(matching.id)===target && email==='kingdup-test@example.com');
    const result=await submitOrder({
      external_id:'ku'+id.replace(/-/g,'').slice(0,28),
      recipient:{name:dest.name,email,address1:a.line1,address2:a.line2 || undefined,
        city:a.city,state_code:a.state,country_code:a.country,zip:a.postal_code},
      items:lines.map(i=>({sync_variant_id:i.syncId,quantity:i.quantity}))
    }, live ? (autoConfirmPrintful() ? 'live-confirm' : 'live-draft') : testDraft ? 'test-draft' : 'simulate');
    await db.checkoutSnapshot.update({where:{id},data:result});
  } catch {
    await db.checkoutSnapshot.updateMany({where:{id,state:'SENDING'},data:{state:'RETRY'}});
    throw new Error('Printful order pending');
  }
  return true;
}

// True once the whole payment is refunded.
async function isRefunded(s:Stripe.Checkout.Session) {
  const intentId=typeof s.payment_intent==='string' ? s.payment_intent : s.payment_intent?.id;
  if(!intentId) throw new Error('Missing payment');
  const {latest_charge}=await liveStripe.paymentIntents.retrieve(intentId,{expand:['latest_charge']});
  if(!latest_charge || typeof latest_charge==='string') throw new Error('Missing charge');
  return latest_charge.refunded;
}

// Stripe signs live and sandbox events with different secrets.
function readEvent(req:Request):Stripe.Event | null {
  for(const live of [true,false]) {
    const stripe=stripeFor(live);
    const signing=live ? process.env.STRIPE_LIVE_WEBHOOK_SECRET : process.env.STRIPE_WEBHOOK_SECRET;
    if(!stripe || !signing) continue;
    try {
      const event=stripe.webhooks.constructEvent(req.body,req.get('stripe-signature') || '',signing);
      if(event.livemode===live) return event;
    } catch { /* Signed with the other secret, or not by Stripe. */ }
  }
  return null;
}

export async function handleStripeWebhook(req:Request,res:Response) {
  if(!(testStripe && process.env.STRIPE_WEBHOOK_SECRET) && !(liveStripe && process.env.STRIPE_LIVE_WEBHOOK_SECRET)){
    res.sendStatus(503);return;
  }
  const event=readEvent(req);
  if(!event){console.warn('Stripe webhook signature rejected');res.sendStatus(400);return;}
  if(event.type!=='checkout.session.completed' || !event.data.object.metadata?.snapshot ||
    event.data.object.livemode!==event.livemode){
    res.sendStatus(200);return;
  }
  try {
    const processed=await settle(event.data.object);
    if(processed) console.info('Processed Stripe checkout webhook',event.livemode ? 'live' : 'sandbox',event.id);
    res.sendStatus(200);
  }
  catch {console.error('Checkout processing pending',event.id);res.sendStatus(503);}
}

// Verify the session with Stripe on return as well as via the signed webhook.
export async function reconcile(req:Request,res:Response){
  const id=req.body?.sessionId;
  const match=typeof id==='string' && /^cs_(test|live)_[a-zA-Z0-9]+$/.exec(id);
  const stripe=match && stripeFor(match[1]==='live');
  if(!stripe){res.sendStatus(400);return;}
  try {
    const snap=await db.checkoutSnapshot.findUnique({where:{sessionId:id}});
    if(!snap){res.sendStatus(404);return;}
    if(FINISHED.includes(snap.state)){res.sendStatus(200);return;}
    const paid=await settle(await stripe.checkout.sessions.retrieve(id));
    res.sendStatus(paid ? 200 : 409);
  } catch {
    // The payment can be recorded while Printful is still pending. Show the shopper the receipt.
    const saved=await db.checkoutSnapshot.findUnique({where:{sessionId:id}}).catch(()=>null);
    res.sendStatus(saved && saved.state!=='OPEN' ? 200 : 503);
  }
}

// Admin only: send a paid order to Printful again after it failed.
export async function retryFulfillment(req:Request,res:Response){
  const orderId=Number(req.params.orderId);
  if(!Number.isSafeInteger(orderId) || orderId<1){res.sendStatus(400);return;}
  try {
    const order=await db.order.findUnique({where:{id:orderId}});
    const live=Boolean(order?.stripeSessionId?.startsWith('cs_live_'));
    const stripe=stripeFor(live);
    if(!order?.stripeSessionId || !stripe){res.status(404).json({error:'This order has no Stripe checkout to retry.'});return;}
    await settle(await stripe.checkout.sessions.retrieve(order.stripeSessionId));
    const snap=await db.checkoutSnapshot.findUnique({where:{sessionId:order.stripeSessionId}});
    res.json({state:snap?.state,printfulId:snap?.printfulId});
  } catch {res.status(502).json({error:'Printful did not accept the order. Check the server log.'});}
}

// Explicitly replay only the selected sandbox fixture, never all store traffic.
export async function replayTestDraft() {
  const target=process.env.PRINTFUL_DRAFT_TEST_ORDER_ID;
  if(!testStripe || !target || !/^[1-9]\d*$/.test(target)) return;
  const order=await db.order.findUnique({where:{id:Number(target)},include:{guest:true}});
  if(order?.status!=='TEST_PAID' || !order.stripeSessionId?.startsWith('cs_test_') ||
     order.guest?.email!=='kingdup-test@example.com') return;
  const session=await testStripe.checkout.sessions.retrieve(order.stripeSessionId);
  if(session.livemode!==false || session.payment_status!=='paid' ||
     session.customer_details?.email!==order.guest.email || !session.metadata?.snapshot) return;
  const changed=await db.checkoutSnapshot.updateMany({
    where:{id:session.metadata.snapshot,sessionId:session.id,state:{in:['SIMULATED','RETRY']},printfulId:null},
    data:{state:'RETRY'}
  });
  if(changed.count) await settle(session);
}
