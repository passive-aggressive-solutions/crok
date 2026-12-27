/**
 * Signs a group-call token. Server-only: the API secret stays in this process.
 */
import { AccessToken, TrackSource, TokenVerifier } from "livekit-server-sdk";
import { grantsFor, type PublishSource, type RtcEnv, type TokenOk } from "./rtc-core.ts";

const SOURCE: Record<PublishSource, TrackSource> = {
  camera: TrackSource.CAMERA,
  microphone: TrackSource.MICROPHONE,
  screen_share: TrackSource.SCREEN_SHARE,
  screen_share_audio: TrackSource.SCREEN_SHARE_AUDIO,
};

export async function signGroupToken(env: RtcEnv, name: string, decision: TokenOk): Promise<string> {
  const grant = grantsFor(decision);
  const at = new AccessToken(env.LIVEKIT_API_KEY?.trim(), env.LIVEKIT_API_SECRET?.trim(), {
    identity: decision.userId,
    name: name.slice(0, 80) || "Teammate",
    ttl: decision.ttlSeconds,
    attributes: { role: decision.role },
  });
  at.addGrant({
    roomJoin: grant.roomJoin,
    room: grant.room,
    canPublish: grant.canPublish,
    canSubscribe: grant.canSubscribe,
    canPublishData: grant.canPublishData,
    canUpdateOwnMetadata: grant.canUpdateOwnMetadata,
    roomAdmin: grant.roomAdmin,
    canPublishSources: grant.canPublishSources.map((s) => SOURCE[s]),
  });
  return at.toJwt();
}

export async function readTokenClaims(env: RtcEnv, token: string) {
  const verifier = new TokenVerifier(env.LIVEKIT_API_KEY?.trim() ?? "", env.LIVEKIT_API_SECRET?.trim() ?? "");
  return verifier.verify(token);
}
