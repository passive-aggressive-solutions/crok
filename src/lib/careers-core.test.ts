import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyRateRules, careersRoute, checkApplication, clientIp, confirmTokenOk, esc, isCareersRequest, jobIsListed,
  sampleCompanyPublic, samplePostPublic,
  clamavScanUrl, jobPostingJsonLd, jsonForScript, methodAllowed, overLimit, parseScanResponse, payText, publicPay, remoteScannerEngaged, scanUrlAllowed, scanUrlRefusal,
  type PublicJob,
} from "./careers-core.ts";
import { RESUME_MAX_BYTES } from "./recruit-ats-core.ts";
import { clamavPreflight } from "../../scripts/config-registry.mjs";

const env = {};
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);

test("only the careers host is the careers site", () => {
  assert.equal(isCareersRequest(["careers.crok.us.com"], env), true);
  assert.equal(isCareersRequest(["CAREERS.crok.us.com:443"], env), true);
  assert.equal(isCareersRequest(["crok.us.com"], env), false);
  assert.equal(isCareersRequest(["preview.vercel.app", null], env), false);
  assert.equal(isCareersRequest(["evilcareers.crok.us.com"], env), false);
  assert.equal(isCareersRequest(["jobs.example.com"], { CAREERS_HOST: "careers.crok.us.com, jobs.example.com" }), true);
});

test("careers host answers only its own paths; app paths are not found", () => {
  assert.deepEqual(careersRoute("/"), { kind: "home" });
  assert.deepEqual(careersRoute("/c/acme"), { kind: "company", slug: "acme" });
  assert.deepEqual(careersRoute("/c/acme/jobs/12/"), { kind: "job", slug: "acme", jobId: 12 });
  for (const p of ["/login", "/api/auth/session", "/api/ice", "/desk", "/_serverFn/abc", "/c/ACME", "/c/a", "/c/acme/jobs/x", "/recruit", "/__grok/manifest.webmanifest"]) {
    assert.equal(careersRoute(p).kind, "not_found", p);
  }
  assert.equal(methodAllowed({ kind: "job", slug: "a1", jobId: 1 }, "POST"), true);
  assert.equal(methodAllowed({ kind: "home" }, "POST"), false);
  assert.equal(methodAllowed({ kind: "confirm" }, "DELETE"), false);
});

const job: PublicJob = {
  id: 7, slug: "acme", companyName: "Acme <Electric>", website: "https://acme.example", title: "Electrician </script>",
  department: "Field", location: "Atlanta", state: "GA", remote: "onsite", employmentType: "full_time", description: "Line one\n\nLine <b>two</b>",
  postedAt: "2026-10-01 10:00:00+00", closesAt: "2026-12-31", showPay: false, payMin: 30, payMax: 42,
};

test("pay is public only when the job opts in", () => {
  assert.equal(publicPay(job), null);
  assert.equal(payText(job), "");
  assert.equal(jobPostingJsonLd(job, "u").baseSalary, undefined);
  const paid = { ...job, showPay: true };
  assert.equal(payText(paid), "$30 – $42");
  const ld = jobPostingJsonLd(paid, "u") as { baseSalary: { value: { unitText: string; minValue: number } } };
  assert.equal(ld.baseSalary.value.unitText, "HOUR");
  assert.equal(ld.baseSalary.value.minValue, 30);
});

test("JobPosting JSON-LD has the Google fields and is script-safe", () => {
  const ld = jobPostingJsonLd(job, "https://careers.crok.us.com/c/acme/jobs/7");
  assert.equal(ld["@type"], "JobPosting");
  assert.equal(ld.datePosted, "2026-10-01");
  assert.equal(ld.validThrough, "2026-12-31T23:59:59");
  assert.equal(ld.employmentType, "FULL_TIME");
  assert.match(String(ld.description), /&lt;b&gt;two/);
  const s = jsonForScript(ld);
  assert.equal(s.includes("</script>"), false);
  assert.equal(s.includes("<"), false);
  const remote = jobPostingJsonLd({ ...job, location: "", state: "" }, "u");
  assert.equal(remote.jobLocationType, "TELECOMMUTE");
});

