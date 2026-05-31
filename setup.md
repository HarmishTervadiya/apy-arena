# Aegis Setup and Testing Guide

This document covers how to set up, run, and manually test the Aegis backend. For the full project overview see [README.md](./README.md).

---

## 1. Smart Contract (Anchor)

### Prerequisites

- Rust (stable toolchain — see `anchor/rust-toolchain.toml`)
- Solana CLI configured for devnet (`solana config set --url devnet`)
- Anchor CLI 0.32.1 (`cargo install --git https://github.com/coral-xyz/anchor anchor-cli --tag v0.32.1`)
- Node.js 18+ and Yarn (for the Anchor test runner)

### Build

The Aegis program must be compiled with the `mock-cpi` feature flag for devnet. This swaps the byte offsets used to read MarginFi/Kamino account data from their Mainnet struct layouts to the mock lending program's simpler layout.

```bash
cd anchor
anchor build -- --features mock-cpi
```

### Deploy to Devnet

```bash
anchor deploy --provider.cluster devnet
```

Note the deployed Program ID. It should match what is already in `Anchor.toml` and in `server/.env` as `PROGRAM_ID`.

### Run Tests

With the local validator running:

```bash
# Export required Anchor environment variables
export ANCHOR_PROVIDER_URL="http://127.0.0.1:8899"
export ANCHOR_WALLET="~/.config/solana/id.json"

# Run all unit tests
anchor test --skip-deploy

# Run E2E CPI routing tests (requires mock accounts to be initialized first)
yarn test:e2e:cpi
```

The test suite covers:
- Vault initialization and USDC deposit
- Trigger set, cancel, and execute lifecycle
- `execute_trigger` security: reverts with `InvalidAccountOwner` if a fake protocol account is passed
- `execute_trigger` reverts with `ConditionNotMet` when threshold is not crossed
- Full CPI routing end-to-end: Idle → MarginFi → Kamino → Idle

---

## 2. Mock Lending Program

The mock lending program simulates MarginFi and Kamino on Devnet with controllable utilization values.

```bash
cd mock-lending
anchor build
anchor deploy --provider.cluster devnet
```

Note the deployed program ID and add it to both env files:

```env
# server/.env and client/.env
MOCK_PROGRAM_ID=YourMockProgramIdHere
```

---

## 3. Backend Server (Indexer & API)

### Prerequisites

- [Bun](https://bun.sh) runtime (v1.0+)
- PostgreSQL database (local or hosted, e.g. Supabase, Neon)
- A funded Solana devnet keypair for the crank wallet

### Setup

```bash
cd server
bun install
cp .env.example .env
```

Edit `.env` with your values:

```env
DATABASE_URL=postgresql://user:password@localhost:5432/aegis
RPC_URL=https://api.devnet.solana.com
PROGRAM_ID=BRLNV1VXo3g8n8ZFA55nHD93Di22fDeL8BRU5kPxzinz
CRANK_KEYPAIR_PATH=./crank-keypair.json
JWT_SECRET=a_long_random_string_change_in_production
ADMIN_SECRET=your_admin_secret_here
PORT=3001
POLL_INTERVAL_SECONDS=15
```

### Database setup

Run Prisma migrations to create all tables:

```bash
bunx prisma migrate deploy
```

### Initialize mock markets (one-time)

This creates the mock MarginFi and Kamino market accounts on Devnet and mints mock USDC:

```bash
bun run init-mock-markets
```

Copy the printed pubkeys into your env files:

```env
MOCK_MARGINFI_MARKET=PubkeyHere
MOCK_KAMINO_MARKET=PubkeyHere
```

### Start the server

```bash
bun run dev
```

The server starts on `http://localhost:3001`. It immediately begins polling protocol state and evaluating active triggers every `POLL_INTERVAL_SECONDS` seconds.

To also start the mock utilization fluctuation service (randomizes utilization every 15s to trigger automations):

```bash
bun run start
```

This runs both the server and `fluctuate.ts` concurrently via `concurrently`.

---

## 4. Frontend (Client)

### Prerequisites

- Node.js 18+ or Bun

### Setup

```bash
cd client
npm install       # or: bun install
cp .env.example .env
```

Edit `.env`:

```env
VITE_BACKEND_URL=http://localhost:3001
VITE_RPC_URL=https://api.devnet.solana.com
VITE_PROGRAM_ID=BRLNV1VXo3g8n8ZFA55nHD93Di22fDeL8BRU5kPxzinz
VITE_MARGINFI_BANK=Dwjs445sZZnjRi8ohG5DjWatARn4tjbqsrhmRkC81z1Q
VITE_KAMINO_RESERVE=32EshMjLsmDWZhdMit2u1f4WLGmD66xtfyeT6PMPF8ny
```

```bash
npm run dev       # or: bun run dev
```

Frontend runs at `http://localhost:5173`.

---

## 5. Testing the API

All public endpoints can be tested without authentication.

### Check System Health (Public)

```bash
curl -s http://localhost:3001/api/health | jq
```

Expected response includes MarginFi/Kamino utilization, APY estimates, and the global `projectYield` (platform lifetime yield in micro-USDC):

```json
{
  "success": true,
  "data": {
    "marginfi": { "utilizationBps": 4500, "utilizationPct": 45.0, "apyBps": 281 },
    "kamino":   { "utilizationBps": 7200, "utilizationPct": 72.0, "apyBps": 950 },
    "lastPollAt": "2026-05-31T08:00:00.000Z",
    "projectYield": 353481
  }
}
```

### Check Active Triggers (Public)

```bash
curl -s http://localhost:3001/api/triggers | jq
```

### Get Trigger for a Specific Wallet (Public)

```bash
curl -s "http://localhost:3001/api/triggers/HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH" | jq
```

### Get Execution History (Public, paginated)

```bash
# All executions
curl -s "http://localhost:3001/api/executions?limit=10" | jq

# Filter by wallet
curl -s "http://localhost:3001/api/executions?wallet=HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH&limit=10" | jq
```

### Check Server Status (Public)

```bash
curl -s http://localhost:3001/api/status | jq
```

### Manually Crank the Indexer (Admin Protected)

Forces the indexer to poll state and evaluate triggers immediately. Replace `your_secret_here` with your actual `ADMIN_SECRET`.

```bash
curl -s -X POST http://localhost:3001/api/crank \
  -H "x-admin-secret: your_secret_here" | jq
```

### Mint Mock USDC (Devnet Only)

```bash
curl -s -X POST http://localhost:3001/api/mint-usdc \
  -H "Content-Type: application/json" \
  -d '{"address": "YourWalletAddressHere"}' | jq
```

### Wallet Authentication Flow

```bash
# 1. Get a nonce (challenge message) for your wallet
curl -s "http://localhost:3001/auth/nonce?wallet=HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH" | jq

# 2. Sign the returned message string with your wallet, then verify
curl -s -X POST http://localhost:3001/auth/verify \
  -H "Content-Type: application/json" \
  -d '{"wallet": "HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH", "signature": "base58EncodedSignatureHere"}' \
  -c cookies.txt | jq

# 3. Use the session cookie for authenticated requests
curl -s http://localhost:3001/api/me -b cookies.txt | jq
curl -s http://localhost:3001/api/me/executions -b cookies.txt | jq
