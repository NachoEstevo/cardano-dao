import { setTimeout as wait } from 'node:timers/promises';

export function sandbox(key) {
  if (!key?.trim()) throw new Error('Missing LITHIC_SANDBOX_API_KEY');
  let nextWrite = 0;
  return async function request(method, path, body, idempotencyKey) {
    // This experiment sends requests serially. Never replay a timed-out write.
    if (method !== 'GET') {
      await wait(Math.max(0, nextWrite - Date.now()));
      nextWrite = Date.now() + 1150;
    }
    const response = await fetch('https://sandbox.lithic.com' + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: {
        Authorization: key, 'Content-Type': 'application/json',
        ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey })
      },
      body: JSON.stringify(body)
    });
    const raw = await response.text();
    if (!response.ok) {
      // Provider error bodies can echo the request, including the test PAN.
      const error = new Error(`${method} ${path.split('/').slice(0,3).join('/')} HTTP ${response.status} (request-id ${response.headers.get('x-request-id') ?? '-'})`);
      error.status = response.status;
      throw error;
    }
    return raw ? JSON.parse(raw) : null;
  };
}
