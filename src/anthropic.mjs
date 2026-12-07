// The Claude API, for the judge. Plain HTTPS with fetch: this project has no dependencies, and nothing is installed
// where it runs. One kind of request is made: a system text, one user message, and a JSON shape for the answer.
//
// Spend. Each model has a cap of its own, in dollars, and spends against that cap only. Every call is priced before
// it is sent, at the most it could cost, and refused if that would take its model's total past its cap. That worst case is written to the ledger before the call goes out, and replaced by what the call
// did cost (from the answer's own token counts) before anything else is done with the answer. A call whose cost is
// never learned (no answer, or one that cannot be read) stays in the ledger at its worst case: it may have been
// charged. Only an answer that says the request was not run takes its row back out. The caps are
// given when the judge is run; there is no default, and a model with no cap is never called. A model with no room
// left steps aside for the next; when none has room, the run is told to stop.
//
// The key is read from the environment by the caller and sent in one header. It is never logged or stored.

export function createAnthropic({ apiKey, ledger, cfg, caps = {}, fetchImpl = globalThis.fetch, now = Date.now, log = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), timeoutMs = 120_000 }) {
  const j = cfg.judge;
  const priceOf = (model) => j.models.find((m) => m.id === model) ?? null;
  const cost = (p, usage) => ((usage?.input_tokens ?? 0) * p.in + ((usage?.cache_creation_input_tokens ?? 0) + (usage?.cache_read_input_tokens ?? 0)) * p.in + (usage?.output_tokens ?? 0) * p.out) / 1e6;
  // The most one call could cost: every character of what is sent counted as a token (far more than it is), and the
  // whole answer allowance used.
  const worst = (p, system, user) => ((system.length + user.length + 2000) * p.in + j.maxTokens * p.out) / 1e6;
  // A cap is a positive number of dollars for that model. Anything else is no cap, and no cap is no spending.
  const capOf = (model) => { const c = caps && Object.hasOwn(caps, model) ? Number(caps[model]) : 0; return Number.isFinite(c) && c > 0 ? c : 0; };
  const room = (m, system, user) => capOf(m.id) - ledger.spent(m.id) >= worst(m, system, user);

  async function message({ model, system, user, schema }) {
    const p = priceOf(model);
    if (!p) return { ok: false, error: `no price on file for ${model}`, cost_usd: 0 };
    if (!apiKey) return { ok: false, error: 'no API key', fatal: true, cost_usd: 0 };
    const cap = capOf(model), most = worst(p, system, user);
    // No room under this model's cap. If no model has room for this request, nothing after it could be sent either.
    const none = () => { const all = !j.models.some((m) => room(m, system, user)); return { ok: false, error: all ? 'cap' : 'not enough of the cap left for this model', fatal: all, cost_usd: 0 }; };
    if (!room(p, system, user)) return none();

    const body = JSON.stringify({ model, max_tokens: j.maxTokens, system, messages: [{ role: 'user', content: user }],
      output_config: { effort: j.effort, format: { type: 'json_schema', schema } } });
    // `lost`: tries that got no answer. Each may have been charged, and each is held at its worst case.
    let res = null, data = null, lastError = 'network', held = null, lost = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      // Each try is a request of its own, and holds its own worst case.
      held = ledger.reserve({ at: new Date(now()).toISOString(), model, usd: most }, cap);
      if (held === null) return { ...none(), cost_usd: lost * most };
      try {
        res = await fetchImpl('https://api.anthropic.com/v1/messages', { method: 'POST', body, signal: AbortSignal.timeout(timeoutMs),
          headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': j.apiVersion } });
        data = await res.json().catch(() => null);
      } catch (e) { res = null; data = null; lost++; lastError = e?.name === 'TimeoutError' ? 'timed out' : 'network'; }
      if (res && res.status === 200) break;
      // Only the API's own error answer (a 4xx, or 529 "overloaded") says the request was not run, and takes its
      // held row back out. No answer at all (a timeout, a dropped line), a fault on their side, or an answer from
      // something in between (a gateway's 502 or 504) says nothing either way: the worst case stays in the ledger.
      if (res && data?.type === 'error' && (res.status < 500 || res.status === 529)) ledger.release(held); else if (res) lost++;
      const type = data?.error?.type ?? null;
      // The key is refused, or the account's own spend limit is reached: no call after this one can do better.
      if (res && (res.status === 401 || res.status === 403)) return { ok: false, error: 'the API refused the key', fatal: true, cost_usd: 0 };
      if (res && res.status === 429 && data?.error?.details?.error_code === 'enforced_spend_limit_reached') return { ok: false, error: 'the account has reached its spend limit', fatal: true, cost_usd: 0 };
      lastError = res ? `${res.status}${type ? ` ${type}` : ''}` : lastError;
      // Worth one more try: too many requests, overloaded, or a fault on their side. Anything else is about this request.
      const again = !res || res.status === 429 || res.status >= 500;
      // No answer twice running: the line is down, and no call after this one can do better.
      if (!again || attempt === 1) return { ok: false, error: lastError, ...(res ? {} : { fatal: true }), cost_usd: lost * most };
      const wait = Number(res?.headers?.get?.('retry-after'));
      await sleep(Math.min(20_000, Number.isFinite(wait) && wait > 0 ? wait * 1000 : 3000));
    }
    // The request ran. If the answer cannot be read, or does not say what it used, its cost is not known and the
    // worst case stays in the ledger.
    if (!data || typeof data !== 'object') return { ok: false, error: 'an answer that was not JSON', cost_usd: (lost + 1) * most };
    if (!data.usage || typeof data.usage !== 'object' || !Number.isFinite(data.usage.input_tokens) || !Number.isFinite(data.usage.output_tokens)) return { ok: false, error: 'an answer that did not say what it used', cost_usd: (lost + 1) * most };
    // What it cost is written down first. A refusal or a cut-off answer is still paid for.
    const paid = cost(p, data.usage), usd = paid + lost * most;
    ledger.settle(held, { input_tokens: data.usage.input_tokens, output_tokens: data.usage.output_tokens, usd: paid });
    if (data.stop_reason === 'refusal') return { ok: false, error: 'the model declined', cost_usd: usd };
    if (data.stop_reason === 'max_tokens') return { ok: false, error: 'the answer was cut off', cost_usd: usd };
    const text = (Array.isArray(data.content) ? data.content : []).filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
    if (!text) return { ok: false, error: 'an empty answer', cost_usd: usd };
    return { ok: true, text, usage: { input_tokens: data.usage?.input_tokens ?? 0, output_tokens: data.usage?.output_tokens ?? 0 }, cost_usd: usd, model: data.model ?? model };
  }

  return { message };
}
