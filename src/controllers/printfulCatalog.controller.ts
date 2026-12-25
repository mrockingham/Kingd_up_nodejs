import { Request, Response } from 'express';
import { getGarment, getPrintfulStatus, isGarmentKey } from '../services/printfulCatalog.services';
import { describeError } from '../utils/describeError';
import { printfulConfigured } from '../utils/checkoutConfig';

export const printfulStatus = async (_req: Request, res: Response) => {
  res.json(await getPrintfulStatus());
};

export const printfulGarment = async (req: Request, res: Response) => {
  const { key } = req.params;
  if (!isGarmentKey(key)) {
    res.status(404).json({ error: 'The studio doesn’t offer that garment.' });
    return;
  }
  if (!printfulConfigured()) {
    res.status(503).json({ error: 'Printful isn’t set up on the server.' });
    return;
  }
  try {
    res.json(await getGarment(key));
  } catch (error) {
    console.error(`Could not load the ${key} from Printful:`, describeError(error));
    res.status(502).json({ error: 'Printful didn’t return that garment. Try again in a minute.' });
  }
};
