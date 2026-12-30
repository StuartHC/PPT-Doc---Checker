import type { Confidence } from "./types";

export interface FieldRead {
  value: string | null;
  confidence: Confidence;
  ambiguous?: string[];
}

export interface ReconciledField {
  value: string | null;
  confidence: Confidence;
  ambiguous: string[];
  reads: string[];
  agreed: boolean;
}

function key(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, "").toUpperCase();
}

function uniqueAmbiguous(reads: FieldRead[]): string[] {
  return [...new Set(reads.flatMap((read) => read.ambiguous ?? []).filter(Boolean))];
}

export function reconcileFieldReads(first: FieldRead, second: FieldRead, third?: FieldRead | null): ReconciledField {
  const reads = [first, second, third].filter((item): item is FieldRead => Boolean(item));
  const listed = reads.map((read) => read.value ?? "");
  const ambiguous = uniqueAmbiguous(reads);
  if (key(first.value) && key(first.value) === key(second.value)) {
    const confidence: Confidence = first.confidence === "high" && second.confidence === "high" && ambiguous.length === 0
      ? "high"
      : first.confidence === "unreadable" || second.confidence === "unreadable"
        ? "medium"
        : "medium";
    return {
      value: first.value,
      confidence: first.confidence === "low" || second.confidence === "low" ? "medium" : confidence === "high" ? "high" : "medium",
      ambiguous,
      reads: listed,
      agreed: true,
    };
  }
  if (!third) {
    return { value: first.value, confidence: "low", ambiguous, reads: listed, agreed: false };
  }
  const counts = new Map<string, { value: string | null; n: number }>();
  for (const read of [first, second, third]) {
    const id = key(read.value);
    const current = counts.get(id) ?? { value: read.value, n: 0 };
    current.n += 1;
    counts.set(id, current);
  }
  const winner = [...counts.values()].sort((a, b) => b.n - a.n)[0];
  if (winner && winner.n >= 2 && key(winner.value)) {
    return {
      value: winner.value,
      confidence: "medium",
      ambiguous,
      reads: listed,
      agreed: true,
    };
  }
  return {
    value: null,
    confidence: "unreadable",
    ambiguous,
    reads: listed,
    agreed: false,
  };
}

export function dateCannotBeRight(args: {
  value: string | null | undefined;
  dateOfBirth?: string | null;
  issueDate?: string | null;
  parse: (value: string | null | undefined) => string | null;
}): boolean {
  const given = args.parse(args.value);
  if (!given) return false;
  const born = args.parse(args.dateOfBirth);
  if (born && given < born) return true;
  const issued = args.parse(args.issueDate);
  if (issued) {
    const issuedYear = Number(issued.slice(0, 4));
    const givenYear = Number(given.slice(0, 4));
    if (givenYear <= issuedYear - 2) return true;
  }
  return false;
}
