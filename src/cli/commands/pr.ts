import { getPrStatus } from "../../core/pr-status.js";
import { readDescription } from "../description-input.js";
import { getPrChecks, formatPrChecks } from "../../core/pr-checks.js";
import { Command } from "commander";
import * as prCore from "../../core/pull-requests.js";
import * as prCommentsCore from "../../core/pr-comments.js";
import { resolveWorkspace } from "../../validation.js";
import { createApiClient } from "../api-client.js";
import { emit, emitPaginated, OutputContext } from "../format.js";
import { CliError } from "../errors.js";
import { action } from "../action.js";
import { parsePrPagelenOpt, parseIntOpt, parseIntStrict, parsePagelenOpt, propagateExitOverride } from "../utils.js";

export interface PrCommandOptions {
  json: boolean;
  pretty: boolean;
  workspace?: string;
}

export function buildPrCommand(globalOpts: PrCommandOptions): Command {
  const cmd = new Command("pr").description("Pull request operations");
  const ctx = (): OutputContext => ({ json: globalOpts.json, pretty: globalOpts.pretty });
  const ws = (): string => resolveWorkspace(globalOpts.workspace);

  cmd.command("list")
    .description("List pull requests in a repository")
    .requiredOption("-r, --repo <slug>", "Repository slug")
    .option("--source <branch>", "Exact source branch")
    .option("--destination <branch>", "Exact destination branch")
    .option("--author <account-id>", "Exact author account ID or UUID")
    .option("--state <state>", "Filter by state (one of: OPEN, MERGED, DECLINED, SUPERSEDED)")
    .option("--all", "Follow pages (default limit: 1000 items)")
    .option("--max-items <n>", "Maximum items with --all", parseIntOpt)
    .option("--page <page>", "Page number or opaque next URL")
    .option("--pagelen <n>", "Items per page (10-50)", parsePrPagelenOpt)
    .action(action(async (opts) => {
      if (opts.state !== undefined) {
        const validStates = ["OPEN", "MERGED", "DECLINED", "SUPERSEDED"];
        if (!validStates.includes(opts.state)) {
          throw new CliError(`--state must be one of ${validStates.join(", ")}; got: ${opts.state}`);
        }
      }
      const result = await prCore.listPullRequests(createApiClient(), {
        workspace: ws(), repo_slug: opts.repo,
        ...(opts.source !== undefined && { source: opts.source }),
        ...(opts.destination !== undefined && { destination: opts.destination }),
        ...(opts.author !== undefined && { author: opts.author }),
        state: opts.state, page: opts.page, pagelen: opts.pagelen,
        ...(opts.all !== undefined && { all: opts.all }),
        ...(opts.maxItems !== undefined && { max_items: opts.maxItems }),
      });
      emitPaginated(ctx(), result, () =>
        result.items.map((p) =>
          `#${p.id}\t${p.state}\t${p.title}\t${p.links.html.href}`,
        ).join("\n") || "(no pull requests)",
      );
    }));

  cmd.command("status <id>")
    .description("Show PR metadata, CI, recorded approvals, and unresolved threads")
    .requiredOption("-r, --repo <slug>", "Repository slug")
    .action(action(async (id: string, opts) => {
      const result = await getPrStatus(createApiClient(), { workspace: ws(), repo_slug: opts.repo, pr_id: parseIntStrict(id, "pr id") });
      emit(ctx(), result, () => [
        `#${result.pr.id} ${result.pr.state}: ${result.pr.url}`,
        `${result.pr.source} -> ${result.pr.destination}`,
        `completeness: ${result.completeness}`,
        `head changed: ${result.head_changed ?? "unknown"}; final head: ${result.final_head_sha ?? "unknown"}`,
        formatPrChecks(result.checks),
        `approvals: ${result.approvals.completeness}${result.approvals.recorded ? ` (${result.approvals.recorded.length} recorded)` : ""}; merge requirements: not evaluated`,
        `comments: ${result.comments.completeness}; unresolved threads: ${result.comments.unresolved_threads ?? "unknown"}${result.comments.error ? `: ${result.comments.error}` : ""}`,
        ...(result.observation_error ? [`observation error: ${result.observation_error}`] : []),
      ].join("\n"));
    }));

  cmd.command("checks <id>")
    .description("Show CI results for the current PR head commit")
    .requiredOption("-r, --repo <slug>", "Repository slug")
    .action(action(async (id: string, opts) => {
      const result = await getPrChecks(createApiClient(), { workspace: ws(), repo_slug: opts.repo, pr_id: parseIntStrict(id, "pr id") });
      emit(ctx(), result, () => formatPrChecks(result));
    }));

  cmd.command("view <id>")
    .description("Show details for a single pull request")
    .requiredOption("-r, --repo <slug>", "Repository slug")
    .action(action(async (id: string, opts) => {
      const pr_id = parseIntStrict(id, "pr id");
      const pr = await prCore.getPullRequest(createApiClient(), {
        workspace: ws(), repo_slug: opts.repo, pr_id,
      });
      emit(ctx(), pr, () =>
        [`#${pr.id} ${pr.title}`, `state: ${pr.state}`, `url: ${pr.links.html.href}`,
          pr.description ? `\n${pr.description}` : ""].join("\n"),
      );
    }));

  cmd.command("create")
    .description("Create a pull request")
    .requiredOption("-r, --repo <slug>", "Repository slug")
    .requiredOption("-t, --title <title>", "PR title")
    .requiredOption("-s, --source <branch>", "Source branch")
    .option("-d, --destination <branch>", "Destination branch (defaults to repo main)")
    .option("--description <text>", "PR description (Markdown)")
    .option("--description-file <path>", "Read description from UTF-8 file or - for stdin")
    .option("--close-source-branch", "Close source branch on merge", false)
    .option("--reviewer <uuid...>", "Reviewer account UUIDs")
    .action(action(async (opts) => {
      const pr = await prCore.createPullRequest(createApiClient(), {
        workspace: ws(), repo_slug: opts.repo,
        title: opts.title, source_branch: opts.source,
        destination_branch: opts.destination, description: await readDescription(opts.description, opts.descriptionFile),
        close_source_branch: opts.closeSourceBranch, reviewers: opts.reviewer,
      });
      emit(ctx(), pr, () => `created PR #${pr.id}: ${pr.links.html.href}`);
    }));

  cmd.command("edit <id>")
    .description("Update PR title, description, or destination branch")
    .requiredOption("-r, --repo <slug>", "Repository slug")
    .option("-t, --title <title>", "New title")
    .option("--description <text>", "New description")
    .option("--description-file <path>", "Read description from UTF-8 file or - for stdin")
    .option("-d, --destination <branch>", "New destination branch")
    .action(action(async (id: string, opts) => {
      const description = await readDescription(opts.description, opts.descriptionFile);
      if (opts.title === undefined && description === undefined && opts.destination === undefined) {
        throw new CliError("Provide --title, --description, --description-file, or --destination");
      }
      const pr = await prCore.updatePullRequest(createApiClient(), {
        workspace: ws(), repo_slug: opts.repo,
        pull_request_id: parseIntStrict(id, "pr id"),
        title: opts.title, description,
        ...(opts.destination !== undefined && { destination_branch: opts.destination }),
      });
      emit(ctx(), pr, () => `updated PR #${pr.id}: ${pr.links.html.href}\n${pr.source?.branch.name ?? "unknown"} -> ${pr.destination?.branch.name ?? "unknown"}`);
    }));

  cmd.command("diff <id>")
    .description("Print the unified diff for a pull request")
    .requiredOption("-r, --repo <slug>", "Repository slug")
    .action(action(async (id: string, opts) => {
      const result = await prCore.getPullRequestDiff(createApiClient(), {
        workspace: ws(), repo_slug: opts.repo,
        pull_request_id: parseIntStrict(id, "pr id"),
      });
      emit(ctx(), result, () => result.diff);
    }));

  const comment = cmd.command("comment").description("Pull request comment operations");

  comment.command("list <id>")
    .description("List comments on a pull request")
    .requiredOption("-r, --repo <slug>", "Repository slug")
    .option("--since <timestamp>", "Created or updated at/after ISO 8601 timestamp")
    .option("--unresolved", "Only unresolved threads (includes ancestor context)")
    .option("--exclude-author <account-id>", "Exclude matching authors (repeatable)", (value: string, previous: string[]) => [...previous, value], [])
    .option("--all", "Follow pages (default limit: 1000 items)")
    .option("--max-items <n>", "Maximum items with --all", parseIntOpt)
    .option("--page <page>", "Page number or opaque next URL")
    .option("--pagelen <n>", "Items per page (10-100)", parsePagelenOpt)
    .action(action(async (id: string, opts) => {
      const result = await prCommentsCore.listPrComments(createApiClient(), {
        workspace: ws(), repo_slug: opts.repo,
        pull_request_id: parseIntStrict(id, "pr id"),
        ...(opts.since !== undefined && { since: opts.since }),
        ...(opts.unresolved !== undefined && { unresolved: opts.unresolved }),
        ...(opts.excludeAuthor.length > 0 && { exclude_authors: opts.excludeAuthor }),
        page: opts.page, pagelen: opts.pagelen,
        ...(opts.all !== undefined && { all: opts.all }),
        ...(opts.maxItems !== undefined && { max_items: opts.maxItems }),
      });
      emitPaginated(ctx(), result, () =>
        result.items.map((c) =>
          `#${c.id}${result.context_comment_ids?.includes(c.id) ? " (context)" : ""}\t@${c.user.username}\t${c.content.raw.split("\n")[0].slice(0, 80)}`,
        ).join("\n") || "(no comments)",
      );
    }));

  comment.command("create <id>")
    .description("Create a comment on a pull request (optionally inline or as a reply)")
    .requiredOption("-r, --repo <slug>", "Repository slug")
    .requiredOption("-m, --message <text>", "Comment text")
    .option("--parent <commentId>", "Reply to comment id", parseIntOpt)
    .option("--file <path>", "Inline comment: file path")
    .option("--from <line>", "Inline comment: old-version line number (use alone for deleted lines)", parseIntOpt)
    .option("--to <line>", "Inline comment: new-version line number (use alone for added/context lines)", parseIntOpt)
    .action(action(async (id: string, opts) => {
      const hasFile = opts.file !== undefined;
      const hasFrom = opts.from !== undefined;
      const hasTo = opts.to !== undefined;
      if (hasFile && !hasFrom && !hasTo) {
        throw new CliError(
          "--file requires --from (old-side line) and/or --to (new-side line)",
        );
      }
      if (!hasFile && (hasFrom || hasTo)) {
        throw new CliError("--from/--to require --file (inline comment needs a file path)");
      }
      const inline = hasFile
        ? {
            path: opts.file!,
            ...(hasFrom && { from: opts.from }),
            ...(hasTo && { to: opts.to }),
          }
        : undefined;
      const c = await prCommentsCore.createPrComment(createApiClient(), {
        workspace: ws(), repo_slug: opts.repo,
        pull_request_id: parseIntStrict(id, "pr id"),
        content: opts.message,
        parent_id: opts.parent,
        inline,
      });
      emit(ctx(), c, () => `created comment #${c.id}: ${c.links.html.href}`);
    }));

  comment.command("edit <id> <commentId>")
    .description("Edit an existing comment on a pull request")
    .requiredOption("-r, --repo <slug>", "Repository slug")
    .requiredOption("-m, --message <text>", "New comment text (replaces the old content)")
    .action(action(async (id: string, commentId: string, opts) => {
      const c = await prCommentsCore.updatePrComment(createApiClient(), {
        workspace: ws(), repo_slug: opts.repo,
        pull_request_id: parseIntStrict(id, "pr id"),
        comment_id: parseIntStrict(commentId, "comment id"),
        content: opts.message,
      });
      emit(ctx(), c, () => `updated comment #${c.id}: ${c.links.html.href}`);
    }));

  comment.command("delete <id> <commentId>")
    .description("Delete a comment on a pull request (Bitbucket soft-deletes; replies stay but lose their parent)")
    .requiredOption("-r, --repo <slug>", "Repository slug")
    .action(action(async (id: string, commentId: string, opts) => {
      const comment_id = parseIntStrict(commentId, "comment id");
      await prCommentsCore.deletePrComment(createApiClient(), {
        workspace: ws(), repo_slug: opts.repo,
        pull_request_id: parseIntStrict(id, "pr id"),
        comment_id,
      });
      emit(ctx(), { id: comment_id, deleted: true }, () => `deleted comment #${comment_id}`);
    }));

  comment.command("resolve <id> <commentId>")
    .description("Resolve a pull request comment thread")
    .requiredOption("-r, --repo <slug>", "Repository slug")
    .action(action(async (id: string, commentId: string, opts) => {
      const comment_id = parseIntStrict(commentId, "comment id");
      const resolution = await prCommentsCore.resolvePrComment(createApiClient(), {
        workspace: ws(), repo_slug: opts.repo,
        pull_request_id: parseIntStrict(id, "pr id"),
        comment_id,
      });
      emit(
        ctx(),
        { comment_id, resolution },
        () => `resolved comment #${comment_id}`,
      );
    }));

  comment.command("unresolve <id> <commentId>")
    .description("Unresolve a pull request comment thread")
    .requiredOption("-r, --repo <slug>", "Repository slug")
    .action(action(async (id: string, commentId: string, opts) => {
      const comment_id = parseIntStrict(commentId, "comment id");
      await prCommentsCore.unresolvePrComment(createApiClient(), {
        workspace: ws(), repo_slug: opts.repo,
        pull_request_id: parseIntStrict(id, "pr id"),
        comment_id,
      });
      emit(
        ctx(),
        { comment_id, resolution: null },
        () => `unresolved comment #${comment_id}`,
      );
    }));

  propagateExitOverride(cmd);
  return cmd;
}
