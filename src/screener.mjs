// The five checks. No AI and no network: facts in, a result out.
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

export const CHECK_ORDER = ['early_buyers', 'creator_bought', 'copy_paste_buyers', 'mint_freeze', 'real_money'];

export function screen(facts, cfg, version) {
  const s = cfg.screener;
  const checks = {};

  // 1. Is there real money in the pool?
  if (!facts.quote) {
    checks.real_money = { state: 'fail', reason: 'unknown-quote', note: 'The pool is not priced in SOL, USDC or USDT.' };
  } else if (facts.real_money_usd === null) {
    checks.real_money = { state: 'unread', note: 'The pool balance could not be read.' };
  } else if (facts.real_money_usd < cfg.floorUsd) {
    checks.real_money = { state: 'fail', reason: 'thin-pool', value: facts.real_money_usd, limit: cfg.floorUsd };
  } else {
    checks.real_money = { state: 'pass', value: facts.real_money_usd, limit: cfg.floorUsd };
  }

  // 2. Do the first-minute buyers still hold too much?
  const limit = s.earlyBuyersMaxShare;
  //    The share is what their wallets hold on Solana right now. We read the biggest buyers' wallets,
  //    so the figure can only undercount: a fail is certain, a pass needs most of the buying covered.
  const seen = { wallets: facts.early_buyers_checked, of: facts.early_buyers, covered: facts.checked_bought_share };
  const noFirstMinute = facts.first_minute_empty ? 'No first-minute trades came back, which may only mean they are not indexed yet.' : 'First-minute trades could not be read.';
  if (!facts.first_minute_read || facts.supply === null) {
    checks.early_buyers = { state: 'unread', note: facts.first_minute_read ? 'Supply could not be read.' : noFirstMinute };
  } else if (facts.early_buyers === 0) {
    checks.early_buyers = { state: 'pass', value: 0, limit, ...seen, note: 'The first minute had sells but no buys.' };
  } else if (facts.held_onchain === null) {
    checks.early_buyers = { state: 'unread', note: 'The early buyers\' balances could not be read.' };
  } else if (facts.held_onchain > limit) {
    checks.early_buyers = { state: 'fail', reason: 'early-buyers', value: facts.held_onchain, limit, ...seen };
  } else if (!facts.first_minute_complete) {
    checks.early_buyers = { state: 'unread', value: facts.held_onchain, note: 'Too many first-minute trades to read in full.' };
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
  } else {
    checks.mint_freeze = { state: 'pass' };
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
    case 'early-buyers': return `Early buyers hold ${pct(c.early_buyers.value)} of the supply`;
    case 'creator-bought': return 'The creator bought their own launch';
    case 'copy-paste-buyers': return `${c.copy_paste_buyers.value} wallets bought the same amount in the first minute`;
    case 'mint-live': return 'More tokens can still be minted';
    case 'freeze-live': return 'Wallets can still be frozen';
    case 'token-rules': return 'The token has transfer rules that can be used against holders';
    case 'thin-pool': return 'Too little real money in the pool';
    case 'unknown-quote': return 'Not priced in SOL, USDC or USDT';
    default: return result.status === 'passed' ? 'Passed all five checks' : 'Could not read everything, so no call';
  }
}
