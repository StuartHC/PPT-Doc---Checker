import type { DocExtraction, DocRole, PetFields, Seen, VaccineRow } from "../src/lib/types";

export function S(value: string | null, role: DocRole, confidence: Seen["confidence"] = "high"): Seen {
  return { value, confidence: value ? confidence : "unreadable", documentRole: role, filename: role, agreed: value && confidence === "high" ? true : undefined };
}

export function pet(role: DocRole, over: Partial<Record<keyof PetFields, string>> & { rabies?: VaccineRow[]; parasites?: PetFields["parasites"] } = {}): PetFields {
  return {
    name: S(over.name ?? "Nala", role),
    microchip: S(over.microchip ?? "900111222333444", role),
    species: S(over.species ?? "dog", role),
    breed: S(over.breed ?? "Labrador", role),
    sex: S(over.sex ?? "Female", role),
    dateOfBirth: S(over.dateOfBirth ?? "01/02/2020", role),
    colour: S(over.colour ?? "black", role),
    rabies: over.rabies ?? [rabies(role)],
    otherVaccines: [
      vaccine(role, "distemper"),
      vaccine(role, "parvovirus"),
      vaccine(role, "hepatitis"),
      vaccine(role, "leptospirosis"),
    ],
    parasites: over.parasites ?? [
      parasite(role, "internal", "10/12/2026", "Milpro"),
      parasite(role, "external", "10/12/2026", "Frontline"),
    ],
  };
}

export function rabies(role: DocRole, over: Partial<{ date: string; until: string; name: string; maker: string; batch: string }> = {}): VaccineRow {
  return vaccine(role, "rabies", over);
}

export function vaccine(role: DocRole, disease: string, over: Partial<{ date: string; until: string; name: string; maker: string; batch: string }> = {}): VaccineRow {
  return {
    disease,
    dateGiven: S(over.date ?? "01/12/2026", role),
    validUntil: S(over.until ?? "01/12/2027", role),
    vaccineName: S(over.name ?? "Nobivac", role),
    manufacturer: S(over.maker ?? "MSD", role),
    batch: S(over.batch ?? "AB12", role),
  };
}

export function parasite(role: DocRole, kind: "internal" | "external", date: string, product: string) {
  return {
    kind,
    date: S(date, role),
    product: S(product, role),
    manufacturer: S("Maker", role),
  };
}

export function doc(role: DocRole, over: Partial<DocExtraction> = {}): DocExtraction {
  return {
    documentId: role,
    role,
    filename: `${role}.pdf`,
    historical: false,
    docKind: role,
    certificateNumber: S(role === "export_certificate" || role === "anexo_c" ? "ES111" : null, role),
    awbNumber: S(role === "awb" || role === "export_certificate" ? "999-12345678" : null, role),
    departureDate: S(role === "awb" || role === "export_certificate" ? "20/12/2026" : null, role),
    arrivalDate: S(role === "permit" ? "21/12/2026" : null, role),
    departureAirport: S(role === "awb" || role === "export_certificate" ? "MAD" : null, role),
    destinationAirport: S(role === "awb" || role === "export_certificate" || role === "permit" ? "DXB" : null, role),
    destinationCountry: S(role === "export_certificate" ? "United Arab Emirates" : null, role),
    consignee: S(role === "awb" || role === "export_certificate" || role === "cvs" ? "Alex Rivera" : null, role),
    consignor: S(null, role),
    owner: S(role === "cvs" || role === "passport" ? "Alex Rivera" : null, role),
    permitNumber: S(role === "permit" ? "DXB-1" : null, role),
    permitValidFrom: S(role === "permit" ? "01/12/2026" : null, role),
    permitValidUntil: S(role === "permit" ? "01/03/2027" : null, role),
    permitPort: S(role === "permit" ? "Dubai airport" : null, role),
    pets: role === "awb" || role === "anexo_c" ? [] : [pet(role)],
    unreadablePages: [],
    notes: [],
    ...over,
  };
}

export function cleanSet(over: { exportPet?: Partial<Parameters<typeof pet>[1]>; exportDoc?: Partial<DocExtraction> } = {}): DocExtraction[] {
  return [
    doc("passport"),
    doc("cvs"),
    doc("awb"),
    doc("permit"),
    doc("export_certificate", {
      pets: [pet("export_certificate", over.exportPet)],
      ...over.exportDoc,
    }),
    doc("anexo_c"),
  ];
}
