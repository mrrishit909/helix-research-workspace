export const n = (x: number) => x.toLocaleString("en-US");
export const usd = (x: number) => (x < 0.01 ? `$${x.toFixed(4)}` : `$${x.toFixed(2)}`);
export const pct = (x: number) => `${Math.round(x * 100)}%`;
export const tier = { haiku: "H", sonnet: "S", opus: "O" } as const;
export const verdictIcon = { supported: "✓", weak: "◇", contradicted: "✗", unsupported: "✗" } as const;
export const gradeIcon = { high: "●●●●", moderate: "●●●○", low: "●●○○", very_low: "●○○○" } as const;
export const words = (s: string) => s.replace(/_/g, " ");
export const gradeText = (g: string) => g.replace("_", " ");
export const AGENT_LABEL: Record<string, string> = { "literature-agent": "literature", "trial-agent": "trial", "cohort-agent": "cohort", "genomics-agent": "genomics", "drug-evidence-agent": "drug evidence", "evidence-critic": "critic", "research-synthesizer": "synthesizer" };
