// The nine checks. No AI and no network: facts in, a result out.
// A launch "passed" when no check failed and none is unread. A check that does not apply does not stand in the way.
//
// Each check ends in one of four states:
//   pass    we read it and it is fine
//   fail    we read it and it is not
//   unread  we could not read it, so we do not know
//   na      it does not apply to this launch
//
// The launch as a whole is:
//   flagged  at least one check failed
//   unknown  nothing failed, but at least one check is unread (an unread check never counts as a pass)
//   passed   every check passed or does not apply

const pct = (x) => `${(x * 100).toFixed(1)}%`;

export const CHECK_ORDER = ['liquidity_pullable', 'curve_holders', 'linked_buyers', 'copy', 'early_buyers', 'creator_bought', 'copy_paste_buyers', 'mint_freeze', 'real_money'];

export function screen(facts, cfg, version) {
  const s = cfg.screener;
  const checks = {};

  // 1. Is there real money in the pool? A pool that came off a bonding curve starts with what the launchpad put in,
  //    so it only has to clear the small floor. A pool a wallet made, or one we could not place, needs the full one.
  const floor = facts.born?.maker_is_wallet === false ? cfg.graduateFloorUsd : cfg.floorUsd;
  if (!facts.quote) {
    checks.real_money = { state: 'fail', reason: 'unknown-quote', note: 'The pool is not priced in SOL, USDC or USDT.' };
  } else if (facts.real_money_usd === null) {
    checks.real_money = { state: 'unread', note: 'The pool balance could not be read.' };
  } else if (facts.born?.maker_is_wallet !== true && facts.born?.maker_is_wallet !== false && facts.real_money_usd >= cfg.graduateFloorUsd && facts.real_money_usd < cfg.floorUsd) {
    checks.real_money = { state: 'unread', value: facts.real_money_usd, note: 'Enough for a pool that came off a curve, too little for one a wallet made, and we could not tell which this is.' };
  } else if (facts.real_money_usd < floor) {
    checks.real_money = { state: 'fail', reason: 'thin-pool', value: facts.real_money_usd, limit: floor };
  } else {
    checks.real_money = { state: 'pass', value: facts.real_money_usd, limit: floor };
  }

  // 2. Do the first-minute buyers still hold too much?
  const limit = s.earlyBuyersMaxShare;
  //    The share is what their wallets hold on Solana right now. We read the biggest buyers' wallets,
  //    so the figure can only undercount: a fail is certain, a pass needs most of the buying covered.
  const seen = { wallets: facts.early_buyers_checked, of: facts.early_buyers, covered: facts.checked_bought_share };
  const noFirstMinute = facts.first_minute_empty ? 'No first-minute trades came back, which may only mean they are not indexed yet.' : 'First-minute trades could not be read.';
  if (!facts.first_minute_read || facts.supply === null) {
    checks.early_buyers = { state: 'unread', note: facts.first_minute_read ? 'Supply could not be read.' : noFirstMinute };
  } else if (facts.held_onchain !== null && facts.held_onchain > limit) {
    // What we did read is already over the line. Anything unread could only add to it.
    checks.early_buyers = { state: 'fail', reason: 'early-buyers', value: facts.held_onchain, limit, ...seen };
  } else if (!facts.first_minute_complete) {
    checks.early_buyers = { state: 'unread', value: facts.held_onchain, note: 'Too many first-minute trades to read in full.' };
  } else if (facts.curve?.expected !== false && !facts.curve?.complete) {
    // People bought on a bonding curve before this pool existed, or we could not rule that out. No pass without them.
    checks.early_buyers = { state: 'unread', value: facts.held_onchain, note: facts.curve?.expected ? 'The bonding-curve stage could not be read in full.' : 'We could not tell whether there was a bonding-curve stage.' };
  } else if (facts.early_buyers === 0) {
    // Only now is "nobody bought early" a full answer: the first minute and any curve stage were both read in full.
    checks.early_buyers = { state: 'pass', value: 0, limit, ...seen, note: 'Nobody bought in the first minute.' };
  } else if (facts.held_onchain === null) {
    checks.early_buyers = { state: 'unread', note: 'The early buyers\' balances could not be read.' };
  } else if (facts.checked_bought_share < s.minCohortCoverage) {
    checks.early_buyers = { state: 'unread', value: facts.held_onchain, ...seen, note: 'Too many early buyers to check enough of them.' };
  } else {
    checks.early_buyers = { state: 'pass', value: facts.held_onchain, limit, ...seen };
  }

  // 3. Did the creator buy their own launch?
  if (!facts.creator) {
    checks.creator_bought = s.creatorUnknownBlocks
      ? { state: 'unread', note: 'No creator wallet on record.' }
      : { state: 'na', note: 'No creator wallet on record.' };
  } else if (facts.creator_bought === null) {
    checks.creator_bought = { state: 'unread', note: facts.first_minute_read ? 'Too many first-minute trades to read in full.' : noFirstMinute };
  } else if (facts.creator_bought) {
    checks.creator_bought = { state: 'fail', reason: 'creator-bought' };
  } else {
    checks.creator_bought = { state: 'pass' };
  }

  // 4. Do the buyers look copy-pasted?
  if (!facts.first_minute_read) {
    checks.copy_paste_buyers = { state: 'unread', note: noFirstMinute };
  } else if (facts.lot && facts.lot.wallets >= s.lotMinWallets && facts.lot.volume_share >= s.lotMinVolumeShare) {
    checks.copy_paste_buyers = { state: 'fail', reason: 'copy-paste-buyers', value: facts.lot.wallets, share: facts.lot.volume_share };
  } else if (!facts.first_minute_complete) {
    checks.copy_paste_buyers = { state: 'unread', note: 'Too many first-minute trades to read in full.' };
  } else {
    checks.copy_paste_buyers = { state: 'pass', value: facts.lot?.wallets ?? 0 };
  }

  // 5. Can more tokens be minted, or wallets frozen?
  if (facts.mint_live === null || facts.freeze_live === null) {
    checks.mint_freeze = { state: 'unread', note: 'The token account could not be read.' };
  } else if (facts.mint_live) {
    checks.mint_freeze = { state: 'fail', reason: 'mint-live' };
  } else if (facts.freeze_live) {
    checks.mint_freeze = { state: 'fail', reason: 'freeze-live' };
  } else if (facts.hostile_extensions?.length) {
    checks.mint_freeze = { state: 'fail', reason: 'token-rules', note: facts.hostile_extensions.join(', ') };
  } else if (!Array.isArray(facts.hostile_extensions)) {
    // Only CoinGecko answered. It says nothing about the token's own transfer rules, so this is not a clean answer.
    checks.mint_freeze = { state: 'unread', note: 'The token account itself could not be read, so its transfer rules are unknown.' };
  } else {
    checks.mint_freeze = { state: 'pass' };
  }

  // 6. Can someone pull the liquidity?
  //    A fact about who holds the pool's liquidity tokens, in the way a live mint authority is a fact.
  //    What the pool holds on Solana decides; the list of liquidity events only adds who did it and when.
  const L = facts.liquidity;
  const makerIsWallet = facts.born?.maker_is_wallet;
  const pulled = L?.events_read && L.removes > 0 && (L.removed_by_maker === true || (L.removed_share !== null && L.removed_share !== undefined && L.removed_share >= s.lpHeldMaxShare));
  const pulledFact = { value: L?.removed_usd ?? null, minutes: L?.first_remove_min ?? null, by_maker: L?.removed_by_maker ?? null };
  if (pulled) {
    checks.liquidity_pullable = { state: 'fail', reason: 'liquidity-pulled', ...pulledFact };
  } else if (L?.kind === 'positions') {
    // Meteora DAMM v2 and Raydium concentrated liquidity: no liquidity token. Whoever holds a position can take out
    // the part of it that is not locked. On Raydium nothing is locked inside the pool, so this can fail there or stay
    // unread, and cannot pass.
    const half = s.lpHeldMaxShare;
    if (!L.pool_read) checks.liquidity_pullable = { state: 'unread', note: 'The pool\'s own account could not be read.' };
    else if (L.pool_liquidity_zero) checks.liquidity_pullable = { state: 'fail', reason: 'liquidity-pulled', ...pulledFact, left_usd: L.pool_money_onchain_usd ?? null };
    else if (L.locked_share !== null && L.locked_share > 1 - half) {
      // Locked for good says nothing about how much is there. The rest could have been taken out before we looked.
      if (L.pool_money_onchain_usd === null) checks.liquidity_pullable = { state: 'unread', value: L.locked_share, note: 'More than half of the liquidity is locked for good, but we could not read how much money is in the pool.' };
      else if (L.pool_money_onchain_usd < cfg.floorUsd) checks.liquidity_pullable = { state: 'unread', value: L.locked_share, left_usd: L.pool_money_onchain_usd, note: 'What is left in the pool is locked for good, but it is little money. We cannot tell whether the rest was taken out.' };
      else checks.liquidity_pullable = { state: 'pass', value: L.locked_share, note: 'More than half of the pool\'s liquidity is locked for good, so nobody can take out half of it.' };
    }
    else if (!L.positions_read) checks.liquidity_pullable = { state: 'unread', value: L.locked_share, note: L.positions_mismatch ? 'The pool says it has liquidity, but the list of who holds it came back empty.' : 'Who holds the pool\'s liquidity could not be listed.' };
    else if (L.top_free_share !== null && L.top_free_share >= half && L.top_free_holder_is_wallet === true) checks.liquidity_pullable = { state: 'fail', reason: 'liquidity-pullable', value: L.top_free_share, limit: half, holder: L.top_free_holder };
    else if (L.top_free_share !== null && L.top_free_share >= half && L.top_free_holder_is_wallet === false) checks.liquidity_pullable = { state: 'unread', value: L.top_free_share, note: 'Half or more of the liquidity can be taken out by one holder, and that holder is a program, not a wallet. We do not name programs yet.' };
    else if (L.top_free_share !== null && L.top_free_share >= half) checks.liquidity_pullable = { state: 'unread', value: L.top_free_share, note: 'Half or more of the liquidity sits in one position, and we could not see who holds it.' };
    else checks.liquidity_pullable = { state: 'unread', value: L.locked_share, note: 'Half or more of the liquidity is not locked for good, and we could not tie half of it to one wallet.' };
  } else if (!L?.read) {
    checks.liquidity_pullable = { state: 'unread', note: facts.born?.venue === 'pumpswap' ? 'Who holds the pool\'s liquidity could not be read.' : 'Not read on this venue yet.' };
  } else if (L.lp_outstanding === false && makerIsWallet === false) {
    checks.liquidity_pullable = { state: 'pass', note: 'A program made the pool and every liquidity token is burned.' };
  } else if (L.lp_outstanding === false) {
    // A wallet made the pool and no liquidity tokens exist. Burned and withdrawn look the same from the token alone,
    // so the pool's own balance decides: the money is either still there or it is not.
    if (L.pool_money_onchain_usd === null) checks.liquidity_pullable = { state: 'unread', note: 'No liquidity tokens exist, but we could not read whether the money is still in the pool.' };
    else if (L.pool_money_onchain_usd >= cfg.floorUsd) checks.liquidity_pullable = { state: 'pass', value: L.pool_money_onchain_usd, note: 'No liquidity tokens exist and the money is still in the pool.' };
    else checks.liquidity_pullable = { state: 'fail', reason: 'liquidity-pulled', ...pulledFact, left_usd: L.pool_money_onchain_usd };
  } else if (makerIsWallet === true && L.maker_lp_share !== null && L.maker_lp_share >= s.lpHeldMaxShare) {
    checks.liquidity_pullable = { state: 'fail', reason: 'liquidity-pullable', value: L.maker_lp_share, limit: s.lpHeldMaxShare };
  } else {
    checks.liquidity_pullable = { state: 'unread', value: L.maker_lp_share, note: 'Liquidity tokens exist, but we could not see who holds most of them.' };
  }

  // 7. Did one wallet buy up the bonding curve?
  //    Read from every trade on the curve: what each wallet bought there, less what it sold there.
  //    A partial read can still show a wallet over the line, so it can fail. It cannot pass.
  const G = facts.graduation, top = G?.biggest ?? null;
  const cap = s.curveWalletMaxShare;
  if (facts.curve?.expected === false) {
    checks.curve_holders = { state: 'na', note: 'No bonding-curve stage.' };
  } else if (G?.read && top && top.share !== null && top.share >= cap) {
    checks.curve_holders = { state: 'fail', reason: top.is_creator ? 'curve-creator' : 'curve-one-wallet', value: top.share, limit: cap, holds_now: top.holds_now_share };
  } else if (facts.curve?.expected !== true) {
    checks.curve_holders = { state: 'unread', note: 'We could not tell whether there was a bonding-curve stage.' };
  } else if (!G?.complete || top?.share === null || top?.share === undefined) {
    checks.curve_holders = { state: 'unread', value: top?.share ?? null, note: 'The bonding-curve stage could not be read in full.' };
  } else {
    checks.curve_holders = { state: 'pass', value: top.share, limit: cap, top10: G.top10_share };
  }

  // 8. Are the first buyers one group?
  //    The wallet that paid for each wallet's first transaction is traced. Wallets paid for by the same wallet,
  //    or by each other, are one group however separate they look. A link that includes the creator or the maker
  //    counts with two wallets; otherwise it takes a group of three.
  const K = facts.links;
  if (!K) {
    checks.linked_buyers = { state: 'unread', note: 'Who paid for the first buyers\' wallets was not traced.' };
  } else if (K.skipped) {
    checks.linked_buyers = { state: 'na', note: K.skipped === 'pullable' ? 'Not traced: the launch is already flagged.' : 'Not traced at the first look.' };
  } else if (K.creator_linked && K.linked >= 2) {
    checks.linked_buyers = { state: 'fail', reason: 'linked-creator', value: K.linked, bought: K.linked_bought_share };
  } else if (K.largest_group >= s.linkedGroupMin) {
    checks.linked_buyers = { state: 'fail', reason: 'linked-buyers', value: K.largest_group, bought: K.linked_bought_share };
  } else if (K.asked === 0 || K.traced < K.asked) {
    checks.linked_buyers = { state: 'unread', value: K.traced, note: K.asked === 0 ? 'There was nobody to trace.' : 'Some of the wallets could not be traced.' };
  } else if (K.top_buyers_not_asked > 0) {
    checks.linked_buyers = { state: 'unread', value: K.linked, note: 'Some of the biggest early buyers only showed up once the first minute was read in full, and were not traced.' };
  } else if (K.undecided_groups > 0) {
    checks.linked_buyers = { state: 'unread', value: K.linked, note: 'One wallet paid for several of them, and we could not tell whether it is an exchange or a service.' };
  } else if (K.throwaway === 0) {
    // Every wallet asked has a real history, so nobody's payer is known. That is not a clean answer; it is no answer.
    checks.linked_buyers = { state: 'na', traced: K.traced, throwaway: 0, note: 'Their payers cannot be traced: every wallet asked has 25 or more transactions.' };
  } else {
    checks.linked_buyers = { state: 'pass', value: K.linked, traced: K.traced, throwaway: K.throwaway };
  }

  // 9. Is it a copy? The same name, on a different token, launched in the day before this one.
  //    Only our own record can say so, and it starts on 3 December 2026.
  //    Also a copy: a token whose name and ticker are both those of one of the biggest coins on CoinGecko, when
  //    CoinGecko does not list this token as that coin. With no list to look in, this part says nothing either way.
  const C = facts.copy, B = facts.listed_name;
  if (C && C.recent >= 1) {
    checks.copy = { state: 'fail', reason: 'copy', value: C.recent, all: C.earlier, minutes_since_first: C.minutes_since_first };
  } else if (B?.match && !B.is_listed) {
    checks.copy = { state: 'fail', reason: 'borrowed-name', coin: B.match.name, ticker: B.match.symbol ?? null, top: B.top ?? null, value: C?.recent ?? null };
  } else if (!C) {
    checks.copy = { state: 'unread', note: 'Earlier launches under this name could not be looked up.' };
  } else if (!C.covered) {
    // We have not been watching for a whole day yet, so "none found" only covers part of it.
    checks.copy = { state: 'na', value: 0, all: C.earlier, record_since: C.record_since, note: 'Our record does not yet go back the full day before this launch.' };
  } else if (!C.watched) {
    // The record goes back far enough, but we were not watching for part of that day. That is missing data.
    checks.copy = { state: 'unread', value: 0, all: C.earlier, longest_gap_min: C.longest_gap_min, note: 'We were not watching for part of the day before this launch.' };
  } else {
    checks.copy = { state: 'pass', value: 0, all: C.earlier, record_since: C.record_since };
  }

  const failed = CHECK_ORDER.filter((id) => checks[id].state === 'fail');
  const unread = CHECK_ORDER.filter((id) => checks[id].state === 'unread');
  const status = failed.length ? 'flagged' : unread.length ? 'unknown' : 'passed';
  const reason = failed.length ? checks[failed[0]].reason : unread.length ? `unread:${unread[0]}` : null;

  return { version, status, reason, failed, unread, checks };
}

