import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { careersRoute } from "./careers-core.ts";
import {
  GATED_API_PATHS,
  MACHINE_API_PATHS,
  PUBLIC_CAREERS_PATHS,
  classifyIngress,
  decideRemoteGate,
  ingressSecretsEqual,
  ipInOfficeCidrs,
  isMachinePath,
  isPublicCareersPath,
  isRemoteGateExempt,
  parseGateMode,
  parseOfficeCidrs,
  readIngressView,
} from "./ingress-core.ts";

const SECRET = "ab".repeat(32);
const APP = "app.example.test";
const CAREERS = "careers.example.test";

describe("ingress classification", () => {
  it("accepts a matching LAN secret and rejects a missing or invalid one", () => {
    assert.equal(ingressSecretsEqual(SECRET, SECRET), true);
    assert.equal(ingressSecretsEqual("nope", SECRET), false);
    assert.equal(ingressSecretsEqual("", SECRET), false);
    assert.equal(ingressSecretsEqual(SECRET, ""), false);
    assert.equal(ingressSecretsEqual("", ""), false);
    assert.equal(ingressSecretsEqual("CHANGE_ME", "CHANGE_ME"), true);
    assert.equal(
      classifyIngress({ presentedSecret: SECRET, expectedSecret: SECRET, cfRay: "", cfConnectingIp: "" }),
      "lan",
    );
    assert.equal(
      classifyIngress({ presentedSecret: "nope", expectedSecret: SECRET, cfRay: "", cfConnectingIp: "" }),
      "unknown",
    );
    assert.equal(
      classifyIngress({ presentedSecret: "", expectedSecret: SECRET, cfRay: "", cfConnectingIp: "" }),
      "unknown",
    );
    assert.equal(
      classifyIngress({ presentedSecret: SECRET, expectedSecret: "CHANGE_ME", cfRay: "", cfConnectingIp: "" }),
      "unknown",
    );
  });

  it("treats a secret on a Cloudflare request as a spoofed tunnel header", () => {
    assert.equal(
      classifyIngress({ presentedSecret: SECRET, expectedSecret: SECRET, cfRay: "ray-1", cfConnectingIp: "" }),
      "tunnel",
    );
    assert.equal(
      classifyIngress({ presentedSecret: SECRET, expectedSecret: SECRET, cfRay: "", cfConnectingIp: "203.0.113.8" }),
      "tunnel",
    );
    assert.equal(
      classifyIngress({ presentedSecret: "nope", expectedSecret: SECRET, cfRay: "ray-1", cfConnectingIp: "" }),
      "tunnel",
    );
    assert.equal(
      classifyIngress({ presentedSecret: "", expectedSecret: "", cfRay: "ray-1", cfConnectingIp: "203.0.113.8" }),
      "tunnel",
    );
  });
});

describe("office CIDR override", () => {
  const cidrs = parseOfficeCidrs("203.0.113.0/24, " + ["192", "168", "1", "10"].join("."));

  it("matches an address inside the list and ignores junk", () => {
    assert.equal(ipInOfficeCidrs("203.0.113.1", cidrs), true);
    assert.equal(ipInOfficeCidrs("203.0.113.255", cidrs), true);
    assert.equal(ipInOfficeCidrs("203.0.113.0", cidrs), true);
    assert.equal(ipInOfficeCidrs(["192", "168", "1", "10"].join("."), cidrs), true);
    assert.equal(ipInOfficeCidrs("198.51.100.11", cidrs), false);
    assert.equal(ipInOfficeCidrs("203.0.114.1", cidrs), false);
    assert.equal(parseOfficeCidrs("").length, 0);
    assert.equal(parseOfficeCidrs("not-a-cidr, 203.0.113.1/33, 10.0.0.1/24").length, 1);
    assert.equal(parseOfficeCidrs("203.0.113.001").length, 0);
  });

  it("lets a tunnel address in the list count as office, and leaves unknown remote", () => {
    const headers = new Headers({ "cf-connecting-ip": "203.0.113.20", "cf-ray": "ray-9" });
    const inside = readIngressView(headers, "127.0.0.1", {
      CROK_OFFICE_CIDRS: "203.0.113.0/24",
      CROK_REMOTE_GATE: "enforce",
    });
    assert.equal(inside.ingress, "tunnel");
    assert.equal(inside.place, "office");
    assert.equal(inside.trustedIp, "203.0.113.20");

    const outside = readIngressView(headers, "127.0.0.1", { CROK_OFFICE_CIDRS: ["192", "168", "0", "0"].join(".") + "/24" });
    assert.equal(outside.place, "remote");

    const empty = readIngressView(headers, "127.0.0.1", { CROK_OFFICE_CIDRS: "" });
    assert.equal(empty.place, "remote");

    const unknown = readIngressView(new Headers(), "203.0.113.20", { CROK_OFFICE_CIDRS: "203.0.113.0/24" });
    assert.equal(unknown.ingress, "unknown");
    assert.equal(unknown.place, "remote");
  });
});

