import { beforeEach, describe, expect, it, vi } from "vitest";
const fetch = vi.hoisted(() => vi.fn());
vi.mock("node-fetch", () => ({ default: fetch }));
import { BitbucketAPI } from "./bitbucket-api.js";
import { classifyError } from "./cli/errors.js";
import { CliError } from "./cli/errors.js";

describe("HTTP regression coverage (#103, #104)", () => {
  beforeEach(() => { fetch.mockReset(); });
  it.each([50, 51, 100])("caps PR page size %i at 50", async (pagelen) => {
    fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ values: [] }) });
    await new BitbucketAPI().getPullRequests("w", "r", "OPEN", undefined, pagelen);
    const url = new URL(fetch.mock.calls[0][0]);
    expect(url.searchParams.get("pagelen")).toBe("50");
    expect(url.searchParams.get("state")).toBe("OPEN");
  });
  it("surfaces API details, redacts credentials, and sends one request on 400", async () => {
    fetch.mockResolvedValue({ ok: false, status: 400, statusText: "Bad Request",
      json: async () => ({ error: { message: "Invalid pagelen secret-password" } }) });
    const api = new BitbucketAPI({ isAuthenticated: async () => true, getAuthHeader: async () => "Basic " + Buffer.from("user:secret-password").toString("base64") });
    await expect(api.getPullRequests("w", "r")).rejects.toThrow("Invalid pagelen [redacted]");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("does not retry HTTP 400 from text endpoints", async () => {
    fetch.mockResolvedValue({ ok: false, status: 400, statusText: "Bad Request",
      json: async () => ({ error: { message: "Invalid diff request" } }) });
    await expect(new BitbucketAPI().getPullRequestDiff("w", "r", 7)).rejects.toMatchObject({ status: 400, message: expect.stringContaining("Invalid diff request") });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("preserves retries for transient server errors", async () => {
    vi.useFakeTimers();
    try {
      fetch.mockResolvedValueOnce({ ok: false, status: 503, statusText: "Unavailable", json: async () => ({}) })
        .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ values: [] }) });
      const request = new BitbucketAPI().getPullRequests("w", "r");
      await vi.runAllTimersAsync();
      await expect(request).resolves.toMatchObject({ pullRequests: [] });
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
  it.each([400, 401, 403, 404, 409, 422, 429, 500, 503])("classifies structured HTTP %i", (status) => {
    expect(classifyError(Object.assign(new Error("upstream failure"), { status })).exitCode).toBe(2);
  });
  it("preserves local and unknown error codes", () => {
    expect(classifyError(new CliError("invalid argument")).exitCode).toBe(1);
    expect(classifyError(new Error("unexpected failure")).exitCode).toBe(3);
  });
});
