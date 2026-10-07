import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "HELIX · precision-medicine research workspace",
  description: "Research-only multi-agent evidence workspace on a synthetic corpus: literature, cohort, genomics, trial and drug-evidence agents, a critic that looks for contradictions, and a synthesis in which every claim cites its source. Not for diagnosis or treatment. Model calls are simulated; routing and cost telemetry are real.",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#03050a" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