test("listed only when open and not past close date", () => {
  assert.equal(jobIsListed("open", null, "2026-10-14"), true);
  assert.equal(jobIsListed("open", "2026-10-14", "2026-10-14"), true);
  assert.equal(jobIsListed("open", "2026-10-13", "2026-10-14"), false);
  assert.equal(jobIsListed("draft", null, "2026-10-14"), false);
  assert.equal(jobIsListed("closed", null, "2026-10-14"), false);
});

test("Harbor & Pine sample posts stay off the public board unless the shop opts in", () => {
  const posts = [
    ["Journeyman electrician", "open"],
    ["Project estimator", "open"],
    ["Summer intern", "draft"],
    ["Service electrician", "closed"],
  ];
  for (const [title, status] of posts) {
    const hidden = samplePostPublic({ shopId: "sample-owner", createdBy: "seed-sample", showSample: false, status });
    assert.equal(hidden, false, title);
  }
  assert.equal(samplePostPublic({ shopId: "sample-owner", createdBy: "seed-sample", showSample: true, status: "open" }), true);
  assert.equal(samplePostPublic({ shopId: "sample-owner", createdBy: "seed-sample", showSample: true, status: "draft" }), false);
  assert.equal(samplePostPublic({ shopId: "sample-owner", createdBy: "seed-sample", showSample: true, status: "closed" }), false);
  assert.equal(samplePostPublic({ shopId: "live-shop", createdBy: "", showSample: false, status: "open" }), true);
  assert.equal(samplePostPublic({ shopId: "live-shop", createdBy: "seed-sample", showSample: false, status: "open" }), false);
  assert.equal(sampleCompanyPublic("sample-owner", false), false);
  assert.equal(sampleCompanyPublic("sample-owner", true), true);
  assert.equal(sampleCompanyPublic("live-shop", false), true);
});

const good = { name: "Pat Lee", email: "Pat@Example.com", phone: "404-555-0100", consent: true, honeypot: "", startedAt: 0, filename: "cv.pdf", size: 1000, head: PDF };

test("apply form: valid, honeypot, too fast, consent, content-checked resume", () => {
  const ok = checkApplication(good, 10_000);
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.email, "pat@example.com");
  assert.deepEqual(checkApplication({ ...good, honeypot: "http://spam" }, 10_000), { ok: false, bot: true });
  assert.deepEqual(checkApplication({ ...good, startedAt: 9_000 }, 10_000), { ok: false, bot: true });
  const r = (x: Partial<typeof good>) => checkApplication({ ...good, ...x }, 10_000);
  assert.equal(r({ consent: false }).ok, false);
  assert.equal(r({ email: "nope" }).ok, false);
  assert.equal(r({ filename: "cv.pdf", head: new Uint8Array([0x4d, 0x5a, 0, 0, 0]) }).ok, false, "exe renamed to pdf");
  assert.equal(r({ size: RESUME_MAX_BYTES }).ok, true);
  assert.equal(r({ size: RESUME_MAX_BYTES + 1 }).ok, false);
  assert.equal(r({ filename: "cv.docx", head: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0]) }).ok, true);
});

test("rate limits", () => {
  const rules = applyRateRules("ip1", "em1", 3);
  assert.equal(rules.length, 3);
  assert.equal(overLimit(rules[0]!, 4), false);
  assert.equal(overLimit(rules[0]!, 5), true);
  assert.equal(applyRateRules("ip1", null, 3).length, 2);
  const spoofed = new Headers({
    "x-forwarded-for": "198.51.100.9, 203.0.113.1",
    "x-real-ip": "198.51.100.9",
    "cf-connecting-ip": "198.51.100.8",
  });
  assert.equal(clientIp(spoofed, "203.0.113.10"), "203.0.113.10");
  assert.equal(clientIp(spoofed, "127.0.0.1"), "198.51.100.8");
  assert.equal(clientIp(new Headers({ "x-forwarded-for": "198.51.100.9" }), "127.0.0.1"), "127.0.0.1");
  assert.equal(clientIp(null, ""), "unknown");
});

