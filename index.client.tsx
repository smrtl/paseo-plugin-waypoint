import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { WaypointPanel } from "./client/panel";
import { TaskPill } from "./client/pill";
import { WaypointScreen } from "./client/screen";
import { SEARCH_ACTION, SEARCH_SCOPE } from "./client/search";

function SidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="Milestone"
      active={currentScreen?.screenId === "main"}
      onPress={() => openScreen({ screenId: "main" })}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: "main", title: "Waypoint", Component: WaypointScreen });
  client.addSidebarHeaderItem({ id: "main", title: "Waypoint", Component: SidebarItem });
  client.addComposerPillItem({ id: "task", title: "Waypoint task", Component: TaskPill });
  client.addWorkspacePanel({ id: "tasks", title: "Waypoint", icon: "Milestone", Component: WaypointPanel });
  // Without `run`: only an open Waypoint view has something to search.
  client.addAction({ id: SEARCH_ACTION, title: "Search Waypoint tasks", icon: "Search", context: "global" });
  client.addKeybinding({ action: SEARCH_ACTION, combo: "Mod+Shift+K", when: { scope: SEARCH_SCOPE } });
  client.addCommandCenterItem({
    id: "open-tasks",
    title: "Open Waypoint tab",
    icon: "Milestone",
    context: "workspace",
    onSelect({ workspaceLayout }) {
      workspaceLayout.open({ panelId: "tasks" });
    },
  });
  return () => {};
}
