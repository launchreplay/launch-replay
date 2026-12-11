// The site's /api, on Cloudflare Pages. Everything under /api is handed to the Worker that can reach the live
// server (deploy/cloudflare/api-worker.mjs), through the API service binding. With no binding, the site still
// works: the pages say they have no server behind them.
export const onRequest = ({ request, env }) => (env.API
  ? env.API.fetch(request)
  : new Response(JSON.stringify({ state: 'failed', why: 'error' }), { status: 503, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } }));
