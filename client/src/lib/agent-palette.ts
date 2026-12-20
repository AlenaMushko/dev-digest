/* Agent accents for the Configure run cards. Agents have no colour field, so a
   card takes the palette entry of its position in the agent list. The colours
   are theme tokens (--agent-N / --agent-N-rgb in the UI kit stylesheet). */

export type AgentAccent = {
  /** Solid colour: border, checkbox, icon. */
  color: string;
  /** Translucent tint of the colour. */
  tint: (alpha: number) => string;
  icon: "Shield" | "Zap" | "Lightbulb" | "Users" | "Layers";
};

const ICONS = ["Shield", "Zap", "Lightbulb", "Users", "Layers"] as const;

export const AGENT_ACCENTS: readonly AgentAccent[] = ICONS.map((icon, i) => ({
  color: `var(--agent-${i + 1})`,
  tint: (alpha: number) => `rgba(var(--agent-${i + 1}-rgb), ${alpha})`,
  icon,
}));

export function agentAccent(index: number): AgentAccent {
  return AGENT_ACCENTS[index % AGENT_ACCENTS.length]!;
}