// One plain sentence for the list, built only from numbers in the result.
export function reasonText(result) {
  const c = result.checks;
  switch (result.reason) {
    case 'liquidity-pullable': return `One wallet holds ${pct(c.liquidity_pullable.value)} of the pool's liquidity and can take it out`;
    case 'liquidity-pulled': return c.liquidity_pullable.value > 0 ? `$${Math.round(c.liquidity_pullable.value).toLocaleString('en-US')} of liquidity was taken out` : 'The pool\'s liquidity has been taken out';
    case 'curve-creator': return `The creator left the bonding curve with ${pct(c.curve_holders.value)} of the supply`;
    case 'curve-one-wallet': return `One wallet left the bonding curve with ${pct(c.curve_holders.value)} of the supply`;
    case 'linked-creator': return `${c.linked_buyers.value} wallets, the creator's among them, were paid for by the same hand`;
    case 'linked-buyers': return `${c.linked_buyers.value} of the biggest early buyers were paid for by the same wallet`;
    case 'copy': return c.copy.value === 1 ? 'This name was launched once already in the last day' : `This name was launched ${c.copy.value} times already in the last day`;
    case 'borrowed-name': return `Uses the name and ticker of ${c.copy.coin}, a top-${c.copy.top ?? 250} coin, but CoinGecko doesn't list this token as ${c.copy.coin}`;
    case 'early-buyers': return `Early buyers hold ${pct(c.early_buyers.value)} of the supply`;
    case 'creator-bought': return 'The creator bought their own launch';
    case 'copy-paste-buyers': return `${c.copy_paste_buyers.value} wallets bought the same amount in the first minute`;
    case 'mint-live': return 'More tokens can still be minted';
    case 'freeze-live': return 'Wallets can still be frozen';
    case 'token-rules': return 'The token has transfer rules that can be used against holders';
    case 'thin-pool': return 'Too little real money in the pool';
    case 'unknown-quote': return 'Not priced in SOL, USDC or USDT';
    default: return result.status === 'passed' ? 'Passed all nine checks' : 'Could not read everything, so no call';
  }
}
