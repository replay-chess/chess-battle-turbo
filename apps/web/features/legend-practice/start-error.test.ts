import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "@/lib/api/errors";
import { startErrorLine } from "./start-error";

describe("startErrorLine (S14 start error)", () => {
  it("a client timeout says the start is slow, not that it failed", () => {
    assert.equal(startErrorLine(new ApiError({ status: 0, code: "timeout", path: "/api/games" })), "Starting is taking longer than usual.");
  });
  it("any other failure keeps the plain line", () => {
    assert.equal(startErrorLine(new ApiError({ status: 503, code: "internal", path: "/api/games" })), "The game didn't start.");
    assert.equal(startErrorLine(new ApiError({ status: 0, code: "network", path: "/api/games" })), "The game didn't start.");
    assert.equal(startErrorLine(new Error("x")), "The game didn't start.");
  });
});
