import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildPrCommand } from "./pr.js";
import { buildPipelineCommand } from "./pipeline.js";
import * as prCore from "../../core/pull-requests.js";
import * as commentsCore from "../../core/pr-comments.js";
import * as pipelineCore from "../../core/pipelines.js";
import { expectCliRejection } from "../test-utils.js";

describe("PR workflow CLI", () => {
  beforeEach(() => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  });
  afterEach(() => vi.restoreAllMocks());
  const globals = { json: true, pretty: false, workspace: "w" };
  it("passes bounded pagination and exact filters", async () => {
    const core = vi.spyOn(prCore, "listPullRequests").mockResolvedValue({ items: [], hasMore: false });
    await buildPrCommand(globals).parseAsync(["list", "-r", "r", "--all", "--max-items", "200", "--source", "feature/a", "--destination", "release/b", "--author", "id"], { from: "user" });
    expect(core).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ all: true, max_items: 200, source: "feature/a", destination: "release/b", author: "id" }));
  });
  it("rejects unsupported PR page sizes before API calls", async () => {
    const core = vi.spyOn(prCore, "listPullRequests");
    await expect(buildPrCommand(globals).parseAsync(["list", "-r", "r", "--pagelen", "100"], { from: "user" })).rejects.toMatchObject({ exitCode: 1, message: expect.stringContaining("between 10 and 50") });
    expect(core).not.toHaveBeenCalled();
  });
  it("passes repeated excluded authors and comment filters", async () => {
    const core = vi.spyOn(commentsCore, "listPrComments").mockResolvedValue({ items: [], hasMore: false });
    await buildPrCommand(globals).parseAsync(["comment", "list", "7", "-r", "r", "--since", "2026-12-01T00:00:00Z", "--unresolved", "--exclude-author", "a", "--exclude-author", "b"], { from: "user" });
    expect(core).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ since: "2026-12-01T00:00:00Z", unresolved: true, exclude_authors: ["a", "b"] }));
  });
  it("updates only the requested destination", async () => {
    const core = vi.spyOn(prCore, "updatePullRequest").mockResolvedValue({ id: 7 } as any);
    await buildPrCommand(globals).parseAsync(["edit", "7", "-r", "r", "--destination", "integration/a"], { from: "user" });
    expect(core).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ destination_branch: "integration/a", title: undefined, description: undefined }));
  });
  it("stops before a write for unreadable description input", async () => {
    const core = vi.spyOn(prCore, "updatePullRequest");
    await expectCliRejection(buildPrCommand(globals), { argv: ["edit", "7", "-r", "r", "--description-file", "/missing/body.md"], stderrIncludes: "Cannot read description input" });
    expect(core).not.toHaveBeenCalled();
  });
  it("passes automatic pagination to pipeline and step lists", async () => {
    const pipelines = vi.spyOn(pipelineCore, "listPipelines").mockResolvedValue({ items: [], hasMore: false });
    const steps = vi.spyOn(pipelineCore, "listPipelineSteps").mockResolvedValue({ items: [], hasMore: false });
    await buildPipelineCommand(globals).parseAsync(["list", "-r", "r", "--all", "--max-items", "20"], { from: "user" });
    await buildPipelineCommand(globals).parseAsync(["step", "list", "uuid", "-r", "r", "--all"], { from: "user" });
    expect(pipelines).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ all: true, max_items: 20 }));
    expect(steps).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ all: true, pipeline_uuid: "uuid" }));
  });
});
