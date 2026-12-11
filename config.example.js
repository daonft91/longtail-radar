// LongTail Radar configuration TEMPLATE — copy to config.js and fill in.
// config.js is gitignored: real keys live there (or nowhere), never in the repo.
window.LONGTAIL_CONFIG = {
  // CoinGecko API key. Leave empty to use the public endpoint (rate-limited, cache-backed).
  COINGECKO_API_KEY: "",
  // "pro"  -> https://pro-api.coingecko.com/api/v3 + header x-cg-pro-api-key  (Analyst plan and above)
  // "demo" -> https://api.coingecko.com/api/v3     + header x-cg-demo-api-key (free demo key)
  COINGECKO_KEY_TYPE: "pro",
  // Optional base override. Leave empty to derive from COINGECKO_KEY_TYPE.
  COINGECKO_BASE: "",
  // Optional: your own Solana RPC (e.g. a free Helius endpoint). Tried first when set.
  SOLANA_RPC: "",
  // Public fallbacks, tried in order. Note: api.mainnet-beta.solana.com rejects
  // browser-origin requests (HTTP 403) and PublicNode blocks indexed token calls,
  // so a free Helius/Chainstack endpoint in SOLANA_RPC above is recommended for production.
  SOLANA_RPCS: [
    "https://public.rpc.solanavibestation.com",
    "https://solana-rpc.publicnode.com",
    "https://api.mainnet-beta.solana.com",
  ],
  CACHE_TTL_MS: 10 * 60 * 1000, // 10 minutes
};
