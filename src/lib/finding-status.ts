import type { Finding } from "./types";

export type SpecStatus =
  | "verified"
  | "critical"
  | "review"
  | "missing"
  | "unreadable"
  | "na"
  | "unchecked";

export function findingStatus(severity: Finding["severity"]): SpecStatus {
  if (severity === "problem") return "critical";
  if (severity === "missing") return "missing";
  if (severity === "unreadable") return "unreadable";
  if (severity === "warning" || severity === "check") return "review";
  return "review";
}

export function statusLabel(status: SpecStatus, lang: "en" | "es"): string {
  const en: Record<SpecStatus, string> = {
    verified: "Verified match",
    critical: "Critical mismatch",
    review: "Manual review required",
    missing: "Missing required information",
    unreadable: "Unreadable information",
    na: "Not applicable",
    unchecked: "Not yet checked",
  };
  const es: Record<SpecStatus, string> = {
    verified: "Coincidencia verificada",
    critical: "Discrepancia crítica",
    review: "Revisión manual necesaria",
    missing: "Falta información obligatoria",
    unreadable: "Información ilegible",
    na: "No aplica",
    unchecked: "Aún no comprobado",
  };
  return lang === "es" ? es[status] : en[status];
}

export function correctiveAction(finding: Finding, lang: "en" | "es"): string {
  if (finding.severity === "problem") {
    return lang === "es"
      ? "Corrija el papel que no coincide, o confirme a ojo el valor que se ve."
      : "Correct the paper that does not match, or confirm by eye the value you can see.";
  }
  if (finding.severity === "missing") {
    return lang === "es"
      ? "Añada el dato o el papel que falta antes de aprobar."
      : "Add the missing value or paper before approval.";
  }
  if (finding.severity === "unreadable") {
    return lang === "es"
      ? "Vuelva a fotografiar la página o escriba el valor que se ve."
      : "Photograph the page again, or type the value you can see.";
  }
  return lang === "es"
    ? "Revise el papel y confirme o corrija el valor."
    : "Check the paper and confirm or correct the value.";
}

export function canApprove(findings: Finding[], outcome: string | null): boolean {
  if (outcome !== "all_good") return false;
  return !findings.some((item) => item.severity === "problem" || item.severity === "missing" || item.severity === "unreadable" || item.severity === "check");
}
