# Aegis

Aegis is a trustless, cross-protocol automation layer for Solana DeFi. It monitors lending protocol health in real time and automatically moves your capital to safety or to higher yield in a single atomic transaction. No manual intervention. No idle capital. No trusted middleman.

The core guarantee: your funds can never be force-moved by a malicious actor. The off-chain monitoring service only sends a signal. The on-chain Rust program re-reads live protocol state itself and reverts the entire transaction if the condition is not actually met. The safety is mathematical, not operational.

---

## The problem

Lending protocols like MarginFi and Kamino become dangerous when utilization gets too high. When a pool approaches 95% utilization, withdrawals slow down or freeze entirely. Your capital is locked exactly when you need it most. Protecting yourself today means manually watching dashboards and hoping you react in time.

Existing stop-loss tools on Solana are siloed: they trigger a withdrawal but dump your capital into an idle wallet. Your money stops earning the moment the trigger fires.

---

## What Aegis does differently

Aegis does not just withdraw. It reroutes. In a single atomic transaction, it pulls your funds from the at-risk protocol and deposits them into a safer, still-productive alternative. Your capital never sits idle.

Two automation modes:

**Defense Mode** monitors MarginFi USDC utilization. If it crosses your configured threshold, Aegis atomically withdraws your position and deposits it into Kamino before the pool locks.

**Offense Mode** continuously compares yields across protocols. If the utilization differential between protocols exceeds your configured threshold (in basis points), Aegis rebalances automatically to capture the higher return.


---

## See it in action

**Full demo walkthrough** — vault deposit, trigger setup, and automatic rebalancing end-to-end:

https://github.com/user-attachments/assets/41d503eb-cf40-4561-8dad-95e995e4d2fd

**Technical breakdown** — architecture, on-chain validation, and CPI routing explained:

