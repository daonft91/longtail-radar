/* LongTail Radar — wake-up scores for long-tail Solana ecosystem tokens.
   Data: CoinGecko API (coins/markets, category=solana-ecosystem) + Solana public RPC (read-only). */
(function () {
  "use strict";
  const CFG = window.LONGTAIL_CONFIG || {};
  const CG_KEY = (CFG.COINGECKO_API_KEY || "").trim();
  const CG_KEY_TYPE = (CFG.COINGECKO_KEY_TYPE || "demo").toLowerCase();
  const CG_BASE = CFG.COINGECKO_BASE ||
    (CG_KEY && CG_KEY_TYPE === "pro"
      ? "https://pro-api.coingecko.com/api/v3"
      : "https://api.coingecko.com/api/v3");
  const RPC_URLS = [
    ...(CFG.SOLANA_RPC ? [CFG.SOLANA_RPC] : []),
    ...(Array.isArray(CFG.SOLANA_RPCS) && CFG.SOLANA_RPCS.length
      ? CFG.SOLANA_RPCS
      : ["https://api.mainnet-beta.solana.com"]),
  ];
  const CACHE_TTL = CFG.CACHE_TTL_MS || 10 * 60 * 1000;
  const CACHE_KEY = "longtail-radar-markets-v1";
  const MINT_CACHE_KEY = "longtail-radar-mints-v1";

  const EXCLUDE_SYMBOLS = new Set([
    // stablecoins
    "usdt","usdc","dai","usds","usde","pyusd","fdusd","usdd","eurc","usdg","usd1","tusd","busd","frax","lusd","crvusd","gusd","usdp","susde","usdy","usdm",
    // wrapped / liquid-staking / bridged majors (not long-tail discoveries)
    "wsol","weth","wbtc","cbbtc","steth","jitosol","msol","bsol","jupsol","stsol","inf","vsol","hsol","lstsol","sol"
  ]);

  const state = {
    tokens: [],        // scored long-tail tokens, sorted desc
    ownedIds: new Set(),
    ownedInfo: new Map(), // coinId -> {amount, mint}
    showCount: 30,
    source: "loading", // live | cached | error
    updatedAt: null,
  };

  const $ = (id) => document.getElementById(id);
  const els = {
    status: $("data-status"), banner: $("banner"), list: $("radar-list"),
    scanned: $("stat-scanned"), waking: $("stat-waking"), turnover: $("stat-turnover"), updated: $("stat-updated"),
    search: $("search-input"), band: $("band-select"), ownedOnly: $("owned-only"), showMore: $("show-more"),
    refresh: $("refresh-btn"), connect: $("connect-btn"), check: $("check-btn"),
    walletInput: $("wallet-input"), walletResult: $("wallet-result"),
  };

  /* ---------------- formatting helpers ---------------- */
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  function fmtUsd(v) {
    if (v == null || !isFinite(v)) return "—";
    const a = Math.abs(v);
    if (a >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
    if (a >= 1e6) return "$" + (v / 1e6).toFixed(1) + "M";
    if (a >= 1e3) return "$" + (v / 1e3).toFixed(1) + "K";
    if (a >= 1) return "$" + v.toFixed(2);
    if (a >= 0.01) return "$" + v.toFixed(4);
    return "$" + v.toPrecision(2);
  }
  function fmtPct(v, digits = 1) {
    if (v == null || !isFinite(v)) return "—";
    return (v >= 0 ? "+" : "") + v.toFixed(digits) + "%";
  }
  const pctClass = (v) => (v == null ? "" : v >= 0 ? "pos" : "neg");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ---------------- CoinGecko fetch + cache ---------------- */
  function cgHeaders() {
    const h = { accept: "application/json" };
    if (CG_KEY) h[CG_KEY_TYPE === "pro" ? "x-cg-pro-api-key" : "x-cg-demo-api-key"] = CG_KEY;
    return h;
  }
  async function cgGet(path) {
    const res = await fetch(CG_BASE + path, { headers: cgHeaders() });
    if (res.status === 429) throw Object.assign(new Error("CoinGecko rate limit (HTTP 429)"), { rateLimited: true });
    if (!res.ok) throw new Error("CoinGecko HTTP " + res.status);
    return res.json();
  }
  function readCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.data)) return null;
      return parsed;
    } catch { return null; }
  }
  function writeCache(data) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), data })); } catch { /* storage full/blocked */ }
  }

  async function fetchMarkets(force) {
    const cache = readCache();
    if (!force && cache && Date.now() - cache.ts < CACHE_TTL) {
      return { data: cache.data, source: "cached", ts: cache.ts, fresh: true };
    }
    try {
      const q = "vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=250&sparkline=true&price_change_percentage=24h,7d";
      const page1 = await cgGet(`/coins/markets?${q}&page=1`);
      await sleep(450); // be polite to the public rate limit
      let page2 = [];
      try { page2 = await cgGet(`/coins/markets?${q}&page=2`); } catch { /* page 1 alone still works */ }
      const data = [...page1, ...page2];
      writeCache(data);
      return { data, source: "live", ts: Date.now() };
    } catch (err) {
      if (cache) return { data: cache.data, source: "cached", ts: cache.ts, error: err };
      throw err;
    }
  }

  /* ---------------- Wake-up Score ---------------- */
  function turnoverScore(ratio) {
    if (!isFinite(ratio) || ratio <= 0) return 0;
    return clamp(100 / (1 + Math.exp(-2.2 * (Math.log10(ratio) + 1.3))), 0, 100);
  }
  function divergenceScore(pct24, pct7) {
    if (pct24 == null || pct7 == null) return 50;
    const d = clamp(pct24, -60, 120) - clamp(pct7, -90, 300) / 7;
    return clamp(50 + 4.5 * d, 0, 100);
  }
  function athScore(athChangePct) {
    if (athChangePct == null) return 40;
    const depth = clamp(-athChangePct, 0, 100); // % below ATH
    return 100 * Math.exp(-Math.pow(depth - 80, 2) / (2 * 28 * 28));
  }
  function activityScore(spark) {
    if (!Array.isArray(spark) || spark.length < 72) return 50;
    const rangePct = (arr) => {
      const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
      if (!mean) return 0;
      return (Math.max(...arr) - Math.min(...arr)) / mean;
    };
    const last24 = spark.slice(-24);
    const prior = spark.slice(0, -24);
    const chunks = [];
    for (let i = 0; i + 24 <= prior.length; i += 24) chunks.push(rangePct(prior.slice(i, i + 24)));
    if (!chunks.length) return 50;
    const avgPrior = chunks.reduce((a, b) => a + b, 0) / chunks.length;
    if (!avgPrior) return 50;
    const ratio = rangePct(last24) / avgPrior;
    return clamp(50 + 35 * Math.log2(Math.max(ratio, 0.05)), 0, 100);
  }

  function statusOf(score) {
    if (score >= 70) return { label: "Waking up", cls: "score-waking" };
    if (score >= 55) return { label: "Stirring", cls: "score-stirring" };
    if (score >= 40) return { label: "Drowsy", cls: "score-drowsy" };
    return { label: "Asleep", cls: "score-asleep" };
  }

  function buildInsights(t) {
    const out = [];
    const turnPct = t.turnover * 100;
    if (t.turnover >= 0.5) out.push(`Turnover is ${turnPct.toFixed(0)}% of its entire market cap in 24h — exceptional churn for a ${fmtUsd(t.market_cap)} token.`);
    else if (t.turnover >= 0.15) out.push(`24h volume equals ${turnPct.toFixed(0)}% of market cap — well above typical long-tail sleepiness.`);
    else if (t.turnover >= 0.05) out.push(`Turnover of ${turnPct.toFixed(1)}% of market cap — modest, but not dead.`);
    else out.push(`Only ${turnPct.toFixed(1)}% turnover — still trading like it's asleep.`);

    const dailyTrend = t.pct7 != null ? t.pct7 / 7 : null;
    if (t.pct24 != null && dailyTrend != null) {
      if (t.pct24 > 3 && dailyTrend < 0) out.push(`Momentum flip: ${fmtPct(t.pct24)} today against a ${fmtPct(dailyTrend)}/day weekly trend.`);
      else if (t.pct24 - dailyTrend > 6) out.push(`Accelerating: ${fmtPct(t.pct24)} in 24h vs ${fmtPct(dailyTrend)}/day average this week.`);
      else if (t.pct24 < -5) out.push(`Falling today (${fmtPct(t.pct24)}) — wake-up signal not confirmed by price yet.`);
      else out.push(`Price is drifting (${fmtPct(t.pct24)} 24h, ${fmtPct(t.pct7)} 7d) — no momentum break yet.`);
    }
    if (t.athChange != null) {
      const depth = Math.abs(t.athChange);
      if (depth >= 90) out.push(`Still ${depth.toFixed(0)}% below its all-time high — deep value or deep trouble; size accordingly.`);
      else if (depth >= 65) out.push(`${depth.toFixed(0)}% below ATH — plenty of room above if attention returns.`);
      else if (depth >= 35) out.push(`${depth.toFixed(0)}% below ATH — partially recovered already.`);
      else out.push(`Only ${depth.toFixed(0)}% below ATH — this one never really went to sleep.`);
    }
    if (t.signals.activity >= 70) out.push(`Price range expanded sharply in the last 24h vs the prior week — participation is picking up.`);
    else if (t.signals.activity <= 30) out.push(`Price range is compressing — quiet tape, no expansion yet.`);
    return out;
  }

  function scoreToken(c) {
    const turnover = c.market_cap > 0 ? (c.total_volume || 0) / c.market_cap : 0;
    const pct24 = c.price_change_percentage_24h_in_currency ?? c.price_change_percentage_24h ?? null;
    const pct7 = c.price_change_percentage_7d_in_currency ?? null;
    const spark = c.sparkline_in_7d && Array.isArray(c.sparkline_in_7d.price) ? c.sparkline_in_7d.price : [];
    const signals = {
      turnover: turnoverScore(turnover),
      divergence: divergenceScore(pct24, pct7),
      ath: athScore(c.ath_change_percentage),
      activity: activityScore(spark),
    };
    const score = Math.round(
      signals.turnover * 0.35 + signals.divergence * 0.30 + signals.ath * 0.20 + signals.activity * 0.15
    );
    const t = {
      id: c.id, symbol: c.symbol, name: c.name, image: c.image,
      price: c.current_price, market_cap: c.market_cap, volume: c.total_volume,
      rank: c.market_cap_rank, pct24, pct7, athChange: c.ath_change_percentage,
      turnover, spark, signals, score,
    };
    t.status = statusOf(score);
    t.insights = buildInsights(t);
    return t;
  }

  function toLongTail(markets) {
    const seen = new Set();
    return markets
      .filter((c) => {
        if (!c || seen.has(c.id)) return false;
        seen.add(c.id);
        const sym = String(c.symbol || "").toLowerCase();
        if (EXCLUDE_SYMBOLS.has(sym)) return false;
        if (/xstock|tokeni[sz]ed/i.test(c.name || "")) return false; // tokenized equities/ETFs
        if (!c.market_cap || c.market_cap < 1_000_000 || c.market_cap > 100_000_000) return false;
        if (!c.total_volume || c.total_volume <= 0) return false;
        return true;
      })
      .map(scoreToken)
      .sort((a, b) => b.score - a.score);
  }

  /* ---------------- rendering ---------------- */
  function sparklineSvg(prices, positive) {
    if (!prices || prices.length < 2) return "";
    const w = 120, h = 40, pad = 2;
    const min = Math.min(...prices), max = Math.max(...prices);
    const span = max - min || 1;
    const pts = prices.map((p, i) => {
      const x = pad + (i / (prices.length - 1)) * (w - pad * 2);
      const y = h - pad - ((p - min) / span) * (h - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(" ");
    const color = positive ? "#14f195" : "#ff6b6b";
    return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
      <polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
  }

  function signalBar(label, value, weight) {
    return `<div class="signal">
      <div class="s-head"><span>${label} <span style="color:var(--muted)">(${weight})</span></span><b>${Math.round(value)}</b></div>
      <div class="bar"><div style="width:${clamp(value, 0, 100).toFixed(0)}%"></div></div>
    </div>`;
  }

  function tokenRow(t, idx) {
    const owned = state.ownedIds.has(t.id);
    const firstInsight = t.insights[0] || "";
    return `<article class="token ${owned ? "owned" : ""}" data-id="${esc(t.id)}" tabindex="0" role="button" aria-expanded="false">
      <div class="token-main">
        <div class="rank">#${idx + 1}</div>
        <img class="icon" src="${esc(t.image)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'" />
        <div>
          <div class="token-name">${esc(t.name)} <span class="token-sym">${esc(t.symbol)}</span>
            ${owned ? '<span class="owned-badge">In your wallet</span>' : ""}</div>
          <div class="token-insight">${esc(firstInsight)}</div>
        </div>
        <div class="metric keep"><span class="m-label">Price</span><span class="m-value">${fmtUsd(t.price)}</span></div>
        <div class="metric"><span class="m-label">Market cap</span><span class="m-value">${fmtUsd(t.market_cap)}</span></div>
        <div class="metric"><span class="m-label">Turnover 24h</span><span class="m-value">${(t.turnover * 100).toFixed(1)}%</span></div>
        <div class="metric"><span class="m-label">24h / 7d</span><span class="m-value"><span class="${pctClass(t.pct24)}">${fmtPct(t.pct24)}</span> · <span class="${pctClass(t.pct7)}">${fmtPct(t.pct7)}</span></span></div>
        <div class="spark-wrap">${sparklineSvg(t.spark, (t.pct7 ?? 0) >= 0)}</div>
        <div class="score-box">
          <div class="score-num ${t.status.cls}">${t.score}</div>
          <div class="score-label ${t.status.cls}">${t.status.label}</div>
        </div>
      </div>
      <div class="token-detail">
        <div class="signal-bars">
          ${signalBar("Turnover", t.signals.turnover, "35%")}
          ${signalBar("Momentum divergence", t.signals.divergence, "30%")}
          ${signalBar("Room below ATH", t.signals.ath, "20%")}
          ${signalBar("Activity expansion", t.signals.activity, "15%")}
        </div>
        <ul class="detail-insights">${t.insights.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>
        <p style="color:var(--muted);font-size:.85rem;margin:10px 0 0">
          Volume 24h ${fmtUsd(t.volume)} · ATH distance ${t.athChange != null ? fmtPct(t.athChange) : "—"} ·
          Global rank ${t.rank ?? "—"} ·
          <a href="https://www.coingecko.com/en/coins/${encodeURIComponent(t.id)}" target="_blank" rel="noopener">View on CoinGecko ↗</a>
        </p>
      </div>
    </article>`;
  }

  function filteredTokens() {
    const q = els.search.value.trim().toLowerCase();
    const band = els.band.value;
    return state.tokens.filter((t) => {
      if (els.ownedOnly.checked && !state.ownedIds.has(t.id)) return false;
      if (band === "micro" && !(t.market_cap < 10e6)) return false;
      if (band === "small" && !(t.market_cap >= 10e6 && t.market_cap < 50e6)) return false;
      if (band === "mid" && !(t.market_cap >= 50e6)) return false;
      if (q && !(`${t.name} ${t.symbol}`.toLowerCase().includes(q))) return false;
      return true;
    });
  }

  function renderList() {
    const list = filteredTokens();
    if (!state.tokens.length) return;
    if (!list.length) {
      els.list.innerHTML = `<div class="empty">No tokens match these filters${els.ownedOnly.checked ? " — check a wallet first, or untick “In my wallet only”" : ""}.</div>`;
      els.showMore.classList.add("hidden");
      return;
    }
    els.list.innerHTML = list.slice(0, state.showCount).map(tokenRow).join("");
    els.showMore.classList.toggle("hidden", list.length <= state.showCount);
    els.showMore.textContent = `Show more tokens (${list.length - state.showCount} remaining)`;
    els.list.querySelectorAll(".token").forEach((el) => {
      const toggle = () => {
        el.classList.toggle("open");
        el.setAttribute("aria-expanded", el.classList.contains("open") ? "true" : "false");
      };
      el.addEventListener("click", (e) => { if (!e.target.closest("a")) toggle(); });
      el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } });
    });
  }

  function renderStats() {
    const toks = state.tokens;
    els.scanned.textContent = toks.length || "—";
    els.waking.textContent = toks.filter((t) => t.score >= 70).length;
    if (toks.length) {
      const turns = toks.map((t) => t.turnover).sort((a, b) => a - b);
      const median = turns[Math.floor(turns.length / 2)];
      els.turnover.textContent = (median * 100).toFixed(1) + "%";
    }
    els.updated.textContent = state.updatedAt
      ? new Date(state.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : "—";
  }

  function setStatus(kind, text) {
    els.status.className = "status-pill " + kind;
    els.status.textContent = text;
  }
  function showBanner(html, isError) {
    els.banner.innerHTML = html;
    els.banner.className = "banner" + (isError ? " error" : "");
  }
  function hideBanner() { els.banner.className = "banner hidden"; els.banner.innerHTML = ""; }

  async function loadData(force) {
    els.refresh.disabled = true;
    setStatus("", "Loading live data…");
    try {
      const { data, source, ts, error } = await fetchMarkets(force);
      state.tokens = toLongTail(data);
      state.source = source;
      state.updatedAt = ts;
      if (source === "live") {
        setStatus("live", "● Live · CoinGecko API");
        hideBanner();
      } else {
        setStatus("cached", "● Cached · CoinGecko API");
        if (error) {
          showBanner(`⚠️ CoinGecko ${error.rateLimited ? "rate limit hit" : "request failed"} — showing the last cached snapshot from ${new Date(ts).toLocaleString()}. Scores below are real data, just not fresh. Add a CoinGecko API key in <code>config.js</code> to raise limits.`);
        } else hideBanner();
      }
      renderStats();
      renderList();
    } catch (err) {
      state.source = "error";
      setStatus("error", "● Data unavailable");
      showBanner(`❌ Could not load CoinGecko data (${esc(err.message)}) and no cache exists yet. This is usually the public rate limit — wait a minute and hit Refresh, or add a CoinGecko API key in <code>config.js</code>. No mock data is shown.`, true);
      els.list.innerHTML = `<div class="empty">No live data right now — see the note above. We'd rather show nothing than fake numbers.</div>`;
    } finally {
      els.refresh.disabled = false;
    }
  }

  /* ---------------- Solana wallet (read-only) ---------------- */
  const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

  async function rpc(method, params) {
    let lastErr = null;
    for (const url of RPC_URLS) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) throw new Error("Solana RPC HTTP " + res.status);
        const json = await res.json();
        if (json.error) throw new Error("Solana RPC: " + (json.error.message || "error"));
        return json.result;
      } catch (err) {
        lastErr = err; // try next public endpoint
      }
    }
    throw lastErr || new Error("All Solana RPC endpoints failed");
  }

  function isSolanaAddress(s) {
    return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
  }

  function readMintCache() {
    try { return JSON.parse(localStorage.getItem(MINT_CACHE_KEY) || "{}"); } catch { return {}; }
  }
  function writeMintCache(map) {
    try { localStorage.setItem(MINT_CACHE_KEY, JSON.stringify(map)); } catch { /* ignore */ }
  }

  async function resolveMint(mint, cache) {
    if (cache[mint] !== undefined) return cache[mint];
    try {
      const coin = await cgGet(`/coins/solana/contract/${encodeURIComponent(mint)}`);
      const info = coin && coin.id ? { id: coin.id, symbol: coin.symbol, name: coin.name } : null;
      cache[mint] = info;
      return info;
    } catch (err) {
      if (err.rateLimited) throw err;
      cache[mint] = null; // unknown mint on CoinGecko
      return null;
    }
  }

  async function checkWallet(address) {
    els.walletResult.classList.remove("hidden");
    els.walletResult.innerHTML = `<div class="wallet-summary">Reading token accounts for <span class="addr">${esc(address)}</span> via Solana RPC…</div>`;
    els.check.disabled = true; els.connect.disabled = true;
    try {
      const balance = await rpc("getBalance", [address]).catch(() => null);
      let classic = { value: [] }, t22 = { value: [] }, tokenReadError = null;
      try {
        classic = await rpc("getTokenAccountsByOwner", [address, { programId: TOKEN_PROGRAM }, { encoding: "jsonParsed" }]);
        t22 = await rpc("getTokenAccountsByOwner", [address, { programId: TOKEN_2022_PROGRAM }, { encoding: "jsonParsed" }]).catch(() => ({ value: [] }));
      } catch (err) {
        tokenReadError = err;
      }
      const sol = balance ? (balance.value || 0) / 1e9 : null;
      const accounts = [...(classic.value || []), ...(t22.value || [])]
        .map((a) => a.account?.data?.parsed?.info)
        .filter(Boolean)
        .map((info) => ({
          mint: info.mint,
          amount: info.tokenAmount?.uiAmount ?? 0,
        }))
        .filter((t) => t.amount > 0);

      state.ownedIds = new Set();
      state.ownedInfo = new Map();
      const cache = readMintCache();
      const resolved = [];
      let unresolved = 0, rateLimited = false;
      const toResolve = accounts.slice(0, 25);
      for (const acc of toResolve) {
        try {
          const info = await resolveMint(acc.mint, cache);
          if (info) resolved.push({ ...acc, ...info });
          else unresolved++;
        } catch (err) {
          if (err.rateLimited) { rateLimited = true; unresolved++; }
          else unresolved++;
        }
        await sleep(320); // stay under public rate limits
      }
      writeMintCache(cache);
      unresolved += Math.max(0, accounts.length - toResolve.length);

      const byId = new Map(state.tokens.map((t) => [t.id, t]));
      const ownedOnRadar = [];
      const ownedOffRadar = [];
      for (const r of resolved) {
        state.ownedIds.add(r.id);
        state.ownedInfo.set(r.id, r);
        if (byId.has(r.id)) ownedOnRadar.push({ ...r, token: byId.get(r.id) });
        else ownedOffRadar.push(r);
      }
      ownedOnRadar.sort((a, b) => b.token.score - a.token.score);

      let html = `<div class="wallet-summary">Wallet <span class="addr">${esc(address)}</span>${sol != null ? ` · <b>${sol.toFixed(4)} SOL</b>` : ""} · ${accounts.length} token account${accounts.length === 1 ? "" : "s"} with balance.</div>`;
      if (tokenReadError) {
        html += `<p class="wallet-note">⚠️ SOL balance read OK, but public RPC endpoints refused the token-account lookup (${esc(tokenReadError.message)}). This is a known limit of keyless Solana RPCs from browsers — set a free Helius/Chainstack endpoint as <code>SOLANA_RPC</code> in <code>config.js</code> for reliable wallet reads. Nothing was signed or sent.</p>`;
      } else if (!accounts.length) {
        html += `<p class="wallet-note">No SPL tokens in this wallet yet — the radar above is still yours to explore. When you hold a long-tail token, it will be flagged here and in the ranking.</p>`;
      } else if (ownedOnRadar.length) {
        html += `<div class="owned-grid">${ownedOnRadar.map(({ token, amount }) => `
          <div class="owned-card">
            <div class="sym">${esc(token.symbol)} <span class="${token.status.cls}">· ${token.score} ${token.status.label}</span></div>
            <div class="meta">${esc(token.name)} · you hold ${amount > 0 && amount < 0.0001 ? amount.toPrecision(2) : amount.toLocaleString(undefined, { maximumFractionDigits: 4 })}</div>
            <div class="meta">${esc(token.insights[0] || "")}</div>
          </div>`).join("")}</div>`;
      } else {
        html += `<p class="wallet-note">None of this wallet's resolved tokens are in the current long-tail universe ($1M–$100M Solana ecosystem) — they may be majors, stablecoins, or below the floor.</p>`;
      }
      const notes = [];
      if (ownedOffRadar.length) notes.push(`${ownedOffRadar.length} held token(s) resolved on CoinGecko but outside the long-tail band: ${ownedOffRadar.map((r) => esc(String(r.symbol || "").toUpperCase())).join(", ")}.`);
      if (unresolved) notes.push(`${unresolved} token account(s) could not be matched to a CoinGecko coin${rateLimited ? " (rate limit — try again in a minute; results are cached)" : ""}.`);
      if (notes.length) html += `<p class="wallet-note">${notes.join(" ")}</p>`;
      els.walletResult.innerHTML = html;
      renderList();
    } catch (err) {
      els.walletResult.innerHTML = `<div class="wallet-summary">❌ Could not read that wallet: ${esc(err.message)}. Check the address and try again — the public Solana RPC can be busy.</div>`;
    } finally {
      els.check.disabled = false; els.connect.disabled = false;
    }
  }

  async function connectWallet() {
    const provider = window.solana || (window.okxwallet && window.okxwallet.solana) || window.phantom?.solana;
    if (!provider) {
      els.walletResult.classList.remove("hidden");
      els.walletResult.innerHTML = `<div class="wallet-summary">No Solana wallet extension detected (Phantom / OKX). Install one, or simply paste any Solana address above — judges can use the paste box with zero setup.</div>`;
      els.walletInput.focus();
      return;
    }
    try {
      const resp = await provider.connect();
      const address = (resp && resp.publicKey && resp.publicKey.toString()) ||
        (provider.publicKey && provider.publicKey.toString());
      if (!address) throw new Error("Wallet did not return an address");
      els.walletInput.value = address;
      await checkWallet(address);
    } catch (err) {
      els.walletResult.classList.remove("hidden");
      els.walletResult.innerHTML = `<div class="wallet-summary">Wallet connection was declined or failed (${esc(err.message || err)}). You can still paste an address manually — read-only either way.</div>`;
    }
  }

  /* ---------------- events ---------------- */
  els.refresh.addEventListener("click", () => loadData(true));
  els.search.addEventListener("input", () => { state.showCount = 30; renderList(); });
  els.band.addEventListener("change", () => { state.showCount = 30; renderList(); });
  els.ownedOnly.addEventListener("change", renderList);
  els.showMore.addEventListener("click", () => { state.showCount += 30; renderList(); });
  els.connect.addEventListener("click", connectWallet);
  els.check.addEventListener("click", () => {
    const addr = els.walletInput.value.trim();
    if (!isSolanaAddress(addr)) {
      els.walletResult.classList.remove("hidden");
      els.walletResult.innerHTML = `<div class="wallet-summary">That doesn't look like a Solana address (base58, 32–44 characters). Paste the wallet's public address — never a seed phrase or private key.</div>`;
      return;
    }
    checkWallet(addr);
  });
  els.walletInput.addEventListener("keydown", (e) => { if (e.key === "Enter") els.check.click(); });

  loadData(false);
})();
