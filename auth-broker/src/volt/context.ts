import type { VoltChatHistoryItem } from "../types.ts";

export type VoltContextTier = "none" | "light" | "full";

export const MAX_VOLT_HISTORY_ITEMS = 12;
export const MAX_VOLT_HISTORY_ITEM_CHARS = 1_200;
export const MAX_VOLT_LIGHT_CONTEXT_CHARS = 2_000;
export const MAX_VOLT_FULL_CONTEXT_CHARS = 8_000;

const LIGHT_KEYS = ["todayUtc", "settings", "profile", "pathLock"];

/**
 * Selects only the PATH context fields required for this turn to protect Gemini token spend.
 * Never strips fields needed for legitimate PATH questions or settings changes.
 */
export function selectScopedContextJson(params: {
  rawContextJson?: string;
  tier: VoltContextTier;
  history: VoltChatHistoryItem[];
}): { scopedContextJson?: string; tierApplied: VoltContextTier } {
  const { rawContextJson, tier } = params;
  if (!rawContextJson || tier === "none") {
    return { scopedContextJson: undefined, tierApplied: "none" };
  }

  if (tier === "full") {
    return {
      scopedContextJson: rawContextJson.slice(0, MAX_VOLT_FULL_CONTEXT_CHARS),
      tierApplied: "full",
    };
  }

  // Light tier: preserve compact settings/profile/date/lock state while dropping bulky arrays.
  try {
    const parsed = JSON.parse(rawContextJson) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const src = parsed as Record<string, unknown>;
      const light: Record<string, unknown> = {};
      for (const key of LIGHT_KEYS) {
        if (src[key] !== undefined) light[key] = src[key];
      }
      if (Object.keys(light).length > 0) {
        const serialized = JSON.stringify(light);
        return {
          scopedContextJson: serialized.slice(0, MAX_VOLT_LIGHT_CONTEXT_CHARS),
          tierApplied: "light",
        };
      }
    }
  } catch {
    // Non-JSON context — fall back safely to bounded slice.
  }

  return {
    scopedContextJson: rawContextJson.slice(0, MAX_VOLT_LIGHT_CONTEXT_CHARS),
    tierApplied: "light",
  };
}

/**
 * Bounds short-term conversation memory to the current conversation window only.
 * Never persists personal user memory across sessions.
 */
export function boundShortTermHistory(
  items: VoltChatHistoryItem[],
  maxItems: number = MAX_VOLT_HISTORY_ITEMS,
  maxCharsPerItem: number = MAX_VOLT_HISTORY_ITEM_CHARS,
): VoltChatHistoryItem[] {
  const cleanMaxItems = Math.max(0, maxItems);
  if (cleanMaxItems === 0) return [];
  return items
    .slice(-cleanMaxItems)
    .map((entry) => ({
      role: entry.role,
      content: entry.content.trim().slice(0, maxCharsPerItem),
    }))
    .filter((entry) => entry.content.length > 0);
}
