export function renderMessage(value: string): string {
  const text = value.trim();
  if (!text) return text;
  const labelled = text
    .replace(/\bpassport:/gi, "Passport:")
    .replace(/\bimport permit:/gi, "Import permit:")
    .replace(/\bexport certificate:/gi, "Export certificate:")
    .replace(/\bair waybill:/gi, "Air waybill:")
    .replace(/\bcvs:/gi, "CVS:");
  return labelled.replace(/(^|[.!?]\s+|:\s+)([a-záéíóúñ])/g, (_match, lead: string, letter: string) => `${lead}${letter.toUpperCase()}`);
}
