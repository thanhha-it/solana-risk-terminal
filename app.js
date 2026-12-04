let currentAudit = null;
let currentFeed = 'trending';
let allPools = [];
let lastHistory = [];
let chart = null;

async function checkHealth() {
  const res = await fetch('/api/health').then(r => r.json()).catch(() => null);
  const badge = document.getElementById('apiBadge');
  if (!res) {
    badge.textContent = 'Backend offline';
    return;
  }
  badge.textContent = res.coingecko_analyst_key ? 'CoinGecko Analyst API: Active' : 'CoinGecko Public Mode';
  if (res.coingecko_analyst_key) {
    badge.className = 'text-xs px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40';
  }
}

async function connectWallet() {
  const btn = document.getElementById('walletBtn');
  const provider = window.solflare || (window.solana && window.solana.isPhantom ? window.solana : null);
  if (!provider) {
    alert('Install Solflare or Phantom browser extension to connect your Solana wallet.');
    return;
  }
  try {
    await provider.connect();
    const pk = provider.publicKey.toString();
    btn.textContent = `${pk.slice(0, 4)}...${pk.slice(-4)}`;
    btn.className = 'px-3.5 py-1.5 rounded-lg bg-slate-800 border border-emerald-500/50 text-emerald-300 font-mono text-xs';
  } catch (e) {
    console.error(e);
  }
}

function switchFeed(feed) {
  currentFeed = feed;
  document.getElementById('tabTrending').className = feed === 'trending'
    ? 'px-3 py-1 rounded-md bg-emerald-500 text-slate-950 font-semibold'
    : 'px-3 py-1 rounded-md text-slate-300 hover:text-white';
  document.getElementById('tabNew').className = feed === 'new'
    ? 'px-3 py-1 rounded-md bg-emerald-500 text-slate-950 font-semibold'
    : 'px-3 py-1 rounded-md text-slate-300 hover:text-white';
  loadTrending();
}

async function loadTrending() {
  const list = document.getElementById('trendingList');
  list.innerHTML = '<p class="text-slate-400 text-xs">Fetching CoinGecko Solana pools...</p>';
  const data = await fetch(`/api/trending?feed=${currentFeed}`).then(r => r.json()).catch(() => null);
  if (!data || !data.pools || !data.pools.length) {
    list.innerHTML = '<p class="text-rose-400 text-xs">Could not load pools. Try again.</p>';
    return;
  }
  allPools = data.pools;
  renderPools(allPools);
}

function filterPools() {
  const q = document.getElementById('mintInput').value.trim().toLowerCase();
  if (!q) return renderPools(allPools);
  renderPools(allPools.filter(p => p.symbol.toLowerCase().includes(q) || p.mint.toLowerCase().includes(q)));
}

function renderPools(pools) {
  const list = document.getElementById('trendingList');
  list.innerHTML = pools.map(p => {
    const chColor = p.change_h1 >= 0 ? 'text-emerald-400' : 'text-rose-400';
    return `
      <div onclick="analyzeMint('${p.mint}')" class="p-2.5 rounded-lg bg-slate-950 border border-slate-800 hover:border-cyan-500/60 cursor-pointer transition flex items-center justify-between gap-2">
        <div class="min-w-0">
          <div class="font-semibold text-slate-100 truncate">${p.symbol} <span class="text-xs text-slate-500 font-normal">${p.mint.slice(0, 4)}...${p.mint.slice(-4)}</span></div>
          <div class="text-xs text-slate-400">Liq $${Math.round(p.liquidity_usd).toLocaleString()} · 1h Tx ${p.buys_h1}/${p.sells_h1}</div>
        </div>
        <div class="text-right shrink-0">
          <div class="font-mono text-xs">$${p.price_usd < 0.001 ? p.price_usd.toExponential(2) : p.price_usd.toFixed(4)}</div>
          <div class="text-xs ${chColor}">${p.change_h1 >= 0 ? '+' : ''}${p.change_h1.toFixed(1)}% (1h)</div>
        </div>
      </div>`;
  }).join('');
}

