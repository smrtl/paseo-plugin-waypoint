// Links in the green the host gives them. Its own link component leaves the color to us.
import type { PluginTheme } from "@getpaseo/plugin";
import { ExternalLink, Markdown } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Platform, Text, View } from "react-native";
import { styles } from "./ui";
import { colorOfText } from "./web";

/** Room for the arrow the host puts after a link, and a little before the edge of the panel. */
const EDGE = 16 + 4;

/**
 * The green of a link in the description. The theme does not carry it, so a Markdown link is
 * drawn out of sight until its color is read. Native keeps the accent color.
 */
function useLinkColor(theme: PluginTheme) {
  const [found, setFound] = useState<{ accent: string; color: string } | null>(null);
  const view = useRef<View>(null);
  // Read again when the theme changes.
  const current = found?.accent === theme.colors.accent ? found.color : null;
  const read = () => {
    const color = colorOfText(view.current, "link");
    if (color) setFound({ accent: theme.colors.accent, color });
  };
  return {
    value: current ?? theme.colors.accent,
    probe:
      current || Platform.OS !== "web" ? null : (
        <View ref={view} onLayout={read} aria-hidden style={{ position: "absolute", opacity: 0, pointerEvents: "none" }}>
          <Markdown>[link](https://example.com)</Markdown>
        </View>
      ),
  };
}

/** The whole address. When it does not fit, the middle gives way, so the number stays readable. */
export function PullRequestLink({ theme, url }: { theme: PluginTheme; url: string }) {
  const { text } = styles(theme);
  const cut = url.lastIndexOf("/pull/");
  const at = cut > 0 ? cut : url.length;
  const linkColor = useLinkColor(theme);
  const color = [text, { color: linkColor.value }];
  // The link sizes itself to its content, so it has to be told how much room there is.
  const [width, setWidth] = useState(0);
  return (
    <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {linkColor.probe}
      <ExternalLink href={url} accessibilityLabel={url}>
        <View style={{ flexDirection: "row", maxWidth: width ? width - EDGE : "100%" }}>
          <Text numberOfLines={1} style={[color, { flexShrink: 1 }]}>
            {url.slice(0, at)}
          </Text>
          <Text style={[color, { flexShrink: 0 }]}>{url.slice(at)}</Text>
        </View>
      </ExternalLink>
    </View>
  );
}

/** A link under a short label. */
export function TextLink({ theme, url, label }: { theme: PluginTheme; url: string; label: string }) {
  const { text } = styles(theme);
  const linkColor = useLinkColor(theme);
  return (
    <View style={{ alignSelf: "flex-start" }}>
      {linkColor.probe}
      <ExternalLink href={url}>
        <Text style={[text, { color: linkColor.value }]}>{label}</Text>
      </ExternalLink>
    </View>
  );
}
