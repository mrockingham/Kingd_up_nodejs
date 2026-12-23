import axios from 'axios';

export type Email = { to: string; subject: string; text: string; html?: string; replyTo?: string };

export const emailsEnabled = () => Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);

/** Sends through Resend over HTTPS, because Render's free plan blocks SMTP. */
export async function sendEmail({ to, replyTo, ...content }: Email, idempotencyKey?: string) {
  const reply = replyTo ?? process.env.EMAIL_REPLY_TO;
  await axios.post('https://api.resend.com/emails', {
    from: process.env.EMAIL_FROM,
    to: [to],
    ...(reply ? { reply_to: reply } : {}),
    ...content,
  }, {
    timeout: 20000,
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      // Resend ignores a repeat of the same key, in case the server stops before saving that it was sent.
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
  });
}

/** Safe to log. The whole error holds the key and the customer's address. */
export const emailFailure = (error: unknown) =>
  axios.isAxiosError(error) ? error.response?.status ?? error.code : 'internal';
