import webpush from "web-push";
import { publicCallPush, readVapid, type CallPushPayload, type PushDeviceRow } from "@/lib/call-phone-ring-core";

/** Send one payload. A dead subscription comes back so the caller can drop it. */
export async function deliverPush(
  env: Record<string, string | undefined>,
  devices: readonly PushDeviceRow[],
  payload: CallPushPayload,
  urgency: "high" | "normal",
): Promise<{ gone: string[] }> {
  const vapid = readVapid(env);
  if (!vapid || devices.length === 0) return { gone: [] };
  const body = publicCallPush(payload);
  try {
    webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  } catch {
    return { gone: [] };
  }
  const topic = body.tag.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || "crok-call";
  const gone: string[] = [];
  for (const device of devices) {
    try {
      await webpush.sendNotification(
        { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.authKey } },
        JSON.stringify(body),
        { TTL: body.kind === "call" ? 60 : 3600, urgency, topic },
      );
    } catch (err) {
      const status = typeof err === "object" && err && "statusCode" in err ? Number((err as { statusCode?: number }).statusCode) : 0;
      if (status === 404 || status === 410) gone.push(device.endpoint);
    }
  }
  return { gone };
}
