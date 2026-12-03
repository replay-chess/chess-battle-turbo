// The worker's R2 client against the local S3 fake (testing/s3-fake.ts; never real R2): a small streamed body goes up
// as one PutObject, a body over one part as a multipart upload with the bytes intact, listing pages past 1,000 keys,
// deletePrefix empties exactly its prefix, a failing source surfaces its own error, and a wrong key is refused.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { after, before, describe, it } from "node:test";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { startS3Fake, type S3Fake } from "../testing/s3-fake";
import { deletePrefix, listObjects, r2Client, R2Error, type R2Settings } from "./client";
import { uploadStream } from "./multipart";

describe("r2 client + multipart (S3 fake)", () => {
  let fake: S3Fake;
  let settings: R2Settings;

  before(async () => {
    fake = await startS3Fake();
    settings = {
      accountId: "fakeaccount",
      accessKeyId: fake.accessKeyId,
      secretAccessKey: fake.secretAccessKey,
      bucket: "media",
      privateBucket: "private",
      endpoint: fake.url,
    };
  });
  after(async () => {
    await fake.close();
  });

  it("reuses one client per settings object", () => {
    assert.equal(r2Client(settings), r2Client(settings));
  });

  it("streams a small body as one PutObject", async () => {
    const body = Readable.from([Buffer.from("hello "), Buffer.from("world")]);
    const r = await uploadStream(r2Client(settings), { bucket: "private", key: "exports/u1/a.zip", body, contentType: "application/zip" });
    assert.equal(r.bytes, 11);
    assert.equal(fake.objects.get("private/exports/u1/a.zip")?.body.toString(), "hello world");
    assert.equal(fake.objects.get("private/exports/u1/a.zip")?.contentType, "application/zip");
  });

  it("streams a body larger than one part as a multipart upload, bytes intact", async () => {
    const chunks = Array.from({ length: 12 }, () => randomBytes(512 * 1024));
    const before = fake.partsUploaded;
    const r = await uploadStream(r2Client(settings), {
      bucket: "private",
      key: "exports/u1/big.zip",
      body: Readable.from(chunks),
      contentType: "application/zip",
      partBytes: 5 * 1024 * 1024,
    });
    const expected = Buffer.concat(chunks);
    assert.equal(r.bytes, expected.length);
    assert.equal(fake.partsUploaded - before, 2);
    assert.ok(fake.objects.get("private/exports/u1/big.zip")!.body.equals(expected));
    const got = await r2Client(settings).send(new GetObjectCommand({ Bucket: "private", Key: "exports/u1/big.zip" }));
    assert.equal(Number(got.ContentLength), expected.length);
  });

  it("a failing source fails the upload with its own error and stores nothing", async () => {
    async function* broken() {
      yield Buffer.from("partial");
      throw new Error("read failed");
    }
    await assert.rejects(
      uploadStream(r2Client(settings), { bucket: "private", key: "exports/u1/broken.zip", body: Readable.from(broken()), contentType: "application/zip" }),
      /read failed/,
    );
    assert.equal(fake.objects.has("private/exports/u1/broken.zip"), false);
  });

  it("lists across pages and deletes exactly one prefix", async () => {
    const client = r2Client(settings);
    for (let i = 0; i < 1_003; i++) fake.objects.set(`media/avatars/u2/${String(i).padStart(4, "0")}.webp`, { body: Buffer.from("x"), contentType: "image/webp", lastModified: new Date() });
    await client.send(new PutObjectCommand({ Bucket: "media", Key: "avatars/u22/keep.webp", Body: "y" }));
    const listed: string[] = [];
    for await (const o of listObjects(client, "media", "avatars/u2/")) listed.push(o.key);
    assert.equal(listed.length, 1_003);
    assert.equal(new Set(listed).size, 1_003);
    assert.equal(await deletePrefix(client, "media", "avatars/u2/"), 1_003);
    assert.deepEqual(fake.keys("media", "avatars/"), ["avatars/u22/keep.webp"]);
    assert.equal(await deletePrefix(client, "media", "avatars/u2/"), 0);
    await assert.rejects(deletePrefix(client, "media", "avatars"), /refusing/);
  });

  it("an S3 error is an R2Error with the status only", async () => {
    fake.failNext("list", 5, 500);
    await assert.rejects(
      (async () => {
        for await (const o of listObjects(r2Client(settings), "media", "avatars/")) void o;
      })(),
      (e: unknown) => e instanceof R2Error && e.status === 500 && !e.message.includes(fake.secretAccessKey),
    );
    fake.failNext("list", 0);
  });

  it("a wrong access key is refused by the store", async () => {
    const wrong = r2Client({ ...settings, accessKeyId: "AKWRONG" });
    await assert.rejects(
      (async () => {
        for await (const o of listObjects(wrong, "media", "avatars/")) void o;
      })(),
      (e: unknown) => e instanceof R2Error && e.status === 403,
    );
  });
});
