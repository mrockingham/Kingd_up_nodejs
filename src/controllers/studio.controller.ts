import axios from 'axios';
import { Request, Response } from 'express';
import {
  StudioError, checkPublished, findFile, productsOfDesign, publishDesign, saveFile,
} from '../services/studioPublish.services';
import { printfulConfigured } from '../utils/checkoutConfig';
import { describeError } from '../utils/describeError';

const PRINTFUL_FAILED = 'Printful didn’t finish. Wait a minute and try again. If the product was already made, it will be picked up instead of made twice.';

const printfulMessage = (error: unknown) => {
  if (!axios.isAxiosError(error) || error.response?.status !== 400) return null;
  const message = error.response.data?.error?.message;
  return typeof message === 'string' ? `Printful turned it down: ${message.slice(0, 300)}` : null;
};

const answer = (work: (req: Request) => Promise<unknown>) => async (req: Request, res: Response) => {
  try {
    res.json(await work(req));
  } catch (error) {
    if (error instanceof StudioError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    console.error('Design studio:', describeError(error));
    res.status(502).json({ error: printfulMessage(error) ?? PRINTFUL_FAILED });
  }
};

const needPrintful = () => {
  if (!printfulConfigured()) throw new StudioError(503, 'Printful isn’t set up on the server.');
};

const idIn = (value: unknown, length: number) => {
  if (typeof value !== 'string' || !new RegExp(`^[0-9a-f]{${length}}$`).test(value)) throw new StudioError(404, 'Not found.');
  return value;
};

export const uploadStudioFile = answer(async (req) => ({ id: await saveFile(req.body) }));

export const publishStudioDesign = answer(async (req) => {
  needPrintful();
  return publishDesign(req.body);
});

export const studioProductStatus = answer(async (req) => {
  needPrintful();
  return checkPublished(idIn(req.params.externalId, 32));
});

export const studioProducts = answer(async (req) => productsOfDesign(idIn(req.query.design, 16)));

/** Open to anyone with the address, because Printful fetches the files without signing in. */
export const serveStudioFile = async (req: Request, res: Response) => {
  const id = /^([0-9a-f]{64})\.png$/.exec(req.params.name)?.[1];
  const file = id && await findFile(id);
  if (!file) {
    res.sendStatus(404);
    return;
  }
  res.set({ 'Content-Type': 'image/png', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=86400' });
  res.send(Buffer.from(file.bytes));
};
