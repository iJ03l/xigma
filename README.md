# Xigma

**Trade the whole curve, not one strike.**

Xigma is a Gaussian distribution prediction market on **Solana devnet** (mock USDC only, unaudited mechanism demo). Instead of splitting a view across a ladder of thin yes/no strikes, traders drag a continuous probability curve $(\mu, \sigma)$ and reprice every implied strike in a single atomic transaction.

## Architecture

- **Solana Program (`programs/xigma`)** — Anchor `0.31.1` + `I80F48` fixed-point math (`exp`, `ln`, `sqrt`, on-chain 64–96 point max-loss certificate with curvature slack $M h^2 / 8$ + tail bound), pm-AMM uniform-loss time-decay schedule $k_t = k_0 ((T-t)/T)^{5/4}$, Pyth pull oracle (`PriceUpdateV2`, `VerificationLevel::Full`), per-market/per-position caps, pause, and vault solvency asserts.
- **Go Backend (`backend/`)** — `syumai/workers-go` compiled to WebAssembly (`GOOS=js GOARCH=wasm`, ~13 MiB) for **Cloudflare Workers Free Tier**: devnet `Market`/`Position` Borsh reader, Ed25519 SPL mock-USDC faucet signer, Newton `x_hint` & certificate quote engine, World.xyz manual strike probit OLS fitter, Pyth Hermes relay, and D1 tester feedback store.
- **Next.js Frontend (`frontend/`)** — `vinext` + `@cloudflare/vite-plugin` + Tailwind v4 on **Cloudflare Workers Free Tier** with a Service Binding (`API`) to `xigma-api`, interactive draggable SVG bell curve, `/compare` manual World strike-ladder fitter, `/faucet`, and `/positions`.
- **Math & Fuzz Harness (`math/`)** — Reference floating-point engine, 100,000-pair brute-force max-loss fuzz test (0 violations), 500-market multi-trade solvency property test, and static vs dynamic LP-loss Monte Carlo (`-64.14%` static vs `-8.49%` dynamic at $\gamma = 0.5$).

## Credits & Prior Art

- **Paradigm**, *Distribution Markets* (Dave White, Dec 2024) and *pm-AMM* (Moallemi & Robinson, Nov 2024).
- **Predict / `sparkfun-labs/pm-amm`** (MIT, © 2026 MattDgn) — fixed-point & lazy time-accrual pattern reference.
- **aniemerg/distribution-markets** (MIT) — formula & Newton approach reference (Xigma explicitly pins signed payout orientation $g(X) - f(X)$).
- **Prior art:** Dekant, Isometric, Deadeye, Infi Markets, Trepa, PrismaFi. Xigma's contribution is a distribution AMM with a pm-AMM uniform-loss liquidity schedule ($k \propto (T-t)^{5/4}$) on Solana devnet, settling on Pyth, with a manual World-ladder comparison.
- **World.xyz:** manual reference only (users paste strike prices by hand; no unofficial endpoints).

## Known Limits

- **Solana Devnet / Mock USDC only** — no mainnet deploy, no real funds, **unaudited**.
- Gaussian-only belief family (no skew).
- Single pair of curves per trade; no automated World hedge.
