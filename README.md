<p align="center"><img src="assets/logo.png" alt="SuiProcure logo" width="112"></p>

# SuiProcure

**From purchase to payment.** A verified procurement and delivery network built for CLAY Hackathon III (Lofi × Sui).

[Watch the 4:20 demo](https://youtu.be/iahunMyQgVA) · [Reviewer guide](docs/REVIEWER-GUIDE.md) · [MIT license](LICENSE)

## The problem

Purchase orders, delivery evidence and payments often live in disconnected systems. When goods are disputed, neither party has a reliable shared record.

SuiProcure connects the commercial agreement, authorized participants, evidence and settlement in one verifiable workflow.

## What it does

- **Procurement:** supplier qualifications, RFQs, quotation comparison, bilateral agreements and source-grounded AI recommendations.
- **Governance:** wallet authentication, organizational authority, scoped grants and conflict-aware arbitration panels.
- **Fulfillment:** carrier custody, independent receipt and inspection, partial acceptance, reinspection and amendments.
- **Payments:** SUI escrow, undisputed payouts, protected dispute reserves and rule-bound settlement.
- **Verification:** independent transaction checks, versioned evidence manifests and portable reports.

## Why Sui?

| Technology | Role |
| --- | --- |
| Sui Move | Shared objects and enforceable authorization, commercial commitments, delivery and financial transitions. |
| Walrus | Certified storage of encrypted commercial evidence, separate from on-chain commitments. |
| Seal | Version-specific decryption policies, grants and revocations. New demonstration evidence uses the decentralized 3-of-5 Testnet committee. |
| AI | Advisory review suggestions from bounded, source-linked observations. No autonomous financial actions. |

```mermaid
flowchart LR
    U[Buyer / Supplier / Carrier / Inspector] --> W[Next.js wallet interface]
    W --> A[Fastify API]
    A --> P[(PostgreSQL)]
    A --> I[Local AI adviser]
    W --> S[Sui Move contracts]
    W --> B[Walrus ciphertext]
    W --> K[Seal key release]
    K --> S
    A --> S
```

## Demonstration results

- **Live Testnet:** organization activation, commercial ratification, Walrus certification, authorized Seal retrieval, outsider denial, revocation and funding of 10,000,000 MIST in escrow.
- **Local:** genuine Apple Foundation Models inference; delivery, inspection, dispute voting and settlement tested using synthetic data and the Move test environment.
- **Simulation outcome:** ten crates, eight accepted and two contested; 9,000,000 MIST paid to the supplier and 1,000,000 MIST refunded to the buyer.

The film labels the local simulation from 2:40. The settlement amounts are not claimed as live Testnet transfers. There is no public hosted application for this submission.

## Build and test

Use Node.js 22 and pnpm 10.20.0.

```sh
pnpm install --frozen-lockfile
pnpm db:generate
pnpm build
pnpm test
```

The submission source passed all three builds and 99 default tests; nine opt-in API integration tests were skipped. The Move suite separately passed 92 tests locally.

See the [reviewer guide](docs/REVIEWER-GUIDE.md) for independent Testnet verification, local configuration and the source layout.

## License

MIT. Built by Ajao Oluwaseun.
