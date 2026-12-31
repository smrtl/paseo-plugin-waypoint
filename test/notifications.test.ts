import type { PluginNotificationSendInput } from "@getpaseo/plugin/server";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { openSqlite } from "../server/adapters/sqlite";
import { announceAttention } from "../server/surfaces/notifications";
import { raiseAttention, clearAttention } from "../shared/core/lifecycle";
import { apply } from "../shared/core/change";
import { Service } from "../shared/core/service";
import type { Actor, AttentionReason } from "../shared/core/model";
import { createTask } from "../shared/core/tasks";
import { engine, person } from "./support";

function setup() {
  let time = 0;
  const service = new Service(openSqlite(":memory:"), () => new Date(++time).toISOString(), randomUUID);
  const project = service.createProject(person, { paseoProjectId: "p", name: "Project" });
  const { id } = service.execute(project.id, person, (s, c) => createTask(s, c, { title: "Fix it", status: "todo" }));
  service.execute(project.id, person, (s, c) =>
    apply(s, c, (draft) => void (draft.edit(id).status = "in_progress")),
  );
  const raise = (reason: AttentionReason, actor: Actor = engine) =>
    service.execute(project.id, actor, (s, c) => apply(s, c, (d) => raiseAttention(d, id, reason, "Why")));
  const clear = () => service.execute(project.id, person, (s, c) => apply(s, c, (d) => clearAttention(d, id)));
  const sent: PluginNotificationSendInput[] = [];
  const listen = () =>
    announceAttention(service, {
      send: async (input) => (sent.push(input), { status: "sent", notificationId: "n" }),
    });
  return { service, project, id, raise, clear, sent, listen };
}

describe("notifications", () => {
  it("sends one each time a task starts waiting", () => {
    const { service, project, id, raise, clear, sent, listen } = setup();
    listen();
    raise("question");
    service.notify(project.id, [id]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ body: "Fix it\nWhy", open: { type: "screen", screenId: "main" } });
    clear();
    raise("awaiting_merge");
    expect(sent.map((n) => n.title.replace(/^\S+ /, ""))).toEqual(["needs input", "needs approval"]);
  });

  it("leaves permission requests to Paseo", () => {
    const { raise, sent, listen } = setup();
    listen();
    raise("permission");
    expect(sent).toEqual([]);
  });

  it("stays quiet about what a person raised themselves", () => {
    const { raise, sent, listen } = setup();
    listen();
    raise("other", person);
    expect(sent).toEqual([]);
  });

  it("stays quiet about what was waiting in a project that was archived at startup", () => {
    const { service, project, id, raise, sent, listen } = setup();
    raise("question");
    service.archiveProject(person, project.id);
    listen();
    service.unarchiveProject(person, project.id);
    service.notify(project.id, [id]);
    expect(sent).toEqual([]);
  });

  it("stays quiet about what was already waiting at startup", () => {
    const { service, project, id, raise, sent, listen } = setup();
    raise("question");
    listen();
    service.notify(project.id, [id]);
    expect(sent).toEqual([]);
  });
});
