# Solana Risk & Paper-Trading Terminal

A zero-risk Solana token risk-audit, OHLCV strategy backtester, and paper-trading terminal built for the **Long Tail: A CoinGecko API Hackathon on Solana** (*Trading & Financial Markets* track).

## Key Features
- **Live Market Scanner:** Switch between **Trending** and **New Pools** on Solana powered by CoinGecko Onchain API, with instant symbol/mint filtering.
- **Interactive Candlestick Chart:** 15-minute CoinGecko OHLCV candlestick chart rendered with TradingView Lightweight Charts.
- **60-Candle Strategy Backtester:** Test momentum entries with configurable Take-Profit (%) and Stop-Loss (%) on historical CoinGecko OHLCV candles (win rate, total return, max drawdown).
- **On-Chain Safety Audit:** Reads Mint Authority, Freeze Authority, and Top-1 / Top-10 holder concentration directly from Solana Mainnet RPC.
- **Exit-Liquidity & Honeypot Check:** Verifies live buy & sell routes on Jupiter and computes round-trip cost.
- **Paper-Trading Simulator (Auto TP/SL):** Execute simulated SOL trades with configurable size, Take-Profit, Stop-Loss, live Jupiter re-pricing, Portfolio KPIs, and CSV export.
- **Solana Wallet Connect:** Connect Solflare or Phantom directly in the browser.

## How CoinGecko API is Used
- Fetches Solana trending pools, new pools, token metadata, liquidity, 1h buys/sells, and 15m OHLCV candlesticks via `/onchain/networks/solana/trending_pools`, `/new_pools`, `/tokens/{mint}`, and `/pools/{pool}/ohlcv/minute` (uses `COINGECKO_API_KEY` when set in `.env`, with public fallback).
- Data is attributed to [CoinGecko](https://www.coingecko.com/en/api).

## How Solana is Used
- **Solana Mainnet RPC (`getAccountInfo`, `getTokenLargestAccounts`):** Inspects SPL token mint/freeze authorities and top holder distribution on-chain.
- **Jupiter Quote API:** Fetches live SOL ↔ SPL swap quotes to verify exit liquidity, price impact, and re-price open paper positions.
- **Solana Browser Wallets:** Connects directly to Solflare or Phantom.

## Setup & Run (Python 3.12+, zero external dependencies)
```bash
cp .env.example .env
# Optional: add your COINGECKO_API_KEY in .env
python server.py
```
Open `http://localhost:8787` in your browser.
