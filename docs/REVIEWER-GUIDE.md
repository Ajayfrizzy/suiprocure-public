# Reviewer guide

## Verify the Testnet deployment

Network: Sui Testnet. The original package is the stable identity for Seal encryption; V2 supplies the current executable policy and commercial functions.

| Reference | Value |
| --- | --- |
| Original package | `0x6d686696497ba48b2daca629fc21c6c57595dff48ee40849212e189eff35fcfd` |
| V2 package | `0xb7c2c0f1ee98b8d5fe464f7d6719cac6dc6d82242371fe2bedc770124e902c0c` |
| Replacement agreement | `0x51e9411ff0f5ba22d157942139ae01967c9009ae4a8b5f0ed00d5c12cc4433dc` |

- [Package upgrade](https://suiscan.xyz/testnet/tx/6pS83VJ9hoNYaYv9tU2Vdmid8FKi3UPgeNzRu8UXRmbH) — checkpoint 415119638.
- [Agreement ratification](https://suiscan.xyz/testnet/tx/3DnymCCS4caSf4RJv17sjK1fw2shxwCAR46PQUj7F2zk).
- [Supplier settlement offer](https://suiscan.xyz/testnet/tx/7pFRYT9qRyCLsBqmF9rkkohxTyiwtHXtfDkj8wtFVz2G) — checkpoint 415507703.
- Walrus certification: checkpoint 415628085; Seal revocation: 415629526; escrow funding: 415629846.

The checkpoints describe recorded demonstration events, not the current balance or availability of the underlying objects.

## Run locally

Complete the build steps in the [README](../README.md). Provision an isolated PostgreSQL 16 database and set `DATABASE_URL` privately in the API shell.

```sh
pnpm --filter @suiprocure/api exec prisma migrate deploy
pnpm dev:api
```

In another terminal, from the repository root:

```sh
pnpm dev:web
```

Open http://localhost:3000. API defaults to 127.0.0.1:4000. Open `/verify`, choose Version 2 and paste the agreement transaction digest above. Verification reads public Testnet data without a signing wallet. Database readiness is available at `/health/ready`.

The public source intentionally excludes operator credentials, wallet keys and the private demonstration database. Commercial write workflows require a configured Testnet registry, authorized organization wallets, qualification policies, the appropriate package IDs and matching Seal profiles. See [registry configuration](../apps/api/src/registry.ts), [qualification configuration](../apps/api/src/qualificationRegistry.ts), and [Seal profiles](../packages/contracts/src/sealProfiles.ts). Do not use Mainnet or reuse production credentials.

### Optional AI

On a supported Mac with Apple Intelligence provisioned:

```sh
swiftc -parse-as-library apps/api/scripts/local-adviser.swift -o /tmp/suiprocure-adviser
export SUIPROCURE_LOCAL_ADVISER=/tmp/suiprocure-adviser
node apps/api/scripts/review-local-adviser.mjs
```

The last command tests genuine generation against the built API. The hosted Ollama adapter is included, but its live recommendation-content acceptance was not completed. Rule-based findings remain separate from generated advice.

## Source map

| Path | Responsibility |
| --- | --- |
| [move/suiprocure](../move/suiprocure) | Move modules and contract tests |
| [apps/api](../apps/api) | Identity, procurement, evidence, financial operations and independent verification |
| [apps/web](../apps/web) | Wallet-connected role workspaces |
| [packages/contracts](../packages/contracts) | Shared codecs, evidence and network profiles |

Run `sui move test` from `move/suiprocure` using a compatible Sui CLI. The additional film-specific ten-crate exercise and private recordings are not included in the release. The verifier reports unknown when evidence is insufficient; neither a chain receipt nor a ciphertext digest proves physical delivery on its own.