async function loadChart(poolAddr, symbol) {
  const box = document.getElementById('chartBox');
  document.getElementById('chartTitle').textContent = `${symbol} · 15m Candles (CoinGecko OHLCV)`;
  document.getElementById('backtestResult').classList.add('hidden');
  if (!poolAddr) {
    box.innerHTML = '<span class="text-xs text-slate-500">No pool address available for OHLCV chart.</span>';
    return;
  }
  box.innerHTML = '<span class="text-xs text-cyan-400">Loading CoinGecko OHLCV candles...</span>';
  const res = await fetch(`/api/ohlcv?pool=${encodeURIComponent(poolAddr)}&timeframe=minute`).then(r => r.json()).catch(() => null);
  if (!res || !res.candles || !res.candles.length) {
    box.innerHTML = '<span class="text-xs text-slate-500">No OHLCV data returned for this pool.</span>';
    return;
  }
  box.innerHTML = '';
  if (chart) { chart.remove(); chart = null; }
  chart = LightweightCharts.createChart(box, {
    width: box.clientWidth,
    height: box.clientHeight,
    layout: { background: { color: '#020617' }, textColor: '#94a3b8' },
    grid: { vertLines: { color: '#0f172a' }, horzLines: { color: '#0f172a' } },
    timeScale: { timeVisible: true, secondsVisible: false },
  });
  const series = chart.addCandlestickSeries({
    upColor: '#10b981', downColor: '#f43f5e',
    borderVisible: false, wickUpColor: '#10b981', wickDownColor: '#f43f5e',
  });
  series.setData(res.candles);
  chart.timeScale().fitContent();
}

async function runBacktest() {
  if (!currentAudit || !currentAudit.pool_address) {
    alert('Select a token first to backtest its pool.');
    return;
  }
  const tp = document.getElementById('btTp').value || 25;
  const sl = document.getElementById('btSl').value || 15;
  const out = document.getElementById('backtestResult');
  out.classList.remove('hidden');
  out.innerHTML = '<div class="col-span-4 text-cyan-400">Running 60-candle momentum backtest...</div>';
  const b = await fetch(`/api/backtest?pool=${encodeURIComponent(currentAudit.pool_address)}&tp=${tp}&sl=${sl}`).then(r => r.json()).catch(() => null);
  if (!b || b.error) {
    out.innerHTML = `<div class="col-span-4 text-rose-400">${(b && b.error) || 'Backtest failed'}</div>`;
    return;
  }
  const retColor = b.total_return_pct >= 0 ? 'text-emerald-400' : 'text-rose-400';
  out.innerHTML = `
    <div class="p-2 rounded bg-slate-950 border border-slate-800"><div class="text-slate-400">Simulated Trades</div><div class="font-bold text-white">${b.total_trades} (${b.candles_tested} candles)</div></div>
    <div class="p-2 rounded bg-slate-950 border border-slate-800"><div class="text-slate-400">Win Rate</div><div class="font-bold text-cyan-400">${b.win_rate_pct}%</div></div>
    <div class="p-2 rounded bg-slate-950 border border-slate-800"><div class="text-slate-400">Strategy Return</div><div class="font-bold ${retColor}">${b.total_return_pct >= 0 ? '+' : ''}${b.total_return_pct}%</div></div>
    <div class="p-2 rounded bg-slate-950 border border-slate-800"><div class="text-slate-400">Max Drawdown</div><div class="font-bold text-amber-400">-${b.max_drawdown_pct}%</div></div>
  `;
}

