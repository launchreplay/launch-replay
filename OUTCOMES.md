# What counts as an outcome

Rules version `o1`, written on 3 December 2026 (UTC), before any launch on the record was graded with them.

These rules decide how every launch in the record is said to have ended. They are fixed. If one turns out to be wrong, it gets a new version, and both versions stay in the record.

## When we read

Each launch is read again 1 hour, 6 hours, 24 hours, 3 days and 7 days after its pool was created. A reading is stored once and never changed.

A reading has to be taken on time: within 30 minutes of its hour, or within a quarter of its span for the longer ones. If we weren't reading then, the reading is recorded as **missed**. We don't fill it in afterwards, because what a pool looks like today says nothing about what it looked like then.

A launch only gets readings if we looked at it in the first place. A launch whose first look came more than ten minutes after its pool was created, or whose first look has no age on record, is kept apart on the report card, because that look says nothing about what could be known at the launch.

## The starting point

Everything is measured against the pool as it was at our first look:

- **Money in the pool**, counted in SOL, USDC or USDT. Counting in the coin itself means a move in the SOL price never reads as money leaving.
- **Price**, in the same coin: how much SOL, USDC or USDT one token costs.

## How a launch ended

The rules are applied in this order. The first one that fits is the outcome.

| Outcome | Rule |
|---|---|
| **Delisted** | CoinGecko left the pool out of its answer on two passes, two minutes apart. This is recorded for that reading only, and the next reading looks again. |
| **Unknown** | We don't have the pool's starting money, or its money now. |
| **Emptied** | The pool holds a tenth or less of the money it started with. |
| **Pulled** | The pool still holds more than a tenth, and half or more of its money was taken out as liquidity after our first look. Money added back as liquidity is taken off first. "Its money" is what it held at our first look, or what it held before the removals if that was more. |
| **Unknown** | The liquidity events came back incomplete and what we saw was short of a pull, or the price didn't come back. |
| **Dumped** | The price is a fifth or less of where it started. |
| **Quiet** | Fewer than five trades in the last hour. If the trade count didn't come back, the launch is not called quiet, and it is not called standing either: it is Unknown (see the amendment below). |
| **Standing** | None of the above. |

Unknown is never counted as dead or alive. The count of passes a pool has been left out of is kept in memory, so it starts again if the collector restarts.

"Our first look" means the moment we read the pool's money, which is a little before the rest of the look.

A launch whose liquidity was pulled stays that way. Later readings carry it forward and say so, without reading the pool again. A carried reading is written even when its own time was missed. A pool that was sold down without a pull is read again every time, because buying can bring money back. Nothing is ever carried backwards to an earlier reading.

## Why an emptied pool was emptied

| Cause | How we know |
|---|---|
| **Pulled** | CoinGecko's liquidity events show half or more of the pool's money leaving as liquidity after our first look. We record how much, how many minutes after the pool was created, and whether the pool's maker was among those who did it. Who did it does not decide the outcome. |
| **Sold out** | The liquidity events were read in full, every one of them sized and dated, and show no such removal. The money left through selling. |
| **Unread** | The liquidity events weren't read, or weren't read in full. CoinGecko only lists them for PumpSwap and Meteora DAMM v2 pools. |

We read a pool's liquidity events once its money has fallen to half or less of what it held at our first look. If that read fails, no outcome is written and we try again; if the reading's time goes by first, it is recorded as missed. Amounts are counted in the pool's own money. CoinGecko's dollar figure for a removal counts both sides of the pool, so we don't use it.

## What the report card counts

- **Still standing** means the outcome is Standing. Quiet is shown on its own and is not counted as standing.
- **Money gone** means Emptied or Pulled.
- **Delisted** is counted as not standing, and is not counted as money gone. The count is shown, so each share can be worked out without it.
- **Missed**, **unknown** and **waiting** launches are not in any share. Each is counted and shown beside the share.
- Launches whose first look came too late are graded on their own, in a separate line.
- Pools we kept out, and the reason for each, are counted on the card.
- Every share is a count of launches over a count of launches, shown with a 95% interval. With few launches the interval is wide.
- Launches with no outcome yet are shown as waiting. They are not guessed.
- Each version of the checks is graded on its own. Versions are never added together.

## Known limits

- A pool that grew and then had liquidity taken out is only checked for a pull once it holds half or less of what it held at our first look. Above that it is read on its price.
- Liquidity taken out before our first look is not counted as a pull. The starting figure already reflects it.
- **Pulled** can only be seen on PumpSwap and Meteora DAMM v2. On other venues a pool that loses most of its liquidity is read on its price and its money, so "money gone" is not like for like across venues.
- A pool can be read as Dumped and later recover. Later readings will show it.
- "Dumped" is a price fall of 80% from our first look, which is already a few minutes into the launch. A launch that crashed before our first look starts from the lower price.
- We don't yet record a launch that went up a lot and then fell. It is read as wherever it stands at the reading.
- Who sold in a dump comes from our own looks at minute 2 and minute 30. It is kept beside the outcome and is not part of the rule.

Market data is from the [CoinGecko API](https://www.coingecko.com/en/api). The outcomes are ours.

## Amendment, 11 December 2026

As first written, a reading whose trade count didn't come back fell through to Standing. That turned a failed read into the best outcome, which the rest of these rules never allow. From 11 December 2026 such a reading is Unknown.

No launch had been graded on that case: in the record as it stood that day, none of the 41,865 grades was a Standing, Quiet or Dumped grade with a missing trade count. So no stored grade changed, and no figure on the site changed. Because nothing already graded is affected, the version stays `o1`. Any change that would alter a grade already given still gets a new version.
