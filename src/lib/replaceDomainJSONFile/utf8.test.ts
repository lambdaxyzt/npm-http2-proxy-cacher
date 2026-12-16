import { describe, it, expect } from "vitest";
import { StreamingReplaceTransform, StreamingReplaceURLTransform } from "./index";

/** Feeds `input` through `transform` in `chunkSize`-byte pieces, splitting multi-byte characters. */
async function run(transform: NodeJS.ReadWriteStream, input: string, chunkSize: number) {
  const chunks: Buffer[] = [];
  const done = new Promise<void>((resolve, reject) => {
    transform.on("data", (c: Buffer) => chunks.push(Buffer.from(c)));
    transform.on("end", () => resolve());
    transform.on("error", reject);
  });
  const buf = Buffer.from(input);
  for (let i = 0; i < buf.length; i += chunkSize) transform.write(buf.subarray(i, i + chunkSize));
  transform.end();
  await done;
  return Buffer.concat(chunks).toString();
}

// Persian (2-byte), CJK (3-byte) and an emoji (4-byte) character.
const TEXT = "کیاوش 漢字 🎉";

describe("UTF-8 text split across chunks", () => {
  it("StreamingReplaceURLTransform keeps every character whole", async () => {
    const input = `{"description":"${TEXT}","dist":{"tarball":"https://registry.npmjs.org/a/-/a-1.0.0.tgz"}}`;
    for (const size of [1, 3, 5, 7]) {
      const out = await run(new StreamingReplaceURLTransform("a", "http://localhost:4873"), input, size);
      expect(out).not.toContain("\uFFFD");
      expect(out).toContain(`"description":"${TEXT}"`);
      expect(out).toContain(`"tarball": "http://localhost:4873/a/-/a-1.0.0.tgz"`);
    }
  });

  it("StreamingReplaceTransform keeps every character whole", async () => {
    const input = `{"description":"${TEXT}","tarball":"http://old:1/a/-/a-1.0.0.tgz"}`;
    for (const size of [1, 3, 5, 7]) {
      const out = await run(new StreamingReplaceTransform("http://old:1", "http://new:2"), input, size);
      expect(out).toBe(input.replace("http://old:1", "http://new:2"));
    }
  });
});