test("spoofed forwarding headers do not open a new rate-limit bucket", async () => {
  const { RateLimiter } = await import("./demo/demo-core.ts");
  const limiter = new RateLimiter(2, 60_000);
  const first = clientIp(
    new Headers({ "x-forwarded-for": "198.51.100.1", "cf-connecting-ip": "198.51.100.2" }),
    "203.0.113.10",
  );
  const second = clientIp(
    new Headers({ "x-forwarded-for": "198.51.100.3", "cf-connecting-ip": ["192", "168", "1", "4"].join("."), "x-real-ip": ["192", "168", "1", "5"].join(".") }),
    "203.0.113.10",
  );
  assert.equal(first, "203.0.113.10");
  assert.equal(second, first);
  assert.equal(limiter.take(first, 0), true);
  assert.equal(limiter.take(second, 1), true);
  assert.equal(limiter.take(second, 2), false, "a new forwarding header does not reset the socket bucket");
  const viaProxy = clientIp(
    new Headers({ "cf-connecting-ip": ["192", "168", "1", "20"].join("."), "x-forwarded-for": "203.0.113.10" }),
    "::ffff:127.0.0.1",
  );
  assert.equal(viaProxy, ["192", "168", "1", "20"].join("."));
  const tunnel = new RateLimiter(1, 60_000);
  assert.equal(tunnel.take(viaProxy, 2), true);
  const sameTunnelSpoof = clientIp(
    new Headers({ "cf-connecting-ip": ["192", "168", "1", "20"].join("."), "x-forwarded-for": "203.0.113.99" }),
    "127.0.0.1",
  );
  assert.equal(sameTunnelSpoof, viaProxy);
  assert.equal(tunnel.take(sameTunnelSpoof, 3), false, "x-forwarded-for does not move a tunnel bucket");
});

test("confirm tokens are 32 random bytes base64url", () => {
  assert.equal(confirmTokenOk("a".repeat(43)), true);
  assert.equal(confirmTokenOk("a".repeat(42)), false);
  assert.equal(confirmTokenOk("a'".repeat(21) + "a"), false);
  assert.equal(confirmTokenOk(null), false);
});

