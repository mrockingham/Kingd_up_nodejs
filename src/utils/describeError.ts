import axios from 'axios';

// An axios error holds the request headers, and those hold the API key. Never log one whole.
export const describeError = (error: unknown) =>
  axios.isAxiosError(error)
    ? `${error.config?.url} ${error.response?.status ?? error.code}`
    : error instanceof Error ? error.message : 'unknown error';
