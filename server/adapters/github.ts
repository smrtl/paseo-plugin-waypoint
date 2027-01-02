// Git and GitHub through the `git` and `gh` already set up on the daemon machine.
import { execFile } from "node:child_process";
import { Unreachable, type CheckCounts, type Forge, type PullRequest, type RequestedChanges } from "../../shared/core/engine-ports";

/** What GitHub says when a request took it too long. */
const TIMEOUT = /HTTP 50[24]|respond to your request in time|something went wrong while executing your query/i;

/** Whether `gh` or `git` failed to get an answer at all, as opposed to being told no. */
export function isUnreachable(message: string): boolean {
  return (
    TIMEOUT.test(message) ||
    // What git says over https, and ssh, which words these in its own way.
    /could not resolve (host|proxy)|name resolution|failed to connect to|could(n't| not) connect to server|(connection|operation) timed out|no route to host|connection closed by/i.test(message) ||
    /error connecting to|dial tcp|i\/o timeout|TLS handshake timeout|connection (refused|reset)|network is unreachable|unexpected EOF|HTTP 503/i.test(message)
  );
}

const failure = (message: string) => (isUnreachable(message) ? new Unreachable(message) : new Error(message));

/** Resolves with the trimmed output; rejects with what the command said. */
function run(command: string, args: string[], cwd?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { cwd, timeout: 60_000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" } },
      (error, stdout, stderr) => {
        // Node's own reason for cutting the output off must not give way to a warning on stderr.
        // The output is kept: GitHub answers in part, and `gh` counts that as a failure.
        if (error) {
          const text = (!error.message.includes("maxBuffer") && stderr.trim()) || error.message;
          // Killed is the time limit above, unless the output was what got too long.
          const gone = (error.killed && !error.message.includes("maxBuffer")) || isUnreachable(text);
          reject(Object.assign(gone ? new Unreachable(text) : new Error(text), { stdout }));
        }
        else resolve(stdout.trim());
      },
    );
  });
}

const succeeds = (promise: Promise<unknown>) =>
  promise.then(
    () => true,
    () => false,
  );

function requireUrl(url: string): string {
  if (!/^https:\/\/\S+$/.test(url)) throw new Error("A pull request is given as its https URL");
  return url;
}

interface PrView {
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  headRefName: string;
  headRefOid: string;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  mergeStateStatus: string;
}

/** A check run has a status and conclusion; a commit status only a state. */
interface Check {
  name?: string;
  context?: string;
  status?: string;
  conclusion?: string;
  state?: string;
}

const FAILED = ["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"];

/** How one check stands. */
function outcome({ status, conclusion, state }: Check): keyof CheckCounts {
  const result = conclusion || state || "";
  if (FAILED.includes(result)) return "failed";
  if ((status && status !== "COMPLETED") || state === "PENDING" || state === "EXPECTED") return "running";
  return result === "NEUTRAL" || result === "SKIPPED" ? "skipped" : "passed";
}

export function readiness(
  pr: Pick<PrView, "mergeable" | "mergeStateStatus">,
  checks: Check[] | null,
): Pick<PullRequest, "conflict" | "checks" | "checkCounts" | "checksUnread" | "failing" | "blocked" | "behind"> {
  const conflict = pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY";
  const outcomes = (checks ?? []).map(outcome);
  const count = (of: keyof CheckCounts) => outcomes.filter((o) => o === of).length;
  const failing = (checks ?? []).filter((c) => outcome(c) === "failed").map((c) => c.name ?? c.context ?? "unnamed");
  const running = checks ? outcomes.includes("running") : pr.mergeStateStatus === "UNSTABLE";
  return {
    conflict,
    failing,
    checksUnread: checks === null,
    checkCounts: checks && { passed: count("passed"), failed: count("failed"), running: count("running"), skipped: count("skipped") },
    checks: failing.length ? "failed" : running ? "pending" : "passed",
    behind: !conflict && pr.mergeStateStatus === "BEHIND",
    // UNKNOWN is GitHub still working it out.
    blocked: !conflict && (pr.mergeable === "UNKNOWN" || ["BLOCKED", "BEHIND", "DRAFT", "UNKNOWN"].includes(pr.mergeStateStatus)),
  };
}

type Author = { login: string; __typename: string } | null;

type By = { authorAssociation: string; author: Author };

