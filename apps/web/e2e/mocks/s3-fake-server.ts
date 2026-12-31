// The local S3-compatible fake for R2 as a server (phase-10 plan D11, D12; build plan WP1 "avatar upload against the
// local S3 fake"): `npx tsx e2e/mocks/s3-fake-server.ts --port 5023`. It verifies SigV4 with R2_ACCESS_KEY_ID /
// R2_SECRET_ACCESS_KEY from its environment (the same throwaway test values the e2e web server gets), stores objects in
// memory and answers the browser's CORS preflight. Never real R2; the web reads it only through `R2_ENDPOINT`, which
// p10WebEnv honours only with the test hooks on outside production.
import { startS3Fake } from "../../test/helpers/s3-fake";

const portArg = process.argv.indexOf("--port");
const port = portArg > 0 ? Number(process.argv[portArg + 1]) : 5023;
const accessKeyId = process.env.R2_ACCESS_KEY_ID;
const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
if (!accessKeyId || !secretAccessKey || !Number.isInteger(port)) {
  console.error("s3-fake-server: R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and --port are required");
  process.exit(2);
}
const fake = await startS3Fake({ accessKeyId, secretAccessKey }, port);
console.log(`s3-fake listening on ${fake.url}`);
const stop = () => void fake.close().then(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
