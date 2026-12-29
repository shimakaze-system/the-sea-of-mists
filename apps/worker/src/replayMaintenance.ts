export const REPLAY_BUCKET_NAME = "the-sea-of-mists-replays";
export const D1_DATABASE_ID = "4785c732-f8aa-4312-b465-478a022fc1e3";

interface CloudflareApiResponse<T> {
  success: boolean;
  errors?: Array<{ code?: number; message?: string }>;
  result?: T;
  result_info?: {
    cursor?: string;
    is_truncated?: boolean;
  };
}

interface R2ObjectEntry {
  key?: string;
}

interface D1QueryResultRow {
  count?: number;
}

interface D1QueryResult {
  success?: boolean;
  results?: D1QueryResultRow[];
  meta?: {
    changes?: number;
  };
}

export interface ClearReplaysOptions {
  apiToken: string;
  accountId?: string;
  bucketName?: string;
  databaseId?: string;
  fetchFn?: typeof fetch;
}

export interface ClearReplaysSummary {
  accountId: string;
  bucketName: string;
  databaseId: string;
  r2Deleted: number;
  replayBlobsDeleted: number;
  matchesDeleted: number;
  remainingR2Objects: number;
  remainingReplayBlobs: number;
  remainingMatches: number;
}

function formatApiErrors(errors?: Array<{ code?: number; message?: string }>): string {
  if (!errors || errors.length === 0) return "unknown Cloudflare API error";
  return errors
    .map((err) => `${err?.code ?? "err"}: ${err?.message ?? "unknown"}`)
    .join("; ");
}

export function encodeR2ObjectKey(key: string): string {
  return key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

async function resolveAccountId(
  headers: Record<string, string>,
  fetchFn: typeof fetch,
  explicitAccountId?: string,
): Promise<string> {
  if (explicitAccountId) return explicitAccountId;
  const accountsRes = await fetchFn("https://api.cloudflare.com/client/v4/accounts", {
    method: "GET",
    headers,
  });
  const accountsData = (await accountsRes.json()) as CloudflareApiResponse<Array<{ id?: string }>>;
  if (!accountsRes.ok || !accountsData.success || !accountsData.result?.[0]?.id) {
    throw new Error(
      `Failed to resolve Cloudflare account (HTTP ${accountsRes.status}): ${formatApiErrors(accountsData.errors)}`,
    );
  }
  return accountsData.result[0].id;
}

async function listR2Keys(
  accountId: string,
  bucketName: string,
  headers: Record<string, string>,
  fetchFn: typeof fetch,
): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < 1000; page++) {
    const params = new URLSearchParams({ per_page: "1000" });
    if (cursor) params.set("cursor", cursor);
    const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
      accountId,
    )}/r2/buckets/${encodeURIComponent(bucketName)}/objects?${params.toString()}`;
    const res = await fetchFn(url, { method: "GET", headers });
    const data = (await res.json()) as CloudflareApiResponse<
      R2ObjectEntry[] | { objects?: R2ObjectEntry[]; truncated?: boolean; cursor?: string }
    >;
    if (!res.ok || !data.success) {
      throw new Error(
        `Failed to list R2 objects in '${bucketName}' (HTTP ${res.status}): ${formatApiErrors(data.errors)}`,
      );
    }

    const items = Array.isArray(data.result)
      ? data.result
      : Array.isArray(data.result?.objects)
        ? data.result.objects
        : [];
    for (const item of items) {
      if (typeof item?.key === "string" && item.key.length > 0) {
        keys.push(item.key);
      }
    }

    const nextCursor =
      data.result_info?.cursor ?? (!Array.isArray(data.result) ? data.result?.cursor : undefined);
    const isTruncated =
      Boolean(data.result_info?.is_truncated) ||
      (!Array.isArray(data.result) && Boolean(data.result?.truncated));
    if (!isTruncated || !nextCursor) {
      break;
    }
    cursor = nextCursor;
  }

  return keys;
}

async function runD1Query(
  accountId: string,
  databaseId: string,
  sql: string,
  headers: Record<string, string>,
  fetchFn: typeof fetch,
): Promise<D1QueryResult> {
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
    accountId,
  )}/d1/database/${encodeURIComponent(databaseId)}/query`;
  const res = await fetchFn(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ sql }),
  });
  const data = (await res.json()) as CloudflareApiResponse<D1QueryResult[]>;
  if (!res.ok || !data.success || !Array.isArray(data.result) || !data.result[0]) {
    throw new Error(
      `Failed to execute D1 query '${sql}' (HTTP ${res.status}): ${formatApiErrors(data.errors)}`,
    );
  }
  return data.result[0];
}

export async function clearAllHistoricalReplays({
  apiToken,
  accountId,
  bucketName = REPLAY_BUCKET_NAME,
  databaseId = D1_DATABASE_ID,
  fetchFn = fetch,
}: ClearReplaysOptions): Promise<ClearReplaysSummary> {
  if (!apiToken) {
    throw new Error("CLOUDFLARE_API_TOKEN is required to clear historical replays");
  }

  const headers = {
    Authorization: `Bearer ${apiToken}`,
    "Content-Type": "application/json",
  };
  const resolvedAccountId = await resolveAccountId(headers, fetchFn, accountId);

  // 1. Delete all objects in R2 replay bucket.
  const keys = await listR2Keys(resolvedAccountId, bucketName, headers, fetchFn);
  let r2Deleted = 0;
  for (const key of keys) {
    const deleteUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
      resolvedAccountId,
    )}/r2/buckets/${encodeURIComponent(bucketName)}/objects/${encodeR2ObjectKey(key)}`;
    const delRes = await fetchFn(deleteUrl, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${apiToken}` },
    });
    if (!delRes.ok && delRes.status !== 404) {
      let detail = `HTTP ${delRes.status}`;
      try {
        const errData = (await delRes.json()) as CloudflareApiResponse<unknown>;
        detail = `${detail}: ${formatApiErrors(errData.errors)}`;
      } catch {
        // non-JSON response
      }
      throw new Error(`Failed to delete R2 object '${key}' (${detail})`);
    }
    r2Deleted += 1;
  }

  // 2. Delete replay_blobs and matches rows in D1 (preserving users, passkeys, sessions, blueprints).
  const blobsDel = await runD1Query(
    resolvedAccountId,
    databaseId,
    "DELETE FROM replay_blobs;",
    headers,
    fetchFn,
  );
  const matchesDel = await runD1Query(
    resolvedAccountId,
    databaseId,
    "DELETE FROM matches;",
    headers,
    fetchFn,
  );

  // 3. Verify zero remaining replays across R2 and D1.
  const remainingKeys = await listR2Keys(resolvedAccountId, bucketName, headers, fetchFn);
  const blobsCheck = await runD1Query(
    resolvedAccountId,
    databaseId,
    "SELECT COUNT(*) AS count FROM replay_blobs;",
    headers,
    fetchFn,
  );
  const matchesCheck = await runD1Query(
    resolvedAccountId,
    databaseId,
    "SELECT COUNT(*) AS count FROM matches;",
    headers,
    fetchFn,
  );

  return {
    accountId: resolvedAccountId,
    bucketName,
    databaseId,
    r2Deleted,
    replayBlobsDeleted: blobsDel.meta?.changes ?? 0,
    matchesDeleted: matchesDel.meta?.changes ?? 0,
    remainingR2Objects: remainingKeys.length,
    remainingReplayBlobs: Number(blobsCheck.results?.[0]?.count ?? 0),
    remainingMatches: Number(matchesCheck.results?.[0]?.count ?? 0),
  };
}
