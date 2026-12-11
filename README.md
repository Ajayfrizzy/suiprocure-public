# SuiProcure

Sui Testnet procurement and delivery software. The Move package implements organization authority, commercial terms, evidence policy, escrow and dispute resolution. The API and web application support fictional demonstration organizations.

Use Node 22 and pnpm 10.20.0. Run pnpm install --frozen-lockfile, pnpm --filter @suiprocure/api db:generate and pnpm build. Supply your own isolated development database and environment configuration.
