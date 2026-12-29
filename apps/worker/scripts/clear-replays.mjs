const REPLAY_BUCKET_NAME = process.env.REPLAY_BUCKET_NAME || "the-sea-of-mists-replays";
const D1_DATABASE_ID = process.env.D1_DATABASE_ID || "4785c732-f8aa-4312-b465-478a022fc1e3";

function formatApiErrors(errors) {
  if (!Array.isArray(errors) || errors.length === 0) return "unknown Cloudflare API error";
  return errors
    .map((err) => `${err?.code ?? "err"}: ${err?.message ?? "unknown"}`)
    .join("; ");
}

function encodeR2ObjectKey(key) {
  return key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

async function resolveAccountId(headers) {
  let accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (accountId) return accountId;
  const accountsRes = await fetch("https://api.cloudflare.com/client/v4/accounts", {
    method: "GET",
    headers,
  });
  const accountsData = await accountsRes.json();
  if (!accountsRes.ok || !accountsData.success || !accountsData.result?.[0]?.id) {
    throw new Error(
      `Failed to resolve Cloudflare account (HTTP ${accountsRes.status}): ${formatApiErrors(accountsData.errors)}`,
    );
  }
  return accountsData.result[0].id;
}

async function listR2Keys(accountId, headers) {
  const keys = [];
  let cursor;
  for (let page = 0; page < 1000; page++) {
    const params = new URLSearchParams({ per_page: "1000" });
    if (cursor) params.set("cursor", cursor);
    const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
      accountId,
    )}/r2/buckets/${encodeURIComponent(REPLAY_BUCKET_NAME)}/objects?${params.toString()}`;
    const res = await fetch(url, { method: "GET", headers });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(
        `Failed to list R2 objects in '${REPLAY_BUCKET_NAME}' (HTTP ${res.status}): ${formatApiErrors(data.errors)}`,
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
    const nextCursor = data.result_info?.cursor ?? data.result?.cursor;
    const isTruncated = Boolean(data.result_info?.is_truncated) || Boolean(data.result?.truncated);
    if (!isTruncated || !nextCursor) break;
    cursor = nextCursor;
  }
  return keys;
}

async function runD1Query(accountId, sql, headers) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
    accountId,
  )}/d1/database/${encodeURIComponent(D1_DATABASE_ID)}/query`;
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ sql }),
  });
  const data = await res.json();
  if (!res.ok || !data.success || !Array.isArray(data.result) || !data.result[0]) {
    throw new Error(
      `Failed to execute D1 query '${sql}' (HTTP ${res.status}): ${formatApiErrors(data.errors)}`,
    );
  }
  return data.result[0];
}

async function main() {
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;
  if (!apiToken) {
    throw new Error("CLOUDFLARE_API_TOKEN is required to clear historical replays");
  }

  const headers = {
    Authorization: `Bearer ${apiToken}`,
    "Content-Type": "application/json",
  };
  const accountId = await resolveAccountId(headers);

  const keys = await listR2Keys(accountId, headers);
  let r2Deleted = 0;
  for (const key of keys) {
    const deleteUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
      accountId,
    )}/r2/buckets/${encodeURIComponent(REPLAY_BUCKET_NAME)}/objects/${encodeR2ObjectKey(key)}`;
    const delRes = await fetch(deleteUrl, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${apiToken}` },
    });
    if (!delRes.ok && delRes.status !== 404) {
      let detail = `HTTP ${delRes.status}`;
      try {
        const errData = await delRes.json();
        detail = `${detail}: ${formatApiErrors(errData.errors)}`;
      } catch {
        // ignore non-JSON body
      }
      throw new Error(`Failed to delete R2 object '${key}' (${detail})`);
    }
    r2Deleted += 1;
  }

  const blobsDel = await runD1Query(accountId, "DELETE FROM replay_blobs;", headers);
  const matchesDel = await runD1Query(accountId, "DELETE FROM matches;", headers);

  const remainingKeys = await listR2Keys(accountId, headers);
  const blobsCheck = await runD1Query(
    accountId,
    "SELECT COUNT(*) AS count FROM replay_blobs;",
    headers,
  );
  const matchesCheck = await runD1Query(
    accountId,
    "SELECT COUNT(*) AS count FROM matches;",
    headers,
  );

  console.log(
    JSON.stringify(
      {
        action: "clear-replays",
        bucket: REPLAY_BUCKET_NAME,
        database_id: D1_DATABASE_ID,
        r2_deleted: r2Deleted,
        replay_blobs_deleted: blobsDel.meta?.changes ?? 0,
        matches_deleted: matchesDel.meta?.changes ?? 0,
        remaining_r2_objects: remainingKeys.length,
        remaining_replay_blobs: Number(blobsCheck.results?.[0]?.count ?? 0),
        remaining_matches: Number(matchesCheck.results?.[0]?.count ?? 0),
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
