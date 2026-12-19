import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import {
  A1_FREE,
  EXPECTED_QUOTA_STATEMENTS,
  WORKER_VM,
  checkCapacity,
  checkExistingInstance,
  checkQuotas,
  main,
  quotaStatementsFrom,
  usageFrom,
} from "./oci-free-tier";

/** An `oci compute instance list` row as the CLI prints it. */
function instance(name: string, ocpus: number, memoryGb: number, opts: { shape?: string; state?: string } = {}) {
  return {
    id: `ocid1.instance.oc1.ap-mumbai-1.${name}`,
    "display-name": name,
    shape: opts.shape ?? "VM.Standard.A1.Flex",
    "shape-config": { ocpus, "memory-in-gbs": memoryGb },
    "lifecycle-state": opts.state ?? "RUNNING",
  };
}

function volume(name: string, sizeGb: number, state = "AVAILABLE") {
  return { id: `ocid1.bootvolume.oc1.${name}`, "display-name": name, "size-in-gbs": sizeGb, "lifecycle-state": state };
}

/** Today's tenancy (CLAUDE.md): the production socket box and the dev box, each 1 OCPU / 6 GB / 50 GB. */
const today = {
  instances: { data: [instance("replay-chess", 1, 6), instance("replay-chess-dev", 1, 6)] },
  bootVolumes: { data: [volume("replay-chess (Boot Volume)", 50), volume("replay-chess-dev (Boot Volume)", 50)] },
};
const worker = { ocpus: WORKER_VM.ocpus, memoryGb: WORKER_VM.memoryGb, storageGb: WORKER_VM.bootGb };

describe("A1 free-tier arithmetic", () => {
  test("the allowance is 4 OCPU / 24 GB / 200 GB", () => {
    assert.deepEqual({ ...A1_FREE }, { ocpus: 4, memoryGb: 24, storageGb: 200 });
  });

  test("today + the 2/12/50 worker VM fills the pool exactly and passes", () => {
    const usage = usageFrom(today);
    assert.deepEqual([usage.ocpus, usage.memoryGb, usage.storageGb], [2, 12, 100]);
    const check = checkCapacity(usage, worker);
    assert.equal(check.ok, true, check.problems.join("; "));
    assert.deepEqual(check.after, { ocpus: 4, memoryGb: 24, storageGb: 150 });
  });

  test("one OCPU or one GB over the pool is refused", () => {
    const bigger = usageFrom({ ...today, instances: { data: [...today.instances.data, instance("extra", 0.5, 1)] } });
    const check = checkCapacity(bigger, worker);
    assert.equal(check.ok, false);
    assert.match(check.problems.join("\n"), /A1 OCPUs after the change: 4\.5 > 4/);
    assert.match(check.problems.join("\n"), /A1 memory after the change: 25 GB > 24 GB/);
  });

  test("boot plus block volumes over 200 GB are refused", () => {
    const usage = usageFrom({ ...today, blockVolumes: { data: [volume("data", 60)] } });
    const check = checkCapacity(usage, worker);
    assert.equal(check.ok, false);
    assert.deepEqual(check.problems, ["block storage (boot + block volumes) after the change: 210 GB > 200 GB"]);
  });

  test("terminated instances and volumes hold no capacity; other shapes do not count against A1", () => {
    const usage = usageFrom({
      instances: {
        data: [
          ...today.instances.data,
          instance("old-worker", 2, 12, { state: "TERMINATED" }),
          instance("micro", 1, 1, { shape: "VM.Standard.E2.1.Micro" }),
        ],
      },
      bootVolumes: { data: [...today.bootVolumes.data, volume("old (Boot Volume)", 50, "TERMINATED")] },
    });
    assert.deepEqual([usage.ocpus, usage.memoryGb, usage.storageGb], [2, 12, 100]);
    assert.deepEqual(
      usage.instances.map((i) => i.name),
      ["replay-chess", "replay-chess-dev"],
    );
  });

  test("several list pages (an array of answers) are concatenated", () => {
    const usage = usageFrom({ instances: [{ data: [instance("a", 1, 6)] }, { data: [instance("b", 1, 6)] }], bootVolumes: [] });
    assert.equal(usage.ocpus, 2);
  });

  test("a malformed answer is an error, not a silent zero", () => {
    assert.throws(() => usageFrom({ instances: { items: [] }, bootVolumes: [] }), /not an oci list answer/);
    assert.throws(
      () => usageFrom({ instances: { data: [{ ...instance("x", 1, 6), "shape-config": {} }] }, bootVolumes: [] }),
      /ocpus of x is not a number/,
    );
  });
});

