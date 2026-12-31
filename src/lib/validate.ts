import { digitsOnly, parseDate } from "./normalize";

export function chipDigits(value: string | null | undefined): string | null {
  if (!value) return null;
  if (/[A-Za-z]/.test(value)) return null;
  const digits = digitsOnly(value.replace(/[.\s]/g, ""));
  return digits || null;
}

export function acceptChip(value: string | null | undefined): { value: string | null; flagged: boolean; unread: boolean } {
  if (!value?.trim()) return { value: null, flagged: false, unread: true };
  if (/[A-Za-z]/.test(value)) return { value: null, flagged: false, unread: true };
  const digits = chipDigits(value);
  if (!digits) return { value: null, flagged: false, unread: true };
  if (digits.length === 15) return { value: value.trim(), flagged: false, unread: false };
  if (digits.length === 14 || digits.length === 16) return { value: value.trim(), flagged: true, unread: false };
  return { value: value.trim(), flagged: true, unread: false };
}

export function acceptDate(value: string | null | undefined): { value: string | null; unread: boolean } {
  if (!value?.trim()) return { value: null, unread: true };
  const iso = parseDate(value);
  if (!iso) return { value: null, unread: true };
  const text = value.trim();
  const twoDigit = /(?:^|[\/.\-\s])\d{2}$/.test(text) || /\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2}(?:\D|$)/.test(text);
  if (twoDigit) {
    const [year, month, day] = iso.split("-");
    return { value: `${day}/${month}/${year}`, unread: false };
  }
  return { value: text, unread: false };
}

export function sameCell(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? "").replace(/\s+/g, "").toUpperCase() === (b ?? "").replace(/\s+/g, "").toUpperCase();
}