[![Aegis Technical Breakdown](https://cdn.loom.com/sessions/thumbnails/eac669fee48c4ea1bce546f5ca984242-with-play.gif)](https://www.loom.com/share/eac669fee48c4ea1bce546f5ca984242)

---

## How it works for a non-technical reader


You deposit USDC into Aegis and choose a mode. Aegis holds your funds and deploys them into MarginFi on your behalf. A background service watches protocol health around the clock. The moment a trigger condition is true, it sends a transaction to the Aegis smart contract.

Here is the critical part: the smart contract does not trust the background service. It reads the live state of MarginFi and Kamino directly from the blockchain, runs the math itself, and only moves your funds if the condition is genuinely met. If someone tried to send a fake trigger to steal your funds, the contract would see the numbers do not add up and reject the transaction entirely. Your money is protected by math, not by trusting a company.

---

## Why this is technically non-trivial

Most automation tools on Solana rely on Pyth or Switchboard price oracles. Aegis uses no external oracle.

The Rust program receives the live MarginFi `Bank` account and Kamino `Reserve` account as instruction inputs and deserializes their raw memory buffers directly on-chain. It executes the utilization formula natively in fixed-point Rust arithmetic. The blockchain itself evaluates whether the condition is met.

This approach means:

No oracle staleness. The program reads the current slot's state, not a price feed from a previous block.

No trusted data provider. The math runs inside the Solana runtime with zero external dependency.

No manipulation surface. A malicious crank cannot fake protocol state because the program reads it directly from the account owned by the MarginFi and Kamino programs themselves.

The Kamino CPI interface is generated at compile time using Anchor's `declare_program!` macro from its stripped on-chain IDL. MarginFi CPI calls are constructed manually using hardcoded 8-byte instruction discriminators and raw `invoke_signed`, as the MarginFi IDL does not expose these instructions via `declare_program!` cleanly. No external crates. No version conflicts with Anchor 0.32.

---

## Architecture

![Aegis Architecture](./docs/architecture.svg)

Aegis operates in two layers:

**On-chain (Rust/Anchor):** The `aegis` program holds all user funds in PDAs, enforces trigger conditions by reading live protocol state, and executes atomic CPI routing between MarginFi and Kamino. It is the sole authority on whether a condition is met — the off-chain layer cannot override it.

**Off-chain (Bun/TypeScript):** The backend indexer (`watcher.service.ts`) polls protocol utilization every 15 seconds, evaluates active triggers, and sends `execute_trigger` transactions to the on-chain program when conditions are met. A PostgreSQL database (via Prisma) caches indexed state for fast API responses and accumulates yield history for the dashboard.

---

## Devnet Mock Environment

Since the actual Kamino and MarginFi protocols on Devnet cannot be interacted with via Mainnet CPI instructions, Aegis uses a purpose-built `mock-lending` program to simulate them on Devnet.

**Why a mock environment was necessary:**

The real MarginFi and Kamino programs on Devnet are structurally different from their Mainnet counterparts. This caused three fundamental problems:

1. **Differing account layouts** — Aegis reads protocol state by deserializing raw bytes at known, pre-validated offsets. Those offsets are Mainnet-specific and do not match the Devnet program struct layouts. Using the real Devnet programs would cause every utilization read to produce garbage data or panic.

2. **Missing liquidity** — Devnet pools have no real liquidity. A real `lending_account_deposit` or `lending_account_withdraw` CPI into Devnet MarginFi fails because the pools are empty and no token movement is possible.

3. **No realistic utilization changes** — Real protocol utilization on Devnet does not fluctuate in a meaningful or controllable way, making it impossible to trigger and test the automation loop.

**What the mock environment provides:**

The `mock-lending/` Anchor workspace contains a simplified stand-in program that stores raw `assets`, `liabilities`, `available`, and `borrowed` values at fixed byte offsets. The `server/src/mock/fluctuate.ts` script randomizes these values every 15 seconds to simulate real market dynamics. When utilization crosses a trigger threshold, the backend indexer fires `execute_trigger` against the mock accounts — completing the full automation loop end-to-end on Devnet without needing real protocol liquidity.

A Cargo feature flag (`--features mock-cpi`) switches the Aegis program between two sets of byte offset constants: real Mainnet offsets (default, no flag) and mock program offsets (devnet/testing, with flag). **Do not deploy to mainnet with this flag** — the production build must be compiled without it.

**Setting up mock markets (one-time):**

```bash
# 1. Build and deploy mock-lending
cd mock-lending
anchor build
anchor deploy --provider.cluster devnet
```

Update `server/.env` and `client/.env` with the generated mock program ID:

```env
MOCK_PROGRAM_ID=YourMockProgramIdHere
```

```bash
# 2. Initialize mock markets (mints mock USDC + creates mock bank/reserve accounts)
cd server
bun run init-mock-markets
```

This prints the mock market pubkeys. Add them to both env files:

```env
MOCK_MARGINFI_MARKET=PubkeyHere
MOCK_KAMINO_MARKET=PubkeyHere
```

```bash
# 3. Start the fluctuation service (keeps mock utilization changing)
bun run fluctuate
```

This service updates mock market assets/liabilities every 15 seconds. When utilization crosses your trigger threshold, the backend indexer detects it and fires the atomic routing transaction.

---

## On-chain state

**Account PDAs:**

| Account         | Seeds                           | Purpose                                                     |
| --------------- | ------------------------------- | ----------------------------------------------------------- |
| `UserVault`     | `[b"vault", user]`              | Custodies USDC, tracks which protocol currently holds funds |
| `TriggerConfig` | `[b"trigger", user]`            | Mode, active flags, thresholds, execution counter           |
| `TriggerLog`    | `[b"log", user, count]`         | Immutable record of each execution with protocol snapshots  |

**`UserVault` fields:**

| Field              | Type            | Description                                    |
| ------------------ | --------------- | ---------------------------------------------- |
| `owner`            | `Pubkey`        | Vault owner                                    |
| `usdc_deposited`   | `u64`           | Amount deposited in micro-USDC (6 decimals)    |
| `current_protocol` | `Protocol` enum | `Idle` / `MarginFi` / `Kamino`                 |
| `marginfi_account` | `Pubkey`        | User's MarginFi lending account                |
| `kamino_account`   | `Pubkey`        | User's Kamino obligation account               |
| `lifetime_yield`   | `u64`           | Total yield earned since deposit (micro-USDC)  |
| `deposit_timestamp`| `i64`           | Unix timestamp of first deposit                |
| `bump`             | `u8`            | PDA bump                                       |

**`TriggerConfig` fields:**

| Field                   | Type  | Description                                           |
| ----------------------- | ----- | ----------------------------------------------------- |
| `owner`                 | `Pubkey` | Trigger owner                                      |
| `defense_active`        | `bool`   | Is Defense mode currently armed                    |
| `offense_active`        | `bool`   | Is Offense mode currently armed                    |
| `last_executed`         | `i64`    | Unix timestamp of last execution                   |
| `execution_count`       | `u64`    | Monotonically incrementing nonce (replay protection)|
| `defense_threshold_bps` | `u64`    | Utilization threshold for Defense (1–10000 bps)    |
| `offense_threshold_bps` | `u64`    | Utilization differential threshold for Offense     |
| `bump`                  | `u8`     | PDA bump                                           |

**`TriggerLog` fields:**

| Field                      | Type            | Description                                  |
| -------------------------- | --------------- | -------------------------------------------- |
| `owner`                    | `Pubkey`        | Triggerer's wallet                           |
| `executed_at`              | `i64`           | Unix timestamp of execution                  |
| `mode`                     | `TriggerMode`   | `Defense` or `Offense`                       |
| `from_protocol`            | `Protocol`      | Protocol funds moved FROM                    |
| `to_protocol`              | `Protocol`      | Protocol funds moved TO                      |
| `amount_moved`             | `u64`           | USDC moved in this execution (micro-USDC)    |
| `marginfi_utilization_bps` | `u64`           | MarginFi utilization at time of execution    |
| `kamino_utilization_bps`   | `u64`           | Kamino utilization at time of execution      |
| `yield_earned`             | `u64`           | Yield credited in this execution cycle       |
| `bump`                     | `u8`            | PDA bump                                     |

---

## Instructions

| Instruction        | Caller                          | What it does                                                      |
| ------------------ | ------------------------------- | ----------------------------------------------------------------- |
| `initialize_vault` | User                            | Creates vault PDA and USDC token account                          |
| `deposit`          | User                            | Transfers USDC into vault, routes to MarginFi                     |
| `set_trigger`      | User                            | Arms Defense or Offense mode with a threshold in basis points     |
| `execute_trigger`  | Indexer crank (permissionless)  | Validates condition on-chain, atomically reroutes funds           |
| `cancel_trigger`   | User                            | Disarms trigger                                                   |
| `withdraw`         | User                            | Returns USDC to wallet (trigger must be cancelled first)          |
| `update_mock`      | Mock crank / server             | Devnet only — updates mock lending program asset/liability values |

Defense mode withdraws to `Idle` (back to the vault token account). Offense mode routes atomically between MarginFi and Kamino without touching `Idle`.

---

## On-chain validation in detail

When `execute_trigger` is called, the program:

1. Verifies `execution_count` argument matches the on-chain counter — prevents transaction replay
2. Receives the MarginFi `Bank` account as a remaining account
3. Verifies its owner is the MarginFi program (`MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA`)
4. Deserializes `total_asset_shares` and `total_liability_shares` from raw bytes (I80F48 fixed-point at validated offsets)
5. Computes `utilization_bps = (liabilities * 10000) / assets`
6. Repeats for the Kamino `Reserve` account
7. Evaluates the trigger condition via `require!` which reverts the transaction if false
8. Enforces a **15-second cooldown** between successive executions (`CooldownActive` error if violated)
9. If the condition is confirmed, executes CPIs: MarginFi `lending_account_withdraw` followed by Kamino `deposit_reserve_liquidity` (or vice versa for Offense)
10. Creates an immutable `TriggerLog` with the utilization snapshot from that exact slot

The permissionless crank design means anyone can run an indexer. Aegis is not dependent on a single operator staying online.

**Error codes:**

| Error Code                  | Message                                              |
| --------------------------- | ---------------------------------------------------- |
| `ConditionNotMet`           | Trigger condition not met — transaction reverted     |
| `MathOverflow`              | Integer overflow in calculation                      |
| `InvalidAccountOwner`       | Account not owned by the expected program            |
| `InvalidAccountData`        | Account data is too short or malformed               |
| `DeserializationFailed`     | Failed to deserialize account bytes at expected offset|
| `TriggerNotActive`          | Trigger is not active                                |
| `TriggerStillActive`        | Cancel the trigger before withdrawing                |
| `NoDeployedFunds`           | No funds are currently deployed in a protocol        |
| `FundsNotInExpectedProtocol`| Funds not in the protocol required for this mode     |
| `AlreadyInOptimalProtocol`  | Funds are already in the optimal protocol            |
| `CooldownActive`            | Trigger is on cooldown and cannot be executed yet    |
| `InvalidThreshold`          | Threshold must be between 1 and 10000 basis points   |

---

## Repository structure

```
aegis/
├── anchor/                              Anchor workspace (Rust on-chain program)
│   ├── programs/aegis/
│   │   ├── src/
│   │   │   ├── lib.rs                   Program entrypoint + instruction dispatch
│   │   │   ├── errors.rs                Custom AegisError enum (12 error codes)
│   │   │   ├── external.rs              declare_program! bindings
│   │   │   ├── state/
│   │   │   │   ├── vault.rs             UserVault + Protocol enum
│   │   │   │   ├── trigger.rs           TriggerConfig + TriggerMode enum
│   │   │   │   └── log.rs               TriggerLog (immutable execution record)
│   │   │   └── instructions/
│   │   │       ├── initialize_vault.rs
│   │   │       ├── deposit.rs
│   │   │       ├── set_trigger.rs
│   │   │       ├── execute_trigger.rs   Core: on-chain validation + CPI routing (857 lines)
│   │   │       ├── cancel_trigger.rs
│   │   │       ├── withdraw.rs
│   │   │       └── update_mock.rs       Devnet only — updates mock market state
│   │   └── idls/
│   │       ├── marginfi_stripped.json
│   │       └── kamino_lend_stripped.json
│   └── tests/
│       ├── aegis.ts                     Unit tests: vault lifecycle, condition validation
│       ├── e2e.ts                       E2E tests: full CPI routing (Idle↔MarginFi↔Kamino)
│       ├── cpi_fixtures.ts              Account fixtures for E2E tests
│       ├── cpi_route_matrix.ts          All 6 routing paths with account shape verification
│       └── generate.ts                  Script to generate fixture manifests
│
├── mock-lending/                        Separate Anchor workspace — simulates protocols on Devnet
│   └── programs/mock-lending/           Mock MarginFi + Kamino with configurable utilization
│
├── server/                              Bun + Express backend (indexer + API)
│   ├── src/
│   │   ├── index.ts                     Express app + cron setup
│   │   ├── rpc.ts                       Solana connection + program client
│   │   ├── cache.ts                     In-memory protocol state cache
│   │   ├── db.ts                        Prisma client init
│   │   ├── services/
│   │   │   ├── watcher.service.ts       Protocol poller + trigger evaluator
│   │   │   └── executor.service.ts      Crank: builds + sends execute_trigger transactions
│   │   ├── controllers/
│   │   │   ├── system.controller.ts     Public API: health, triggers, executions, crank
│   │   │   ├── user.controller.ts       Authenticated API: user vault data
│   │   │   └── auth.controller.ts       Wallet signature auth: nonce + verify
│   │   ├── routes/
│   │   │   ├── system.routes.ts
│   │   │   ├── user.routes.ts
│   │   │   └── auth.routes.ts
│   │   ├── middleware/
│   │   │   └── auth.middleware.ts       JWT verification middleware
│   │   └── mock/
│   │       ├── init_markets.ts          One-time setup: creates mock market accounts
│   │       └── fluctuate.ts             Cron: randomizes mock market utilization every 15s
│   └── prisma/
│       └── schema.prisma                PostgreSQL DB: User, UserVault, TriggerConfig, ExecutionRecord
│
├── client/                              React 19 + Vite 8 + TailwindCSS 3 frontend
│   └── src/
│       ├── pages/
│       │   ├── Dashboard.tsx            Global metrics: yield, APY, protocol health
│       │   ├── Deposit.tsx              Vault init + deposit + trigger configuration
│       │   ├── Portfolio.tsx            Position view, yield graph, trigger status
│       │   └── Activity.tsx             Execution history feed
│       ├── hooks/
│       │   ├── useUserVault.ts          Fetches on-chain vault state
│       │   ├── useTriggerConfig.ts      Fetches on-chain trigger state
│       │   ├── useProtocolHealth.ts     Fetches utilization from backend
│       │   ├── useUnrealizedYield.ts    Computes yield from deposit timestamp + APY
│       │   ├── useAuth.ts               Wallet signature auth flow
│       │   └── useAegisProgram.ts       Anchor program instance
│       ├── stores/                      Zustand global state
│       │   ├── authStore.ts
│       │   ├── healthStore.ts
│       │   ├── vaultStore.ts
│       │   ├── triggerStore.ts
│       │   └── tourStore.ts
│       └── components/
│
└── docs/
    └── architecture.svg
```

---

## Running locally

**Prerequisites:** Rust (stable), Anchor CLI 0.32.1, Bun >= 1.0, Node.js 18+, Solana CLI configured for devnet, PostgreSQL.

```bash
# 1. Clone the repository
git clone https://github.com/HarmishTervadiya/aegis
cd aegis

# 2. Build the Anchor program with the mock-cpi feature (required for devnet)
cd anchor
anchor build -- --features mock-cpi
anchor deploy --provider.cluster devnet

# 3. Set up the backend
cd ../server
bun install
cp .env.example .env
# Edit .env — set DATABASE_URL, RPC_URL, PROGRAM_ID, CRANK_KEYPAIR_PATH, JWT_SECRET, ADMIN_SECRET
bunx prisma migrate deploy
bun run init-mock-markets   # one-time: initializes mock market accounts on devnet
bun run dev

# 4. Set up the frontend
cd ../client
npm install
cp .env.example .env
# Edit .env — set VITE_BACKEND_URL, VITE_PROGRAM_ID, VITE_MARGINFI_BANK, VITE_KAMINO_RESERVE
npm run dev
```

> For detailed API testing with curl examples, see [setup.md](./setup.md).

---

## Environment variables

**`server/.env`:**

| Variable               | Required | Default | Description                                    |
| ---------------------- | -------- | ------- | ---------------------------------------------- |
| `DATABASE_URL`         | ✅       | —       | PostgreSQL connection string                   |
| `RPC_URL`              | ✅       | —       | Solana RPC endpoint                            |
| `PROGRAM_ID`           | ✅       | —       | Deployed Aegis program address                 |
| `CRANK_KEYPAIR_PATH`   | ✅       | —       | Path to crank wallet keypair JSON file         |
| `JWT_SECRET`           | ✅       | —       | Secret for signing JWT session tokens          |
| `ADMIN_SECRET`         | ✅       | —       | Secret for the protected `/api/crank` endpoint |
| `PORT`                 | ❌       | `3001`  | Express server port                            |
| `POLL_INTERVAL_SECONDS`| ❌       | `15`    | How often the watcher polls protocol state     |

**`client/.env`:**

| Variable              | Required | Description                                   |
| --------------------- | -------- | --------------------------------------------- |
| `VITE_BACKEND_URL`    | ✅       | Backend server base URL                       |
| `VITE_RPC_URL`        | ✅       | Solana RPC endpoint                           |
| `VITE_PROGRAM_ID`     | ✅       | Deployed Aegis program address                |
| `VITE_MARGINFI_BANK`  | ✅       | MarginFi USDC bank account address            |
| `VITE_KAMINO_RESERVE` | ✅       | Kamino USDC reserve account address           |

---

## API reference

**Public (no auth required):**

| Method | Path                   | Description                                                              |
| ------ | ---------------------- | ------------------------------------------------------------------------ |
| `GET`  | `/api/health`          | Protocol utilization, APY estimates, and global platform lifetime yield  |
| `GET`  | `/api/triggers`        | All active triggers indexed from chain                                   |
| `GET`  | `/api/triggers/:owner` | Trigger config for a specific wallet address                             |
| `GET`  | `/api/executions`      | Paginated execution history (`?wallet=`, `?cursor=`, `?limit=`)          |
| `GET`  | `/api/status`          | Server uptime and last poll timestamp                                    |
| `POST` | `/api/mint-usdc`       | Devnet only — mints mock USDC to a given address                         |
| `POST` | `/api/crank`           | Admin only (`x-admin-secret` header) — forces a poll + execution cycle   |

**Auth endpoints:**

| Method | Path            | Description                                                  |
| ------ | --------------- | ------------------------------------------------------------ |
| `GET`  | `/auth/nonce`   | Returns a sign-message challenge for `?wallet=<address>`     |
| `POST` | `/auth/verify`  | Verifies wallet signature, issues a JWT session cookie       |
| `POST` | `/auth/logout`  | Clears the JWT cookie                                        |

**Authenticated (JWT session cookie required):**

| Method  | Path                 | Description                                          |
| ------- | -------------------- | ---------------------------------------------------- |
| `GET`   | `/api/me`            | Returns the current user's vault and trigger state   |
| `PATCH` | `/api/me`            | Updates user profile metadata                        |
| `GET`   | `/api/me/executions` | Returns execution history for the authenticated user |

---

## Test coverage

**Running tests:**

```bash
cd anchor

# Unit tests — requires mock-cpi build
anchor build -- --features mock-cpi
anchor test --skip-deploy

# E2E CPI routing tests — requires a running local validator with mock accounts
yarn test:e2e:cpi
```

**Test files:**

**`aegis.ts`** — Smart contract unit tests (8 tests):
- Vault initialization, USDC deposit, trigger set/cancel/withdraw lifecycle
- `execute_trigger` reverts with `ConditionNotMet` when threshold is impossibly high
- `execute_trigger` passes condition check against mock 95% utilization data
- `execute_trigger` reverts with `InvalidAccountOwner` when a fake protocol account is passed — this is the core security test proving a malicious crank cannot bypass on-chain validation
- `execute_trigger` reverts with `TriggerNotActive` after trigger is cancelled

**`e2e.ts`** — Full CPI routing end-to-end tests (3 tests):
- Rejects malformed remaining-accounts shape with `InvalidAccountOwner`
- Executes full `Idle → (Kamino | MarginFi)` CPI path via Offense mode and verifies `TriggerLog` is written
- Executes Defense route back to `Idle` after funds are deployed and verifies vault state

**`cpi_route_matrix.ts`** — Validates all 6 routing paths with exact account shape assertions:
- `idle_to_marginfi`, `idle_to_kamino`
- `marginfi_to_kamino`, `kamino_to_marginfi`
- `marginfi_to_idle`, `kamino_to_idle`

**`cpi_fixtures.ts`** — Shared account fixtures and helpers for E2E tests.

---

## Technical decisions

**`declare_program!` over external crates.** `marginfi-cpi` and `kamino-lend` crates target Anchor 0.29 and are incompatible with 0.32 due to borsh and bytemuck version conflicts. `declare_program!` generates typed CPI interfaces directly from the fetched on-chain IDLs at compile time. Zero external protocol dependencies.

**Raw byte deserialization for condition reads.** Utilization is computed by reading account bytes at known, pre-validated offsets rather than importing full protocol type crates. This avoids architecture-specific compile constraints (MarginFi's full crate only compiles on x86) and works with any Anchor version. The offsets are verified against live protocol state by the validation script before every deployment.

**Fixed-point arithmetic throughout.** All math uses `checked_mul`, `checked_div`, and `checked_add`. Integer overflow produces `AegisError::MathOverflow` rather than a panic. MarginFi's I80F48 values are compared as raw u128 ratios. The 2^48 scale factor cancels in the division, so no lossy float conversion is needed.

**Permissionless crank with on-chain re-validation.** The indexer is untrusted by design. Any party can send `execute_trigger`. The program is the sole authority on whether a condition is met.

**Single trigger per user (current scope).** `TriggerConfig` uses seeds `[b"trigger", user]`, giving one trigger per wallet. This keeps the account model simple and the instruction set minimal. Multiple triggers per user would require an additional counter seed and a `TriggerRegistry` account, which is a planned extension.

**Bun over Node.js for the backend.** The indexer service is built on Bun for its native TypeScript execution, faster startup, and zero-config module resolution. No compilation step is needed to run the server.

**Off-chain state via Prisma + PostgreSQL.** While all financial operations are enforced on-chain, the backend maintains a PostgreSQL database via Prisma ORM to: index vault and trigger state for fast API responses, accumulate `lifetimeYield` and `ExecutionRecord` entries for the dashboard, and store user sessions. This database is a cache and index layer only — the on-chain program is the sole source of truth for all fund safety guarantees.

**Zustand for frontend state management.** Protocol health, vault data, and auth state are managed via lightweight Zustand stores. The `healthStore` polls `/api/health` on an interval and exposes `projectYield` (the platform-wide lifetime yield aggregate) globally, ensuring the Dashboard renders correctly even without a connected wallet.

---

## Key addresses

> [!NOTE]
> **Mainnet References Only:** The addresses below are the official Mainnet program IDs for MarginFi and Kamino. However, for testing and review purposes, Aegis is currently deployed entirely on **Devnet** using **Mock Accounts**. The actual Devnet deployed addresses are listed in the section below.

| Account             | Address                                         |
| ------------------- | ----------------------------------------------- |
| MarginFi program    | `MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA`  |
| MarginFi USDC Bank  | `3uxNepDbmkDNq6JhRja5Z8QwbTrfmkKP8AKZV5chYDGG` |
| Kamino program      | `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD`  |
| Kamino USDC Reserve | `d4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q`  |
| USDC mint           | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` |

---

## Deployed program (Devnet)

| Network | Main Aegis Program ID                           | Mock Lending Program ID                         |
| ------- | ----------------------------------------------- | ----------------------------------------------- |
| Devnet  | `BRLNV1VXo3g8n8ZFA55nHD93Di22fDeL8BRU5kPxzinz` | `5oaCiRoijFmywSeZaUDd3v51HM5WqUXHgUahcCsMyUXr` |

| Mock Markets        | Address                                         |
| ------------------- | ----------------------------------------------- |
| Mock USDC Mint      | `DZ2gahWdP5jQU4eSh9jKRevfRnRdXYw7fp4UJ7sqyLwu` |
| Mock MarginFi Bank  | `Dwjs445sZZnjRi8ohG5DjWatARn4tjbqsrhmRkC81z1Q` |
| Mock Kamino Reserve | `32EshMjLsmDWZhdMit2u1f4WLGmD66xtfyeT6PMPF8ny` |

Frontend: https://yield-aegis.vercel.app
