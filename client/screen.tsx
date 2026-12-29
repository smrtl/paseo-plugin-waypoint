import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { Text, View } from "react-native";
import { statusRpc } from "../shared/status";

export function WaypointScreen({ theme, layout }: PluginScreenProps) {
  const getStatus = useRpc(statusRpc);
  const status = useQuery({ queryKey: ["waypoint", "status"], queryFn: () => getStatus({}) });
  const color = theme.colors.foreground;
  return (
    <View style={{ flex: 1, padding: layout.compact ? 16 : 24, gap: 8, backgroundColor: theme.colors.surface0 }}>
      <Text style={{ color }}>Waypoint is installed.</Text>
      <Text style={{ color }}>{status.data?.dataDir ?? status.error?.message ?? "Loading…"}</Text>
    </View>
  );
}
