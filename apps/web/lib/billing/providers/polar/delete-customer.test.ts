import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BillingProviderError } from "../types";
import { createPolarProviderFromConfig } from "./index";

// Security review M5: account deletion deletes and anonymises the provider customer, which frees its email and external
// id for a later sign-up (sandbox-checked 2026-12-24: DELETE → 204, a repeat → 404).
const config = {
  server: "sandbox" as const,
  baseUrl: "https://sandbox-api.polar.sh",
  overridden: false,
  accessToken: "polar_oat_test",
  webhookSecrets: ["whsec_dGVzdA=="],
  products: { monthly: "prod_m", yearly: "prod_y", lifetime: "prod_l" },
};

function fetchOnce(status: number, body: unknown) {
  const calls: Array<{ method: string; url: string }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ method: String(init.method), url: String(url) });
    return status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

describe("polar deleteCustomer", () => {
  it("deletes with anonymize=true", async () => {
    const { fetchImpl, calls } = fetchOnce(204, null);
    await createPolarProviderFromConfig(config, fetchImpl).deleteCustomer("cus 1");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.method, "DELETE");
    assert.equal(calls[0]!.url, "https://sandbox-api.polar.sh/v1/customers/cus%201?anonymize=true");
  });

  it("treats an unknown or already deleted customer as done", async () => {
    const { fetchImpl } = fetchOnce(404, { error: "ResourceNotFound", detail: "x" });
    await createPolarProviderFromConfig(config, fetchImpl).deleteCustomer("cus_1");
  });

  it("surfaces any other failure", async () => {
    const { fetchImpl } = fetchOnce(401, { error: "Unauthorized", detail: "x" });
    await assert.rejects(createPolarProviderFromConfig(config, fetchImpl).deleteCustomer("cus_1"), (e: unknown) => e instanceof BillingProviderError && e.kind === "unauthorized");
  });
});