async function analyzeMint(mint) {
  mint = (mint || '').trim();
  if (!mint) return;
  const panel = document.getElementById('auditPanel');
  const badge = document.getElementById('safetyBadge');
  badge.textContent = 'Scanning...';
  panel.innerHTML = '<p class="text-cyan-400 text-xs">Running Solana RPC + Jupiter + CoinGecko audit...</p>';

  const d = await fetch(`/api/analyze?mint=${encodeURIComponent(mint)}`).then(r => r.json()).catch(() => null);
  if (!d || d.error) {
    panel.innerHTML = '<p class="text-rose-400 text-xs">Audit failed for this mint.</p>';
    return;
  }
  currentAudit = d;
  loadChart(d.pool_address, d.symbol);

  const scoreColor = d.safety_score >= 75 ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
    : d.safety_score >= 45 ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
    : 'bg-rose-500/20 text-rose-300 border-rose-500/40';
  badge.className = `text-xs px-2.5 py-1 rounded-full border font-semibold ${scoreColor}`;
  badge.textContent = `Safety Score: ${d.safety_score}/100`;

  panel.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-3 mb-3">
      <div>
        <div class="text-lg font-bold text-white">${d.symbol} <span class="text-sm font-normal text-slate-400">${d.name}</span></div>
        <div class="text-xs font-mono text-slate-500">${d.mint}</div>
      </div>
      <div class="flex flex-wrap items-center gap-2 text-xs">
        <select id="buySize" class="bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-white">
          <option value="0.1">0.1 SOL</option>
          <option value="0.25">0.25 SOL</option>
          <option value="0.5">0.5 SOL</option>
          <option value="1.0">1.0 SOL</option>
        </select>
        <input id="buyTp" type="number" value="30" title="Auto Take Profit %" class="w-14 bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-center text-emerald-300" />
        <input id="buySl" type="number" value="15" title="Auto Stop Loss %" class="w-14 bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-center text-rose-300" />
        <button onclick="paperBuy('${d.mint}', '${d.symbol.replace(/'/g, '')}')" ${!d.sell_route_ok ? 'disabled' : ''} class="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 font-semibold transition">
          Paper Buy
        </button>
      </div>
    </div>
    <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 mb-3 text-xs">
      <div class="p-2.5 rounded-lg bg-slate-950 border border-slate-800"><div class="text-slate-400">Mint Auth</div><div class="font-semibold ${d.mint_renounced ? 'text-emerald-400' : 'text-rose-400'}">${d.mint_renounced ? 'Renounced' : 'Active'}</div></div>
      <div class="p-2.5 rounded-lg bg-slate-950 border border-slate-800"><div class="text-slate-400">Freeze Auth</div><div class="font-semibold ${d.freeze_renounced ? 'text-emerald-400' : 'text-rose-400'}">${d.freeze_renounced ? 'Renounced' : 'Active'}</div></div>
      <div class="p-2.5 rounded-lg bg-slate-950 border border-slate-800"><div class="text-slate-400">Top 1 / Top 10</div><div class="font-semibold text-slate-200">${d.top1_pct ?? '?'}% / ${d.top10_pct ?? '?'}%</div></div>
      <div class="p-2.5 rounded-lg bg-slate-950 border border-slate-800"><div class="text-slate-400">Jupiter Exit</div><div class="font-semibold ${d.sell_route_ok ? 'text-emerald-400' : 'text-rose-400'}">${d.sell_route_ok ? `-${d.roundtrip_loss_pct}%` : 'No Exit'}</div></div>
      <div class="p-2.5 rounded-lg bg-slate-950 border border-slate-800"><div class="text-slate-400">Liquidity</div><div class="font-semibold text-slate-200">$${Math.round(d.liquidity_usd).toLocaleString()}</div></div>
      <div class="p-2.5 rounded-lg bg-slate-950 border border-slate-800"><div class="text-slate-400">1h Buys / Sells</div><div class="font-semibold text-cyan-300">${d.buys_h1} / ${d.sells_h1}</div></div>
    </div>
    ${d.flags.length ? `<div class="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg p-2.5">Risk Flags: ${d.flags.join(' · ')}</div>` : '<div class="text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-lg p-2.5">All basic on-chain & Jupiter exit checks passed.</div>'}
  `;
}

async function loadPaperState() {
  const st = await fetch('/api/paper/state').then(r => r.json()).catch(() => null);
  if (!st) return;
  const entries = Object.entries(st.positions || {});
  const openVal = entries.reduce((acc, [, p]) => acc + (p.current_sol || 0), 0);
  const equity = st.balance_sol + openVal;

  document.getElementById('paperBalance').textContent = `${st.balance_sol.toFixed(3)} SOL`;
  document.getElementById('kpiEquity').textContent = `${equity.toFixed(3)} SOL`;

  lastHistory = st.history || [];
  const wins = lastHistory.filter(h => h.pnl_pct > 0).length;
  const winRate = lastHistory.length ? Math.round((wins / lastHistory.length) * 100) : 0;
  const realized = lastHistory.reduce((acc, h) => acc + (h.exit_sol - h.size_sol), 0);
  document.getElementById('kpiWinRate').textContent = `${lastHistory.length} / ${winRate}%`;
  const rEl = document.getElementById('kpiRealized');
  rEl.textContent = `${realized >= 0 ? '+' : ''}${realized.toFixed(4)} SOL`;
  rEl.className = `text-xl font-bold mt-0.5 ${realized >= 0 ? 'text-emerald-400' : 'text-rose-400'}`;

  const posEl = document.getElementById('positionsPanel');
  posEl.innerHTML = entries.length ? entries.map(([mint, p]) => {
    const c = p.pnl_pct >= 0 ? 'text-emerald-400' : 'text-rose-400';
    return `
      <div class="p-3 rounded-lg bg-slate-950 border border-slate-800 flex items-center justify-between">
        <div>
          <div class="font-semibold text-white">${p.symbol} <span class="text-xs text-slate-400 font-normal">(${p.size_sol} SOL · TP +${p.tp_pct || 30}% / SL -${p.sl_pct || 15}%)</span></div>
          <div class="text-xs text-slate-400">Live Value: ${p.current_sol} SOL · <span class="${c}">${p.pnl_pct >= 0 ? '+' : ''}${p.pnl_pct}%</span></div>
        </div>
        <button onclick="paperSell('${mint}')" class="px-3 py-1.5 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/40 text-xs font-semibold">Paper Sell</button>
      </div>`;
  }).join('') : '<p class="text-slate-500 text-xs">No open paper positions.</p>';

  const histEl = document.getElementById('historyPanel');
  histEl.innerHTML = lastHistory.length ? lastHistory.slice(0, 12).map(h => `
    <div class="flex justify-between py-1 border-b border-slate-800/60">
      <span>${h.symbol} (${h.size_sol} → ${h.exit_sol} SOL) · <span class="text-slate-500">${h.reason || 'Closed'}</span></span>
      <span class="${h.pnl_pct >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${h.pnl_pct >= 0 ? '+' : ''}${h.pnl_pct}%</span>
    </div>`).join('') : '<p class="text-slate-500">No closed trades yet.</p>';
}

async function paperBuy(mint, symbol) {
  const size_sol = parseFloat(document.getElementById('buySize')?.value || '0.1');
  const tp_pct = parseFloat(document.getElementById('buyTp')?.value || '30');
  const sl_pct = parseFloat(document.getElementById('buySl')?.value || '15');
  await fetch('/api/paper/buy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mint, symbol, size_sol, tp_pct, sl_pct })
  });
  loadPaperState();
}

async function paperSell(mint) {
  await fetch('/api/paper/sell', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mint })
  });
  loadPaperState();
}

async function resetPaper() {
  await fetch('/api/paper/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  loadPaperState();
}

function exportCsv() {
  if (!lastHistory.length) { alert('No closed trades to export.'); return; }
  const rows = [['symbol', 'mint', 'size_sol', 'exit_sol', 'pnl_pct', 'reason', 'closed_at'],
    ...lastHistory.map(h => [h.symbol, h.mint, h.size_sol, h.exit_sol, h.pnl_pct, h.reason || '', h.closed_at])];
  const csv = rows.map(r => r.join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = 'solana_paper_trades.csv';
  a.click();
}

checkHealth();
loadTrending();
loadPaperState();
setInterval(loadPaperState, 20000);
