// docs/api/socket-events.md is generated from the socket registry (phase-09 plan §13.2 WP-A): the committed file must
// equal a fresh render, so a protocol change without a regenerated doc (or the reverse) fails here.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { renderSocketEvents } from "../../../scripts/socket-events";
import { COMMAND_NAMES } from "../commands";
import { SERVER_EVENT_NAMES } from "../registry";

const committed = fileURLToPath(new URL("../../../../../docs/api/socket-events.md", import.meta.url));

describe("docs/api/socket-events.md", () => {
  it("is deterministic and lists every command and server event once", () => {
    const doc = renderSocketEvents();
    assert.equal(doc, renderSocketEvents());
    for (const name of [...COMMAND_NAMES, ...SERVER_EVENT_NAMES]) {
      if (name === "study:ready") continue; // both a command and an event by design (P2 §7.4.4/§7.4.5)
      assert.equal(doc.split(`| \`${name}\``).length - 1, 1, name);
    }
  });

  it("matches the committed file (cd packages/contracts && npx tsx scripts/socket-events.ts > ../../docs/api/socket-events.md)", () => {
    assert.equal(readFileSync(committed, "utf8"), `${renderSocketEvents()}\n`);
  });
});
