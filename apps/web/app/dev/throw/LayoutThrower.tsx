"use client";

// /dev/throw?where=layout (owner WP-D): throws on the client once mounted (a client error keeps its message in
// production builds, unlike a server one), with the message the v3 root boundary hands on to the global error page
// (lib/errors/dev-throw.ts).
import { useEffect, useState } from "react";
import { DevThrowError } from "@/lib/errors/dev-throw";

export function LayoutThrower() {
  const [fail, setFail] = useState(false);
  useEffect(() => setFail(true), []);
  if (fail) throw new DevThrowError("layout");
  return <p data-testid="dev-throw-layout">Failing…</p>;
}
