import { MenuView } from "@expo/ui/community/menu";
import { useLingui } from "@lingui/react/macro";
import { Text, View } from "react-native";
import { useResolvedAppearance, useThemedStyles } from "../../lib/native/native";
import { createIntegrationsStyles } from "./integrations-styles";
import type { BotAccess } from "./use-connection-actions";

/**
 * Which bots can use an account, as a native menu of checkable bots. With one bot it only shows
 * when that bot is left out, since "All bots" already covers it.
 */
export function BotAccessMenu({
  bots,
  access,
  disabled,
  onChange,
}: {
  bots: { id: string; name: string }[];
  access: BotAccess;
  disabled: boolean;
  onChange: (next: BotAccess) => void;
}) {
  const styles = useThemedStyles(createIntegrationsStyles);
  const colorScheme = useResolvedAppearance();
  const { t } = useLingui();
  const chosen = access.allBots ? bots.map((bot) => bot.id) : access.botIds;
  if (bots.length === 0 || (bots.length === 1 && chosen.length === 1)) return null;
  const picked = bots.filter((bot) => chosen.includes(bot.id));
  const summary = access.allBots
    ? t`All bots`
    : picked.length === 0
      ? t`No bots`
      : picked.map((bot) => bot.name).join(", ");
  return (
    <View pointerEvents={disabled ? "none" : "auto"} accessibilityState={{ disabled }}>
      <MenuView
        title={t`Bots`}
        colorScheme={colorScheme}
        actions={[
          { id: "all", title: t`All bots`, state: access.allBots ? "on" : "off" },
          {
            id: "bots",
            title: "",
            displayInline: true,
            subactions: bots.map((bot) => ({
              id: `bot:${bot.id}`,
              title: bot.name,
              state: chosen.includes(bot.id) ? ("on" as const) : ("off" as const),
            })),
          },
        ]}
        onPressAction={(event) => {
          const id = event.nativeEvent.event;
          if (disabled) return;
          if (id === "all") return onChange({ ...access, allBots: !access.allBots });
          if (!id.startsWith("bot:")) return;
          const botId = id.slice("bot:".length);
          onChange({
            allBots: false,
            botIds: chosen.includes(botId)
              ? chosen.filter((other) => other !== botId)
              : [...chosen, botId],
          });
        }}
      >
        <Text
          accessibilityRole="button"
          accessibilityLabel={t`Bots`}
          accessibilityValue={{ text: summary }}
          numberOfLines={1}
          style={styles.secondary}
        >
          {summary}
        </Text>
      </MenuView>
    </View>
  );
}
