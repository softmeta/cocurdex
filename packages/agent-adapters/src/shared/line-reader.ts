import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";

/**
 * Splits newline-delimited JSON on `\n` only. `node:readline` also breaks on
 * U+2028 and U+2029, which JSON allows unescaped inside strings.
 */
export function readLines(
  stream: Readable,
  onLine: (line: string) => void,
): () => void {
  const decoder = new StringDecoder("utf8");
  let partial: string[] = [];

  function emit(line: string) {
    const text = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (text) {
      onLine(text);
    }
  }

  function handleData(chunk: Buffer | string) {
    const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
    let start = 0;
    let end = text.indexOf("\n");
    while (end !== -1) {
      partial.push(text.slice(start, end));
      const line = partial.join("");
      partial = [];
      emit(line);
      start = end + 1;
      end = text.indexOf("\n", start);
    }
    if (start < text.length) {
      partial.push(text.slice(start));
    }
  }

  function handleEnd() {
    const line = partial.join("") + decoder.end();
    partial = [];
    emit(line);
  }

  stream.on("data", handleData);
  stream.once("end", handleEnd);
  return () => {
    stream.off("data", handleData);
    stream.off("end", handleEnd);
  };
}
