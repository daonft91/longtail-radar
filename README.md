# LongTail Radar — Solana's sleeping tokens, waking up

A live analytics dashboard for the **long tail of the Solana ecosystem**: tokens outside the
spotlight (roughly **$1M–$100M market cap**) scored by how strongly they show signs of
"waking up" — computed in the browser from real **CoinGecko API** data, with a read-only
**Solana wallet** cross-check.

Built for the **Long Tail hackathon** (Superteam × CoinGecko API), *Analytics, Data & Media* track.

## What it does

- **Wake-up ranking** — scans the CoinGecko `solana-ecosystem` category (500 tokens across
  two `coins/markets` pages), filters to the $1M–$100M long-tail band (stablecoins, wrapped
  assets, liquid-staking tokens and tokenized equities excluded), and ranks every token by a
  transparent **Wake-up Score (0–100)**.
- **Insight, not just numbers** — every token gets plain-English explanations of *why* it
  scored that way ("Turnover is 42% of its entire market cap in 24h…", "Momentum flip:
  +8.2% today against a −1.1%/day weekly trend"), and expanding a row shows the four signal
  bars behind the score.
- **7-day sparklines** per token from CoinGecko's `sparkline_in_7d` series.
- **Your wallet on the radar** — connect Phantom/OKX (`window.solana`) or paste any Solana
  address. The app reads SOL balance + SPL / Token-2022 accounts via Solana JSON-RPC
  (`getBalance`, `getTokenAccountsByOwner`), resolves each mint to a CoinGecko coin via
  `coins/solana/contract/{mint}`, and flags which long-tail tokens you already hold and
  whether they're waking up. **Read-only: no signature is ever requested and no transaction
  is ever sent.**
- **Honest data states** — live, cached (with timestamp), rate-limited, and unavailable are
  all labelled in the UI. There is no mock data anywhere; if CoinGecko can't be reached and
  no cache exists, the app says so instead of inventing numbers.

## The Wake-up Score

| Signal | Weight | Idea |
| --- | --- | --- |
| Turnover | 35% | 24h volume ÷ market cap (log-scaled). Sleeping tokens trickle; waking ones churn a large share of their whole market cap in a day. |
| Momentum divergence | 30% | 24h % change minus the average daily move of the past 7 days. A sharp positive gap = momentum just flipped. |
| Room below ATH | 20% | Distance from all-time high as a curve peaking ~80% below ATH: real upside room, not so deep it looks abandoned. |
| Activity expansion | 15% | Last-24h price range (from the 7-day sparkline) vs the prior days' average daily range. Expanding range = expanding participation. |

Status bands: **≥70 Waking up · 55–69 Stirring · 40–54 Drowsy · <40 Asleep.**
Scores are a research lens, not financial advice.

## CoinGecko API usage

- `GET /coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=250&page=1..2&sparkline=true&price_change_percentage=24h,7d`
  — the token universe, prices, market caps, volumes, ATH distance, 24h/7d changes, sparklines.
- `GET /coins/solana/contract/{mint}` — resolves wallet token mints to CoinGecko coin ids
  (capped at 25 mints per wallet check, results cached in `localStorage`).
- Responses are cached in `localStorage` for 10 minutes; HTTP 429 falls back to the last
  cached snapshot with a visible banner.

### API key configuration

Copy `config.example.js` to `config.js` (gitignored) and set:

```js
COINGECKO_API_KEY: "…",
COINGECKO_KEY_TYPE: "pro",   // Analyst plan and above → pro-api.coingecko.com + x-cg-pro-api-key
// COINGECKO_KEY_TYPE: "demo" // free demo key        → api.coingecko.com     + x-cg-demo-api-key
```

With no key the app uses the public endpoint and relies on cache + honest rate-limit
messaging. **Whether to embed a key in a public demo deployment is a deliberate, separate
decision** — the code doesn't change either way, only `config.js` presence/content does.
Never commit `config.js` or any key file (both are in `.gitignore`).

## Solana integration

- Wallet connect via injected providers (`window.solana`, `window.okxwallet.solana`,
  `window.phantom.solana`) — address only, no signing.
- Manual address input for judges without a wallet extension.
- JSON-RPC reads: `getBalance`, `getTokenAccountsByOwner` (SPL Token + Token-2022 programs).
- RPC endpoints are tried in order from `config.js` (`SOLANA_RPC` first if set, then
  `SOLANA_RPCS`). Known keyless-endpoint limits, handled with honest UI messaging:
  `api.mainnet-beta.solana.com` rejects browser-origin requests (HTTP 403) and PublicNode
  blocks indexed token-account calls — for a production deployment, set `SOLANA_RPC` to a
  free Helius/Chainstack endpoint.

## Run locally

Static site, no build step, no backend:

```bash
cd longtail-radar
cp config.example.js config.js   # optional: add your CoinGecko key
python3 -m http.server 8000
# open http://localhost:8000
```

Any static host works (GitHub Pages, Netlify, …). If `config.js` is absent the app runs
with public-endpoint defaults.

## Architecture

```
index.html        markup: hero stats, wallet panel, ranking, methodology, footer
styles.css        dark Solana-gradient theme, responsive grid
app.js            data fetching + cache, scoring, insights, rendering, wallet reads
config.example.js configuration template (safe to commit)
config.js         local configuration incl. keys (gitignored, never commit)
```

Vanilla HTML/CSS/JS, zero dependencies, zero build. All computation is client-side.

## Limitations (stated plainly)

- Public CoinGecko rate limits apply without a key; the cache + banners make that visible.
- Keyless Solana RPCs restrict browser token-account reads (see above); a free RPC key in
  `config.js` removes that limit.
- Wallet mint resolution is capped at 25 mints per check to respect API limits; unresolved
  tokens are counted and reported, not hidden.
- The score is a heuristic lens on public market data — not a prediction and not advice.
