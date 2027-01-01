export interface ComplianceRule {
  id: string;
  title: string;
  source: string;
  sourceUrl: string | null;
  verified: boolean;
  version: string;
}

export const UAE_RULES: ComplianceRule[] = [
  {
    id: "uae-rabies-valid",
    title: "Rabies vaccination must be valid on the departure date",
    source: "Existing checker rule. Official source not yet verified.",
    sourceUrl: null,
    verified: false,
    version: "checker-1",
  },
  {
    id: "uae-parasite-14",
    title: "Parasite treatment must fall within the 14 days before departure",
    source: "Existing checker rule. Official source not yet verified.",
    sourceUrl: null,
    verified: false,
    version: "checker-1",
  },
  {
    id: "uae-vaccines",
    title: "UAE dog and cat vaccine list already used by the checker",
    source: "Existing checker rule. Official source not yet verified.",
    sourceUrl: null,
    verified: false,
    version: "checker-1",
  },
];

export function complianceNotice(destination: string): string | null {
  const code = destination.toUpperCase();
  if (code !== "AE" && code !== "DXB" && code !== "UAE") return null;
  return "UAE checks use the rules already in this checker. Those rules are not yet tied to a verified official source, so a green document match is not a regulatory approval.";
}
