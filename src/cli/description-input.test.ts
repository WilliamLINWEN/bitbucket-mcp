import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { readDescription } from "./description-input.js";

describe("description input", () => {
  afterEach(() => vi.restoreAllMocks());
  it("preserves UTF-8, newlines, links, backticks, and dollar signs", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bb-description-"));
    const text = "說明\n[link](https://example.com) `code` $HOME $(whoami)\n";
    try {
      const file = join(directory, "body.md");
      await writeFile(file, text);
      expect(await readDescription(undefined, file)).toBe(text);
    } finally { await rm(directory, { recursive: true }); }
  });
  it("reads stdin only for the explicit dash", async () => {
    const stdin = vi.spyOn(process, "stdin", "get").mockReturnValue(Readable.from([Buffer.from("說明\n$HOME\n")]) as typeof process.stdin);
    expect(await readDescription("inline")).toBe("inline");
    expect(stdin).not.toHaveBeenCalled();
    expect(await readDescription(undefined, "-")).toBe("說明\n$HOME\n");
  });
  it("rejects conflicting or unreadable input", async () => {
    await expect(readDescription("x", "-")).rejects.toThrow("mutually exclusive");
    await expect(readDescription(undefined, "/does-not-exist/body.md")).rejects.toThrow("Cannot read description");
  });
});
