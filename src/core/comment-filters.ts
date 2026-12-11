import type { Comment } from "../bitbucket-api.js";
import type { ListPrCommentsInput, ListPrCommentsResult } from "./types.js";

export function filterComments(result: ListPrCommentsResult, input: ListPrCommentsInput): ListPrCommentsResult {
  const since = input.since === undefined ? undefined : Date.parse(input.since);
  if (since !== undefined && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(input.since!) || !Number.isFinite(since))) {
    throw new Error("invalid since: use an ISO 8601 timestamp with a timezone");
  }
  const byId = new Map(result.items.map(c => [c.id, c]));
  const excluded = new Set(input.exclude_authors ?? []);
  const matched = new Set<number>();
  const context = new Set<number>();
  let missingContext = false;
  for (const comment of result.items) {
    if (comment.deleted || excluded.has(comment.user.uuid) || (comment.user.account_id && excluded.has(comment.user.account_id))) continue;
    if (since !== undefined && !(Date.parse(comment.created_on) >= since || Date.parse(comment.updated_on) >= since)) continue;
    const ancestors: Comment[] = [];
    const seen = new Set([comment.id]);
    let root = comment;
    while (root.parent) {
      const parent = byId.get(root.parent.id);
      if (!parent || seen.has(parent.id)) { missingContext = true; break; }
      ancestors.push(parent);
      seen.add(parent.id);
      root = parent;
    }
    if (input.unresolved && (root.parent || root.resolution)) continue;
    matched.add(comment.id);
    for (const ancestor of ancestors) context.add(ancestor.id);
  }
  return {
    ...result,
    items: result.items.filter(c => matched.has(c.id) || context.has(c.id)),
    matched_comment_ids: [...matched],
    context_comment_ids: [...context].filter(id => !matched.has(id)),
    ...(missingContext && { complete: false, reason: "missing_thread_context" }),
  };
}
