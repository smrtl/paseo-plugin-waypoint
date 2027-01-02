// Random events, restarts and failures against the whole engine (plan M8). Each seed replays exactly.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openSqlite } from "../server/adapters/sqlite";
import { Engine } from "../server/engine/engine";
import { answer, detach, flag, forceDone, retry, sendBackToRework, setStatus } from "../shared/core/manual";
import { holdsTask } from "../shared/core/lifecycle";
import type { Task } from "../shared/core/model";
import { Service, type Command } from "../shared/core/service";
import { createTask } from "../shared/core/tasks";
import { FakeWorld, openPullRequest } from "./fake-ports";
import { person } from "./support";

const SEEDS = Number(process.env.WAYPOINT_SEEDS ?? 60);
const STEPS = 250;
const MINUTE = 60_000;

/** A small seeded generator (mulberry32). */
function random(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p: number) => next() < p,
    below: (n: number) => Math.floor(next() * n),
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)],
  };
}

let dir: string;
let storage: ReturnType<typeof openSqlite>;
const logged: string[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "waypoint-random-"));
  logged.length = 0;
  // The spread of the waits between tries, or a seed would not replay.
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  vi.spyOn(console, "error").mockImplementation((...args) => void logged.push(args.join(" ")));
});

afterEach(() => {
  storage.close();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function simulate(seed: number) {
  const rng = random(seed);
  storage = openSqlite(join(dir, `${seed}.db`));
  let clock = Date.parse("2026-01-01T00:00:00Z");
  let ids = 0;
  let commits = 0;
  const trace: string[] = [];
  const violations: string[] = [];
  const reviewed = new Set<string>();
  const world = new FakeWorld();
  let service: Service;
  let engine: Engine;

  // No second agent may be given work in a workspace where one is still working.
  const alone = (workspace: string, session: string) => {
    for (const [other, agent] of world.agents) {
      if (other !== session && agent.workspace === workspace && agent.state === "working") {
        violations.push(`two agents working in ${workspace}: ${other} and ${session}`);
      }
    }
  };
  // Paseo and GitHub take their time over some calls, before or after doing what was asked.
  const late: (() => void)[] = [];
  let slow = true;
  const wait = () => (slow && rng.chance(0.15) ? new Promise<void>((resolve) => late.push(resolve)) : undefined);
  const slowly = async <T>(work: () => Promise<T>) => {
    await wait();
    return work().finally(wait);
  };
  const { start, send } = world.ports.runtime;
  world.ports.runtime.start = (input) =>
    slowly(async () => {
      alone(input.workspace, input.session);
      // It may have been lost by then, and Paseo makes no agent without one.
      if (world.spaces.get(input.workspace)?.archived) throw new Error("start failed");
      return start(input);
    });
  world.ports.runtime.send = (session, text) =>
    slowly(async () => {
      alone(world.agents.get(session)?.workspace ?? "", session);
      // It may have vanished by then.
      if (!world.agents.has(session)) throw new Error("send failed");
      return send(session, text);
    });
  const { create, archive } = world.ports.workspaces;
  world.ports.workspaces.create = (input) => slowly(() => create(input));
  world.ports.workspaces.archive = (id) =>
    slowly(async () => {
      if (tasks().some((t) => t.execution?.attachment?.workspace === id)) violations.push(`archived ${id}, which is in use`);
      return archive(id);
    });
  let byHand = false;
  const { merge } = world.ports.forge;
  world.ports.forge.merge = async (repo, url, method, sha) => {
    // Only a person may merge commits that no reviewer approved.
    if (!byHand && !reviewed.has(`${url} ${sha}`)) violations.push(`merged ${sha} of ${url} unreviewed`);
    const owner = tasks().find((t) => t.execution?.prUrl === url);
    if (!byHand && owner && service.getProject(projectOf(owner)).automation !== "running") violations.push(`merged ${url} while paused`);
    return slowly(async () => {
      await merge(repo, url, method, sha);
      const of = tasks().find((t) => t.execution?.prUrl === url);
      if (of?.execution?.currentReview?.verdict !== "approved") violations.push(`merged ${url}, whose task had moved on`);
    });
  };

  const build = () => {
    service = new Service(storage, () => new Date(clock).toISOString(), () => `id${++ids}`);
    engine = new Engine({
      service,
      ...world.ports,
      now: () => clock,
      newSessionId: () => `session-${++ids}`,
      newWorkspaceId: () => `wks-${++ids}`,
    });
  };
  build();
  // They share the host's agents, so what goes on in one must not keep the other from working.
  const projects = ["PRJ", "TWO"].map((prefix) => service!.createProject(person, { paseoProjectId: prefix, name: prefix, prefix }).id);
  service!.updatePreset(person, "Developer", { provider: "claude/m" });
  service!.updatePreset(person, "Reviewer", { provider: "claude/r" });
  service!.updateGlobalSettings(person, { maxAgents: 1 + rng.below(4) });
  for (const id of projects) {
    service!.updateProject(person, id, {
      settings: {
        maxAgents: 1 + rng.below(3),
        maxRounds: 1 + rng.below(3),
        mergeMode: rng.pick(["manual", "auto"]),
        fixFindings: rng.pick(["never", "first_review", "while_rounds_left"]),
      },
    });
    engine!.start(id);
  }

  const tasks = () => projects.flatMap((id) => service.listTasks(id));
  const projectOf = (task: Task) => projects.find((id) => service.listTasks(id).some((t) => t.id === task.id))!;
  const run = (id: string, command: Command<object>) => service.execute(service.resolve(id).projectId, person, command);
  const prOf = (task: Task) => (task.execution?.prUrl ? world.prs.get(task.execution.prUrl) : undefined);
  const taskOf = (session: string) => tasks().find((t) => t.execution?.attachment?.session === session);
  const note = (text: string) => trace.push(text);

  /** Refusals are part of the game; anything else is a bug. */
  const attempt = async (what: string, action: () => unknown) => {
    try {
      await action();
      note(what);
    } catch (error) {
      if (error instanceof TypeError || error instanceof ReferenceError) throw error;
      note(`${what}: refused, ${(error as Error).message}`);
    }
  };

  /** What a well behaved agent does with its turn. */
  const work = async (session: string, approves: boolean) => {
    const task = taskOf(session);
    const agent = world.agents.get(session)!;
    if (!task) return void (agent.state = "idle");
    const attachment = task.execution!.attachment!;
    if (attachment.role === "developer") {
      await attempt(`${task.key} developer reports`, async () => {
        if (!task.execution!.prUrl) {
          const url = `https://forge.test/pr/${task.key}-${++commits}`;
          world.prs.set(url, openPullRequest(url, task.execution!.branch!));
          await engine.setPullRequest(task.id, url, { kind: "agent", session });
        }
        const pr = prOf(service.getTask(task.id))!;
        pr.sha = world.head = `c${++commits}`;
        pr.conflict = false;
        pr.checks = "passed";
        await engine.requestReview(session, "Done");
      });
    } else {
      // Sometimes it takes back an approval it gave before.
      if (task.execution!.currentReview?.verdict === "approved") approves = false;
      const verdict = approves ? "approved" : "changes_requested";
      // Some approvals come with a remark, which may send the work back.
      const nits = approves && rng.below(2) ? [{ id: "F2", severity: "non_blocking" as const, location: "a", text: "nit" }] : [];
      await attempt(`${task.key} reviewer: ${verdict}`, async () => {
        await engine.submitReview(
          session,
          verdict,
          approves ? nits : [{ id: "F1", severity: "blocking", location: "a", text: "no" }],
        );
        const approved = service.getTask(task.id).execution!.currentReview;
        // An approval that was sent back covers nothing.
        if (approves && approved) reviewed.add(`${task.execution!.prUrl} ${approved?.head}`);
      });
    }
  };

  // Some polls answer late, with what was so when they were asked.
  world.holds = () => rng.chance(0.25);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  /** Lets the late polls answer. */
  const answerPolls = async () => {
    for (const go of world.held.splice(0)) go();
    await settle();
  };
  /** Lets the slow calls finish, and those that come of them. */
  const answerCalls = async () => {
    while (late.length) {
      for (const go of late.splice(0)) go();
      await settle();
    }
  };
  /** For what waits for a slow call itself. */
  const seeThrough = async (work: Promise<unknown>) => {
    let over = false;
    const ended = work.finally(() => (over = true));
    ended.catch(() => undefined);
    while (!over) {
      await settle();
      await answerCalls();
    }
    return ended;
  };

  const tick = async (after: number) => {
    clock += after;
    await engine.tick();
    await settle();
    if (!world.held.length && !late.length) await engine.polled();
  };

  const events: [weight: number, run: () => unknown][] = [
    [30, () => tick(rng.pick([1000, 15_000, MINUTE, 3 * MINUTE, 11 * MINUTE]))],
    [
      8,
      async () => {
        if (tasks().length >= 10) return;
        await attempt("add a task", () => service.execute(rng.pick(projects), person, (s, c) => createTask(s, c, { title: "t", status: "todo" })));
      },
    ],
    [
      22,
      async () => {
        const working = [...world.agents].filter(([, a]) => a.state === "working");
        if (!working.length) return;
        const [session, agent] = rng.pick(working);
        await work(session, rng.chance(0.6));
        // Sometimes the turn goes on after the report.
        if (rng.chance(0.75)) agent.state = "idle";
      },
    ],
    [
      10,
      () => {
        const agents = [...world.agents];
        if (!agents.length) return;
        const [session, agent] = rng.pick(agents);
        const what = rng.pick(["stops", "crashes", "is limited", "vanishes", "asks", "asks you", "goes quiet", "answered"]);
        note(`${session} ${what}`);
        if (what === "stops" && agent.state === "working") agent.state = "idle";
        if (what === "crashes" && agent.state === "working") agent.state = "error";
        if (what === "is limited" && agent.state === "working") {
          agent.state = "error";
          world.limits.set(session, { until: new Date(clock + rng.below(300) * MINUTE).toISOString(), reason: "Session limit" });
        } else if (what === "crashes") world.limits.delete(session);
        if (what === "vanishes") world.agents.delete(session);
        if (what === "asks" && agent.state === "working") {
          agent.permission = { id: `p${++ids}`, title: "Bash", detail: "x", answerable: true };
        }
        if (what === "answered") agent.permission = null;
        if (what === "goes quiet" && agent.state === "working") agent.lastActivityAt = clock - 60 * MINUTE;
        if (what === "asks you") return attempt(`${session} request_input`, () => engine.requestInput(session, "?"));
      },
    ],
    [
      14,
      async () => {
        const all = tasks();
        if (!all.length) return;
        const task = rng.pick(all);
        const id = task.id;
        const action = rng.pick([
          "answer",
          "retry",
          "rework",
          "todo",
          "backlog",
          "in_progress",
          "in_review",
          "cancel",
          "flag",
          "detach",
          "force done",
          "merge now",
          "run",
          "run",
          "run",
          "allow",
        ]);
        await attempt(`person: ${action} ${task.key} (${task.status})`, async () => {
          // As every surface does.
          if (!["retry", "flag", "detach", "merge now", "run", "allow"].includes(action)) engine.refuseOnceSent(id);
          if (action === "answer") run(id, (s, c) => answer(s, c, id, "go on"));
          if (action === "retry") run(id, (s, c) => retry(s, c, id));
          if (action === "rework") run(id, (s, c) => sendBackToRework(s, c, id, "again"));
          if (action === "todo" || action === "backlog" || action === "in_progress" || action === "in_review") {
            run(id, (s, c) => setStatus(s, c, { id, to: action, surface: "ui" }));
          }
          // Rarely, or there would be little left to watch.
          if (action === "cancel" && rng.chance(0.3)) {
            run(id, (s, c) => setStatus(s, c, { id, to: "cancelled", surface: "ui" }));
          }
          if (action === "flag") run(id, (s, c) => flag(s, c, id, "look"));
          if (action === "detach") run(id, (s, c) => detach(s, c, id));
          if (action === "force done" && rng.chance(0.2)) {
            run(id, (s, c) => forceDone(s, c, { id, surface: "ui", closePr: rng.chance(0.5) }));
          }
          if (action === "run") await seeThrough(engine.runNow(id));
          if (action === "merge now") {
            byHand = true;
            await seeThrough(engine.mergeNow(id)).finally(() => (byHand = false));
          }
          const asked = world.agents.get(task.execution?.attachment?.session ?? "")?.permission;
          if (action === "allow" && asked) await engine.answerPermission(id, asked.id, true);
        });
      },
    ],
    [
      8,
      () => {
        const open = [...world.prs.values()].filter((pr) => pr.state === "open");
        if (!open.length) return;
        const pr = rng.pick(open);
        const what = rng.pick(["conflict", "failed", "pending", "blocked", "behind", "ready", "pushed", "merged", "closed", "person reviews", "bot reviews"]);
        note(`${pr.url} ${what}`);
        if (what === "conflict") pr.conflict = true;
        if (what === "failed") pr.checks = "failed";
        if (what === "pending") pr.checks = "pending";
        if (what === "blocked") pr.blocked = true;
        if (what === "behind") Object.assign(pr, { behind: true, blocked: true });
        if (what === "ready") Object.assign(pr, { conflict: false, checks: "passed", blocked: false, behind: false });
        if (what === "pushed") pr.sha = `c${++commits}`;
        if (what === "person reviews" || what === "bot reviews") {
          const bot = what === "bot reviews";
          pr.changesRequested = [...pr.changesRequested.filter((r) => r.bot !== bot), { id: `r${++ids}`, author: bot ? "bot" : "ann", bot }];
          pr.needsReview ||= !bot;
        }
        if (what === "merged" && rng.chance(0.5)) pr.state = "merged";
        if (what === "closed" && rng.chance(0.3)) pr.state = "closed";
      },
    ],
    [
      8,
      () => {
        const step = rng.pick(["workspace", "start", "send", "merge"]);
        const when = rng.pick(["before", "after"] as const);
        if (rng.chance(0.5)) world.failures.clear();
        else world.failures.set(step, when);
        note(`failures: ${[...world.failures]}`);
      },
    ],
    [
      10,
      async () => {
        if (!world.held.length) return;
        note("late polls answer");
        await answerPolls();
      },
    ],
    [
      10,
      async () => {
        if (!late.length) return;
        note("slow calls finish");
        await answerCalls();
      },
    ],
    [
      4,
      async () => {
        note("everything settles");
        await answerPolls();
        await answerCalls();
        slow = false;
        await tick(1000);
        await tick(1000);
        slow = true;
        for (const id of projects) {
          const { automation } = service.getProject(id);
          for (const task of service.listTasks(id)) {
            const attachment = task.execution?.attachment;
            const idle = automation === "paused" && !attachment?.byHand && attachment?.provisioned === false && !attachment.parked;
            if (idle && !task.attention && holdsTask(task)) violations.push(`${task.key} holds a slot while paused, and has no agent`);
          }
        }
      },
    ],
    [
      4,
      async () => {
        note("restart");
        // What was on its way reaches an engine that has shut down.
        await seeThrough(engine.idle());
        await answerPolls();
        await answerCalls();
        build();
      },
    ],
    [
      3,
      () => {
        const action = rng.pick(["start", "start", "pause", "stop"] as const);
        const id = rng.pick(projects);
        note(`automation of ${service.getProject(id).prefix}: ${action}`);
        engine[action](id);
      },
    ],
    [
      1,
      () => {
        const id = rng.pick([...world.spaces.keys(), ""]);
        if (!id) return;
        note(`workspace ${id} is lost`);
        world.spaces.get(id)!.archived = true;
        for (const [session, agent] of world.agents) if (agent.workspace === id) world.agents.delete(session);
      },
    ],
  ];
  const total = events.reduce((sum, [weight]) => sum + weight, 0);

  const check = () => {
    for (const task of tasks()) {
      if (task.attention && task.status !== "in_progress" && task.status !== "in_review") {
        violations.push(`${task.key} needs input while ${task.status}`);
      }
      const approved = task.status === "in_review" && task.execution?.currentReview?.verdict === "approved";
      if (["awaiting_merge", "merge_failed"].includes(task.attention?.reason ?? "") && !approved) {
        violations.push(`${task.key} waits for a merge without an approval`);
      }
      if (task.status === "done" && task.execution?.prUrl && prOf(task)!.state !== "merged") {
        const forced = service.activity(projectOf(task), task.id).some((a) => a.kind === "manual_override");
        if (!forced) violations.push(`${task.key} is done without a merge`);
      }
    }
    const spaces = tasks().flatMap((t) => (t.execution?.attachment ? [t.execution.attachment.workspace] : []));
    if (new Set(spaces).size !== spaces.length) violations.push("a workspace is attached twice");
  };
  const report = () => `seed ${seed}\n${trace.slice(-60).join("\n")}`;

  for (let step = 0; step < STEPS && !violations.length; step++) {
    let at = rng.below(total);
    const [, event] = events.find(([weight]) => (at -= weight) < 0)!;
    await event();
    check();
  }
  expect(violations, report()).toEqual([]);

  // The trouble stops, people answer and agents behave: everything has to finish.
  note("--- recovery");
  world.failures.clear();
  world.holds = null;
  slow = false;
  await answerPolls();
  await answerCalls();
  const unfinished = (id: string) => service.listTasks(id).filter((t) => t.status !== "done" && t.status !== "cancelled");
  const open = () => projects.flatMap(unfinished);
  // Sometimes the other project stays as it is, maybe paused, until this one is through.
  const [first, second] = projects;
  engine!.start(first);
  let waits = rng.chance(0.5);
  if (!waits) engine!.start(second);
  for (let round = 0; round < 200 && open().length && !violations.length; round++) {
    if (waits && round >= 100 && unfinished(first).length) break;
    if (waits && !unfinished(first).length) {
      waits = false;
      engine!.start(second);
    }
    for (const pr of world.prs.values()) Object.assign(pr, { conflict: false, checks: "passed", blocked: false, behind: false, needsReview: false, changesRequested: [] });
    for (const task of open()) {
      const id = task.id;
      if (task.status === "backlog") run(id, (s, c) => setStatus(s, c, { id, to: "todo", surface: "ui" }));
      const reason = task.attention?.reason;
      if (!reason) continue;
      await attempt(`recover ${task.key} from ${reason}`, async () => {
        const pr = prOf(task);
        if (reason === "awaiting_merge") {
          byHand = true;
          await seeThrough(engine.mergeNow(id)).finally(() => (byHand = false));
        } else if (reason === "permission") {
          const agent = world.agents.get(task.execution!.attachment!.session);
          if (agent) agent.permission = null;
        } else if (reason === "question" || reason === "max_rounds") {
          run(id, (s, c) => answer(s, c, id, "go on"));
        } else {
          if (pr?.state === "closed") pr.state = "open";
          run(id, (s, c) => retry(s, c, id));
        }
      });
    }
    await tick(13 * MINUTE);
    for (const [session, agent] of [...world.agents]) {
      if (agent.state !== "working") continue;
      agent.lastActivityAt = null;
      agent.permission = null;
      await work(session, true);
      agent.state = "idle";
    }
    await tick(MINUTE);
    check();
  }

  expect(violations, report()).toEqual([]);
  const stuck = open().map(
    (t) =>
      `${t.key} ${t.status} ${t.attention?.reason} ${t.execution?.attachment?.role} ${JSON.stringify(t.execution?.currentReview)} pr=${JSON.stringify(prOf(t))} seen=${world.agents.get(t.execution?.attachment?.session ?? "")?.state}`,
  );
  expect(stuck, `${report()}\n${JSON.stringify(projects.map((id) => engine!.status(id).errors))}`).toEqual([]);
  // Errors from injected failures are expected; a refused command inside the engine is not.
  const unexpected = logged.filter((line) => !/ failed$|no longer|not ended its turn/.test(line));
  expect(unexpected, report()).toEqual([]);
}

describe("random events, restarts and failures", () => {
  it.each(Array.from({ length: SEEDS }, (_, i) => i + 1))("keeps the invariants, seed %i", simulate, 30_000);
});
