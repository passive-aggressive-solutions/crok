/**
 * Node tests for the maintenance Worker. Not wired into app CI.
 *   node --test infra/maint-worker/worker.test.mjs
 */
import { register } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";

register(
  `data:text/javascript,${encodeURIComponent(`
    import { readFileSync } from "node:fs";
    export async function load(url, context, nextLoad) {
      if (url.endsWith(".html")) {
        const source = readFileSync(new URL(url), "utf8");
        return {
          format: "module",
          shortCircuit: true,
          source: "export default " + JSON.stringify(source) + ";",
        };
      }
      return nextLoad(url, context);
    }
  `)}`,
  import.meta.url,
);

const { default: worker, timingSafeEqual } = await import("./worker.js");

const ORIGIN = "https://app.crok.us.com/health";

function req(url = ORIGIN, init = {}) {
  return new Request(url, init);
}

async function withFetch(mock, fn) {
  const prior = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    calls.push(request);
    return mock(request);
  };
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = prior;
  }
}

test("timingSafeEqual matches equal strings and rejects the rest", () => {
  assert.equal(timingSafeEqual("abc", "abc"), true);
  assert.equal(timingSafeEqual("abc", "abd"), false);
  assert.equal(timingSafeEqual("abc", "ab"), false);
  assert.equal(timingSafeEqual("", ""), true);
});

test("passthrough 200 is returned untouched and fetch is called once", async () => {
  const origin = new Response("ok", {
    status: 200,
    headers: { "X-Origin": "yes", "Content-Type": "text/plain" },
  });
  await withFetch(async () => origin, async (calls) => {
    const res = await worker.fetch(req(), { MAINT_FORCE: "off" });
    assert.equal(calls.length, 1);
    assert.equal(res, origin);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("X-Origin"), "yes");
    assert.equal(await res.text(), "ok");
  });
});

test("302 is returned untouched, including the Location header", async () => {
  const origin = new Response(null, {
    status: 302,
    headers: { Location: "https://access.example/login" },
  });
  await withFetch(async () => origin, async (calls) => {
    const res = await worker.fetch(req(), { MAINT_FORCE: "off" });
    assert.equal(calls.length, 1);
    assert.equal(res, origin);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("Location"), "https://access.example/login");
  });
});

test("530 from the origin becomes the maintenance page", async () => {
  await withFetch(async () => new Response("error", { status: 530 }), async (calls) => {
    const res = await worker.fetch(req(), { MAINT_FORCE: "off", MAINT_ETA: "2pm ET" });
    assert.equal(calls.length, 1);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("Retry-After"), "600");
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex");
    const body = await res.text();
    assert.match(body, /CROK is down for scheduled maintenance/);
    assert.match(body, /Expected back by: 2pm ET/);
    assert.doesNotMatch(body, /__ETA__/);
  });
});

test("a thrown fetch becomes the maintenance page and ETA is escaped", async () => {
  await withFetch(async () => {
    throw new Error("connect failed");
  }, async (calls) => {
    const res = await worker.fetch(req(), {
      MAINT_FORCE: "off",
      MAINT_ETA: '<script>x</script>',
    });
    assert.equal(calls.length, 1);
    assert.equal(res.status, 503);
    const body = await res.text();
    assert.match(body, /CROK is down for scheduled maintenance/);
    assert.match(body, /&lt;script&gt;x&lt;\/script&gt;/);
    assert.doesNotMatch(body, /<script>x<\/script>/);
  });
});

test("POST during maintenance returns JSON", async () => {
  await withFetch(async () => {
    throw new Error("down");
  }, async () => {
    const res = await worker.fetch(req(ORIGIN, { method: "POST", body: "{}" }), {
      MAINT_FORCE: "off",
    });
    assert.equal(res.status, 503);
    assert.match(res.headers.get("Content-Type"), /application\/json/);
    assert.deepEqual(await res.json(), { maintenance: true });
  });
});

test("force without the bypass cookie serves maintenance and skips the origin", async () => {
  await withFetch(async () => new Response("should-not-run"), async (calls) => {
    const res = await worker.fetch(req(), {
      MAINT_FORCE: "app.crok.us.com,crok.us.com",
      MAINT_BYPASS: "s3cret",
    });
    assert.equal(calls.length, 0);
    assert.equal(res.status, 503);
    assert.match(await res.text(), /CROK is down for scheduled maintenance/);
  });
});

test("force with the matching bypass cookie calls the origin", async () => {
  const origin = new Response("live", { status: 200 });
  await withFetch(async () => origin, async (calls) => {
    const res = await worker.fetch(
      req(ORIGIN, { headers: { Cookie: "other=1; crok_maint_bypass=s3cret" } }),
      { MAINT_FORCE: "app.crok.us.com", MAINT_BYPASS: "s3cret" },
    );
    assert.equal(calls.length, 1);
    assert.equal(res, origin);
    assert.equal(await res.text(), "live");
  });
});

test("when MAINT_BYPASS is unset, a bypass cookie never skips the force", async () => {
  await withFetch(async () => new Response("should-not-run"), async (calls) => {
    const res = await worker.fetch(
      req(ORIGIN, { headers: { Cookie: "crok_maint_bypass=anything" } }),
      { MAINT_FORCE: "app.crok.us.com" },
    );
    assert.equal(calls.length, 0);
    assert.equal(res.status, 503);
    const html = await res.text();
    assert.match(html, /scheduled maintenance/);
  });

  await withFetch(async () => new Response("should-not-run"), async (calls) => {
    const res = await worker.fetch(
      req(ORIGIN, {
        headers: {
          Cookie: "crok_maint_bypass=anything",
          Accept: "application/json",
        },
      }),
      { MAINT_FORCE: "app.crok.us.com", MAINT_BYPASS: "" },
    );
    assert.equal(calls.length, 0);
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { maintenance: true });
  });
});
