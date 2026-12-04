#!/usr/bin/env python3
"""
Solana Risk & Paper-Trading Terminal — Pro Edition (Zero external dependencies).
Combines CoinGecko Onchain API (Trending, New Pools, OHLCV) + Solana RPC + Jupiter Quotes.
"""
import json
import os
import urllib.parse
import urllib.request
from datetime import datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
STATE_PATH = os.path.join(HERE, "paper_state.json")
WSOL = "So11111111111111111111111111111111111111112"
LAMPORTS = 1_000_000_000
UA = {"User-Agent": "SolanaRiskTerminal/2.0", "Accept": "application/json"}


def load_env():
    env_path = os.path.join(HERE, ".env")
    if os.path.exists(env_path):
        with open(env_path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    os.environ.setdefault(k.strip(), v.strip())


load_env()
CG_KEY = os.environ.get("COINGECKO_API_KEY", "").strip()
PORT = int(os.environ.get("PORT", "8787"))
RPC_URL = os.environ.get("RPC_URL", "https://api.mainnet-beta.solana.com")
JUP_QUOTE = "https://lite-api.jup.ag/swap/v1/quote"


def http_json(url, payload=None, headers=None, timeout=15):
    hdrs = dict(UA)
    if headers:
        hdrs.update(headers)
    data = None
    if payload is not None:
        data = json.dumps(payload).encode()
        hdrs["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode())
    except Exception:
        return None


def cg_get(path):
    """Call CoinGecko Analyst/Pro API if key is set, else fallback to public GeckoTerminal."""
    if CG_KEY:
        res = http_json(f"https://pro-api.coingecko.com/api/v3{path}",
                        headers={"x-cg-pro-api-key": CG_KEY})
        if res is not None:
            return res, "coingecko-analyst"
    gt_path = path.replace("/onchain", "")
    res = http_json(f"https://api.geckoterminal.com/api/v2{gt_path}")
    return res, "coingecko-public"


def rpc(method, params):
    r = http_json(RPC_URL, {"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
    return (r or {}).get("result")


def parse_pools(data):
    pools = []
    included = {
        item["id"]: item.get("attributes", {})
        for item in (data or {}).get("included", [])
        if item.get("type") == "token"
    }
    for item in (data or {}).get("data", [])[:20]:
        attr = item.get("attributes", {})
        rel = item.get("relationships", {}).get("base_token", {}).get("data", {})
        tok = included.get(rel.get("id"), {})
        mint = tok.get("address") or (rel.get("id", "").split("_")[-1])
        if not mint or mint == WSOL:
            continue
        tx_h1 = (attr.get("transactions") or {}).get("h1") or {}
        pools.append({
            "mint": mint,
            "name": attr.get("name", "?"),
            "symbol": tok.get("symbol") or attr.get("name", "?").split("/")[0].strip(),
            "price_usd": float(attr.get("base_token_price_usd") or 0),
            "change_h1": float((attr.get("price_change_percentage") or {}).get("h1") or 0),
            "change_h24": float((attr.get("price_change_percentage") or {}).get("h24") or 0),
            "volume_h24": float((attr.get("volume_usd") or {}).get("h24") or 0),
            "liquidity_usd": float(attr.get("reserve_in_usd") or 0),
            "fdv_usd": float(attr.get("fdv_usd") or 0),
            "buys_h1": int(tx_h1.get("buys") or 0),
            "sells_h1": int(tx_h1.get("sells") or 0),
            "pool_address": attr.get("address", ""),
        })
    return pools


def get_pools(feed="trending"):
    endpoint = "new_pools" if feed == "new" else "trending_pools"
    data, source = cg_get(f"/onchain/networks/solana/{endpoint}?include=base_token")
    return {"source": source, "feed": feed, "pools": parse_pools(data)}


def get_ohlcv(pool, timeframe="minute"):
    agg = "5" if timeframe == "minute" else "1"
    data, source = cg_get(
        f"/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}?aggregate={agg}&limit=60"
    )
    raw = (((data or {}).get("data") or {}).get("attributes") or {}).get("ohlcv_list") or []
    candles = [
        {"time": int(c[0]), "open": float(c[1]), "high": float(c[2]),
         "low": float(c[3]), "close": float(c[4]), "volume": float(c[5])}
        for c in reversed(raw)
    ]
    return {"source": source, "candles": candles}


def run_backtest(pool, tp_pct=25.0, sl_pct=15.0):
    candles = get_ohlcv(pool, "minute")["candles"]
    if len(candles) < 10:
        return {"error": "Not enough OHLCV candles for backtest"}
    trades, equity, peak, max_dd = [], 100.0, 100.0, 0.0
    i = 0
    while i < len(candles) - 3:
        # Momentum entry: green candle with close > previous close
        if candles[i]["close"] > candles[i]["open"] and candles[i]["close"] > candles[i - 1]["close"]:
            entry = candles[i]["close"]
            exit_p, reason = candles[-1]["close"], "End of window"
            for j in range(i + 1, len(candles)):
                hi_ret = (candles[j]["high"] / entry - 1) * 100
                lo_ret = (candles[j]["low"] / entry - 1) * 100
                if lo_ret <= -sl_pct:
                    exit_p, reason = entry * (1 - sl_pct / 100), "Stop Loss"
                    i = j
                    break
                if hi_ret >= tp_pct:
                    exit_p, reason = entry * (1 + tp_pct / 100), "Take Profit"
                    i = j
                    break
            else:
                i = len(candles) - 1
            ret = (exit_p / entry - 1) * 100
            equity *= (1 + ret / 100)
            peak = max(peak, equity)
            max_dd = max(max_dd, (peak - equity) / peak * 100)
            trades.append({"ret_pct": round(ret, 2), "reason": reason})
        i += 1
    wins = sum(1 for t in trades if t["ret_pct"] > 0)
    return {
        "candles_tested": len(candles),
        "total_trades": len(trades),
        "win_rate_pct": round(wins / len(trades) * 100, 1) if trades else 0.0,
        "total_return_pct": round(equity - 100.0, 2),
        "max_drawdown_pct": round(max_dd, 2),
        "trades": trades[-8:],
    }


def analyze_token(mint):
    cg_data, source = cg_get(f"/onchain/networks/solana/tokens/{mint}?include=top_pools")
    attr = ((cg_data or {}).get("data") or {}).get("attributes") or {}
    top_pools = (cg_data or {}).get("included") or []
    pool_addr = ""
    pool_attr = {}
    for inc in top_pools:
        if inc.get("type") == "pool":
            pool_addr = (inc.get("attributes") or {}).get("address", "")
            pool_attr = inc.get("attributes") or {}
            break

    acc = rpc("getAccountInfo", [mint, {"encoding": "jsonParsed"}])
    info = {}
    try:
        info = acc["value"]["data"]["parsed"]["info"]
    except Exception:
        pass
    mint_auth = info.get("mintAuthority")
    freeze_auth = info.get("freezeAuthority")
    decimals = info.get("decimals", 6)
    supply = int(info.get("supply", "0") or 0)

    top1_pct, top10_pct = None, None
    big = rpc("getTokenLargestAccounts", [mint])
    if supply and big and big.get("value"):
        amts = [int(v["amount"]) for v in big["value"]]
        top1_pct = round(amts[0] / supply * 100, 2)
        top10_pct = round(sum(amts[:10]) / supply * 100, 2)

    size_sol = 0.1
    buy_q = http_json(f"{JUP_QUOTE}?inputMint={WSOL}&outputMint={mint}&amount={int(size_sol * LAMPORTS)}&slippageBps=300")
    sell_ok, roundtrip_loss, buy_impact, tokens_raw = False, None, None, 0
    if buy_q and buy_q.get("outAmount"):
        tokens_raw = int(buy_q["outAmount"])
        buy_impact = round(float(buy_q.get("priceImpactPct") or 0) * 100, 2)
        sell_q = http_json(f"{JUP_QUOTE}?inputMint={mint}&outputMint={WSOL}&amount={tokens_raw}&slippageBps=300")
        if sell_q and sell_q.get("outAmount"):
            sell_ok = True
            back = int(sell_q["outAmount"]) / LAMPORTS
            roundtrip_loss = round((1 - back / size_sol) * 100, 2)

    score = 100
    flags = []
    if mint_auth:
        score -= 30
        flags.append("Mint Authority Active")
    if freeze_auth:
        score -= 25
        flags.append("Freeze Authority Active")
    if top1_pct is not None and top1_pct > 30:
        score -= 20
        flags.append(f"Top 1 holder {top1_pct}%")
    if not sell_ok:
        score -= 40
        flags.append("No Jupiter sell route")
    elif roundtrip_loss is not None and roundtrip_loss > 8:
        score -= 15
        flags.append(f"High round-trip cost ({roundtrip_loss}%)")

    tx_h1 = (pool_attr.get("transactions") or {}).get("h1") or {}
    return {
        "mint": mint,
        "pool_address": pool_addr,
        "source": source,
        "symbol": attr.get("symbol", "UNKNOWN"),
        "name": attr.get("name", "Unknown Token"),
        "price_usd": float(attr.get("price_usd") or 0),
        "fdv_usd": float(attr.get("fdv_usd") or 0),
        "liquidity_usd": float(pool_attr.get("reserve_in_usd") or attr.get("total_reserve_in_usd") or 0),
        "volume_h24": float((attr.get("volume_usd") or {}).get("h24") or 0),
        "change_h1": float((pool_attr.get("price_change_percentage") or {}).get("h1") or 0),
        "buys_h1": int(tx_h1.get("buys") or 0),
        "sells_h1": int(tx_h1.get("sells") or 0),
        "decimals": decimals,
        "mint_renounced": mint_auth is None,
        "freeze_renounced": freeze_auth is None,
        "top1_pct": top1_pct,
        "top10_pct": top10_pct,
        "sell_route_ok": sell_ok,
        "buy_impact_pct": buy_impact,
        "roundtrip_loss_pct": roundtrip_loss,
        "safety_score": max(0, score),
        "flags": flags,
    }


def load_state():
    try:
        with open(STATE_PATH, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {"balance_sol": 5.0, "positions": {}, "history": []}


def save_state(st):
    with open(STATE_PATH, "w", encoding="utf-8") as f:
        json.dump(st, f, indent=2)


def refresh_positions(st):
    for mint, pos in list(st["positions"].items()):
        q = http_json(f"{JUP_QUOTE}?inputMint={mint}&outputMint={WSOL}&amount={pos['tokens_raw']}&slippageBps=300")
        val = int(q["outAmount"]) / LAMPORTS if (q and q.get("outAmount")) else 0.0
        pnl = round((val / pos["size_sol"] - 1) * 100, 2) if pos["size_sol"] else 0.0
        pos["current_sol"] = round(val, 5)
        pos["pnl_pct"] = pnl
        tp = pos.get("tp_pct", 0)
        sl = pos.get("sl_pct", 0)
        auto_reason = None
        if tp and pnl >= tp:
            auto_reason = f"Auto TP (+{tp}%)"
        elif sl and pnl <= -sl:
            auto_reason = f"Auto SL (-{sl}%)"
        if auto_reason:
            st["balance_sol"] = round(st["balance_sol"] + val, 5)
            st["history"].insert(0, {
                "symbol": pos["symbol"], "mint": mint, "size_sol": pos["size_sol"],
                "exit_sol": round(val, 5), "pnl_pct": pnl, "reason": auto_reason,
                "closed_at": datetime.now().isoformat(timespec="seconds"),
            })
            del st["positions"][mint]


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=HERE, **kwargs)

    def send_json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        if parsed.path == "/api/health":
            return self.send_json({"ok": True, "coingecko_analyst_key": bool(CG_KEY)})
        if parsed.path == "/api/trending":
            feed = (qs.get("feed") or ["trending"])[0]
            return self.send_json(get_pools(feed))
        if parsed.path == "/api/ohlcv":
            pool = (qs.get("pool") or [""])[0].strip()
            tf = (qs.get("timeframe") or ["minute"])[0]
            if not pool:
                return self.send_json({"candles": []})
            return self.send_json(get_ohlcv(pool, tf))
        if parsed.path == "/api/backtest":
            pool = (qs.get("pool") or [""])[0].strip()
            tp = float((qs.get("tp") or ["25"])[0])
            sl = float((qs.get("sl") or ["15"])[0])
            if not pool:
                return self.send_json({"error": "pool required"}, 400)
            return self.send_json(run_backtest(pool, tp, sl))
        if parsed.path == "/api/analyze":
            mint = (qs.get("mint") or [""])[0].strip()
            if not mint:
                return self.send_json({"error": "mint required"}, 400)
            return self.send_json(analyze_token(mint))
        if parsed.path == "/api/paper/state":
            st = load_state()
            refresh_positions(st)
            save_state(st)
            return self.send_json(st)
        return super().do_GET()

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(length).decode() or "{}")
        if self.path == "/api/paper/buy":
            mint = body.get("mint", "").strip()
            symbol = body.get("symbol", "TOKEN")
            size_sol = float(body.get("size_sol", 0.1))
            tp_pct = float(body.get("tp_pct", 30))
            sl_pct = float(body.get("sl_pct", 15))
            st = load_state()
            if st["balance_sol"] < size_sol:
                return self.send_json({"error": "Insufficient paper SOL"}, 400)
            q = http_json(f"{JUP_QUOTE}?inputMint={WSOL}&outputMint={mint}&amount={int(size_sol * LAMPORTS)}&slippageBps=300")
            if not q or not q.get("outAmount"):
                return self.send_json({"error": "No Jupiter buy route"}, 400)
            st["balance_sol"] = round(st["balance_sol"] - size_sol, 5)
            st["positions"][mint] = {
                "symbol": symbol, "size_sol": size_sol, "tokens_raw": int(q["outAmount"]),
                "tp_pct": tp_pct, "sl_pct": sl_pct,
                "opened_at": datetime.now().isoformat(timespec="seconds"),
                "current_sol": size_sol, "pnl_pct": 0.0,
            }
            save_state(st)
            return self.send_json(st)
        if self.path == "/api/paper/sell":
            mint = body.get("mint", "").strip()
            st = load_state()
            pos = st["positions"].pop(mint, None)
            if not pos:
                return self.send_json({"error": "Position not found"}, 404)
            q = http_json(f"{JUP_QUOTE}?inputMint={mint}&outputMint={WSOL}&amount={pos['tokens_raw']}&slippageBps=300")
            val = int(q["outAmount"]) / LAMPORTS if (q and q.get("outAmount")) else 0.0
            pnl = round((val / pos["size_sol"] - 1) * 100, 2)
            st["balance_sol"] = round(st["balance_sol"] + val, 5)
            st["history"].insert(0, {
                "symbol": pos["symbol"], "mint": mint, "size_sol": pos["size_sol"],
                "exit_sol": round(val, 5), "pnl_pct": pnl, "reason": "Manual Sell",
                "closed_at": datetime.now().isoformat(timespec="seconds"),
            })
            save_state(st)
            return self.send_json(st)
        if self.path == "/api/paper/reset":
            st = {"balance_sol": 5.0, "positions": {}, "history": []}
            save_state(st)
            return self.send_json(st)
        return self.send_json({"error": "Not found"}, 404)


if __name__ == "__main__":
    print(f"Solana Risk & Paper-Trading Terminal Pro running at http://localhost:{PORT}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
