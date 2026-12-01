// The e2e socket ports (P9 WP-C): E2E_FAST_SOCKET_PORT / E2E_RESTARTABLE_SOCKET_PORT pin the fast and restartable
// fixture sockets for a parallel stack (P9: 4902/4903); unset, the E2E_PORT_OFFSET rule (3102/3103 + offset) holds.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { portFromEnv } from "./socket-server";

describe("e2e socket ports", () => {
  it("uses the explicit port when set, the offset rule otherwise", () => {
    assert.equal(portFromEnv("E2E_FAST_SOCKET_PORT", 4002, { E2E_FAST_SOCKET_PORT: "4902" }), 4902);
    assert.equal(portFromEnv("E2E_RESTARTABLE_SOCKET_PORT", 4003, { E2E_RESTARTABLE_SOCKET_PORT: " 4903 " }), 4903);
    assert.equal(portFromEnv("E2E_FAST_SOCKET_PORT", 3102, {}), 3102);
    assert.equal(portFromEnv("E2E_FAST_SOCKET_PORT", 3102, { E2E_FAST_SOCKET_PORT: "" }), 3102);
  });

  it("refuses a value that is not a usable port", () => {
    for (const bad of ["abc", "80", "70000", "49.5"]) {
      assert.throws(() => portFromEnv("E2E_FAST_SOCKET_PORT", 3102, { E2E_FAST_SOCKET_PORT: bad }), /E2E_FAST_SOCKET_PORT/);
    }
  });
});
