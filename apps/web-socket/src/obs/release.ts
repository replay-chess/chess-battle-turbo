// The socket server's Sentry release (fix-r24 A): `websocket@<image tag>`. deploy-oci.yml writes the deployed image's
// tag (the git SHA it was built from, or the pinned `image_tag`) as RELEASE_TAG into the bundle's .env, the file
// docker-compose gives this container. Unset (a local run): no release, as before.

/** `websocket@<RELEASE_TAG>`, or undefined when the tag is unset or not a plain image tag. */
export function socketSentryRelease(env: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  const tag = (env.RELEASE_TAG ?? "").trim();
  return /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(tag) ? `websocket@${tag}` : undefined;
}
