import { describe, expect, it, vi } from "vitest";
import { collectPages } from "./pagination.js";

describe("bounded pagination", () => {
  it("follows opaque cursors through empty pages", async () => {
    const fetch = vi.fn().mockResolvedValueOnce({ items: [], hasMore: true, next: "opaque" })
      .mockResolvedValueOnce({ items: [2], hasMore: false });
    expect(await collectPages(fetch, { all: true })).toMatchObject({ items: [2], complete: true });
    expect(fetch).toHaveBeenNthCalledWith(2, "opaque");
  });
  it("reports an exact bound and the unread page", async () => {
    const fetch = vi.fn().mockResolvedValue({ items: [1, 2, 3], hasMore: true, next: "next" });
    expect(await collectPages(fetch, { all: true, max_items: 2 })).toMatchObject({
      items: [1, 2], complete: false, continuation: { offset: 2 }, reason: "max_items",
    });
  });
  it("retains partial data after a failed fetch", async () => {
    const fetch = vi.fn().mockResolvedValueOnce({ items: [1], hasMore: true, next: "next" }).mockRejectedValueOnce(new Error("403"));
    expect(await collectPages(fetch, { all: true })).toMatchObject({ items: [1], next: "next", complete: false, reason: "fetch_failed" });
  });
  it("stops a repeated cursor", async () => {
    const fetch = vi.fn().mockResolvedValue({ items: [], hasMore: true, next: "same" });
    expect(await collectPages(fetch, { all: true })).toMatchObject({ complete: false, reason: "repeated_cursor" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("leaves single-page behavior unchanged", async () => {
    const result = { items: [1], next: "next", hasMore: true };
    expect(await collectPages(async () => result, {})).toEqual(result);
  });
});
