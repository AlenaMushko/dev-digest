/* Agent accents for the Configure run cards. Agents have no colour field, so a
   card takes the palette entry of its position in the agent list. */

export type AgentAccent = {
  /** Solid colour: border, checkbox, icon. */
  color: string;
  /** rgb triplet for translucent tints. */
  rgb: string;
  icon: "Shield" | "Zap" | "Lightbulb" | "Users" | "Layers";
};

export const AGENT_ACCENTS: readonly AgentAccent[] = [
  { color: "#ef4444", rgb: "239, 68, 68", icon: "Shield" },
  { color: "#f59e0b", rgb: "245, 158, 11", icon: "Zap" },
  { color: "#3b82f6", rgb: "59, 130, 246", icon: "Lightbulb" },
  { color: "#8b5cf6", rgb: "139, 92, 246", icon: "Users" },
  { color: "#22c55e", rgb: "34, 197, 94", icon: "Layers" },
];

export function agentAccent(index: number): AgentAccent {
  return AGENT_ACCENTS[index % AGENT_ACCENTS.length]!;
}
