// GET /api/share/{code} (native 08 B7) answers the frozen snapshot of `shares.snapshot`. The contract cannot import the
// database package, so it states the shape again (SharedReview); this test keeps the two equal, constraint by constraint.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { SharedReview } from "@repo/contracts/http/share";
import { ShareSnapshotV1 } from "@repo/db/json";

describe("SharedReview (contracts) = ShareSnapshotV1 (database)", () => {
  it("the JSON Schemas are equal: fields, types, bounds, patterns, optional and nullable", () => {
    const contract = z.toJSONSchema(SharedReview);
    assert.deepEqual(contract, z.toJSONSchema(ShareSnapshotV1));
    assert.equal(contract.type, "object", "a real schema on both sides, not two empty ones");
    assert.ok(contract.required?.includes("moves") && contract.required.includes("evals"));
  });
});
