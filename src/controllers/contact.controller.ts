import { Request, Response } from 'express';
import { emailFailure, emailsEnabled, sendEmail } from '../services/email.services';

const CONTACT_EMAIL_TO = 'osopenworld@gmail.com';

// Order emails share Resend's daily limit (100 on the free plan), so spam here must not use it up.
const MAX_PER_DAY = 40;
const DAY_MS = 24 * 60 * 60 * 1000;
let sentAt: number[] = [];

const clean = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const oneLine = (value: string) => value.replace(/\s+/g, ' ');

export const handleContactForm = async (req: Request, res: Response) => {
  const body = req.body ?? {};
  const name = oneLine(clean(body.name, 200));
  const email = clean(body.email, 254);
  const orderNumber = oneLine(clean(body.orderNumber, 50));
  const message = clean(body.message, 5000);

  if (!name || !email || !message) {
    res.status(400).json({ error: 'Enter your name, email and message.' });
    return;
  }
  if (!/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(email)) {
    res.status(400).json({ error: 'Enter a valid email address.' });
    return;
  }
  if (!emailsEnabled()) {
    console.error('Contact form: RESEND_API_KEY or EMAIL_FROM is not set');
    res.status(503).json({ error: 'We can’t receive messages right now. Please try again later.' });
    return;
  }

  const now = Date.now();
  sentAt = sentAt.filter((time) => now - time < DAY_MS);
  if (sentAt.length >= MAX_PER_DAY) {
    console.error('Contact form: daily limit reached');
    res.status(429).json({ error: 'We’ve had too many messages today. Please try again tomorrow.' });
    return;
  }
  sentAt.push(now);

  try {
    await sendEmail({
      to: CONTACT_EMAIL_TO,
      replyTo: email,
      subject: `Contact form: ${name}${orderNumber ? `, order ${orderNumber}` : ''}`,
      text: `Name: ${name}\nEmail: ${email}\nOrder number: ${orderNumber || 'Not provided'}\n\n${message}`,
    });
    res.status(200).json({ message: 'Message sent successfully' });
  } catch (error) {
    console.error('Contact form email failed', emailFailure(error));
    res.status(502).json({ error: 'Your message didn’t send. Please try again in a minute.' });
  }
};
