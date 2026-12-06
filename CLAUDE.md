# x402 Agent Marketplace

Agents discover and pay other agents per call, settled on Hedera testnet over x402.

- `npm test`, `npm run typecheck`, `npm test -w web` must all pass before committing.
- The gateway (`src/`) must never hold a key that can move funds. The only funded signer is the buying agent (`buyer/`, `src/core/buyer.ts`).
- Middleware order in `src/server/app.ts` is load-bearing: pre-validation → recorder → paywall → handler.
- Commits: conventional style (`feat:`, `fix:`, `docs:`), authored by the repo owner only — no AI co-author trailers.

## Hedera documentation

For Hedera development, use the `hedera-docs` MCP server (https://docs.hedera.com/mcp) instead of answering from memory. Hedera SDKs, APIs, and network behavior change between releases, so confirm classes, methods, and endpoints in the docs before you use them.

- Use `search_hedera` to find the pages that cover a question.
- Use `query_docs_filesystem_hedera` to read a full page before writing code from it. A page at `/some/page` is available at `/some/page.mdx`. Query the OpenAPI specs under `/openapi/` with `jq`.
- Before starting Hedera development work, read the `hedera` skill resource (`mintlify://skills/hedera`) from the server. If you can't read MCP resources, fetch https://docs.hedera.com/skill.md instead.
- If a docs page is incorrect or out of date, report it with `submit_feedback`.

Conventions: import the SDK from `@hiero-ledger/sdk` (or the re-exports in `@x402/hedera`), write "HBAR" uppercase and singular, "tinybars" lowercase, network names lowercase ("Hedera testnet"), and don't call Hedera a blockchain.
