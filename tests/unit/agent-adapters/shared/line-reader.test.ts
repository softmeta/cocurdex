import { PassThrough } from "node:stream";
import { finished } from "node:stream/promises";
import { readLines } from "@cocurdex/agent-adapters/internal/shared/line-reader";
import { expect, it } from "vitest";

it("keeps a JSON message whole across chunk, CRLF, and Unicode separator boundaries", async () => {
  const stream = new PassThrough();
  const lines: string[] = [];
  readLines(stream, (line) => lines.push(line));
  const first = JSON.stringify({ text: "a\u2028b\u2029é" });
  const bytes = Buffer.from(`${first}\r\n{"id":1}\n{"id":2}`);
  for (const byte of bytes) stream.write(Buffer.from([byte]));
  stream.end();
  await finished(stream);

  expect(lines).toEqual([first, '{"id":1}', '{"id":2}']);
});