test("scanner answers", () => {
  assert.equal(parseScanResponse(200, '{"infected":false}'), "clean");
  assert.equal(parseScanResponse(200, '{"status":"infected"}'), "infected");
  assert.equal(parseScanResponse(200, '{"data":{"result":[{"is_infected":true}]}}'), "infected");
  assert.equal(parseScanResponse(200, "Everything ok : true"), "clean");
  assert.equal(parseScanResponse(200, "Everything ok : false"), "infected");
  assert.equal(parseScanResponse(406, ""), "infected");
  assert.equal(parseScanResponse(200, "stream: Eicar-Test-Signature FOUND"), "infected");
  assert.equal(parseScanResponse(500, "boom"), "error");
  // ajilaag/clamav-rest
  assert.equal(parseScanResponse(200, '{"Status":"OK","Description":""}'), "clean");
  assert.equal(parseScanResponse(406, '{"Status":"FOUND","Description":"Eicar-Test-Signature"}'), "infected");
  assert.equal(parseScanResponse(200, '{"Status":"FOUND","Description":"Eicar-Test-Signature"}'), "infected");
  assert.equal(parseScanResponse(200, '{"Status":"ERROR","Description":"clamd down"}'), "error");
  assert.equal(parseScanResponse(500, '{"Status":"OK"}'), "error");
  assert.equal(parseScanResponse(200, "???"), "error");
  // ajilaag/clamav-rest /v2/scan: a JSON array. Clean is only HTTP 200 with every Status OK.
  const cleanV2 = '[{"Status":"OK","Description":"","FileName":"a.pdf"}]';
  const foundV2 = '[{"Status":"FOUND","Description":"Eicar-Test-Signature","FileName":"eicar.com.txt"}]';
  assert.equal(parseScanResponse(200, cleanV2), "clean");
  assert.equal(parseScanResponse(406, foundV2), "infected");
  assert.equal(parseScanResponse(406, `[{"Status":"OK","Description":"","FileName":"a.pdf"},${foundV2.slice(1)}`), "infected");
  assert.equal(parseScanResponse(200, `[{"Status":"OK","Description":"","FileName":"a.pdf"},{"Status":"FOUND","Description":"Eicar","FileName":"b"}]`), "infected");
  assert.equal(parseScanResponse(400, '[{"Status":"ERROR","Description":"clamd down","FileName":"a.pdf"}]'), "error");
  assert.equal(parseScanResponse(413, '[{"Status":"PARSE ERROR","Description":"File size limit exceeded","FileName":"large.bin"}]'), "error");
  assert.equal(parseScanResponse(422, '[{"Status":"ERROR","Description":"MimePart FileName missing"}]'), "error");
  assert.equal(parseScanResponse(200, "[]"), "error");
  assert.equal(parseScanResponse(200, '[{"Status":"WEIRD","FileName":"a.pdf"}]'), "error");
  assert.equal(parseScanResponse(200, '[{"FileName":"a.pdf"}]'), "error");
  assert.equal(parseScanResponse(406, cleanV2), "error");
  assert.equal(parseScanResponse(201, cleanV2), "error");
  assert.equal(parseScanResponse(500, foundV2), "infected");
  assert.equal(scanUrlAllowed("https://clamav.crok.us.com/scan"), true);
  assert.equal(scanUrlAllowed("https://" + ["192", "168", "15", "81"].join(".") + ":9443/scan"), true);
  assert.equal(scanUrlAllowed("http://127.0.0.1:9000/scan"), true);
  assert.equal(scanUrlAllowed("http://localhost/scan"), true);
  assert.equal(scanUrlAllowed("http://[::1]:9000/scan"), true);
  assert.equal(scanUrlAllowed("http://10.0.0.5:9000/scan"), false);
  assert.equal(scanUrlAllowed("http://" + ["192", "168", "15", "81"].join(".") + ":9443/scan"), false);
  assert.equal(scanUrlAllowed("http://172.16.0.5:9443/scan"), false);
  assert.equal(scanUrlAllowed("http://127.0.0.1:9000/scan", { token: "secret" }), false);
  assert.equal(scanUrlAllowed("https://" + ["192", "168", "15", "81"].join(".") + ":9443/scan", { token: "secret" }), true);
  assert.equal(scanUrlAllowed("http://clamav.example.com/scan"), false);
  assert.equal(scanUrlAllowed(undefined), false);
  const refused = "http://" + ["192", "168", "15", "81"].join(".") + ":9443/scan";
  assert.equal(scanUrlRefusal(refused), clamavPreflight({ CLAMAV_URL: refused }));
  assert.match(scanUrlRefusal(refused) ?? "", /plain http/);
  assert.doesNotMatch(scanUrlRefusal(refused) ?? "", /192\.0\.2\.81/);
  assert.equal(scanUrlRefusal("http://127.0.0.1:9000/scan"), null);
  assert.equal(scanUrlRefusal("https://" + ["192", "168", "15", "81"].join(".") + ":9443/scan"), null);
  assert.equal(clamavPreflight({}), "");
  assert.equal(remoteScannerEngaged(refused), true);
  assert.equal(remoteScannerEngaged(undefined), false);
  assert.equal(remoteScannerEngaged("http://127.0.0.1:9000/scan", "secret"), false);
  assert.equal(clamavScanUrl("https://" + ["192", "168", "15", "81"].join(".") + ":9443/scan"), "https://" + ["192", "168", "15", "81"].join(".") + ":9443/v2/scan");
  assert.equal(clamavScanUrl("https://clamav.crok.us.com/scan/"), "https://clamav.crok.us.com/v2/scan");
  assert.equal(clamavScanUrl("https://clamav.crok.us.com/v2/scan"), "https://clamav.crok.us.com/v2/scan");
  assert.equal(clamavScanUrl("https://clamav.crok.us.com/scan?x=1"), "https://clamav.crok.us.com/v2/scan?x=1");
});

test("escaping", () => {
  assert.equal(esc(`<a href="x">'&`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;");
});
