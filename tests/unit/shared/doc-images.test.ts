import {
  docImageMarkdown,
  findDocImages,
  parseDocImageUri,
} from "@windilo/shared";
import { describe, expect, it } from "vitest";

const file = "3f1c2a9e-4b7d-4e2a-9c1f-0a1b2c3d4e5f.png";

describe("doc image references", () => {
  it("accepts only stored image file names", () => {
    expect(parseDocImageUri(`windilo://image/${file}`)).toBe(file);
    expect(parseDocImageUri(`cocurdex://image/${file}`)).toBe(file);
    expect(parseDocImageUri("windilo://image/../windilo.sqlite")).toBeNull();
    expect(parseDocImageUri("windilo://image/a.svg")).toBeNull();
    expect(parseDocImageUri("windilo://note/n1")).toBeNull();
    expect(parseDocImageUri("https://example.invalid/a.png")).toBeNull();
  });

  it("finds legacy cocurdex://image references in markdown", () => {
    const legacy = `![Legacy](cocurdex://image/${file})`;
    expect(findDocImages(legacy)).toEqual([
      {
        index: 0,
        length: legacy.length,
        alt: "Legacy",
        fileName: file,
      },
    ]);
  });

  it("round-trips alt text with brackets through markdown", () => {
    const markdown = docImageMarkdown(file, "Cart [v2]\nscreenshot");
    expect(markdown).toBe(
      `![Cart \\[v2\\] screenshot](windilo://image/${file})`,
    );
    expect(findDocImages(`See ${markdown}.`)).toEqual([
      {
        index: 4,
        length: markdown.length,
        alt: "Cart [v2] screenshot",
        fileName: file,
      },
    ]);
  });

  it("ignores ordinary images and invalid references", () => {
    expect(
      findDocImages(
        "![a](https://example.invalid/a.png) ![b](windilo://image/x.svg)",
      ),
    ).toEqual([]);
  });

  it("scans unclosed image openers in linear time", () => {
    const hostile = `${"![".repeat(50_000)}\\`;
    const started = performance.now();
    expect(findDocImages(hostile)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(200);
  });
});
