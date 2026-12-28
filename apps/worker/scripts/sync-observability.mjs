const WORKER_SCRIPT_NAME = process.env.WORKER_SCRIPT_NAME || "the-sea-of-mists-api";

const OBSERVABILITY_SCRIPT_SETTINGS = {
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
};

function formatApiErrors(errors) {
  if (!Array.isArray(errors) || errors.length === 0) return "unknown Cloudflare API error";
  return errors
    .map((err) => `${err?.code ?? "err"}: ${err?.message ?? "unknown"}`)
    .join("; ");
}

async function main() {
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;
  if (!apiToken) {
    throw new Error("CLOUDFLARE_API_TOKEN is required to sync Worker observability settings");
  }

  const headers = {
    Authorization: `Bearer ${apiToken}`,
    "Content-Type": "application/json",
  };

  let accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!accountId) {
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
    accountId = accountsData.result[0].id;
  }

  const settingsUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
    accountId,
  )}/workers/scripts/${encodeURIComponent(WORKER_SCRIPT_NAME)}/script-settings`;

  const patchRes = await fetch(settingsUrl, {
    method: "PATCH",
    headers,
    body: JSON.stringify(OBSERVABILITY_SCRIPT_SETTINGS),
  });
  const patchData = await patchRes.json();
  if (!patchRes.ok || !patchData.success) {
    throw new Error(
      `Failed to update Worker script-settings (HTTP ${patchRes.status}): ${formatApiErrors(patchData.errors)}`,
    );
  }

  const verifyRes = await fetch(settingsUrl, {
    method: "GET",
    headers,
  });
  const verifyData = await verifyRes.json();
  if (!verifyRes.ok || !verifyData.success || !verifyData.result?.observability) {
    throw new Error(
      `Failed to verify Worker observability settings (HTTP ${verifyRes.status}): ${formatApiErrors(verifyData.errors)}`,
    );
  }

  console.log(
    JSON.stringify(
      {
        script: WORKER_SCRIPT_NAME,
        observability: verifyData.result.observability,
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
