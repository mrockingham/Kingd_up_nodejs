import 'dotenv/config';
import { seedEmptyCatalog } from './services/printful.services';
import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';

import authRoutes from './routes/auth.routes';
import orderRoutes from './routes/order.routes';
import adminRoutes from './routes/admin.routes';
import productRoutes from './routes/product.routes';
import setRoutes from './routes/set.routes';
import cartRoutes from './routes/cart.routes';
import cartItemRoutes from './routes/cartItem.routes';
import checkoutRoutes from './routes/checkout.routes';
import { handlePrintfulWebhook } from './controllers/shipping.controller';
import { serveStudioFile } from './controllers/studio.controller';
import { startOrderEmails } from './services/orderEmails.services';

import { handleStripeWebhook, replayTestDraft } from './controllers/checkout.controller';
import { getCheckoutMode, missingLiveSettings } from './utils/checkoutConfig';
import contactRoutes from './routes/contact.route';



(BigInt.prototype as any).toJSON = function () {
  return this.toString();
};

dotenv.config();

const app = express();
const PORT = process.env.PORT || 4000;
app.get('/', (req, res) => {
  res.send('Kingd_up Node API 🚀');
});

app.post(
  '/stripe-webhook', 
  express.raw({ type: 'application/json' }), 
  handleStripeWebhook
);

app.use(cors(
  {
    origin: ['https://kinge-up-fe.vercel.app','https://www.kingdup.com'],
    credentials: true,
  },
));
app.use(express.json());

app.post('/printful-webhook', handlePrintfulWebhook);
app.get('/studio-files/:name', serveStudioFile);


app.get("/ping", (req, res) =>{
  res.send(  "pong" );

} )
app.use('/auth', authRoutes);
app.use('/orders', orderRoutes);
app.use('/api/admin', adminRoutes);
app.use('/products', productRoutes);
app.use('/sets', setRoutes);
app.use('/cart', cartRoutes);
app.use('/cart/items', cartItemRoutes);
app.use('/checkout', checkoutRoutes);
app.use('/contact', contactRoutes);



app.listen(PORT, () => {
  const mode = getCheckoutMode();
  console.log(`Checkout mode: ${mode}`);
  if (process.env.LIVE_CHECKOUT_ENABLED === 'true' && mode === 'off')
    console.error('Live checkout is off. Missing or invalid:', missingLiveSettings().join(', '));
  replayTestDraft().catch(() => console.error('Sandbox draft verification pending'));
  startOrderEmails();
  seedEmptyCatalog().catch(() => console.error('Catalog initialization failed'));
  console.log(`Server listening on port ${PORT}`);
});