interface Reviews {
  reviewDecision?: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  latestOpinionatedReviews?: { nodes: ({ id: string; state: string } & By)[] } | null;
  /** The same, of people who can write to the repository. */
  writers?: { nodes: { author: Author }[] } | null;
  reviewRequests?: { nodes: ({ requestedReviewer: { login?: string } | null } | null)[] } | null;
}

const isBot = (author: Author) => author?.__typename === "Bot";

/**
 * Whose words reach an agent. Anyone can review a public pull request, so only people the
 * repository knows count, and bots, which someone with access has to install. The association
 * alone misses members who keep their membership of the organization private.
 */
function trust(writers: Reviews["writers"]): (by: By) => boolean {
  const logins = new Set((writers?.nodes ?? []).map((w) => w.author?.login));
  return ({ author, authorAssociation }) =>
    !!author && (isBot(author) || logins.has(author.login) || ["OWNER", "MEMBER", "COLLABORATOR"].includes(authorAssociation));
}

export function reviewState(pr: Reviews): Pick<PullRequest, "needsReview" | "changesRequested" | "reviewRequests" | "review"> {
  // The reviews that still stand, of those whose word counts.
  const standing = (pr.latestOpinionatedReviews?.nodes ?? []).filter(trust(pr.writers));
  const changesRequested: RequestedChanges[] = standing
    .filter((r) => r.state === "CHANGES_REQUESTED")
    .map((r) => ({ id: r.id, author: r.author!.login, bot: isBot(r.author) }));
  // The decision says nothing of approvals where the repository requires no review.
  const approved = standing.some((r) => r.state === "APPROVED");
  return {
    review: changesRequested.length ? "changes_requested" : pr.reviewDecision === "REVIEW_REQUIRED" ? "required" : approved ? "approved" : null,
    changesRequested,
    reviewRequests: (pr.reviewRequests?.nodes ?? []).flatMap((r) => r?.requestedReviewer?.login ?? []),
    // A person who wants changes is waited for, also where the repository does not require it. The
    // decision CHANGES_REQUESTED does not say so much: it may be that of a bot, which may never look
    // again, or of a stranger. Where that blocks the merge, a person is asked after a while.
    needsReview: pr.reviewDecision === "REVIEW_REQUIRED" || changesRequested.some((r) => !r.bot),
  };
}

const WRITERS = "writers: latestOpinionatedReviews(last: 50, writersOnly: true) { nodes { author { login __typename } } }";
const REVIEW_FIELDS = `reviewDecision ${WRITERS}
  reviewRequests(first: 50) { nodes { requestedReviewer { ... on User { login } } } }
  latestOpinionatedReviews(last: 50) { nodes { id state authorAssociation author { login __typename } } }`;

const TEXTS_QUERY = `query($url: URI!, $after: String) { resource(url: $url) { ... on PullRequest {
  ${WRITERS}
  reviews(last: 100, states: [CHANGES_REQUESTED, APPROVED]) { nodes { id state body author { login __typename } } }
  reviewThreads(first: 50, after: $after) {
    nodes { isResolved path line originalLine comments(first: 50) { nodes { body authorAssociation author { login __typename } } } }
    pageInfo { hasNextPage endCursor }
  }
} } }`;

export interface ReviewTexts {
  writers: Reviews["writers"];
  /** Oldest first. */
  reviews: { nodes: { id: string; state: string; body: string; author: Author }[] };
  reviewThreads: {
    nodes: {
      isResolved: boolean;
      path: string;
      line: number | null;
      originalLine: number | null;
      comments: { nodes: ({ body: string } & By)[] };
    }[];
  };
}

/**
 * A review as a developer is to read it. It stands for all its author still wants: requests for
 * changes that it replaced before they were handed over, and every open thread they wrote in, as
 * comments on lines are often made before the review that asks for changes. Null if it is gone.
 */
