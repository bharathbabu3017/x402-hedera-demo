/**
 * Mirror node reads are free and unauthenticated. We use one at listing time to
 * reject payees that don't exist — otherwise the failure surfaces much later,
 * as a confusing settlement error on someone else's first purchase.
 */
export const accountExists = async (
    mirrorNodeUrl: string,
    accountId: string,
): Promise<boolean> => {
    const url = `${mirrorNodeUrl.replace(/\/$/, "")}/api/v1/accounts/${accountId}`;
    try {
        const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
        return res.ok;
    } catch {
        // Network trouble shouldn't block a listing — the price of a false
        // negative here is a seller who can't list at all.
        return true;
    }
};

/**
 * Can this account receive an HTS token? Either it's already associated, or it
 * has unlimited automatic associations (`-1`), in which case the first transfer
 * associates it. Anything else would fail settlement with
 * TOKEN_NOT_ASSOCIATED_TO_ACCOUNT — on a buyer's paid request.
 */
export const canReceiveToken = async (
    mirrorNodeUrl: string,
    accountId: string,
    tokenId: string,
): Promise<boolean> => {
    const base = mirrorNodeUrl.replace(/\/$/, "");
    try {
        const tokens = await fetch(`${base}/api/v1/accounts/${accountId}/tokens?token.id=${tokenId}`, {
            signal: AbortSignal.timeout(8_000),
        });
        if (tokens.ok) {
            const body = (await tokens.json()) as { tokens?: unknown[] };
            if ((body.tokens ?? []).length > 0) return true;
        }
        const account = await fetch(`${base}/api/v1/accounts/${accountId}`, {
            signal: AbortSignal.timeout(8_000),
        });
        if (!account.ok) return false;
        const info = (await account.json()) as { max_automatic_token_associations?: number };
        return info.max_automatic_token_associations === -1;
    } catch {
        // Same trade-off as accountExists: a flaky mirror node shouldn't block listing.
        return true;
    }
};
