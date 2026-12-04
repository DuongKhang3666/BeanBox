import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createTurnstileVerifier } from '../src/lib/turnstile.js';
import { createFetchStripeHttp } from '../src/modules/payments/stripe.js';

/**
 * D-091 (PH-04, ASVS V15.3.2): các lời gọi HTTP đi ra ngoài (Turnstile, Stripe) không theo redirect.
 * Dùng máy chủ HTTP thật trên 127.0.0.1: nó trả 302 tới /followed; nếu client theo redirect thì /followed
 * bị gọi (và sẽ nhận cả header Authorization của Stripe).
 */

let server: Server | undefined;
const hits: Array<{ url: string; auth: string | undefined }> = [];

async function listen(): Promise<string> {
  server = createServer((req, res) => {
    hits.push({ url: req.url ?? '', auth: req.headers.authorization });
    if (req.url !== '/followed') {
      res.writeHead(302, { Location: '/followed' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, id: 'cs_test_x' }));
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

afterEach(async () => {
  hits.length = 0;
  if (server) await new Promise((resolve) => server!.close(resolve));
  server = undefined;
});

describe('Turnstile siteverify', () => {
  it('máy chủ trả 302 -> unavailable (lỗi mạng), KHÔNG theo redirect', async () => {
    const base = await listen();
    // Giữ nguyên init (kể cả redirect) mà verifier truyền; chỉ đổi URL đích sang máy chủ thử.
    const toLocal: typeof fetch = (_url, init) => fetch(`${base}/siteverify`, init);
    const verify = createTurnstileVerifier('secret-for-test', toLocal);
    expect(await verify('token-for-test')).toBe('unavailable');
    expect(hits.map((h) => h.url)).toEqual(['/siteverify']);
  });

  it('truyền redirect: "error" cho fetch', async () => {
    let seen: RequestInit | undefined;
    const spy: typeof fetch = (_url, init) => {
      seen = init;
      return Promise.resolve(new Response(JSON.stringify({ success: true })));
    };
    expect(await createTurnstileVerifier('s', spy)('t')).toBe('valid');
    expect(seen?.redirect).toBe('error');
  });
});

describe('Stripe HTTP client', () => {
  it('máy chủ trả 302 -> request ném lỗi, KHÔNG theo redirect (Bearer không đi tới nơi khác)', async () => {
    const base = await listen();
    const http = createFetchStripeHttp('sk_test_fake_for_redirect_check', { baseUrl: base });
    await expect(http.request('GET', '/checkout/sessions/cs_test_x')).rejects.toThrow();
    expect(hits).toHaveLength(1);
    expect(hits[0]!.url).toBe('/checkout/sessions/cs_test_x');
    expect(hits.some((h) => h.url === '/followed')).toBe(false);
  });

  it('truyền redirect: "error" cho cả GET lẫn POST', async () => {
    const seen: Array<RequestInit | undefined> = [];
    const fetchImpl: typeof fetch = (_url, init) => {
      seen.push(init);
      return Promise.resolve(new Response('{}'));
    };
    const http = createFetchStripeHttp('sk_test_fake', { fetchImpl });
    await http.request('GET', '/x');
    await http.request('POST', '/y', { a: 'b' });
    expect(seen.map((i) => i?.redirect)).toEqual(['error', 'error']);
  });
});
