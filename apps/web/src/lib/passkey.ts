import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import type { ShipBlueprintConfig, UserProfile } from "@som/protocol";
import { api } from "./api";

export async function registerPasskeyFlow(params: {
  displayName?: string;
  deviceName?: string;
  importBlueprints?: Array<{ name: string; tp_budget: number; ships: ShipBlueprintConfig[] }>;
}): Promise<UserProfile> {
  const { challenge_id, options } = await api.passkeyRegisterOptions(params.displayName);
  const response = await startRegistration({
    optionsJSON: options as unknown as Parameters<typeof startRegistration>[0]["optionsJSON"],
  });
  const { user } = await api.passkeyRegisterVerify({
    challenge_id,
    response,
    display_name: params.displayName,
    device_name: params.deviceName,
    import_blueprints: params.importBlueprints,
  });
  return user;
}

export async function loginPasskeyFlow(): Promise<UserProfile> {
  const { challenge_id, options } = await api.passkeyLoginOptions();
  const response = await startAuthentication({
    optionsJSON: options as unknown as Parameters<typeof startAuthentication>[0]["optionsJSON"],
  });
  const { user } = await api.passkeyLoginVerify(challenge_id, response);
  return user;
}
