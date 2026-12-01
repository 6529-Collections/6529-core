import assert from "node:assert/strict";
import { test } from "node:test";
import type { ethers } from "ethers";
import { createHistoricalDelegationCall } from "./historical-delegation-call";

test("archive retries stay pinned to the selected node's block hash", async () => {
  const block = 26_517_182;
  const hash = "0x" + "12".repeat(32);
  let primaryCalls = 0;
  let archiveCalls = 0;
  const call = createHistoricalDelegationCall(
    {
      send: async (_method, args) => {
        primaryCalls++;
        if (Number((args as unknown[])[1]) === block + 1) return "0x9876";
        throw Object.assign(new Error("missing revert data"), {
          info: { error: { code: 4444 } },
        });
      },
      getBlock: async () => ({ number: block, hash }) as ethers.Block,
    },
    async (_url, init) => {
      archiveCalls++;
      const { method, params } = JSON.parse(String(init?.body));
      assert.equal(method, "eth_call");
      assert.deepEqual(params[1], { blockHash: hash, requireCanonical: true });
      if (archiveCalls === 1)
        return new Response(null, {
          status: 429,
          headers: { "retry-after": "0" },
        });
      if (archiveCalls === 2)
        return new Response(brokenResponseBody(), {
          status: 503,
          headers: { "retry-after": "Thu, 01 Jan 1970 00:00:00 GMT" },
        });
      return Response.json({ result: "0x1234" });
    },
  );
  assert.equal(await call("0xabc", "0xdef", block), "0x1234");
  assert.equal(await call("0xabc", "0xdef", block + 1), "0x9876");
  assert.equal(await call("0xabc", "0xdef", block), "0x1234");
  assert.equal(primaryCalls, 2);
  assert.equal(archiveCalls, 4);
});

function brokenResponseBody() {
  return new ReadableStream({
    start(controller) {
      controller.error(new TypeError("Connection closed"));
    },
  });
}

test("archive retries interrupted bodies and rejects malformed JSON immediately", async () => {
  let attempts = 0;
  const call = createHistoricalDelegationCall(
    {
      send: async () => {
        throw new Error("pruned history unavailable");
      },
      getBlock: async () =>
        ({ number: 1, hash: "0x" + "12".repeat(32) }) as ethers.Block,
    },
    async () => {
      attempts++;
      if (attempts === 1)
        return new Response(brokenResponseBody(), {
          headers: { "retry-after": "0" },
        });
      if (attempts === 2) return Response.json({ result: "0x1234" });
      return new Response("{");
    },
  );
  assert.equal(await call("0xabc", "0xdef", 1), "0x1234");
  assert.equal(attempts, 2);
  await assert.rejects(call("0xabc", "0xdef", 1), SyntaxError);
  assert.equal(attempts, 3);
});

test("an unrelated contract failure propagates without contacting the archive", async () => {
  const call = createHistoricalDelegationCall(
    {
      send: async () => {
        throw new Error("execution reverted");
      },
      getBlock: async () => assert.fail("unexpected block lookup"),
    },
    async () => assert.fail("unexpected archive request"),
  );
  await assert.rejects(call("0xabc", "0xdef", 1), /execution reverted/);
});
