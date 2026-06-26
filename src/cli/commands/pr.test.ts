import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { buildPrCommand } from "./pr.js";
import * as prCore from "../../core/pull-requests.js";
import { expectCliRejection } from "../test-utils.js";

vi.mock("../../core/pr-comments.js", async () => {
  const actual = await vi.importActual<typeof import("../../core/pr-comments.js")>("../../core/pr-comments.js");
  return {
    ...actual,
    resolvePrComment: vi.fn(),
    unresolvePrComment: vi.fn(),
  };
});

describe("cli pr command", () => {
  let stdoutSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    process.env.BITBUCKET_WORKSPACE = "acme";
  });
  afterEach(() => {
    stdoutSpy.mockRestore();
    vi.restoreAllMocks();
    delete process.env.BITBUCKET_WORKSPACE;
  });

  it("`pr list -r r1 --state OPEN` calls core with the right args", async () => {
    vi.spyOn(prCore, "listPullRequests").mockResolvedValue({ items: [], hasMore: false });
    const cmd = buildPrCommand({ json: true, pretty: false });
    // `from: "user"` → user args only, no node/script entries.
    await cmd.parseAsync(["list", "-r", "r1", "--state", "OPEN"], { from: "user" });
    expect(prCore.listPullRequests).toHaveBeenCalledWith(expect.anything(), {
      workspace: "acme", repo_slug: "r1", state: "OPEN",
      page: undefined, pagelen: undefined,
    });
  });

  it("`pr view 7 -r r1` resolves and prints PR details", async () => {
    vi.spyOn(prCore, "getPullRequest").mockResolvedValue({ id: 7, title: "T" } as any);
    const cmd = buildPrCommand({ json: true, pretty: false });
    await cmd.parseAsync(["view", "7", "-r", "r1"], { from: "user" });
    expect(prCore.getPullRequest).toHaveBeenCalledWith(expect.anything(), {
      workspace: "acme", repo_slug: "r1", pr_id: 7,
    });
  });

  it("`pr create` requires --title and --source", async () => {
    const cmd = buildPrCommand({ json: true, pretty: false });
    cmd.exitOverride();
    await expect(
      cmd.parseAsync(["create", "-r", "r1"], { from: "user" }),
    ).rejects.toMatchObject({ exitCode: expect.any(Number) });
  });

  it("`pr comment list 7 -r r1` calls core with the right args", async () => {
    const prCommentsCore = await import("../../core/pr-comments.js");
    vi.spyOn(prCommentsCore, "listPrComments").mockResolvedValue({ items: [], hasMore: false });
    const cmd = buildPrCommand({ json: true, pretty: false });
    await cmd.parseAsync(["comment", "list", "7", "-r", "r1"], { from: "user" });
    expect(prCommentsCore.listPrComments).toHaveBeenCalledWith(expect.anything(), {
      workspace: "acme", repo_slug: "r1", pull_request_id: 7,
      page: undefined, pagelen: undefined,
    });
  });

  it("`pr comment create 7 -r r1 -m hi` posts a non-inline comment", async () => {
    const prCommentsCore = await import("../../core/pr-comments.js");
    vi.spyOn(prCommentsCore, "createPrComment").mockResolvedValue({
      id: 99, links: { html: { href: "u" } },
    } as any);
    const cmd = buildPrCommand({ json: true, pretty: false });
    await cmd.parseAsync(["comment", "create", "7", "-r", "r1", "-m", "hi"], { from: "user" });
    expect(prCommentsCore.createPrComment).toHaveBeenCalledWith(expect.anything(), {
      workspace: "acme", repo_slug: "r1", pull_request_id: 7,
      content: "hi", parent_id: undefined, inline: undefined,
    });
  });

  it("`pr list` in text mode appends next-page hint when result.next is set", async () => {
    const nextUrl = "https://api.bitbucket.org/2.0/example/pullrequests?page=xyz";
    vi.spyOn(prCore, "listPullRequests").mockResolvedValue({
      items: [{ id: 1, state: "OPEN", title: "My PR", links: { html: { href: "https://bitbucket.org/acme/r1/pull-requests/1" } } } as any],
      hasMore: true,
      next: nextUrl,
    });
    const cmd = buildPrCommand({ json: false, pretty: false });
    await cmd.parseAsync(["list", "-r", "r1"], { from: "user" });
    const written = (stdoutSpy.mock.calls as [string][]).map(([s]) => s).join("");
    expect(written).toContain(`next page: --page '${nextUrl}'`);
  });

  it("`pr comment create --file foo.ts` without --from or --to throws", async () => {
    const cmd = buildPrCommand({ json: true, pretty: false });
    await expectCliRejection(cmd, {
      argv: ["comment", "create", "7", "-r", "r1", "-m", "x", "--file", "foo.ts"],
      stderrIncludes: "--file requires --from (old-side line) and/or --to (new-side line)",
    });
  });

  it("`pr comment create --file foo.ts --to 134` posts a to-only inline comment (added line)", async () => {
    const prCommentsCore = await import("../../core/pr-comments.js");
    vi.spyOn(prCommentsCore, "createPrComment").mockResolvedValue({
      id: 101, links: { html: { href: "u" } },
    } as any);
    const cmd = buildPrCommand({ json: true, pretty: false });
    await cmd.parseAsync(
      ["comment", "create", "7", "-r", "r1", "-m", "hi", "--file", "foo.ts", "--to", "134"],
      { from: "user" },
    );
    const input = vi.mocked(prCommentsCore.createPrComment).mock.calls[0][1];
    expect(input.inline).toStrictEqual({ path: "foo.ts", to: 134 });
  });

  it("`pr comment create --file foo.ts --from 1` posts a from-only inline comment (deleted line)", async () => {
    const prCommentsCore = await import("../../core/pr-comments.js");
    vi.spyOn(prCommentsCore, "createPrComment").mockResolvedValue({
      id: 102, links: { html: { href: "u" } },
    } as any);
    const cmd = buildPrCommand({ json: true, pretty: false });
    await cmd.parseAsync(
      ["comment", "create", "7", "-r", "r1", "-m", "hi", "--file", "foo.ts", "--from", "1"],
      { from: "user" },
    );
    const input = vi.mocked(prCommentsCore.createPrComment).mock.calls[0][1];
    expect(input.inline).toStrictEqual({ path: "foo.ts", from: 1 });
  });

  it("`pr comment create --from 1 --to 2` (no --file) throws", async () => {
    const cmd = buildPrCommand({ json: true, pretty: false });
    await expectCliRejection(cmd, {
      argv: ["comment", "create", "7", "-r", "r1", "-m", "x", "--from", "1", "--to", "2"],
      stderrIncludes: "--from/--to require --file",
    });
  });

  it("`pr comment delete 7 99 -r r1` calls core and confirms deletion", async () => {
    const prCommentsCore = await import("../../core/pr-comments.js");
    vi.spyOn(prCommentsCore, "deletePrComment").mockResolvedValue(undefined);
    const cmd = buildPrCommand({ json: false, pretty: false });
    await cmd.parseAsync(["comment", "delete", "7", "99", "-r", "r1"], { from: "user" });
    expect(prCommentsCore.deletePrComment).toHaveBeenCalledWith(expect.anything(), {
      workspace: "acme", repo_slug: "r1", pull_request_id: 7, comment_id: 99,
    });
    const written = (stdoutSpy.mock.calls as [string][]).map(([s]) => s).join("");
    expect(written).toContain("deleted comment #99");
  });

  it("`pr comment resolve 7 99 -r r1` calls core and confirms resolution", async () => {
    const prCommentsCore = await import("../../core/pr-comments.js");
    vi.spyOn(prCommentsCore, "resolvePrComment").mockResolvedValue({
      id: 99,
      resolution: {
        user: { display_name: "Author", username: "author", uuid: "{author-uuid}" },
        created_on: "2026-06-02T00:00:00Z",
      },
      links: { html: { href: "u" } },
    } as any);
    const cmd = buildPrCommand({ json: false, pretty: false });

    await cmd.parseAsync(["comment", "resolve", "7", "99", "-r", "r1"], { from: "user" });

    expect(prCommentsCore.resolvePrComment).toHaveBeenCalledWith(expect.anything(), {
      workspace: "acme", repo_slug: "r1", pull_request_id: 7, comment_id: 99,
    });
    const written = (stdoutSpy.mock.calls as [string][]).map(([s]) => s).join("");
    expect(written).toContain("resolved comment #99");
  });

  it("`pr comment edit 7 99 -r r1 -m <text>` calls core with the new content", async () => {
    const prCommentsCore = await import("../../core/pr-comments.js");
    vi.spyOn(prCommentsCore, "updatePrComment").mockResolvedValue({
      id: 99, links: { html: { href: "u" } },
    } as any);
    const cmd = buildPrCommand({ json: true, pretty: false });
    await cmd.parseAsync(
      ["comment", "edit", "7", "99", "-r", "r1", "-m", "new text"],
      { from: "user" },
    );
    expect(prCommentsCore.updatePrComment).toHaveBeenCalledWith(expect.anything(), {
      workspace: "acme", repo_slug: "r1", pull_request_id: 7, comment_id: 99,
      content: "new text",
    });
  });

  it("`pr comment unresolve 7 99 -r r1` calls core and confirms reopening", async () => {
    const prCommentsCore = await import("../../core/pr-comments.js");
    vi.spyOn(prCommentsCore, "unresolvePrComment").mockResolvedValue({
      id: 99,
      resolution: null,
      links: { html: { href: "u" } },
    } as any);
    const cmd = buildPrCommand({ json: false, pretty: false });

    await cmd.parseAsync(["comment", "unresolve", "7", "99", "-r", "r1"], { from: "user" });

    expect(prCommentsCore.unresolvePrComment).toHaveBeenCalledWith(expect.anything(), {
      workspace: "acme", repo_slug: "r1", pull_request_id: 7, comment_id: 99,
    });
    const written = (stdoutSpy.mock.calls as [string][]).map(([s]) => s).join("");
    expect(written).toContain("unresolved comment #99");
  });

  it("`pr comment create --file foo.ts --from 1 --to 2` posts an inline comment", async () => {
    const prCommentsCore = await import("../../core/pr-comments.js");
    vi.spyOn(prCommentsCore, "createPrComment").mockResolvedValue({
      id: 100, links: { html: { href: "u" } },
    } as any);
    const cmd = buildPrCommand({ json: true, pretty: false });
    await cmd.parseAsync(
      ["comment", "create", "7", "-r", "r1", "-m", "hi", "--file", "foo.ts", "--from", "1", "--to", "2"],
      { from: "user" },
    );
    expect(prCommentsCore.createPrComment).toHaveBeenCalledWith(expect.anything(), {
      workspace: "acme", repo_slug: "r1", pull_request_id: 7,
      content: "hi", parent_id: undefined,
      inline: { path: "foo.ts", from: 1, to: 2 },
    });
  });
});