describe("existing instance (--existing, OD-22)", () => {
  test("a running 2/12 A1.Flex passes", () => {
    const check = checkExistingInstance({ data: instance("replay-chess-worker", 2, 12) });
    assert.equal(check.ok, true, check.problems.join("; "));
  });

  test("another size is refused with the reason (never resized here)", () => {
    const check = checkExistingInstance({ data: instance("dev-worker", 1, 6) });
    assert.equal(check.ok, false);
    assert.match(check.problems[0], /1 OCPU \/ 6 GB, expected 2 \/ 12 .*no script here resizes/);
  });

  test("a stopped or terminated instance, or a non-A1 shape, is refused", () => {
    assert.match(checkExistingInstance({ data: instance("w", 2, 12, { state: "STOPPED" }) }).problems.join(), /STOPPED, expected RUNNING/);
    assert.match(checkExistingInstance({ data: instance("w", 2, 12, { state: "TERMINATED" }) }).problems.join(), /is TERMINATED/);
    assert.match(
      checkExistingInstance({ data: instance("w", 2, 12, { shape: "VM.Standard.E2.1.Micro" }) }).problems.join(),
      /not an A1 shape/,
    );
  });
});

describe("quota check (D18)", () => {
  test("the expected policy passes, in any case and spacing, with or without semicolons", () => {
    const statements = EXPECTED_QUOTA_STATEMENTS.map((s) => `${s.toUpperCase().replace(/ /g, "  ")};`);
    assert.deepEqual(checkQuotas(statements), { ok: true, problems: [] });
  });

  test("a missing statement fails and is named", () => {
    const check = checkQuotas(EXPECTED_QUOTA_STATEMENTS.slice(0, 3));
    assert.equal(check.ok, false);
    assert.deepEqual(check.problems, ["missing: set compute-memory quota standard-a1-memory-count to 24 in tenancy"]);
  });

  test("a zero after the set cancels it and fails", () => {
    const [z1, z2, s1, s2] = EXPECTED_QUOTA_STATEMENTS;
    const check = checkQuotas([z2, s1, s2, z1]);
    assert.equal(check.ok, false);
    assert.match(check.problems.join("\n"), /"zero compute-core quotas" comes after "set compute-core quota standard-a1-core-count/);
  });

  test("raising A1 above the allowance or another compute family above zero fails", () => {
    const tooMuch = checkQuotas([...EXPECTED_QUOTA_STATEMENTS, "set compute-core quota standard-a1-core-count to 8 in tenancy"]);
    assert.match(tooMuch.problems.join(), /raises a compute quota above the free allowance/);
    const other = checkQuotas([...EXPECTED_QUOTA_STATEMENTS, "set compute-core quota standard-e4-core-count to 2 in tenancy"]);
    assert.match(other.problems.join(), /standard-e4-core-count to 2/);
  });

  test("statements are read from quota get answers, arrays of them or bare strings", () => {
    const answer = { data: { name: "replay-chess-free-tier", statements: [...EXPECTED_QUOTA_STATEMENTS] } };
    assert.equal(quotaStatementsFrom(answer).length, 4);
    assert.equal(quotaStatementsFrom([answer, { data: { statements: ["zero database quotas in tenancy"] } }]).length, 5);
    assert.equal(quotaStatementsFrom([...EXPECTED_QUOTA_STATEMENTS]).length, 4);
    assert.throws(() => quotaStatementsFrom({ data: {} }), /without statements/);
  });
});

describe("CLI", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "oci-free-tier-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name: string, value: unknown) => {
    const p = path.join(dir, name);
    writeFileSync(p, JSON.stringify(value));
    return p;
  };

  test("capacity: 0 when the worker fits, 1 when it does not, 2 on bad usage", () => {
    const lines: string[] = [];
    const args = ["capacity", "--instances", file("i.json", today.instances), "--boot-volumes", file("b.json", today.bootVolumes)];
    assert.equal(main([...args, "--add-ocpus", "2", "--add-memory", "12", "--add-storage", "50"], (l) => lines.push(l)), 0);
    assert.ok(lines.includes("  after: 4/4 OCPU, 24/24 GB memory, 150/200 GB storage"), lines.join("\n"));
    assert.equal(main([...args, "--add-ocpus", "3", "--add-memory", "12", "--add-storage", "50"], () => {}), 1);
    assert.equal(main(["capacity", "--instances", file("i2.json", today.instances)], () => {}), 2);
    assert.equal(main(["capacity", "--bogus"], () => {}), 2);
    assert.equal(main(["nope"], () => {}), 2);
  });

  test("an unreadable listing is a usage error (2), never a pass", () => {
    const bad = path.join(dir, "bad.json");
    writeFileSync(bad, "{not json");
    assert.equal(main(["capacity", "--instances", bad, "--boot-volumes", bad], () => {}), 2);
  });

  test("quotas and statements", () => {
    assert.equal(main(["quotas", "--quotas", file("q.json", [{ data: { statements: [...EXPECTED_QUOTA_STATEMENTS] } }])], () => {}), 0);
    assert.equal(main(["quotas", "--quotas", file("q2.json", [{ data: { statements: [] } }])], () => {}), 1);
    const lines: string[] = [];
    assert.equal(main(["statements"], (l) => lines.push(l)), 0);
    assert.deepEqual(JSON.parse(lines[0]), [...EXPECTED_QUOTA_STATEMENTS]);
  });

  test("instance", () => {
    assert.equal(main(["instance", "--instance", file("w.json", { data: instance("replay-chess-worker", 2, 12) })], () => {}), 0);
    assert.equal(main(["instance", "--instance", file("w2.json", { data: instance("replay-chess-worker", 4, 24) })], () => {}), 1);
  });
});
