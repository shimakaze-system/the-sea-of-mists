export const WORKER_SCRIPT_NAME = "the-sea-of-mists-api";

export const OBSERVABILITY_SCRIPT_SETTINGS = {
  observability: {
    enabled: true,
    head_sampling_rate: 1,
    redact_query_string: true,
    logs: {
      enabled: true,
      head_sampling_rate: 1,
      invocation_logs: true,
      persist: true,
    },
    traces: {
      enabled: true,
      head_sampling_rate: 1,
      persist: true,
    },
    issues: {
      enabled: true,
    },
  },
} as const;

export type ObservabilitySettings = (typeof OBSERVABILITY_SCRIPT_SETTINGS)["observability"];

interface CloudflareApiResponse<T> {
  success: boolean;
  errors?: Array<{ code?: number; message?: string }>;
  result?: T;
}

export interface SyncObservabilityOptions {
  apiToken: string;
  accountId?: string;
  scriptName?: string;
  fetchFn?: typeof fetch;
}

function formatApiErrors(errors?: Array<{ code?: number; message?: string }>): string {
  if (!errors || errors.length === 0) return "unknown Cloudflare API error";
  return errors
    .map((err) => `${err.code ?? "err"}: ${err.message ?? "unknown"}`)
    .join("; ");
}

export async function syncWorkerObservability({
  apiToken,
  accountId,
  scriptName = WORKER_SCRIPT_NAME,
  fetchFn = fetch,
}: SyncObservabilityOptions): Promise<Record<string, unknown>> {
  if (!apiToken) {
    throw new Error("CLOUDFLARE_API_TOKEN is required to sync Worker observability settings");
  }

  const headers = {
    Authorization: `Bearer ${apiToken}`,
    "Content-Type": "application/json",
  };

  let resolvedAccountId = accountId;
  if (!resolvedAccountId) {
    const accountsRes = await fetchFn("https://api.cloudflare.com/client/v4/accounts", {
      method: "GET",
      headers,
    });
    const accountsData = (await accountsRes.json()) as CloudflareApiResponse<
      Array<{ id?: string }>
    >;
    if (!accountsRes.ok || !accountsData.success || !accountsData.result?.[0]?.id) {
      throw new Error(
        `Failed to resolve Cloudflare account (HTTP ${accountsRes.status}): ${formatApiErrors(accountsData.errors)}`,
      );
    }
    resolvedAccountId = accountsData.result[0].id;
  }

  const settingsUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
    resolvedAccountId,
  )}/workers/scripts/${encodeURIComponent(scriptName)}/script-settings`;

  const patchRes = await fetchFn(settingsUrl, {
    method: "PATCH",
    headers,
    body: JSON.stringify(OBSERVABILITY_SCRIPT_SETTINGS),
  });
  const patchData = (await patchRes.json()) as CloudflareApiResponse<{
    observability?: Record<string, unknown>;
  }>;
  if (!patchRes.ok || !patchData.success) {
    throw new Error(
      `Failed to update Worker script-settings (HTTP ${patchRes.status}): ${formatApiErrors(patchData.errors)}`,
    );
  }

  const verifyRes = await fetchFn(settingsUrl, {
    method: "GET",
    headers,
  });
  const verifyData = (await verifyRes.json()) as CloudflareApiResponse<{
    observability?: Record<string, unknown>;
  }>;
  if (!verifyRes.ok || !verifyData.success || !verifyData.result?.observability) {
    throw new Error(
      `Failed to verify Worker observability settings (HTTP ${verifyRes.status}): ${formatApiErrors(verifyData.errors)}`,
    );
  }

  return verifyData.result.observability;
}
