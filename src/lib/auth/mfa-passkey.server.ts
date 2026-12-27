/**
 * WebAuthn ceremonies for a passkey. The public key is what we keep.
 * User verification is required: a PIN or biometric, not a bare tap.
 */
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type {
  AuthenticationResponseJSON,
  AuthenticatorTransportFuture,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { isValidSignCount } from "./passkey-signin-core.ts";

export function passkeyRelyingParty(origin: string): { rpID: string; origin: string } {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new Error("A passkey needs https, or this computer's localhost.");
  }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1";
  const secure = url.protocol === "https:" || (url.protocol === "http:" && loopback);
  if (!secure || url.username || url.password) throw new Error("A passkey needs https, or this computer's localhost.");
  return { rpID: url.hostname, origin: url.origin };
}

function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function bytes(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, "base64url"));
}

function transports(raw: string): AuthenticatorTransportFuture[] | undefined {
  const list = raw.split(",").map((part) => part.trim()).filter(Boolean);
  return list.length ? (list as AuthenticatorTransportFuture[]) : undefined;
}

export async function registrationOptions(input: {
  rpID: string;
  userId: string;
  email: string;
  exclude: { id: string; transports: string }[];
}) {
  return generateRegistrationOptions({
    rpName: "CROK",
    rpID: input.rpID,
    userName: input.email || input.userId,
    userID: new TextEncoder().encode(input.userId),
    userDisplayName: input.email || "CROK",
    attestationType: "none",
    authenticatorSelection: {
      residentKey: "preferred",
      userVerification: "required",
    },
    excludeCredentials: input.exclude.map((cred) => ({ id: cred.id, transports: transports(cred.transports) })),
  });
}

export async function authenticationOptions(input: {
  rpID: string;
  allow?: { id: string; transports?: string }[];
}) {
  const allowCredentials = input.allow?.length
    ? input.allow.map((cred) => {
        const list = cred.transports ? transports(cred.transports) : undefined;
        return list ? { id: cred.id, transports: list } : { id: cred.id };
      })
    : undefined;
  return generateAuthenticationOptions({
    rpID: input.rpID,
    userVerification: "required",
    ...(allowCredentials ? { allowCredentials } : {}),
  });
}

export async function checkRegistration(input: {
  response: RegistrationResponseJSON;
  expectedChallenge: string;
  expectedOrigin: string[];
  expectedRPID: string;
}): Promise<{ id: string; publicKey: string; counter: number; transports: string }> {
  const verified = await verifyRegistrationResponse({
    response: input.response,
    expectedChallenge: input.expectedChallenge,
    expectedOrigin: input.expectedOrigin,
    expectedRPID: input.expectedRPID,
    requireUserVerification: true,
  });
  if (!verified.verified) throw new Error("That passkey was not accepted.");
  const cred = verified.registrationInfo.credential;
  const fromResponse = input.response.response.transports ?? [];
  return {
    id: cred.id,
    publicKey: b64(cred.publicKey),
    counter: cred.counter,
    transports: fromResponse.join(","),
  };
}

export async function checkAuthentication(input: {
  response: AuthenticationResponseJSON;
  expectedChallenge: string;
  expectedOrigin: string[];
  expectedRPID: string;
  credential: { id: string; publicKey: string; counter: number; transports: string };
}): Promise<{ id: string; counter: number }> {
  const verified = await verifyAuthenticationResponse({
    response: input.response,
    expectedChallenge: input.expectedChallenge,
    expectedOrigin: input.expectedOrigin,
    expectedRPID: input.expectedRPID,
    requireUserVerification: true,
    credential: {
      id: input.credential.id,
      publicKey: new Uint8Array(bytes(input.credential.publicKey)),
      counter: input.credential.counter,
      transports: transports(input.credential.transports),
    },
  });
  if (!verified.verified) throw new Error("That passkey was not accepted.");
  const newCounter = verified.authenticationInfo.newCounter;
  if (!isValidSignCount(input.credential.counter, newCounter)) {
    throw new Error("That passkey was not accepted.");
  }
  return { id: verified.authenticationInfo.credentialID, counter: newCounter };
}
