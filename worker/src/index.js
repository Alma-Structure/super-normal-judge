import { cleanupJudges } from './cleanup.js';
import { handlePayment } from './payments.js';
import { fetchJev } from './jev.js';
import { generateExplanation } from './openai.js';

export { buildState } from './jev.js';

const requiredFields = ['vehicle', 'usage', 'part', 'partDescription', 'intent'];

export default {
  async scheduled(controller, env) {
    await cleanupJudges(env);
  },

  async fetch(request, env = {}, ctx) {
    const { pathname } = new URL(request.url);

    if (pathname !== '/api/judge') return handlePayment(request, env, pathname, ctx);
    if (env.PAYMENT_MODE && env.PAYMENT_MODE !== 'legacy') {
      return Response.json({ error: 'Not found' }, { status: 404 });
    }

    if (request.method !== 'POST') {
      return Response.json(
        { error: 'Method not allowed' },
        { status: 405, headers: { Allow: 'POST' } }
      );
    }

    let input;
    try {
      input = await request.json();
    } catch {
      return Response.json({ error: 'Invalid JSON' }, { status: 400 });
    }

    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        requiredFields.some(field => typeof input[field] !== 'string' || !input[field].trim())) {
      return Response.json({ error: 'vehicle, usage, part, partDescription and intent must be non-empty strings' }, { status: 400 });
    }

    // Cloudflare supplies this header at the edge. Never trust X-Forwarded-For.
    const ip = request.headers.get('CF-Connecting-IP')?.trim();
    try {
      if (!ip || !env.JUDGE_RATE_LIMITER) throw new Error('Rate limiter unavailable');
      const { success } = await env.JUDGE_RATE_LIMITER.limit({ key: `judge:${ip}` });
      if (success === false) {
        return Response.json({ error: 'Too many requests' }, {
          status: 429, headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' }
        });
      }
      if (success !== true) throw new Error('Invalid rate limiter response');
    } catch {
      // Fail closed; do not expose IPs, binding errors or credentials.
      return Response.json({ error: 'Judgment service temporarily unavailable' }, { status: 503 });
    }

    if (typeof env.TYPESAFE_API_KEY !== 'string' || !env.TYPESAFE_API_KEY.trim()) {
      return Response.json({ error: 'Judgment service is not configured' }, { status: 500 });
    }

    try {
      const upstream = await fetchJev(input, env, AbortSignal.timeout(30000));

      if (!upstream.ok) {
        return Response.json({ error: 'Jev API request failed' }, { status: 502 });
      }

      // Preserve Jev's fields; add the independently generated explanation.
      const result = await upstream.json();
      const explanation = await generateExplanation(input, result, env);
      return Response.json({ ...result, explanation });
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      return Response.json(
        { error: timedOut ? 'Jev API request timed out' : 'Jev API response unavailable' },
        { status: timedOut ? 504 : 502 }
      );
    }
  }
};
