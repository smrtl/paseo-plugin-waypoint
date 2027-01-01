// Links in the green the host gives them. Its own link component leaves the color to us.
import type { PluginTheme } from "@getpaseo/plugin";
import { ExternalLink, Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Platform, Text, View } from "react-native";
import { styles } from "./ui";
import { colorOfText } from "./web";

/** The GitHub mark, which the icon set does not have (Octicons `mark-github`). */
const GITHUB = {
  svg: '<svg viewBox="0 0 16 16" fill="currentColor" xmlns="http://www.w3.org/2000/svg"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>',
};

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

/** A pull request's address behind the mark of its forge. */
export function PullRequestRow({ theme, url }: { theme: PluginTheme; url: string }) {
  return (
    <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
      <Icon
        {...(url.includes("//github.com/") ? { icon: GITHUB } : { name: "GitPullRequest" })}
        size={14}
        color={theme.colors.foregroundMuted}
      />
      <View style={{ flex: 1, minWidth: 0 }}>
        <PullRequestLink theme={theme} url={url} />
      </View>
    </View>
  );
}

/** A link under a short label, the size of the muted text buttons it stands beside. */
export function TextLink({ theme, url, label }: { theme: PluginTheme; url: string; label: string }) {
  const { muted } = styles(theme);
  const linkColor = useLinkColor(theme);
  return (
    <View>
      {linkColor.probe}
      <ExternalLink href={url}>
        <Text style={[muted, { color: linkColor.value }]}>{label}</Text>
      </ExternalLink>
    </View>
  );
}