describe("gate mode", () => {
  it("defaults to report and only accepts off, report, and enforce", () => {
    assert.deepEqual(parseGateMode(undefined), { mode: "report", invalid: false });
    assert.deepEqual(parseGateMode("  "), { mode: "report", invalid: false });
    assert.deepEqual(parseGateMode("REPORT"), { mode: "report", invalid: false });
    assert.deepEqual(parseGateMode("off"), { mode: "off", invalid: false });
    assert.deepEqual(parseGateMode("enforce"), { mode: "enforce", invalid: false });
    assert.deepEqual(parseGateMode("block"), { mode: "report", invalid: true });
  });

  it("allows office, and refuses remote only in enforce", () => {
    const remote = {
      place: "remote" as const,
      ingress: "tunnel" as const,
      configReady: true,
      jwt: "missing" as const,
      signedIn: true,
      developerFlag: true,
      lookupError: false,
    };
    assert.equal(decideRemoteGate({ ...remote, mode: "off" }).action, "allow");
    assert.equal(decideRemoteGate({ ...remote, mode: "report" }).action, "would_refuse");
    assert.equal(decideRemoteGate({ ...remote, mode: "enforce" }).action, "refuse");
    assert.equal(decideRemoteGate({ ...remote, mode: "enforce", place: "office" }).action, "allow");
  });
});

describe("routes the gate does not change", () => {
  const root = join(import.meta.dirname, "..", "..");

  it("lists every API route as machine or desk", () => {
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (name.endsWith(".ts")) {
          const text = readFileSync(path, "utf8");
          for (const match of text.matchAll(/createFileRoute\(\s*"([^"]+)"/g)) found.push(match[1]!);
        } else {
          try {
            if (readdirSync(path)) walk(path);
          } catch {
            /* file */
          }
        }
      }
    };
    walk(join(root, "src/routes/api"));
    const listed = [...MACHINE_API_PATHS, ...GATED_API_PATHS].sort();
    assert.deepEqual([...found].sort(), listed);
    assert.equal(new Set(listed).size, listed.length);
  });

  it("skips machine routes and the careers host, and still gates the desk", () => {
    const env = { CAREERS_HOST: CAREERS };
    for (const path of MACHINE_API_PATHS) {
      assert.equal(isMachinePath(path), true, path);
      assert.equal(isRemoteGateExempt(path, [APP], env), true, path);
    }
    assert.equal(isRemoteGateExempt("/api/health/", [APP], env), true);
    for (const path of GATED_API_PATHS) {
      const bare = path.endsWith("/$") ? path.slice(0, -2) : path;
      assert.equal(isRemoteGateExempt(bare, [APP], env), false, path);
    }
    assert.equal(isRemoteGateExempt("/api/auth/sign-in/email", [APP], env), false);
    assert.equal(isRemoteGateExempt("/login", [APP], env), false);
    assert.equal(isRemoteGateExempt("/me", [APP], env), false);
    assert.equal(isRemoteGateExempt("/", [APP], env), false);
    assert.equal(isRemoteGateExempt("/jobs", [APP], env), false);
    assert.equal(isRemoteGateExempt("/terms", [APP], env), false);
    for (const path of PUBLIC_CAREERS_PATHS) {
      assert.notEqual(careersRoute(path).kind, "not_found", path);
      assert.equal(isPublicCareersPath(path), true, path);
      assert.equal(isRemoteGateExempt(path, [CAREERS], env), true, path);
    }
    assert.equal(isPublicCareersPath("/login"), false);
    assert.equal(isRemoteGateExempt("/login", [CAREERS], env), true);
    assert.equal(isRemoteGateExempt("/me", [CAREERS], env), true);
  });
});