export function reviewText(id: string, { writers, reviews, reviewThreads }: ReviewTexts, handled: string[] = []): string | null {
  const at = reviews.nodes.findIndex((r) => r.id === id && r.state === "CHANGES_REQUESTED");
  const login = reviews.nodes[at]?.author?.login;
  if (!login) return null;
  const bodies: string[] = [];
  for (const review of reviews.nodes.slice(0, at + 1).reverse()) {
    if (review.author?.login !== login) continue;
    if (review.state !== "CHANGES_REQUESTED" || handled.includes(review.id)) break;
    if (review.body.trim()) bodies.unshift(review.body.trim());
  }
  const trusted = trust(writers);
  const threads = reviewThreads.nodes
    .filter((t) => !t.isResolved && t.comments.nodes.some((c) => c.author?.login === login))
    .map((t) => {
      const line = t.line ?? t.originalLine;
      const said = t.comments.nodes.filter(trusted).map((c) => `${c.author!.login}: ${c.body.trim()}`);
      return `- ${t.path}${line ? `:${line}` : ""}\n  ${said.join("\n").replace(/\n/g, "\n  ")}`;
    });
  return [...bodies, ...(threads.length ? [threads.join("\n")] : [])].join("\n\n") || "(It says nothing more.)";
}

function toPullRequest(found: PrView & Reviews, checks: Check[] | null): PullRequest {
  return {
    url: found.url,
    state: found.state === "MERGED" ? "merged" : found.state === "OPEN" ? "open" : "closed",
    head: found.headRefName,
    sha: found.headRefOid,
    ...readiness(found, checks),
    ...reviewState(found),
  };
}

/** How many pull requests one query asks about. */
const BATCH = 20;
/**
 * A query GitHub gives up on is asked again in halves, down to the pull request it chokes on. After
 * this many failures of one batch, what is left is not split further: GitHub itself is struggling.
 */
const SPLIT_FAILURES = 8;

const BATCH_FIELDS = `... on PullRequest {
  url state headRefName headRefOid mergeable mergeStateStatus
  ${REVIEW_FIELDS}
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) {
    nodes { ... on CheckRun { name status conclusion } ... on StatusContext { context state } }
    pageInfo { hasNextPage }
  } } } } }
}`;

export function batchQuery(count: number): string {
  const each = Array.from({ length: count }, (_, i) => i);
  return `query(${each.map((i) => `$u${i}: URI!`).join(", ")}) {
${each.map((i) => `p${i}: resource(url: $u${i}) { ...pr }`).join("\n")}
}
fragment pr on UniformResourceLocatable { ${BATCH_FIELDS} }`;
}

type BatchPr = PrView & Reviews & {
  commits: { nodes: { commit: { statusCheckRollup: { contexts: { nodes: Check[]; pageInfo: { hasNextPage: boolean } } } | null } }[] };
};

interface BatchBody {
  data?: Record<string, BatchPr | null> | null;
  errors?: GraphError[];
}

interface GraphError {
  message: string;
  path?: (string | number)[];
}

/** Whether a pull request can do without what this error is about: who is asked for a review, which may be a team. */
const isOptional = (error: GraphError) => !!error.path?.includes("reviewRequests");

/**
 * Reads the answer to `batchQuery`, in the order asked. "alone" is for a pull request that has to
 * be asked about by itself: it has more checks than one page, or the query does not find it, which
 * is also so after its repository was renamed. Throws when there is no answer.
 */
export function readBatch(body: BatchBody, count: number): (PullRequest | Error | "alone")[] {
  const data = body.data;
  // An error without a path is about the query as a whole.
  const general = (body.errors ?? []).filter((e) => !e.path?.length).map((e) => e.message).join("; ");
  if (!data || TIMEOUT.test(general)) throw failure(general || body.errors?.map((e) => e.message).join("; ") || "GitHub gave no answer");
  return Array.from({ length: count }, (_, i) => {
    const found = data[`p${i}`];
    const errors = (body.errors ?? []).filter((e) => e.path?.[0] === `p${i}`);
    // A token may not be allowed to read checks; the merge state then has to do.
    const unreadable = errors.some((e) => e.path!.includes("statusCheckRollup"));
    const other = errors.find((e) => !e.path!.includes("statusCheckRollup") && !isOptional(e));
    if (other) return failure(other.message);
    if (!found && general) return failure(general);
    // `gh pr view` follows a renamed or transferred repository, which `resource` does not.
    if (found === null) return "alone";
    if (!found?.url) return new Error("GitHub has no pull request at this URL");
    if (found.state !== "OPEN") return toPullRequest(found, []);
    if (unreadable) return toPullRequest(found, null);
    const contexts = found.commits.nodes[0]?.commit.statusCheckRollup?.contexts;
    if (contexts?.pageInfo.hasNextPage) return "alone";
    return toPullRequest(found, contexts?.nodes ?? []);
  });
}

