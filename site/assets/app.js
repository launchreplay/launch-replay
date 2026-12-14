// Launch Replay, in the browser: the theme switch, the screener's filters, the address search, and one launch's page.
// Every figure comes from the files the build wrote, or from the site's own server for a late read.
// Nothing here calls CoinGecko or Solana.
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const usd = (v) => (v === null || v === undefined ? 'not read' : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}m` : v >= 10000 ? `$${Math.round(v / 1000)}k` : v >= 1000 ? `$${(v / 1000).toFixed(1)}k` : `$${Math.round(v)}`);
  const pct = (v, d) => (v === null || v === undefined ? 'not read' : v > 0 && v < 0.0005 ? 'under 0.1%' : `${(v * 100).toFixed(d ?? (v < 0.1 && v > 0 ? 1 : 0))}%`);
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const when = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`; };
  const minute = (m) => (m === null || m === undefined || !Number.isFinite(m) ? '?' : Math.max(1, Math.round(m)));
  const mins = (m) => { const k = minute(m); return `${k} minute${k === 1 ? '' : 's'}`; };
  const wallets = (k) => `${Number(k).toLocaleString('en')} wallet${Number(k) === 1 ? '' : 's'}`;
  const CW = window.innerWidth < 640 ? 340 : 560; // charts are drawn narrower on a phone so their labels stay readable
  const tidy = (s) => String(s ?? '').replace(/(\d)\.0%/g, '$1%')
  .replace(/One wallet holds (\S+) of the pool's liquidity and can take it out/, 'One wallet can take $1 of the money out of the pool')
  .replace(/\$([\d,]+) of liquidity was taken out/, '$$$1 was taken out of the pool')
  .replace(/The pool's liquidity has been taken out/, 'The money has been taken out of the pool')
  .replace(/left the bonding curve with/, 'came out of the launchpad sale holding')
  .replace(/A program made the pool and every liquidity token is burned\./, 'The launchpad made the pool, and no one can withdraw its money.')
  .replace(/No liquidity tokens exist and the money is still in the pool\./, 'No one can withdraw the pool\'s money, and it\'s still there.')
  .replace(/More than half of the pool's liquidity is locked for good, so nobody can take out half of it\./, 'More than half of the money is locked in for good.')
  .replace(/No bonding-curve stage\./, 'It wasn\'t sold on a launchpad first.');
  const VENUES = { pumpswap: 'PumpSwap', 'meteora-damm-v2': 'Meteora DAMM v2', meteora: 'Meteora', raydium: 'Raydium', 'raydium-clmm': 'Raydium CLMM', orca: 'Orca' };
  const CG = '<a href="https://www.coingecko.com/en/api" rel="noopener">Powered by CoinGecko API</a>';
  const H_MIN = { h1: 60, h6: 360, h24: 1440, d3: 4320, d7: 10080 };
  const H_AT = { h1: '1 hour', h6: '6 hours', h24: '1 day', d3: '3 days', d7: '7 days' };
  const H_AFTER = { h1: 'an hour in', h6: 'six hours in', h24: 'a day in', d3: 'three days in', d7: 'a week in' };



  // ---- things that grow in as they scroll into view: the report card's bars and dots.
  // The script hides them first, so with no script, or with motion turned off, they are simply there.
  if ('IntersectionObserver' in window && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const grow = [...document.querySelectorAll('.cmp, .rc')];
    for (const el of grow) el.classList.add('pre');
    const seen = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { e.target.classList.remove('pre'); seen.unobserve(e.target); }
    }, { threshold: 0.15 });
    for (const el of grow) seen.observe(el);
    // Never leave anything hidden: if the page is not being watched for scrolling, show it all after a moment.
    setTimeout(() => { for (const el of grow) el.classList.remove('pre'); }, 9000);
  }

  // ---- theme
  // The whole page changes at once and cross-fades where the browser can. Without the pause on transitions, the few
  // parts that ease their colours (the dots, the bars) would trail behind the rest and ripple.
  $('#themebtn')?.addEventListener('click', () => {
    const root = document.documentElement;
    const flip = () => {
      root.classList.add('theming');
      const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
      root.dataset.theme = dark ? 'light' : 'dark';
      try { localStorage.setItem('lr-theme', root.dataset.theme); } catch {}
      void root.offsetHeight;
      requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theming')));
    };
    if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      try { document.startViewTransition(flip); return; } catch {}
    }
    flip();
  });

  // ---- a one-page build holds every view. Links between pages become a change of the part after the #,
  // and every launch's data comes from one file.
  const SINGLE = document.body.dataset.single === '1';
  let bundle = null;
  const loadBundle = () => (bundle ??= fetch('launches.json').then((r) => (r.ok ? r.json() : Promise.reject(new Error('missing')))));
  const loadIndex = () => (SINGLE ? loadBundle().then((b) => b.index) : fetch('data/index.json').then((r) => r.json()));
  const loadLaunch = (pool) => (SINGLE ? loadBundle().then((b) => (Object.hasOwn(b.launches, pool) ? b.launches[pool] : Promise.reject(new Error('missing'))))
    : fetch(`data/launch/${pool}.json`).then((r) => (r.ok ? r.json() : Promise.reject(new Error('missing')))));
  const goLaunch = (pool) => { if (SINGLE) location.hash = `launch-${pool}`; else location.href = `launch.html?p=${encodeURIComponent(pool)}`; };
  // Where the served site answers an address that has no page. A plain file build has none.
  const API = SINGLE ? null : document.body.dataset.api || null;
  const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

  // ---- token pictures: one that loads hides the letter under it, one that fails gives way to the letter
  const picOk = (img) => img.parentElement?.classList.add('ok');
  document.addEventListener('load', (e) => { if (e.target?.classList?.contains('ti')) picOk(e.target); }, true);
  document.addEventListener('error', (e) => { if (e.target?.classList?.contains('ti')) e.target.remove(); }, true);
  for (const img of document.querySelectorAll('img.ti')) { if (img.complete) { if (img.naturalWidth > 0) picOk(img); else img.remove(); } }
  // a card's backdrop picture that fails to load is taken away, and the plain backdrop under it shows
  document.addEventListener('error', (e) => { if (e.target?.classList?.contains('fb-art')) e.target.remove(); }, true);
  for (const img of document.querySelectorAll('img.fb-art')) { if (img.complete && img.naturalWidth === 0) img.remove(); }

  // ---- search by token or pool address: the box in the top bar, and the bigger one that opens the landing page
  // A note that was hidden goes back to hidden once a lookup works; one that holds a standing line gets it back.
  const lookUp = (form, input, note) => form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = input.value.trim();
    if (!v) return;
    note.dataset.idle ??= note.hidden ? '' : note.textContent;
    const settle = () => { if (note.dataset.idle) note.textContent = note.dataset.idle; else note.hidden = true; };
    try {
      const index = await loadIndex();
      if (Object.hasOwn(index, v)) { settle(); goLaunch(index[v]); return; }
      if (!ADDRESS.test(v)) note.textContent = 'That isn\'t a Solana address. Paste the token\'s address: the long string of letters and numbers.';
      else if (API) { settle(); location.href = `launch.html?a=${encodeURIComponent(v)}`; return; }
      else note.textContent = 'No page for that address. Pages stay up for two days, or longer if the launch wasn\'t flagged.';
    } catch { note.textContent = 'Couldn\'t load the launches. Try again in a moment.'; }
    note.hidden = false;
  });
  lookUp($('#search'), $('#searchinput'), $('#searchnote'));
  lookUp($('#lookup'), $('#lookupinput'), $('#lookup-note'));
  lookUp($('#lookup2'), $('#lookup2input'), $('#lookup2-note'));

  // ---- the landing's story: one card a screen, and the page snaps from card to card (that part is CSS). The script
  // plays each card's figure once, the first time the card crosses the middle of the screen, and lights the progress bar along the
  // top once the first card has gone. Without it, or with motion turned off, every figure shows in its final state.
  const story = document.querySelector('#home.story'), deck = story?.querySelector('.deck');
  if (deck && 'IntersectionObserver' in window) {
    const cards = [...deck.querySelectorAll('.scene')], bar = deck.querySelector('.deck-dots'), segs = [...bar.querySelectorAll('i')];
    const hook = deck.querySelector('.scene.hook'), still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const countUp = (el) => { const to = Number(el.dataset.count); if (still || !Number.isFinite(to) || to <= 0) return; const t0 = performance.now(), dur = 1400;
      const step = (t) => { const p = Math.min(1, Math.max(0, (t - t0) / dur)), v = Math.round(to * (1 - Math.pow(1 - p, 3))); el.textContent = v.toLocaleString('en'); if (p < 1) requestAnimationFrame(step); };
      requestAnimationFrame(step); setTimeout(() => { el.textContent = to.toLocaleString('en'); }, dur + 300); };
    if (!still) story.classList.add('anim');
    deck.classList.add('live');
    // the first card is one masthead shorter than the screen, so the masthead and the whole first card show together
    const head = () => { if (hook && deck.offsetParent) hook.style.setProperty('--head', `${Math.round(hook.getBoundingClientRect().top + scrollY)}px`); };
    head(); document.fonts?.ready.then(head); addEventListener('resize', head); addEventListener('hashchange', () => setTimeout(head, 0));
    const seen = new Set();
    const io = new IntersectionObserver((list) => {
      for (const e of list) {
        if (!e.isIntersecting) continue;
        const k = cards.indexOf(e.target);
        if (!seen.has(k)) { seen.add(k); e.target.classList.add('in'); e.target.querySelectorAll('[data-count]').forEach(countUp); }
        segs.forEach((s, j) => { s.classList.toggle('on', j === k); s.classList.toggle('done', j < k); });
        bar.classList.toggle('show', k > 0);
      }
    }, { rootMargin: '-45% 0px -45% 0px' });
    cards.forEach((c) => io.observe(c));
    // leaving the landing (another page in the one-page preview) hides the bar again
    new IntersectionObserver(([e]) => { if (!e.isIntersecting) bar.classList.remove('show'); }, { threshold: 0 }).observe(deck);
  }

  // ---- the screener: narrow the Launches list by a chip and by a flag, 25 rows at a time. Each row carries what it
  // can be narrowed by in data-t, as words: clean, half, alive, and f-<check> for every check it failed.
  const screen = $('#screen');
  if (screen) {
    const rows = [...document.querySelectorAll('#screen-rows .lr')], more = $('#screen-more'), count = $('#screen-n'), flag = $('#screen-flag'), STEP = 25;
    let chip = 'all', limit = STEP;
    const draw = () => {
      const f = flag ? flag.value : '';
      let hit = 0;
      for (const r of rows) {
        const t = ` ${r.dataset.t ?? ''} `, on = (chip === 'all' || t.includes(` ${chip} `)) && (!f || t.includes(` ${f} `));
        r.hidden = !(on && hit < limit);
        if (on) hit++;
      }
      if (more) { more.hidden = hit <= limit; more.textContent = `Show ${Math.min(STEP, Math.max(0, hit - limit))} more`; }
      if (count) { count.hidden = false; count.textContent = hit ? `Showing ${Math.min(hit, limit).toLocaleString('en')} of ${hit.toLocaleString('en')}.` : 'No launch from the last 24 hours fits that.'; }
      for (const b of screen.querySelectorAll('.chip')) b.setAttribute('aria-pressed', String(b.dataset.f === chip));
    };
    screen.addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (b) { chip = b.dataset.f; limit = STEP; draw(); } });
    if (flag) flag.addEventListener('change', () => { limit = STEP; draw(); });
    if (more) more.addEventListener('click', () => { limit += STEP; draw(); });
    draw();
  }

  // ---- one launch
  const root = $('#launch');
  const POOL = /^[1-9A-HJ-NP-Za-km-z]{20,60}$/;
  function openLaunch(pool) {
    if (!root) return;
    root.innerHTML = `<a class="back" href="launches.html">← All launches</a><p class="lede" id="launch-wait" role="status">Loading this launch…</p>`;
    const fail = (msg) => { $('#launch-wait').textContent = msg; };
    if (!pool || !POOL.test(pool)) { fail('This link doesn\'t name a launch.'); return; }
    loadLaunch(pool).then(render).catch(() => fail(SINGLE ? 'This preview has no page for that launch.' : 'No page for this launch. Pages stay up for two days, or longer if the launch wasn\'t flagged.'));
  }
  if (SINGLE) {
    const views = { home: $('#home'), board: $('#board-page'), report: $('#report'), judge: $('#judge-page'), agents: $('#agents'), launch: root };
    const show = (name) => {
      for (const [k, el] of Object.entries(views)) if (el) el.hidden = k !== name;
      const NAV = { 'launches.html': 'board', 'report-card.html': 'report', 'judge.html': 'judge', 'agents.html': 'agents' };
      for (const a of document.querySelectorAll('.nav a')) { if (NAV[a.getAttribute('href')] === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
    };
    const route = () => {
      const h = location.hash.slice(1);
      if (h.startsWith('launch-')) { show('launch'); openLaunch(h.slice(7)); window.scrollTo(0, 0); }
      else if (h === 'report-card') { show('report'); window.scrollTo(0, 0); }
      else if (h === 'for-agents') { show('agents'); window.scrollTo(0, 0); }
      else if (h === 'the-judge') { show('judge'); window.scrollTo(0, 0); }
      else if (h === 'all-launches') { show('board'); window.scrollTo(0, 0); }
      else { show('home'); if (h && h !== 'home') document.getElementById(h)?.scrollIntoView(); else window.scrollTo(0, 0); }
    };
    // A link to another page of the site is turned into a view of this one.
    document.addEventListener('click', (e) => {
      const a = e.target.closest?.('a[href]');
      if (!a) return;
      const href = a.getAttribute('href');
      const m = /^launch\.html\?p=([1-9A-HJ-NP-Za-km-z]{20,60})$/.exec(href);
      const to = m ? `launch-${m[1]}` : href === 'index.html' ? 'home' : href === 'launches.html' ? 'all-launches' : /^report-card.*\.html$/.test(href) ? 'report-card' : href === 'agents.html' ? 'for-agents' : href === 'judge.html' ? 'the-judge' : null;
      if (to === null) return;
      e.preventDefault();
      if (location.hash.slice(1) === to) route(); else location.hash = to;
    });
    window.addEventListener('hashchange', route);
    route();
  } else if (root) { const q = new URLSearchParams(location.search); if (q.get('a')) openLook(q.get('a')); else openLaunch(q.get('p')); }

  // ---- an address with no page: ask the server. It reads the token now, which takes about half a minute.
  const NOTHING = {
    'not-an-address': () => ['That isn\'t a Solana address.', 'Paste the token\'s address: the long string of letters and numbers.'],
    'quote-coin': () => ['That\'s SOL or a dollar coin.', 'It\'s the money side of a pool. Paste the address of the token itself.'],
    'not-listed': () => ['CoinGecko doesn\'t list a Solana token or pool at that address.', 'Check the address and try again.'],
    'launchpad-pool': (n) => [`That's ${n ? `${n}'s` : 'a'} launchpad sale, not a pool.`, 'Paste the token\'s own address.'],
    'on-launchpad': (n) => [`${n ?? 'This token'} is still in its launchpad sale.`, 'There\'s no pool to check yet. The checks start when it gets one.'],
    'no-readable-pool': (n) => [`${n ?? 'This token'} has no pool priced in SOL, USDC or USDT.`, 'So there\'s no real money to check.'],
    'too-new': (n) => [`${n ?? 'This token'}\'s pool opened under three minutes ago.`, 'Try again in a couple of minutes.'],
    'daily-limit': () => ['Today\'s late reads are all taken.', 'Try again after midnight UTC.'],
    busy: () => ['Too many reads are waiting.', 'Try again in a minute.'],
    'slow-down': () => ['That\'s a lot of reads from one place.', 'Try again in an hour.'],
    'too-fast': () => ['That\'s too many asks at once.', 'Try again in a minute.'],
    budget: () => ['Late reads are paused.', 'The data calls left go to the launches being watched.'],
  };
  function openLook(address) {
    if (!root) return;
    root.innerHTML = `<a class="back" href="launches.html">← All launches</a>
      <div class="say-wrap"><p class="stamp" id="look-stamp"><i aria-hidden="true"></i>Reading now</p><p class="say" id="launch-wait" role="status">Reading this token. About half a minute.</p>
      <p class="lede" id="look-more">It wasn't checked at launch, so this is a late read: the same nine checks, made now.</p></div>`;
    const say = (head, more = '') => { $('#look-stamp').hidden = true; $('#launch-wait').textContent = head; $('#look-more').textContent = more; };
    if (!API || !ADDRESS.test(address ?? '')) { say('This link doesn\'t name a token.'); return; }
    let tries = 0;
    const NO_SERVER = ['This copy of the site can\'t read a new token.', 'It only holds the launches it was built with. A late read needs the site\'s own server.'];
    const ask = () => fetch(`${API}/look?a=${encodeURIComponent(address)}`, { cache: 'no-store' }).then((r) => {
      // An answer that isn't the server's own (a file host's 404 page, say) means there is no server behind this page.
      if (!/json/i.test(r.headers.get('content-type') ?? '')) { if (tries === 0 || r.status === 404) say(...NO_SERVER); else say('The read failed.', 'Try again in a minute.'); return null; }
      return r.json();
    }).then((a) => {
      if (!a) return;
      if (a.state === 'reading') { if (++tries > 48) say('The read is taking too long.', 'Try again in a minute.'); else setTimeout(ask, 2500); return; }
      if (a.state === 'done' && a.look) { render(a.look); return; }
      if (a.state === 'wallet') { location.replace(`wallet.html?a=${encodeURIComponent(address)}`); return; }
      if (a.state === 'page') { if (a.has_page) location.replace(`launch.html?p=${encodeURIComponent(a.pool)}`); else if (a.brief) renderBrief(a.brief); else say('No page for this launch.'); return; }
      const [head, more] = (NOTHING[a.why] ?? (() => ['The read failed.', 'Try again in a minute.']))(a.name);
      say(head, more);
    }).catch(() => say('The read failed.', 'Try again in a minute.'));
    ask();
  }
  // ---- a wallet: the tokens it holds, set against the record. The site's server reads the balances from Solana.
  // Nothing is connected and nothing is signed: the address is pasted, and only what is public is read.
  const wout = $('#wallet-out');
  const WALLET_NO = {
    'not-an-address': ['That isn\'t a Solana address.', 'Paste the wallet\'s address: the long string of letters and numbers.'],
    'nothing-there': ['Nothing on Solana at that address.', 'Check the address and try again.'],
    'daily-limit': ['Today\'s wallet reads are all taken.', 'Try again after midnight UTC.'],
    busy: ['Too many reads are waiting.', 'Try again in a minute.'],
    'slow-down': ['That\'s a lot of wallets from one place.', 'Try again in an hour.'],
    'too-fast': ['That\'s too many asks at once.', 'Try again in a minute.'],
    'too-many': ['That wallet holds too many tokens to read here.', 'Wallets with a few thousand tokens or more aren\'t read.'],
  };
  const PICTURE = /^(https:\/\/(assets\.geckoterminal\.com|coin-images\.coingecko\.com)\/[\w\-./~]+|assets\/tok\/[\w.]+)$/;
  const shortAddr = (a) => `${a.slice(0, 4)}…${a.slice(-4)}`;
  const GONE = ['emptied', 'pulled', 'dumped'];
  const endShort = (o) => (o.class === 'emptied' ? (o.cause === 'pulled' ? 'Money pulled out' : o.cause === 'sold-out' ? 'Sold down to nothing' : 'Pool emptied')
    : o.class === 'pulled' ? 'Half the money pulled out' : o.class === 'dumped' ? 'Price down 80% or more' : o.class === 'standing' ? 'Still standing'
    : o.class === 'quiet' ? 'Gone quiet' : o.class === 'delisted' ? 'Dropped by CoinGecko' : 'Couldn\'t be graded');
  // What the record says about one holding: the ending if there is one, else the call.
  function walletSays(t) {
    const r = t.rec;
    if (!r) return t.sale ? { cls: 'wait', text: 'In its launchpad sale', small: 'no pool to check yet' } : { cls: 'wait', text: 'Not checked yet', small: 'tap to run the checks' };
    const call = r.status === 'flagged' ? (r.kind === 'look' ? `Flagged at minute ${minute(r.flagged_min)}` : 'Flagged') : r.status === 'passed' ? 'No red flags' : 'Couldn\'t check everything';
    if (r.kind === 'late') return { cls: r.status === 'flagged' ? 'dead' : '', text: call, small: `late read, ${when(r.at).split(',')[0]}` };
    if (!r.outcome) return { cls: r.status === 'flagged' ? 'dead' : '', text: call, small: 'too new to grade' };
    return { cls: GONE.includes(r.outcome.class) ? 'dead' : r.outcome.class === 'standing' ? 'alive' : '', text: endShort(r.outcome), small: `${call.replace(/^./, (c) => c.toLowerCase())}${GONE.includes(r.outcome.class) ? '' : `, ${H_AT[r.outcome.horizon] ?? ''} in`}` };
  }
  const walletWorth = (t) => (t.usd === null || t.usd === undefined ? (t.no_pool ? 'no pool on CoinGecko' : 'price not read')
    : t.capped ? (t.usd === 0 ? 'its pools are empty' : t.usd < 1 ? 'its pools hold under $1 of it' : `its pools hold about ${usd(t.usd)} of it`) : t.usd < 1 ? 'worth under $1' : `worth about ${usd(t.usd)}`);
  function walletRow(t) {
    const s = walletSays(t), name = t.name || shortAddr(t.mint);
    const pic = typeof t.image === 'string' && PICTURE.test(t.image) ? `<img class="ti" src="${esc(t.image)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : '';
    const letter = window.LR_CARD ? window.LR_CARD.initial(name) : String(name).charAt(0).toUpperCase();
    return `<a class="lr" href="launch.html?a=${encodeURIComponent(t.mint)}"><span class="tok"><span class="av">${esc(letter)}${pic}</span><span><span class="nm"><bdi>${esc(name)}</bdi></span><span class="meta">${esc(walletWorth(t))}</span></span></span><span class="lr-o ${s.cls}">${esc(s.text)}<small>${esc(s.small)}</small></span></a>`;
  }
  function renderWallet(w) {
    const all = Array.isArray(w.tokens) ? w.tokens.filter((t) => t && typeof t.mint === 'string' && ADDRESS.test(t.mint)) : [], c = w.counts ?? {};
    const shown = all.filter((t) => !t.fold), folded = all.filter((t) => t.fold);
    const checked = all.filter((t) => t.rec), flagged = checked.filter((t) => t.rec.status === 'flagged'), open = all.filter((t) => !t.rec && !t.sale);
    const held = c.held ?? all.length;
    const say = !held ? 'No tokens in this wallet.'
      : !checked.length ? (held === 1 ? 'The one token here hasn\'t been checked yet.' : `None of the ${held} tokens here has been checked yet.`)
      : flagged.length ? `${flagged.length} of the ${held} token${held === 1 ? '' : 's'} here ${flagged.length === 1 ? 'was' : 'were'} flagged.`
      : `None of the ${checked.length} checked token${checked.length === 1 ? '' : 's'} here was flagged.`;
    const more = !held ? 'NFTs, SOL and dollar coins aren\'t counted.' : open.length ? `${open.length} ${open.length === 1 ? 'hasn\'t' : 'haven\'t'} been checked. Tap ${open.length === 1 ? 'it' : 'one'} to run the nine checks${open.length === 1 ? '' : ' on it'}.` : '';
    const count = (k, label, cls = '') => `<span class="wc ${cls}"><b>${k}</b>${label}</span>`;
    const left = [c.nfts ? `${c.nfts} NFT${c.nfts === 1 ? '' : 's'}` : '', c.money ? 'SOL and dollar coins' : ''].filter(Boolean);
    const notes = [left.length ? `Not listed: ${left.join(', ')}.` : '', c.not_listed ? `This wallet holds ${c.not_listed} more tokens than are listed here.` : '',
      c.unread ? `${c.unread} token account${c.unread === 1 ? '' : 's'} couldn't be read.` : '', w.priced !== 'all' && held ? 'Prices weren\'t read for every token, so nothing was folded away for those.' : ''].filter(Boolean);
    document.title = `Wallet ${shortAddr(w.wallet)} | Launch Replay`;
    wout.innerHTML = `<div class="say-wrap"><p class="stamp"><i aria-hidden="true"></i>Wallet ${esc(shortAddr(w.wallet))}, read ${esc(when(w.at))}</p><p class="say" role="status">${esc(say)}</p>${more ? `<p class="lede">${esc(more)}</p>` : ''}</div>
      ${held ? `<div class="wcounts">${count(flagged.length, 'flagged', 'stop')}${count(checked.length - flagged.length, 'not flagged')}${count(Math.max(0, held - checked.length), 'not checked')}</div>` : ''}
      ${shown.length ? `<div class="lrs">${shown.map(walletRow).join('')}</div>` : ''}
      ${folded.length ? `<details class="more-rows"><summary>Show ${folded.length} more${folded.every((t) => t.no_pool) ? ' with no pool' : folded.some((t) => t.no_pool) ? ': under $1 or no pool' : ' worth under $1'}</summary><div class="lrs">${folded.map(walletRow).join('')}</div></details>` : ''}
      ${held ? '<p class="caveat">Not flagged isn\'t a pass. Most new tokens lose their money, flagged or not.</p>' : ''}
      ${notes.length ? `<p class="boardnote">${esc(notes.join(' '))}</p>` : ''}
      <p class="boardnote">Balances from Solana. Names and prices: ${CG}. Not financial advice.</p>`;
  }
  function openWallet(address) {
    wout.innerHTML = '<div class="say-wrap"><p class="stamp"><i aria-hidden="true"></i>Reading now</p><p class="say" role="status">Reading this wallet. A few seconds.</p></div>';
    const say = (head, more = '', link = '') => { wout.innerHTML = `<div class="say-wrap"><p class="say" role="status">${esc(head)}</p><p class="lede">${esc(more)}${link}</p></div>`; };
    if (!ADDRESS.test(address ?? '')) { say(...WALLET_NO['not-an-address']); return; }
    if (!API) { say('This copy of the site can\'t read a wallet.', 'A wallet read needs the site\'s own server.'); return; }
    fetch(`${API}/wallet?a=${encodeURIComponent(address)}`, { cache: 'no-store' }).then((r) => {
      if (!/json/i.test(r.headers.get('content-type') ?? '')) { say('This copy of the site can\'t read a wallet.', 'A wallet read needs the site\'s own server.'); return null; }
      return r.json();
    }).then((a) => {
      if (!a) return;
      if (a.state === 'done') { renderWallet(a); return; }
      if (a.why === 'not-a-wallet') { say('That isn\'t an ordinary wallet.', 'It may be a token, a pool or an account a program controls.', ` <a href="launch.html?a=${encodeURIComponent(address)}">Look it up as a token.</a>`); return; }
      say(...(WALLET_NO[a.why] ?? ['The read failed.', 'Try again in a minute.']));
    }).catch(() => say('The read failed.', 'Try again in a minute.'));
  }
  if (wout) {
    const form = $('#walletform'), input = $('#walletinput'), note = $('#wallet-note');
    form?.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = input.value.trim();
      if (!v) return;
      if (!ADDRESS.test(v)) { note.textContent = WALLET_NO['not-an-address'].join(' '); return; }
      location.href = `wallet.html?a=${encodeURIComponent(v)}`;
    });
    // With a wallet to show, the page's own introduction steps aside so the answer is the first thing on screen.
    const asked = new URLSearchParams(location.search).get('a');
    if (asked) { if (input) input.value = asked; $('#wallet')?.classList.add('has-wallet'); openWallet(asked); }
  }

  // A launch that was checked at the time, whose full page is no longer kept: what was said, and what happened.
  function renderBrief(b) {
    document.title = `${b.name} | Launch Replay`;
    const o = b.outcome ? ending(b.outcome) : null;
    const said = b.status === 'flagged' ? `Flagged at minute ${minute(b.flagged_min)}${b.why ? `: ${esc(tidy(b.why)).replace(/^./, (c) => c.toLowerCase())}` : ''}.` : b.status === 'passed' ? 'No red flags at launch.' : 'Not every check could be read at launch.';
    root.innerHTML = `<a class="back" href="launches.html">← All launches</a>
      <div class="t-head"><span class="av">${esc((window.LR_CARD ? window.LR_CARD.initial(b.name) : String(b.name || '?').charAt(0).toUpperCase()))}</span><div><h2><bdi>${esc(b.name)}</bdi></h2><p class="meta">Pool opened ${when(b.created_at)} on ${esc(VENUES[b.dex] ?? b.dex)}</p></div></div>
      <div class="say-wrap"><p class="stamp ${o?.cls ?? ''}"><i aria-hidden="true"></i>${b.outcome ? `Latest reading · ${H_AT[b.outcome.horizon] ?? ''} in` : 'Checked at launch'}</p><p class="say">${esc(o ? o.head : 'Too new to grade.')}</p><p class="lede">${said}</p>
      <p class="caveat">Its full page is no longer kept. Pages stay up for two days, or longer if the launch wasn't flagged.</p></div>
      <section class="about"><dl class="facts"><div><dt>Token address</dt><dd><span class="addr">${esc(b.mint ?? '')}</span></dd></div><div><dt>Pool address</dt><dd><span class="addr">${esc(b.pool)}</span></dd></div></dl>
        <p class="claim">Not financial advice. Market data: ${CG}. Balances from Solana.</p></section>`;
  }

  const CHECKS = [
    ['liquidity_pullable', 'Nobody can take the money out of the pool', (c) => (c.reason === 'liquidity-pulled' ? 'Money has been taken out of the pool' : `One wallet can take ${pct(c.value)} of the money out of the pool`)],
    ['curve_holders', 'No one wallet bought up the launchpad sale', (c) => `One wallet came out of the launchpad sale with ${pct(c.value)} of all the tokens`],
    ['linked_buyers', 'The first buyers weren\'t paid for by one wallet', (c) => `${c.value ?? 'Several'} of the first buyers were paid for by the same wallet`],
    ['copy', 'No earlier launch under this name on record', (c) => (c.reason === 'borrowed-name' ? (c.coin ? `Uses the name and ticker of ${c.coin}, one of the ${c.top ?? 250} biggest coins, but CoinGecko doesn't list this token as ${c.coin}` : 'Uses the name and ticker of one of the biggest coins, but CoinGecko doesn\'t list this token as that coin')
      : c.value === 1 ? 'This name had launched once in the day before' : `This name had launched ${c.value} times in the day before`)],
    ['early_buyers', (c) => `First buyers still hold ${pct(c.value)} of all the tokens`, (c) => `First buyers still hold ${pct(c.value)} of all the tokens, over the ${pct(c.limit)} limit`],
    ['creator_bought', 'The creator didn\'t buy in the first minute', () => 'The creator bought their own launch'],
    ['copy_paste_buyers', 'No batch of same-size buys', (c) => `${c.value ?? 'Several'} wallets bought the same amount${c.share ? `, ${pct(c.share, 0)} of the first minute's buying` : ''}`],
    ['mint_freeze', 'No new tokens can be minted, and no wallet frozen', () => 'More tokens can be minted, or wallets can be frozen'],
    ['real_money', (c) => `${usd(c.value)} in the pool${c.limit ? `, above the ${usd(c.limit)} minimum` : ''}`, (c) => (c.value !== null && c.value < 1 ? 'No real money left in the pool' : `Only ${usd(c.value)} of real money in the pool`)],
  ];
  const UNREAD = { liquidity_pullable: 'Who can take the money out', curve_holders: 'Who held what after the launchpad sale', linked_buyers: 'Whether the first buyers are one group', copy: 'Whether it copies an earlier name',
    early_buyers: 'What the early buyers hold', creator_bought: 'Whether the creator bought', copy_paste_buyers: 'Whether wallets bought the same amount', mint_freeze: 'Whether more can be minted', real_money: 'The money in the pool' };

  const DEAD = ['emptied', 'pulled', 'dumped'];
  function ending(o) {
    if (!o) return null;
    const c = o.class;
    if (c === 'emptied') return { cls: 'dead', head: o.cause === 'pulled' ? 'The money was pulled out.' : o.cause === 'sold-out' ? 'The pool was sold down to nothing.' : 'The pool was emptied.' };
    if (c === 'pulled') return { cls: 'dead', head: 'Half the money was pulled out.' };
    if (c === 'dumped') return { cls: 'dead', head: 'The price fell 80% or more.' };
    if (c === 'delisted') return { cls: '', head: 'CoinGecko dropped the pool.' };
    if (c === 'quiet') return { cls: '', head: 'It had gone quiet.' };
    if (c === 'standing') return { cls: 'alive', head: 'It was still standing.' };
    if (c === 'missed') return { cls: 'pending', head: 'This look was missed.' };
    if (c === 'unknown') return { cls: 'pending', head: 'This look couldn\'t be graded.' };
    return { cls: '', head: 'Not graded.' };
  }

  // The headline says what happened, money first. The call comes in the line under it, so a clean call never
  // sits beside a bad result as if it were a verdict on it.
  const H_WITHIN = { h1: 'within an hour', h6: 'within six hours', h24: 'within a day', d3: 'within three days', d7: 'within a week' };
  const H_AFTERWARDS = { h1: 'after an hour', h6: 'after six hours', h24: 'after a day', d3: 'after three days', d7: 'after a week' };
  function headline(d, last) {
    if (!last) return 'Too new to grade.';
    const within = H_WITHIN[last.horizon], later = H_AFTERWARDS[last.horizon], r = last.money_ratio;
    const kept = r === null || r === undefined ? '' : r > 1.05 ? ', with more money in the pool than at the start' : `, with ${pct(Math.min(r, 1))} of its money left`;
    if (last.class === 'emptied') return last.cause === 'pulled' ? `The money was pulled out ${within}.` : last.cause === 'sold-out' ? `Sold down to nothing ${within}.` : `The pool was emptied ${within}.`;
    if (last.class === 'pulled') return `Half the money was pulled out ${within}.`;
    if (last.class === 'dumped') return `The price fell 80% or more ${within}.`;
    if (last.class === 'standing') return `Still trading ${later}${kept}.`;
    if (last.class === 'quiet') return `It had gone quiet ${later}${kept}.`;
    if (last.class === 'delisted') return `CoinGecko had dropped the pool ${later}.`;
    return `Couldn't be graded ${later}.`;
  }
  // The call, as a sentence.
  function callLine(d, looks) {
    if (d.status === 'flagged') return `Flagged at minute ${minute(d.flagged_min)}${d.why ? `: ${esc(tidy(d.why)).replace(/^./, (c) => c.toLowerCase())}` : ''}.`;
    const last = looks[looks.length - 1];
    const unread = Object.values(last.checks).filter((c) => c && c.state === 'unread').length;
    if (d.status === 'passed' && !unread) return `No red flags at ${looks.length > 1 ? 'either look' : 'the first look'}.`;
    return `No check failed, but ${unread || 'some'} of the 9 couldn't be read.`;
  }

  // A small line chart over the times we looked. The points are evenly spaced: the gaps between looks are not to scale.
  function looksChart(points, { color, label }) {
    const W = CW, H = 150, padL = 14, padR = 14, top = 30, bottom = 26;
    const max = Math.max(...points.map((p) => p.v), 0) || 1;
    const x = (i) => (points.length === 1 ? W / 2 : padL + 20 + (i / (points.length - 1)) * (W - padL - padR - 40));
    const y = (v) => H - bottom - (v / max) * (H - top - bottom);
    const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ');
    return `<svg class="draw" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}: ${esc(points.map((p) => `${p.say} at ${p.at}`).join(', '))}">
      <line class="grid-l" x1="${padL}" x2="${W - padR}" y1="${H - bottom}" y2="${H - bottom}"></line>
      <path d="${line}" class="ln" style="stroke:${color}" stroke-dasharray="2 6"></path>
      ${points.map((p, i) => `<circle class="pt" cx="${x(i).toFixed(1)}" cy="${y(p.v).toFixed(1)}" r="5" style="fill:${p.bad ? 'var(--stop)' : color}"></circle>
      <text class="vlabel" x="${x(i).toFixed(1)}" y="${(y(p.v) - 10).toFixed(1)}" text-anchor="middle">${esc(p.short ?? p.say)}</text>
      <text class="xlabel" x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="middle">${esc(p.at)}</text>`).join('')}
    </svg>`;
  }

  // The first hour's price, when the logger has stored it. Each row is a minute that had a trade: [unix seconds, open, close].
  // 1x is the opening price of the first of those minutes. Between trades the price did not move, so the line steps.
  function priceChart(rows, created, looks, pullMin = null, late = false) {
    const t0 = Date.parse(created) / 1000;
    // A trade in a pool that has already been emptied prints a price that means nothing, so the line stops at the removal.
    const cut = pullMin !== null && Number.isFinite(pullMin) && pullMin > 0 && pullMin <= 60 ? pullMin : null;
    const pts = rows.map((r) => ({ m: (r[0] - t0) / 60, o: Number(r[1]), c: Number(r[2]) })).filter((p) => Number.isFinite(p.m) && p.o > 0 && p.c > 0 && p.m >= -1 && p.m <= 61 && (cut === null || p.m + 1 <= cut)).sort((a, b) => a.m - b.m);
    if (pts.length < 3) return '';
    const W = CW, H = 170, padL = 14, padR = 14, top = 14, bottom = 24;
    // 1x is the first trade, unless the pool opened far below its price: then it is the price after the first minute.
    const far = pts[0].c / pts[0].o > 20, base = far ? pts[0].c : pts[0].o, max = Math.max(base, ...pts.map((p) => p.c)), x = (m) => padL + (Math.min(60, Math.max(0, m)) / 60) * (W - padL - padR), y = (c) => H - bottom - (c / max) * (H - top - bottom);
    let line = `M${x(pts[0].m).toFixed(1)} ${y(base).toFixed(1)} L${x(pts[0].m).toFixed(1)} ${y(pts[0].c).toFixed(1)}`;
    for (let i = 1; i < pts.length; i++) line += ` L${x(pts[i].m).toFixed(1)} ${y(pts[i - 1].c).toFixed(1)} L${x(pts[i].m).toFixed(1)} ${y(pts[i].c).toFixed(1)}`;
    const peak = pts.reduce((a, b) => (b.c > a.c ? b : a)), end = pts[pts.length - 1];
    const times = (v) => { const k = v / base; return k < 0.01 ? 'under 0.01x' : `${k.toFixed(k >= 10 ? 0 : k >= 1 ? 1 : 2)}x`; };
    const baseSay = far ? '1x is its price after the first minute' : pts[0].m <= 1.5 ? '1x is its first trade' : `1x is its price at minute ${Math.round(pts[0].m)}, the first on record`;
    const marks = looks.filter((l) => l.min !== null && l.min <= 60).map((l) => `<line class="head-l" x1="${x(l.min).toFixed(1)}" x2="${x(l.min).toFixed(1)}" y1="${top}" y2="${H - bottom}"></line>`).join('');
    // The minute the money was taken out, when the record has it, and the stretch after the last trade.
    const pulled = pullMin !== null && Number.isFinite(pullMin) && pullMin <= 60 ? `<line class="pull-l" x1="${x(pullMin).toFixed(1)}" x2="${x(pullMin).toFixed(1)}" y1="${top}" y2="${H - bottom}"></line>` : '';
    // After the last trade the price is drawn as held, broken, up to the hour's end. A pool whose money was taken out has no price after that.
    const idle = end.m < 55 && cut === null ? `<line class="idle-l" x1="${x(end.m).toFixed(1)}" x2="${x(60).toFixed(1)}" y1="${y(end.c).toFixed(1)}" y2="${y(end.c).toFixed(1)}"></line>` : '';
    const looked = looks.filter((l) => l.min !== null && l.min <= 60).map((l) => minute(l.min));
    const key = [late || !looked.length ? '' : `Broken lines: the look${looked.length === 1 ? '' : 's'} at minute ${looked.length > 1 ? `${looked.slice(0, -1).join(', ')} and ${looked[looked.length - 1]}` : looked[0]}.`,
      pulled ? `Red line: the money was taken out at minute ${minute(pullMin)}.` : idle ? `No trades after minute ${Math.round(end.m)}.` : ''].filter(Boolean).join(' ');
    return `<div><div class="strip-head"><span class="lab" style="--k: var(--s-price)">Price in its first hour <span class="hint">${baseSay}</span></span><span class="val">${times(end.c)}<small> at the last trade</small></span></div>
      <svg class="draw" viewBox="0 0 ${W} ${H}" role="img" aria-label="Price over the first hour. It peaked at ${times(peak.c)} at minute ${Math.round(peak.m)} and was at ${times(end.c)} at minute ${Math.round(end.m)}. ${baseSay}.">
        <line class="grid-l" x1="${padL}" x2="${W - padR}" y1="${H - bottom}" y2="${H - bottom}"></line>${marks}
        <path d="${line} L${x(end.m).toFixed(1)} ${H - bottom} L${x(pts[0].m).toFixed(1)} ${H - bottom} Z" style="fill: var(--s-price); opacity: 0.12"></path>
        <path d="${line}" class="ln price"></path>${idle}${pulled}
        <text class="vlabel" x="${Math.min(W - 60, Math.max(40, x(peak.m))).toFixed(1)}" y="${Math.max(11, y(peak.c) - 6).toFixed(1)}" text-anchor="middle">Peak, ${times(peak.c)}</text>
        ${[0, 15, 30, 45, 60].map((m) => `<text class="xlabel" x="${x(m).toFixed(1)}" y="${H - 6}" text-anchor="${m === 0 ? 'start' : m === 60 ? 'end' : 'middle'}">${m === 0 ? 'launch' : `${m} min`}</text>`).join('')}
      </svg><p class="strip-note">${key} Price data: ${CG}.</p></div>`;
  }

  // What each reading says, in a few words, so a change from one reading to the next can be named.
  const FAIL_LABEL = { liquidity_pullable: 'money can be taken out', curve_holders: 'one wallet bought up the launchpad sale', linked_buyers: 'the first buyers are one group', copy: 'a copy of an earlier name',
    early_buyers: 'early buyers hold too much', creator_bought: 'the creator bought', copy_paste_buyers: 'same-size buys', mint_freeze: 'more can be minted, or wallets frozen', real_money: 'too little money in the pool' };
  function lookLabel(l) {
    if (l.status === 'passed') return 'no red flags';
    if (l.status !== 'flagged') return 'not fully checked';
    const key = CHECKS.map((c) => c[0]).find((k) => l.checks[k]?.state === 'fail');
    if (key === 'liquidity_pullable' && l.checks[key].reason === 'liquidity-pulled') return 'money taken out';
    if (key === 'copy' && l.checks[key].reason === 'borrowed-name') return 'a big coin\'s name';
    return FAIL_LABEL[key] ?? 'flagged';
  }
  const outcomeLabel = (o) => (o.class === 'emptied' || o.class === 'pulled' ? (o.cause === 'pulled' || o.class === 'pulled' ? 'money taken out' : 'money gone') : o.class === 'dumped' ? 'price down 80%' : o.class === 'standing' ? 'still trading' : o.class === 'quiet' ? 'gone quiet' : null);

  // What happened to launches that got the same first reading. Every figure is a count from the record, dead ones
  // included. "Still trading" stands in for "a holder could still sell"; a last price is never shown as a return.
  const KIND_SAY = { pullable: 'one wallet could take the money out', launchpad: 'the token came off a launchpad sale', other: 'how the pool was made couldn\'t be read' };
  function likePanel(d) {
    const k = d.like, a = d.like_rest ?? null;
    if (!k || !k.hour_n) return '';
    const N = (v) => Number(v).toLocaleString('en');
    const whole = (v) => (v === null || v === undefined ? 'too few' : `${Math.round(v * 100)}%`);
    const since = d.record_since ? when(d.record_since).split(',')[0] : null;
    const cells = [5, 10, 30, 55].map((m) => `<div><span class="lk-at">+${m} min</span><b>${whole(k.trading[m])}</b><span class="lk-all">${a ? `others: ${whole(a.trading?.[m])}` : ''}</span></div>`).join('');
    const facts = [];
    if (k.stop?.[1] !== null && k.stop?.[1] !== undefined) facts.push(`Half had stopped trading within <b>${k.stop[1]} minutes</b> of the first look${k.stop[0] !== null ? `, and a quarter within ${k.stop[0]}` : ''}.`);
    else if (k.stopped_share !== null && k.stopped_share !== undefined) facts.push(`<b>${whole(k.stopped_share)}</b> had stopped trading before their first hour was over.`);
    if (k.half_gone !== null) facts.push(`<b>${whole(k.half_gone)}</b> of ${N(k.half_n)} had under half their money left by the second look.`);
    if (k.six_gone !== null) facts.push(`<b>${whole(k.six_gone)}</b> of the ${N(k.six_n)} graded at six hours had lost their money by then${k.six_removed ? `. In ${N(k.six_removed)} of them it was pulled out` : ''}.`);
    // Where trading stopped within the hour: was the price below the first look's when it did? A count, not a return.
    const aside = k.stopped_above === null || k.stopped_above === undefined ? ''
      : `<p class="lk-aside">In ${whole(k.stopped_above)} of the ${N(k.stopped_priced)} that stopped trading within the hour, the price hadn't fallen first.</p>`;
    const makers = d.kind === 'pullable' && k.makers > 1 && k.with_maker ? ` The ${N(k.with_maker)} whose maker is a known wallet came from ${N(k.makers)} wallets. One wallet made ${k.top_maker} of them.` : '';
    return `<section class="card like"><h3>What happened to launches like it</h3>
      <p class="lk-lead">${N(k.n)} launches${since ? ` since ${since}` : ''} got the same first reading: ${KIND_SAY[d.kind] ?? KIND_SAY.other}.</p>
      <p class="lk-head">Still trading after the first look <span class="hint">${N(k.hour_n)} launches${a ? ' · other launches beneath' : ''}</span></p>
      <div class="lk-grid" role="group" aria-label="Share still trading 5, 10, 30 and 55 minutes after the first look, with all launches beside">${cells}</div>
      <ul class="lk-facts">${facts.map((f) => `<li>${f}</li>`).join('')}</ul>${aside}
      <details class="fine"><summary>How this is counted</summary><p class="strip-note">Counted up to ${when(d.exported_at)}, and it changes as more launches are graded.${makers} Launches checked are pools that opened with $10k or more, and PumpSwap pools that came from a launchpad sale with $1k or more. A launch that died in its first minutes counts as stopped${k.no_hour_record ? `; ${N(k.no_hour_record)} with no minute-by-minute record yet are left out of the trading figures` : ''}. "Still trading" means a trade in that minute or later in the pool's first hour.</p></details></section>`;
  }

  function tapeChart(tape, whole) {
    if (!tape.length) return '';
    const W = CW, H = 142, padL = 14, padR = 14, mid = 62, N = 12;
    const buy = Array(N).fill(0), sell = Array(N).fill(0);
    let nb = 0, ns = 0;
    for (const t of tape) { const i = Math.min(N - 1, Math.max(0, Math.floor(t[0] / 5))); if (t[2] === 1) { buy[i] += t[1]; nb++; } else { sell[i] += t[1]; ns++; } }
    const max = Math.max(...buy, ...sell, 1), bw = (W - padL - padR) / N, h = (u) => (u / max) * 52;
    const sum = (a) => a.reduce((x, y) => x + y, 0);
    const bars = buy.map((u, i) => `${u > 0 ? `<rect class="tape-buy" style="--i:${i}" x="${(padL + i * bw + 1).toFixed(1)}" y="${(mid - 1 - Math.max(2, h(u))).toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${Math.max(2, h(u)).toFixed(1)}" rx="3"></rect>` : ''}${sell[i] > 0 ? `<rect class="tape-sell" style="--i:${i}" x="${(padL + i * bw + 1.75).toFixed(1)}" y="${(mid + 1.75).toFixed(1)}" width="${(bw - 3.5).toFixed(1)}" height="${Math.max(2, h(sell[i])).toFixed(1)}" rx="3"></rect>` : ''}`).join('');
    return `<div><div class="strip-head"><span class="lab" style="--k: var(--s-early)">The first minute's trading <span class="hint">dollars per five seconds</span></span><span class="val">${nb} buys, ${ns} sells</span></div>
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${nb} buys worth ${usd(sum(buy))} and ${ns} sells worth ${usd(sum(sell))} in the first sixty seconds, in five-second steps">
        ${bars}
        <line class="grid-l" x1="${padL}" x2="${W - padR}" y1="${mid}" y2="${mid}"></line>
        ${[0, 20, 40, 60].map((sec) => `<text class="xlabel" x="${(padL + (sec / 60) * (W - padL - padR)).toFixed(1)}" y="${H - 2}" text-anchor="${sec === 0 ? 'start' : sec === 60 ? 'end' : 'middle'}">${sec === 0 ? 'pool opens' : `${sec} s`}</text>`).join('')}
      </svg><p class="strip-note">${usd(sum(buy))} bought, ${usd(sum(sell))} sold. Buys above the line, sells below. ${whole === false ? 'Too busy to read in full: some trades are missing. ' : ''}Trade data: ${CG}.</p></div>`;
  }

  const ebBar = (label, v, limit = 0.3) => (v === null || v === undefined ? '' : `<div class="ebrow"><span>${label}</span><span class="eb"><span class="track"><span class="fill" style="width:${Math.min(100, (v / (limit * 2)) * 100).toFixed(1)}%"></span><span class="limit"></span></span><span class="pc">${pct(v)}</span></span></div>`);

  // The judge's card: a language model's read of a launch that was still standing at day three. Its reasons are the
  // model's own words, so they are shown as text and never as markup.
  const JUDGE_WORDS = { weak: 'Weak', unclear: 'Unclear', holding_up: 'Holding up' };
  const MODEL_NAMES = { 'claude-sonnet-5-5': 'Claude Sonnet 5.5', 'claude-haiku-5-5': 'Claude Haiku 5.5', 'claude-opus-5-5': 'Claude Opus 5.5' };
  function judgeCard(d) {
    const j = d.judge;
    if (!j || !JUDGE_WORDS[j.call]) return '';
    const reads = (Array.isArray(j.reads) ? j.reads : []).map((c) => (JUDGE_WORDS[c] ?? '').toLowerCase()).filter(Boolean);
    const d7 = (d.outcomes ?? []).find((o) => o.horizon === 'd7' && o.class !== 'missed' && o.class !== 'unknown') ?? null;
    const why = (Array.isArray(j.reasons) ? j.reasons : []).slice(0, 3);
    return `<section class="card judge"><h3>Claude's grade at day three</h3>
      <p class="lk-lead">How it's likely to stand at day seven, from what was read at day three.</p>
      <p class="jcall">${JUDGE_WORDS[j.call]}</p>
      ${why.length ? `<ul class="jreasons">${why.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>` : '<p class="lk-lead">The three reads didn\'t agree, so there are no reasons to show.</p>'}
      <p class="strip-note">Read ${when(j.at)} by ${esc(MODEL_NAMES[j.model] ?? j.model)}, three separate times${reads.length ? `: ${reads.join(', ')}` : ''}. A plain rule on the money alone says ${(JUDGE_WORDS[j.plain_rule] ?? 'nothing').toLowerCase()}. ${d7 ? `At day seven: ${esc(ending(d7).head)}` : 'Graded at day seven.'} Not financial advice.</p></section>`;
  }

  function render(d) {
    const graded = d.outcomes.filter((o) => o.class !== 'missed');
    const last = graded[graded.length - 1] ?? null;
    const first = d.looks[0], latest = d.looks[d.looks.length - 1];
    const t30 = d.looks.find((l) => l.stage === 't30') ?? null;
    document.title = `${d.name} | Launch Replay`;

    const lastLook = d.looks[d.looks.length - 1];
    // A late read: made when someone asked, long after the launch. It has no looks from the time and no grades.
    const late = d.late === true;
    const age = (m) => (m === null || m === undefined ? 'some time' : m < 90 ? `${Math.max(1, Math.round(m))} minutes` : m < 36 * 60 ? `${Math.round(m / 60)} hours` : `${Math.round(m / 1440)} days`);
    const unreadNow = Object.values(lastLook.checks).filter((c) => c && c.state === 'unread').length;
    // A pool from another year gets its year: "Apr 20, 2025, 18:30 UTC".
    const whenYear = (iso, nowIso) => { const a = new Date(iso), b = new Date(nowIso); return Number.isNaN(a.getTime()) || a.getUTCFullYear() === b.getUTCFullYear() ? when(iso) : when(iso).replace(',', `, ${a.getUTCFullYear()},`); };
    // Why a check couldn't be read, where the reason is a known limit and not a failed read.
    const whyUnread = (c) => { const n = String(c.note ?? '');
      return /little money is left/.test(n) ? 'Little money is left, and a late read can\'t tell whether it was taken out or sold down.'
        : /Not the token's first pool/.test(n) ? (d.first_pool === 'no' ? 'This isn\'t the token\'s first pool, so its first buyers aren\'t the launch\'s.' : 'Whether this is the token\'s first pool can\'t be told, so its first buyers may not be the launch\'s.')
        : /cannot tell how much of the pool/.test(n) ? 'Money has been taken out of this pool, and a late read can\'t tell how much of the pool that was.'
        : /list of the biggest coins/.test(n) ? 'It carries a big coin\'s name, but the list of big coins is today\'s and this token is older.'
        : /record of names/.test(n) ? 'The record of names doesn\'t go back a full day before this launch.'
        : /No first-minute trades came back/.test(n) ? 'No trades came back for the pool\'s first minute.'
        : /Liquidity tokens exist/.test(n) ? 'The pool has liquidity tokens out, and who holds most of them couldn\'t be seen.'
        : /Not read on this venue/.test(n) ? 'This exchange isn\'t read yet.'
        : /whether there was a bonding-curve/.test(n) ? 'Couldn\'t tell whether it sold on a launchpad first.'
        : /bonding-curve stage could not be read in full/.test(n) ? 'The launchpad sale couldn\'t be read in full.'
        : /not locked for good/.test(n) ? 'Most of the pool\'s liquidity isn\'t locked, and half of it couldn\'t be tied to one wallet.'
        : /could not be traced/.test(n) ? 'Some of their wallets couldn\'t be traced.'
        : 'It couldn\'t be read, so this doesn\'t count as clean.'; };
    // The watch: the pool read on Solana between its looks. When it has seen the money go and no grade is in yet, that is the news.
    const wg = !late && d.watch && typeof d.watch.gone_min === 'number' ? d.watch : null;
    // Half or more gone is what the watch looks for. "Taken out" is only said when a tenth or less of the money is left.
    const wgAll = wg && (typeof wg.money === 'number' ? wg.money : wg.lp ?? 0) <= 0.1;
    const stamp = late ? `Late read · ${age(lastLook.min)} after the pool opened` : last ? `Latest reading · ${H_AT[last.horizon]} in` : wg ? `Seen on Solana · minute ${minute(wg.gone_min)}` : `Latest reading · minute ${minute(lastLook.min)}`;
    // Before any grade the headline is what the looks said. A flag at any look stands: a later look that fails nothing
    // does not take it back.
    const flaggedLook = [...d.looks].reverse().find((l) => l.status === 'flagged') ?? null;
    const anyUnread = d.looks.some((l) => l.status !== 'passed' && l.status !== 'flagged');
    // A late read says what its newest reading found. An earlier late read does not stand against it: the token is read as it is now.
    // What a late look found, in a sentence. A pool with no money left says so first, unless the money is known to
    // have been taken out, which says more. "In the last day" was the day before the launch, so it is said that way.
    const whyLate = (l) => {
      const m = l.checks?.real_money, lp = l.checks?.liquidity_pullable;
      if (m?.state === 'fail' && lp?.state !== 'fail' && m.value !== null && m.value !== undefined) return m.value < 1 ? 'No real money is left in the pool' : `Only ${usd(m.value)} of real money is left in the pool`;
      return tidy(l.why ?? 'It failed a check').replace(/^This name was launched (once|\d+ times) already in the last day$/, 'This name had launched $1 in the day before');
    };
    const sayLate = lastLook.status === 'flagged' ? `${whyLate(lastLook)}.` : lastLook.status === 'passed' ? 'No red flags in a late read.' : `No check failed, but ${unreadNow || 'some'} of the 9 couldn't be read.`;
    const sayNow = late ? sayLate : last ? headline(d, last) : wg ? `${wgAll ? 'The money was taken out' : 'Half or more of the money was taken out'} by minute ${minute(wg.gone_min)}.` : flaggedLook ? `${tidy(flaggedLook.why ?? 'It failed a check')}.` : anyUnread ? 'Not every check could be read.' : 'No red flags so far.';
    const stampCls = late ? (lastLook.status === 'flagged' ? (lastLook.checks?.liquidity_pullable?.reason === 'liquidity-pulled' ? 'dead' : 'warn') : lastLook.status === 'passed' ? 'alive' : '')
      : last ? (DEAD.includes(last.class) ? 'dead' : last.class === 'standing' ? 'alive' : '') : wg ? 'dead' : flaggedLook ? 'warn' : '';
    const status = late ? lastLook.status : d.status;
    const pill = status === 'flagged' ? `<span class="pill flag">${late ? 'Flagged' : `Flagged at minute ${minute(d.flagged_min)}`}</span>` : status === 'passed' ? '<span class="pill solid">No red flags</span>' : '<span class="pill fence">Couldn\'t check everything</span>';
    const onPad = d.born?.minutes_on_curve ?? null;
    // Who made the pool, and that wallet's record, are in the file card beside the readings.
    const born = d.born?.route === 'curve' ? `Before this pool opened, the token sold on a launchpad${onPad !== null && onPad >= 1 ? ` for ${onPad >= 90 ? `${Math.round(onPad / 60)} hours` : `${Math.round(onPad)} minutes`}` : ''}.` : '';
    // The launch's file: who can take the money out, who made it, who bought first. Drawn by the same script as the lists.
    const fileCard = window.LR_CARD ? `<section class="card filetop"><h3>${late ? 'What this read found' : `What was read at minute ${minute(first.min)}`}</h3>${window.LR_CARD.answers(d, { like: false })}</section>` : '';
    // Which of the token's pools this is. The checks about first buyers only mean something in its first pool.
    const whichPool = !late ? '' : d.launch_pool ? (d.pools_listed > 1 ? `It trades in ${d.list_full ? '20 or more' : d.pools_listed} pools. This is the first.` : '')
      : d.first_pool === 'no' ? 'This isn\'t the token\'s first pool.'
      : d.list_full ? (d.asked_pool ? 'It trades in 20 or more pools, so its first one can\'t be told.' : 'It trades in 20 or more pools, so its first one can\'t be told. This pool has the most money.')
      : 'Whether this is the token\'s first pool can\'t be told.';
    const otherPool = late && typeof d.other_pool === 'string' && ADDRESS.test(d.other_pool) ? (API ? `<a href="launch.html?a=${esc(d.other_pool)}">Another of its pools holds more.</a>` : 'Another of its pools holds more.') : '';
    const manyPools = [whichPool, otherPool].filter(Boolean).join(' ');
    const lede = late ? [lastLook.money === null || /real money is left/.test(sayNow) ? '' : lastLook.money < 1 ? '<b>Nothing</b> left in the pool.' : `<b>${usd(lastLook.money)}</b> in the pool now.`, lastLook.holders !== null && lastLook.holders !== undefined ? `${Number(lastLook.holders).toLocaleString('en')} holders.` : '', manyPools, born].filter(Boolean).join(' ')
      : [callLine(d, d.looks), first.money !== null ? `<b>${usd(first.money)}</b> in the pool at the first look.` : '', born].filter(Boolean).join(' ');
    const twins = late ? '<p class="caveat">This token wasn\'t checked when it launched. A late read is the same nine checks, made now. It can\'t see what anyone held two minutes in, and it never counts on the report card.</p>'
      : d.same_name > 1 ? `<p class="caveat">${d.same_name} different tokens have used the name ${esc(d.name)}. This page is about the one at the address below.</p>` : '';

    // money in the pool at each time we looked
    const money = [];
    for (const l of d.looks) if (l.money !== null && l.min !== null) money.push({ v: l.money, say: usd(l.money), at: `${minute(l.min)} min` });
    for (const o of graded) if (o.money !== null) money.push({ v: o.money, say: `${usd(o.money)}${DEAD.includes(o.class) ? ' (' + ending(o).head.replace(/\.$/, '').toLowerCase() + ')' : ''}`, short: usd(o.money), at: H_AT[o.horizon], bad: DEAD.includes(o.class) });
    // What the early buyers hold is a finding only when that check came back as a pass or a fail.
    const limit = d.limit_early ?? 0.3;
    const heldRead = (l) => l && ['pass', 'fail'].includes(l.checks?.early_buyers?.state);
    const candles = (d.candles ?? []).find((c) => c.series === 'm1');

    // Every reading in the order it was made. A reading is never rewritten: a later one takes its place as the
    // current reading, and the page says what changed.
    const readings = [];
    const lookSay = (l) => (l.status === 'flagged' ? `${esc(late ? whyLate(l) : tidy(l.why ?? 'It failed a check'))}.` : l.status === 'passed' ? 'No red flags.' : 'Not every check could be read.');
    if (late) for (const l of d.looks) readings.push({ at: when(l.at).replace(' UTC', ''), cls: l.status === 'flagged' ? (l.checks?.liquidity_pullable?.reason === 'liquidity-pulled' ? 'dead' : 'warn') : l.status === 'passed' ? 'alive' : '', head: lookSay(l), label: lookLabel(l),
      body: [`Late read, ${age(l.min)} after the pool opened.`, l.money === null ? '' : l.money < 1 ? 'Nothing left in the pool.' : `${usd(l.money)} in the pool.`].filter(Boolean).join(' ') });
    else readings.push({ at: `Minute ${minute(first.min)}`, cls: first.status === 'flagged' ? 'warn' : first.status === 'passed' ? 'alive' : '', head: lookSay(first), label: lookLabel(first),
      body: [first.money !== null ? `${usd(first.money)} in the pool.` : '', first.early_buyers !== null ? `${wallets(first.early_buyers)} bought in the first minute.` : 'The first minute\'s trades couldn\'t be read.'].filter(Boolean).join(' ') });
    if (t30 && t30 !== first) readings.push({ at: `Minute ${minute(t30.min)}`, cls: t30.status === 'flagged' ? (t30.checks?.liquidity_pullable?.reason === 'liquidity-pulled' ? 'dead' : 'warn') : t30.status === 'passed' ? 'alive' : '', head: lookSay(t30), label: lookLabel(t30),
      body: [t30.money !== null && first.money ? `${usd(first.money)} in the pool became ${usd(t30.money)}.` : '', t30.held !== null && heldRead(t30) ? `The first buyers still held ${pct(t30.held)} of all the tokens.` : ''].filter(Boolean).join(' ') });
    // What the watch saw, in its place among the readings: after the looks that came before it.
    if (wg) {
      const left = [typeof wg.lp === 'number' ? `${pct(wg.lp)} of the liquidity` : '', typeof wg.money === 'number' ? `${pct(wg.money)} of the money` : ''].filter(Boolean).join(' and ');
      const seen = { at: `Minute ${minute(wg.gone_min)}`, cls: 'dead', head: wgAll ? 'The money was taken out.' : 'Half or more of the money was taken out.', label: 'money taken out',
        body: `Seen on Solana${typeof wg.prev_min === 'number' && wg.prev_min > 0 ? `, between minute ${minute(wg.prev_min)} and minute ${minute(wg.gone_min)}` : ''}.${left ? ` ${left} ${/ and /.test(left) ? 'were' : 'was'} left.` : ''}` };
      const before = readings.findIndex((r, i) => i > 0 && t30 && t30.min !== null && t30.min > wg.gone_min && r.at === `Minute ${minute(t30.min)}`);
      if (before > 0) readings.splice(before, 0, seen); else readings.push(seen);
    }
    for (const o of d.outcomes) {
      const e = ending(o);
      const pull = o.pulls && o.pulls.first_remove_min !== null ? ` First removal at minute ${minute(o.pulls.first_remove_min)}${o.pulls.by_maker === true ? ', by the wallet that created the pool' : ''}.` : '';
      const left = o.money_ratio === null || o.class === 'missed' ? '' : o.money_ratio < 0.0005 ? 'No money left.' : `${pct(Math.min(o.money_ratio, 9.99))} of the money left.`;
      // A grade set right at the build: CoinGecko's figure still showed the money, and the second look's Solana read did not.
      const right = o.fixed ? ` Read on Solana ${o.fixed_by === 'watch' ? 'by the watch' : o.fixed_by === 'grade' ? 'with this reading' : 'at the second look'}. CoinGecko's figure for the pool hadn't moved${o.fixed_by === 'look' || o.fixed_by === undefined ? ', because nobody traded in it again' : ''}.` : '';
      readings.push({ at: H_AT[o.horizon], cls: e.cls, head: e.head, body: `${left}${pull}${right}`, label: outcomeLabel(o), graded: true });
    }
    // A look says what the checks found; a graded reading says what happened. The two are different kinds of
    // statement, so a change is only named inside one kind.
    for (const kind of [false, true]) {
      let was = null;
      for (const r of readings.filter((x) => !!x.graded === kind)) { if (r.label && was && r.label !== was) r.change = `Changed from “${was}” to “${r.label}”`; if (r.label) was = r.label; }
    }
    readings[0].first = true;
    const due = ['h1', 'h6', 'h24', 'd3', 'd7'].find((h) => !d.outcomes.some((o) => o.horizon === h));
    const stillGoing = !last || !DEAD.includes(last.class);
    const proof = [...readings].reverse().map((r, i) => `<li class="${r.cls}${i === 0 ? ' now' : ''}"><span class="at">${esc(r.at)}</span><div><p class="head">${r.head}</p>${r.body ? `<p class="body">${r.body}</p>` : ''}${r.change ? `<p class="chg">${esc(r.change)}</p>` : ''}${r.first ? '<p class="chg plain">First reading. Fixed when it was made.</p>' : ''}</div></li>`);
    if (due && stillGoing && !late) proof.unshift(`<li class="pending"><span class="at">${H_AT[due]}</span><div><p class="head">Next reading.</p></div></li>`);
    // The minute the money was taken out, for a launch that was pulled. A removal alone is not a pull (see card.js).
    const pullMin = window.LR_CARD ? window.LR_CARD.pullMinute(d) : null;

    const checks = CHECKS.map(([key, passText, failText]) => {
      const c = latest.checks[key];
      if (!c) return '';
      if (c.state === 'fail') return `<li class="bad"><span class="mkc">!</span><span>${esc(tidy(failText(c)))}</span></li>`;
      if (c.state === 'pass') return `<li><span class="mkc">✓</span><span>${esc(typeof passText === 'function' ? passText(c) : passText)}${c.note && tidy(c.note) !== c.note ? `<small>${esc(tidy(c.note))}</small>` : ''}</span></li>`;
      if (c.state === 'unread') return `<li class="unk"><span class="mkc">?</span><span>${esc(UNREAD[key])}: couldn't be read<small>${late ? esc(whyUnread(c)) : 'A read failed, so this doesn\'t count as clean.'}</small></span></li>`;
      return `<li class="na"><span class="mkc">–</span><span>${esc(UNREAD[key])}: doesn't apply</span></li>`;
    }).join('');
    const lost = !late && last && DEAD.includes(last.class);
    const passedSome = /<li><span class="mkc">✓/.test(checks);

    root.innerHTML = `<a class="back" href="launches.html">← All launches</a>
      <div class="t-head"><span class="av">${esc((window.LR_CARD ? window.LR_CARD.initial(d.name) : String(d.name || '?').charAt(0).toUpperCase()))}${typeof d.image === 'string' && /^(https:\/\/(assets\.geckoterminal\.com|coin-images\.coingecko\.com)\/[\w\-./~]+|assets\/tok\/[\w.]+)$/.test(d.image) ? `<img class="ti" src="${esc(d.image)}" alt="" decoding="async" referrerpolicy="no-referrer">` : ''}</span>
        <div><h2><bdi>${esc(d.name)}</bdi></h2><p class="meta">Pool opened ${late ? whenYear(d.created_at, latest.at) : when(d.created_at)} on ${esc(VENUES[d.dex] ?? d.dex)}</p></div>${pill}</div>
      <div class="say-wrap"><p class="stamp ${stampCls}"><i aria-hidden="true"></i>${esc(stamp)}</p><p class="say">${esc(sayNow)}</p><p class="lede">${lede}</p>${twins}</div>
      ${fileCard}
      <div class="t-grid">
        <div class="main-col"><section class="stage">
          <div class="stage-head"><span class="strip-note">${late ? 'This pool\'s first hour, read back' : 'Its first hour, as recorded'}</span><button class="linkbtn" type="button" id="replay">Play it again</button></div>
          ${candles ? priceChart(candles.rows, d.created_at, d.looks, pullMin, late) : ''}
          ${money.length && !late ? `<div><div class="strip-head"><span class="lab" style="--k: var(--s-pool)">Money in the pool <span class="hint">at each look</span></span><span class="val">${money.length > 1 ? `${money[0].short ?? money[0].say} → ${money[money.length - 1].short ?? money[money.length - 1].say}` : money[0].short ?? money[0].say}</span></div>
            ${looksChart(money, { color: 'var(--s-pool)', label: 'Money in the pool at each look' })}
            <p class="strip-note">Dotted between looks. Read on Solana at each look where it could be. Pool data: ${CG}.</p></div>` : ''}
          ${late ? (heldRead(latest) ? `<div><div class="strip-head"><span class="lab" style="--k: var(--s-early)">What the first-minute buyers hold now <span class="hint">share of all the tokens · limit ${pct(limit)}</span></span><span class="val">${latest.early_buyers !== null && latest.early_buyers !== undefined ? wallets(latest.early_buyers) : ''}</span></div>
            ${ebBar('Now', latest.held, limit)}
            <p class="strip-note">${latest.still_holding !== null && latest.early_buyers ? `${latest.still_holding} of the wallets checked still hold some. ` : ''}Holdings read from Solana. The mark is the ${pct(limit)} limit.</p></div>` : '')
          : heldRead(first) ? `<div><div class="strip-head"><span class="lab" style="--k: var(--s-early)">What the first buyers still hold <span class="hint">share of all the tokens · limit ${pct(limit)}</span></span><span class="val">${first.early_buyers !== null && first.early_buyers !== undefined ? wallets(first.early_buyers) : ''}</span></div>
            ${heldRead(first) ? ebBar(`At minute ${minute(first.min)}`, first.held, limit) : ''}${t30 && t30 !== first && heldRead(t30) ? ebBar(`At minute ${minute(t30.min)}`, t30.held, limit) : ''}
            <p class="strip-note">${heldRead(first) ? 'Holdings read from Solana.' : 'Couldn\'t read what they still hold.'} The mark is the ${pct(limit)} limit.</p></div>` : ''}
          ${tapeChart(d.tape ?? [], d.tape_whole)}
        </section>${likePanel(d)}</div>
        <div class="side">
          <section class="card readings"><h3>Every reading, newest first</h3><p class="lk-lead">${late ? 'A late read is made when someone asks for one. Earlier ones stay as they were.' : 'New readings are added as it goes on. Old ones stay as they were.'}</p><ol class="rail">${proof.map((li, i) => li.replace('<li', `<li style="--i:${i}"`)).join('')}</ol>${!late && d.watch && d.watch.reads > 0 && !wg ? `<p class="strip-note">Watched on Solana between looks: ${d.watch.reads} reading${d.watch.reads === 1 ? '' : 's'} up to minute ${minute(d.watch.last_min)}. At each, at least half of the liquidity or of the money was still in.</p>` : ''}${late ? '' : '<details class="fine"><summary>What "still standing" and "gone quiet" mean</summary><p class="strip-note">Still standing: it kept over a tenth of its money, nobody pulled half, the price is above a fifth of the start, and it had at least five trades in the last hour. Gone quiet: the same, but with under five trades in the last hour.</p></details>'}</section>
          ${judgeCard(d)}
          <section class="card checks"><h3>The checks${late ? `, read ${when(latest.at)}` : latest !== first ? `, at minute ${minute(latest.min)}` : ''}</h3>${lost && passedSome ? '<p class="lk-lead">A tick is what was read at the time. This launch lost its money all the same.</p>' : ''}<ul class="checklist${lost ? ' after' : ''}">${checks}</ul></section>
        </div>
      </div>
      <section class="about">
        <dl class="facts">
          <div><dt>Token address</dt><dd><span class="addr">${esc(d.mint ?? '')}</span></dd></div>
          <div><dt>Pool address</dt><dd><span class="addr">${esc(d.pool)}</span></dd></div>

        </dl>
        <p class="claim">Not financial advice. Market data: ${CG}. Balances from Solana.</p>
      </section>`;
    // Play it: the charts draw in, the bars grow, and the timeline arrives in order. Afterwards the class comes off,
    // so nothing is ever left part-drawn.
    const play = () => {
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      root.classList.remove('play'); void root.offsetWidth; root.classList.add('play');
      clearTimeout(play.t); play.t = setTimeout(() => root.classList.remove('play'), 7000);
    };
    $('#replay', root)?.addEventListener('click', play);
    play();
  }
})();
