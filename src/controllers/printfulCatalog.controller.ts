import { Request, Response } from 'express';
import axios from 'axios';
import { getGarment, getPrintfulStatus, isGarmentKey } from '../services/printfulCatalog.services';
import { printfulConfigured } from '../utils/checkoutConfig';

// An axios error holds the request headers, and those hold the Printful key. Never log one whole.
const describe = (error: unknown) =>
  axios.isAxiosError(error)
    ? `${error.config?.url} ${error.response?.status ?? error.code}`
    : error instanceof Error ? error.message : 'unknown error';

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
    console.error(`Could not load the ${key} from Printful:`, describe(error));
    res.status(502).json({ error: 'Printful didn’t return that garment. Try again in a minute.' });
  }
};