function isAnswer(output: string | undefined): boolean {
  try {
    const body = JSON.parse(output ?? "") as BatchBody;
    return !!(body.data || body.errors);
  } catch {
    return false;
  }
}

export function githubForge(): Forge {
  const git = (repo: string, ...args: string[]) => run("git", args, repo);
  const onRemote = async (repo: string, branch: string) =>
    (await git(repo, "ls-remote", "origin", `refs/heads/${branch}`)).split(/\s+/)[0] || null;

  const ask = async <T>(repo: string, url: string, text: string, ...fields: string[]): Promise<T> => {
    const args = ["api", "graphql", "--hostname", new URL(requireUrl(url)).host, "-f", `query=${text}`, "-f", `url=${url}`];
    const output = await run("gh", [...args, ...fields], repo).catch((error: Error & { stdout?: string }) => {
      if (!isAnswer(error.stdout)) throw error;
      return error.stdout!;
    });
    const body = JSON.parse(output) as { data?: { resource: T | null } | null; errors?: GraphError[] };
    const fatal = body.errors?.find((e) => !isOptional(e));
    if (fatal) throw failure(fatal.message);
    if (!body.data?.resource) throw new Error("GitHub has no pull request at this URL");
    return body.data.resource;
  };

  /** One query for pull requests of one host. */
  async function query(
    repo: string,
    host: string,
    urls: string[],
    failed = { count: 0 },
  ): Promise<(PullRequest | Error | "alone")[]> {
    try {
      const args = ["api", "graphql", "--hostname", host, "-f", `query=${batchQuery(urls.length)}`];
      const output = await run("gh", [...args, ...urls.flatMap((url, i) => ["-f", `u${i}=${url}`])], repo).catch(
        (error: Error & { stdout?: string }) => {
          // Only a GraphQL answer says more than `gh` did; a refused login prints JSON too.
          if (!isAnswer(error.stdout)) throw error;
          return error.stdout!;
        },
      );
      return readBatch(JSON.parse(output) as BatchBody, urls.length);
    } catch (error) {
      // GitHub gives up on a query that takes it too long, which fewer pull requests may not.
      if (urls.length === 1 || ++failed.count > SPLIT_FAILURES || !TIMEOUT.test((error as Error).message)) throw error;
      const half = Math.ceil(urls.length / 2);
      // A half that fails must not keep the other from being asked about.
      const part = (some: string[]) => query(repo, host, some, failed).catch((e: Error) => some.map(() => e));
      return [...(await part(urls.slice(0, half))), ...(await part(urls.slice(half)))];
    }
  }

  const forge: Forge = {
    async problem(repo) {
      try {
        await run("gh", ["auth", "status"]);
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        return text.includes("ENOENT")
          ? "The GitHub CLI `gh` is not installed on this machine"
          : "`gh` is not logged in. Run `gh auth login` on this machine";
      }
      // Pushing can work, over SSH, while the login has no access to the repository's pull requests.
      return run("gh", ["pr", "list", "--limit", "1", "--json", "number"], repo).then(
        () => null,
        (error: Error) => `\`gh\` cannot read this repository's pull requests: ${error.message}`,
      );
    },
    async defaultBranch(repo) {
      const head = await git(repo, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").catch(() => "");
      if (head) return head.replace(/^origin\//, "");
      const named = await run("gh", ["repo", "view", "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"], repo);
      if (!named) throw new Error("Cannot tell the default branch. Set the base branch in the project settings");
      return named;
    },
    async branchExists(repo, branch) {
      if (await succeeds(git(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`))) return true;
      return (await onRemote(repo, branch)) !== null;
    },
    onRemote: async (repo, branch) => (await onRemote(repo, branch)) !== null,
    async startPoint(repo, base) {
      if ((await onRemote(repo, base)) === null) return base;
      await git(repo, "fetch", "origin", base);
      return `refs/remotes/origin/${base}`;
    },
    async unpushed(directory, branch) {
      if (await git(directory, "status", "--porcelain")) return "There are uncommitted changes";
      const [head, remote] = [await git(directory, "rev-parse", "HEAD"), await onRemote(directory, branch)];
      return head === remote ? null : `The commits are not all on origin/${branch}`;
    },
    async pullRequest(repo, url): Promise<PullRequest> {
      const view = async (fields: string) =>
        JSON.parse(await run("gh", ["pr", "view", requireUrl(url), "--json", fields], repo));
      const found = (await view("url,state,headRefName,headRefOid,mergeable,mergeStateStatus")) as PrView;
      const open = found.state === "OPEN";
      // A token may not be allowed to read checks; the merge state then has to do.
      const rollup = open
        ? await view("statusCheckRollup").then(
            (r) => r.statusCheckRollup as Check[],
            () => null,
          )
        : [];
      // `gh pr view` does not say which of someone's reviews still stands.
      const reviews = open
        ? await ask<Reviews>(repo, found.url, `query($url: URI!) { resource(url: $url) { ... on PullRequest { ${REVIEW_FIELDS} } } }`)
        : {};
      return toPullRequest({ ...found, ...reviews }, rollup);
    },
    async pullRequests(repo, urls) {
      const results = new Map<string, PullRequest | Error>();
      const hosts = new Map<string, string[]>();
      for (const url of urls) {
        try {
          const { host } = new URL(requireUrl(url));
          hosts.set(host, [...(hosts.get(host) ?? []), url]);
        } catch (error) {
          results.set(url, error as Error);
        }
      }
      for (const [host, all] of hosts) {
        for (let from = 0; from < all.length; from += BATCH) {
          const asked = all.slice(from, from + BATCH);
          // What fails for one query says nothing about the others.
          const answers = await query(repo, host, asked).catch((error: Error) => asked.map(() => error));
          for (const [i, pr] of answers.entries()) {
            results.set(asked[i], pr === "alone" ? await forge.pullRequest(repo, asked[i]).catch((error: Error) => error) : pr);
          }
        }
      }
      return results;
    },
    async reviewTexts(repo, url, ids, handled) {
      type Page = ReviewTexts & { reviewThreads: { pageInfo: { hasNextPage: boolean; endCursor: string } } };
      // A URL from before the repository was renamed is not found by GraphQL.
      const { url: current } = JSON.parse(await run("gh", ["pr", "view", requireUrl(url), "--json", "url"], repo)) as { url: string };
      const all = await ask<Page>(repo, current, TEXTS_QUERY);
      let { pageInfo } = all.reviewThreads;
      while (pageInfo.hasNextPage) {
        const { reviewThreads } = await ask<Page>(repo, current, TEXTS_QUERY, "-f", `after=${pageInfo.endCursor}`);
        all.reviewThreads.nodes.push(...reviewThreads.nodes);
        ({ pageInfo } = reviewThreads);
      }
      const texts = new Map<string, string>();
      for (const id of ids) {
        // One that was dismissed meanwhile is left out.
        const text = reviewText(id, all, handled);
        if (text !== null) texts.set(id, text);
      }
      return texts;
    },
    async requestReview(repo, url, login) {
      const { host, pathname } = new URL(requireUrl(url));
      const [, owner, name, number] = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(pathname) ?? [];
      if (!number) throw new Error("This is not the URL of a pull request on GitHub");
      const path = `repos/${owner}/${name}/pulls/${number}/requested_reviewers`;
      await run("gh", ["api", "--method", "POST", "--hostname", host, path, "-f", `reviewers[]=${login}`], repo);
    },
    async headOf(directory) {
      return git(directory, "rev-parse", "HEAD");
    },
    async merge(repo, url, method, sha) {
      await run("gh", ["pr", "merge", requireUrl(url), `--${method}`, "--match-head-commit", sha], repo).catch(
        async (error) => {
          if ((await forge.pullRequest(repo, url)).state !== "merged") throw error;
        },
      );
    },
    async deleteBranch(repo, branch, sha) {
      const ref = `refs/heads/${branch}`;
      if ((await onRemote(repo, branch)) === sha) {
        await git(repo, "push", `--force-with-lease=${ref}:${sha}`, "origin", `:${ref}`);
      }
      const local = await git(repo, "rev-parse", "--verify", "--quiet", ref).catch(() => null);
      // Still checked out if its workspace was kept, which is fine.
      if (local === sha) await succeeds(git(repo, "branch", "-D", branch));
    },
    async close(repo, url) {
      await run("gh", ["pr", "close", requireUrl(url)], repo).catch(async (error) => {
        if ((await forge.pullRequest(repo, url)).state === "open") throw error;
      });
    },
  };
  return forge;
}
