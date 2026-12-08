# Xigma

**Trade the whole curve, not one strike.**

Xigma is a continuous Gaussian distribution prediction market AMM on **Solana devnet** (mock USDC only, unaudited hackathon demo). Instead of splitting conviction across fragmented binary `Yes / No` strike ladders, traders drag a continuous probability curve $(\mu, \sigma)$ and choose any fixed USDC stake in a single atomic Solana transaction.

[![Live Demo](https://img.shields.io/badge/Live_Demo-xigma--web-0d9488?style=flat-square)](https://xigma-web.idahorjoel.workers.dev)
[![Demo Video](https://img.shields.io/badge/Demo_Video-YouTube-FF0000?style=flat-square)](https://youtu.be/P-tDZkYLE4A)
[![Solana Devnet](https://img.shields.io/badge/Solana-Devnet-9945FF?style=flat-square)](https://explorer.solana.com/address/EYWYpUTzbyA8Ecf1i2LBnpLina8f21Vbfm1bGRSiX62H?cluster=devnet)
[![Anchor](https://img.shields.io/badge/Anchor-0.31.1-blue?style=flat-square)](programs/xigma/src/lib.rs)
[![License: MIT](https://img.shields.io/badge/License-MIT-green?style=flat-square)](LICENSE)

> **Demo Video:** [Watch the walkthrough on YouTube](https://youtu.be/P-tDZkYLE4A)  
> **Built during the hackathon:** Built from scratch for the Solana Foundation *Perps & Prediction Markets* hackathon (first commit **Dec 1, 2026**).

---

## Try It Live in 30 Seconds (Judges)

1. Open **[xigma-web.idahorjoel.workers.dev](https://xigma-web.idahorjoel.workers.dev)**.
2. Click **Connect Wallet -> Devnet Burner** (or connect Phantom / Solflare / Backpack). New Burners automatically receive **0.02 devnet SOL** + **1,000 Test USDC**.
3. Pick any **5-Minute BTC/SOL Up or Down** round or **Polymarket-backed** market (`Bitcoin in December`, `Fed Decision`, `H100 Rental`, etc.).
4. **Shape your curve** (drag the peak to your target price and the side handle to widen/narrow your spread) and **enter any USDC stake** independently — the **How Your Bet Pays Out** panel shows your exact break-even range, peak payout, and capped max loss in real time.
5. Click **Place Trade** to execute on Solana devnet, then track live P&L and **Claim** settled payouts on the **Dashboard** (`/positions`).

---

## Why Xigma & Why Solana?

### The Problem
On traditional prediction markets, expressing a view on a continuous outcome (like BTC price, Fed bps, or tweet counts) forces users to split capital across illiquid binary strike buckets (`>$85k`, `>$90k`, `>$95k`). Market makers suffer severe adverse selection near expiry, and traders pay wide spreads on every leg.

### The Xigma Solution
- **Continuous Gaussian Belief Market:** Every market maintains a single on-chain log-normal or linear Gaussian curve $(\mu, \sigma, k)$. A trader submits `(new_mu, new_sigma, stake_micro)` via `trade_sized`, repricing the entire distribution in one transaction.
- **Independent Stake, Target, & Spread:** `trade_sized` scales the position's `pos.k` proportionally to `stake_micro`, so dragging the target price or spread never alters the user's chosen dollar risk, and payout at settlement is `floor(C + g(X) - f(X)) >= 0` with strictly capped max loss.
- **pm-AMM Uniform-Loss Time Decay:** Liquidity scales down as $k_t = k_0 \left(\frac{T-t}{T}\right)^{5/4}$ lazily on every trade and resolution, cutting simulated LP adverse-selection loss from **-64.14%** (static) to **-8.49%** (dynamic at $\gamma = 0.5$).
- **Why Solana:** Computing `I80F48` fixed-point `exp`/`ln`/`sqrt` and verifying a 64–96 point on-chain max-loss certificate ($M h^2 / 8$ curvature slack + Gaussian tail bound) in real time requires Solana's high compute ceiling (700k CU), sub-second finality, and 5,000-lamport (~$0.0005) fees — plus an on-chain 300-second anti-snipe lock before expiry.

---

## Architecture

```text
┌────────────────────────────────────────────────────────────────────┐
│  Frontend (Next.js vinext + Tailwind v4 on Cloudflare Workers)      │
│  • Interactive SVG bell-curve trader (CurveTrader.tsx)             │
│  • Wallet Standard + Mobile Deep Links + 1-click Devnet Burner     │
│  • Live Polymarket ladder fitter (/compare) & Dashboard (/positions)│
└───────────────────────────────┬────────────────────────────────────┘
                                │ Service Binding (env.API) + /api/rpc
┌───────────────────────────────▼────────────────────────────────────┐
│  Backend API & Cron (Go WASM on Cloudflare Workers + D1)           │
│  • Borsh Market/Position decoder & PDA cache                       │
│  • Newton x_hint + certificate quote engine (/api/quote)           │
│  • 5-min Cron (*/5 * * * *): rolls BTC/SOL 5m markets & settles    │
│  • Polymarket Gamma + Kraken/CoinGecko/Coinbase spot oracle relay  │
└───────────────────────────────┬────────────────────────────────────┘
                                │ Solana JSON-RPC
┌───────────────────────────────▼────────────────────────────────────┐
│  Solana Devnet Program (Anchor 0.31.1 · SBPFv3 · I80F48 Math)      │
│  Program ID: EYWYpUTzbyA8Ecf1i2LBnpLina8f21Vbfm1bGRSiX62H         │
│  • init_market · trade · trade_sized · claim · withdraw_released   │
│  • Pyth PriceUpdateV2 oracle + devnet admin_resolve relay          │
└────────────────────────────────────────────────────────────────────┘
```

---

## On-Chain Program Reference (`programs/xigma`)

### Instructions
- [`init_market`](programs/xigma/src/lib.rs) — Creates Market & Vault PDAs, initializes $(\mu_0, \sigma_0, k_0, b_0, \gamma)$, and escrows LP backing.
- [`trade_sized`](programs/xigma/src/lib.rs) — Fixed-stake curve trade: accepts `(new_mu, new_sigma, stake_micro)` so stake, target level, and spread are 100% independent; scales `pos.k` proportionally.
- [`trade`](programs/xigma/src/lib.rs) — Full-pool unit curve trade with 64–96 pt max-loss certificate & fee.
- [`claim`](programs/xigma/src/lib.rs) — Settles trader payout $\lfloor C + g(X) - f(X) \rfloor \ge 0$ after resolution.
- [`withdraw_released`](programs/xigma/src/lib.rs) — Allows LPs to withdraw time-decayed released cash while enforcing vault solvency (`vault >= total_collateral`).
- [`resolve`](programs/xigma/src/lib.rs) / [`admin_resolve`](programs/xigma/src/lib.rs) — Settles on Pyth `PriceUpdateV2` (`VerificationLevel::Full`) or devnet oracle relay.
- [`lp_claim_residual`](programs/xigma/src/lib.rs) — Sweeps remaining LP residual + accrued fees once all trader positions are claimed.

### State & Math
- [`Market`](programs/xigma/src/state.rs) — Pool state (`mu`, `sigma`, `k`, `b`, `gamma`, `fee_rate`, `scale_mode`, `total_collateral`, `released_cash`).
- [`Position`](programs/xigma/src/state.rs) — Per-trade belief transition (`from_mu`, `from_sigma`, `to_mu`, `to_sigma`, `k`, `collateral`, `fee_paid`, `claimed`).
- [`math.rs`](programs/xigma/src/math.rs) — `I80F48` fixed-point `exp`, `ln`, `sqrt`, pm-AMM time-decay accrual, and 64–96 pt max-loss certificate verifier.
- [`errors.rs`](programs/xigma/src/errors.rs) — Custom Anchor error codes (`TradingClosed`, `PositionCapExceeded`, `VaultInsolvent`, `SigmaBelowMin`, etc.).

---

## Solana Devnet Deployment & Measured Performance

- **Program ID:** [`EYWYpUTzbyA8Ecf1i2LBnpLina8f21Vbfm1bGRSiX62H`](https://explorer.solana.com/address/EYWYpUTzbyA8Ecf1i2LBnpLina8f21Vbfm1bGRSiX62H?cluster=devnet)
- **Mock USDC Mint (6 decimals):** [`Amu7YkizdUpSz7sxwTZoDHuFeYWTkgbqckNP5tGbCZ4S`](https://explorer.solana.com/tx/2P51yfzNo8x2fQ5Vn4G6ZQfKi7aPXaTX87VfmwTNaJs2AGW6Msi1NFiHXLEJxpc7FMjZXnhn9BuqEJBahXBQPX1v?cluster=devnet)
- **Latest Program Upgrade Tx (SBPFv3 + `trade_sized`):** [`3DkKusEL3U3cDsfoD7LpnJ43wF28pxo6e8A51KaVrywkHV4z65J8UqR2REJ8vdWN4mtJ27aST5hHPnAxoo4cvrnR`](https://explorer.solana.com/tx/3DkKusEL3U3cDsfoD7LpnJ43wF28pxo6e8A51KaVrywkHV4z65J8UqR2REJ8vdWN4mtJ27aST5hHPnAxoo4cvrnR?cluster=devnet)

| Instruction | Measured CU (Devnet) | Tx Fee | Explorer Link |
|---|---|---|---|
| `init_market` | **44,493 CU** | 5,000 lamports | [Tx](https://explorer.solana.com/tx/5VdDyvzz5L2wcvPS6Cbeuoa2qBgN29KANtkJ4VchrJ8sCuWbjC1H2PA8DjhAZMbR9DRCehutZzAz2xaQSuPHN7Cc?cluster=devnet) |
| `trade` (full 64–96 pt certificate) | **550,464 CU** | 5,000 lamports | [Tx](https://explorer.solana.com/tx/2oknZvMZV2yH4yRUeap6nfMu6i33R3F9KM76s4gn6oPQwa4jRt8AF6xCE7pXWGbozwTkg1r4t7MoVbY59QCJrFSC?cluster=devnet) |

### Automated Verification
- **Rust / Anchor Fixed-Point & Certificate Tests:** `cargo test` in `programs/xigma` (64–96 pt certificate bounds, time-decay accrual, solvency invariants).
- **Math & Fuzz Harness (`math/`):** 100,000-pair brute-force max-loss fuzz test (**0 violations**), 500-market multi-trade solvency property test, and static vs dynamic LP-loss Monte Carlo.
- **Go Backend Tests (`backend/`):** `go test ./internal/...` covering AMM quotes, Borsh market/position decoding, and API handlers.

---

## Repository Structure

```text
├── programs/xigma/       # Anchor 0.31.1 Solana program (I80F48 math, certificate, pm-AMM)
├── backend/              # Go WASM API & */5 cron worker (Cloudflare Workers + D1)
│   ├── internal/amm/     # Quote engine & Newton x_hint solver
│   ├── internal/api/     # HTTP handlers, auto-settlement, 5-min rolling market launcher
│   ├── internal/polymarket/ # Gamma API & spot price feeds
│   └── internal/solana/  # Borsh decoder, PDA derivation, Ed25519 tx builder
├── frontend/             # Next.js (vinext) + Tailwind v4 web app on Cloudflare Workers
│   ├── app/              # Home, /market/[id], /positions, /compare, /faucet
│   └── components/       # CurveTrader, WalletContext, WalletModal, Navbar, XigmaLogo
├── math/                 # Reference TypeScript AMM math, fuzz tests, & LP simulations
└── scripts/              # Devnet seeding & E2E verification scripts
```

---

## Local Development & Verification

```bash
# 1. Build Solana program (requires Solana CLI / Agave + Anchor 0.31.1)
anchor build

# 2. Run Go backend unit tests
cd backend && go test ./internal/...

# 3. Run math & fuzz tests
pnpm --dir math test

# 4. Run frontend locally
cd frontend && npm install && npm run dev
```

---

## Credits & Prior Art

- **Paradigm**, *Distribution Markets* (Dave White, Dec 2024) and *pm-AMM* (Moallemi & Robinson, Nov 2024).
- **Predict / `sparkfun-labs/pm-amm`** (MIT, © 2026 MattDgn) — fixed-point & lazy time-accrual pattern reference.
- **aniemerg/distribution-markets** (MIT) — formula & Newton approach reference (Xigma explicitly pins signed payout orientation $g(X) - f(X)$).
- **Ecosystem Prior Art (Dekant, Isometric, Deadeye, Infi Markets, Trepa, PrismaFi):** Xigma builds on the broader wave of continuous/range prediction designs, with three specific differences:
  1. **pm-AMM uniform-loss liquidity schedule** ($k_t = k_0 ((T-t)/T)^{5/4}$) enforced lazily on-chain on Solana, cutting simulated LP adverse selection from `-64.14%` static to `-8.49%` dynamic.
  2. **Fixed-stake independent curve trading (`trade_sized`)** — traders choose any dollar stake independently of their target level $(\mu)$ and spread $(\sigma)$, with an on-chain 64–96 point max-loss certificate ($M h^2 / 8$ curvature slack + tail bound).
  3. **Live Pyth + Polymarket-linked oracle relay & 5-minute rolling rounds** — continuous belief curves seeded directly from Polymarket event ladders and automated 5-minute BTC/SOL spot rounds with a 300-second on-chain anti-snipe lock.
- **Polymarket Gamma API** — live event probabilities used for market seeding and reference comparison.

## What's Next & Early Devnet Testers

- **Early Devnet Testers:** Currently live on Solana devnet with early devnet testers placing 5-minute BTC/SOL and Polymarket-linked curve trades, using the 1-click Devnet Burner and submitting UX feedback via the in-app `/feedback` D1 flow.
- **Post-Hackathon Roadmap:**
  - Third-party smart contract security audit before handling real funds.
  - **Mainnet launch with real USDC**, permissionless LP deposits (`withdraw_released` + `lp_claim_residual`), and Pyth pull-oracle settlement across crypto, macro, and sports markets.

## Known Limits

- **Solana Devnet / Mock USDC only** — no mainnet deploy, no real funds, **unaudited**.
- Gaussian-only belief family (symmetric spread around $\mu$, no skew).
- Single pair of curves per trade; no automated cross-venue hedging.

## License

This project is licensed under the [MIT License](LICENSE).
