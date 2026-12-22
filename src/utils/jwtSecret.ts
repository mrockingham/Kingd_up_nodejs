// There is no fallback: a known default would let anyone sign an admin token.
const secret = process.env.JWT_SECRET;

if (!secret || secret === 'supersecret') {
  throw new Error('JWT_SECRET must be set to a private random value.');
}

export const JWT_SECRET: string = secret;
