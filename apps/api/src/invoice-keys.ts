import { createHash } from "node:crypto";
export const term = (kind: string, value: string) =>
  createHash("sha256").update(kind + ":" + value).digest("hex");
export const aliasKey = (value: string) => term("name", sellerName(value));
export const norm = (v: string | null) =>
  v
    ?.normalize("NFKC")
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/[\sـً-ْ]+/g, " ")
    .trim() || "";

// Keep rule and document keys stable. These folds are for catalog lookup only.
export const digits = (s: string) => s.replace(/[٠-٩۰-۹]/g, c => String(c.charCodeAt(0) & 15));
export const sellerName = (s: string | null) =>
  digits(norm(s))
    .replace(/[.،,]+(?!\d)/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
export const taxId = (s: string | null) => digits(norm(s)).replace(/\s/g, "");

const commonSellerWords = new Set([
  "شركة",
  "مؤسسة",
  "للتجارة",
  "التجارية",
  "المحدودة",
  "العالمية",
  "الغذائية",
  "للتوزيع",
  "مساهمة",
  "مقفلة",
  "co",
  "llc",
  "trading",
  "company",
  "for",
]);
export function sellerWords(s: string | null) {
  return [
    ...new Set(
      (sellerName(s).match(/[\p{L}\d]+/gu) ?? []).filter(w => w.length >= 3 && !commonSellerWords.has(w))
    ),
  ];
}

// Only meaningful words contribute to suggestions. Never use this normalization for automatic links.
const unitsAndFillers = new Set([
  "شد",
  "وزن",
  "عدد",
  "حبات",
  "بالحبة",
  "بالكيلو",
  "كيلوجرام",
  "كيلوغرام",
  "كج",
  "ctn",
  "carton",
  "ملي",
  "kg",
  "gm",
  "mg",
  "ml",
  "pcs",
  "pc",
  "ltr",
  "pack",
  "box",
  "الحبه",
  "حبة",
  "حبه",
  "كيلو",
  "كجم",
  "كغ",
  "جرام",
  "جم",
  "مل",
  "لتر",
  "علبة",
  "علبه",
  "كرتون",
  "new",
]);
export const broadWords = new Set(["قهوة", "قهوه", "coffee", "شاي", "tea", "حليب", "milk", "مياه", "ماء", "water"]);
// Spelling variants only influence the order of review options. Never use for identity or rule keys.
const suggestionSpelling = new Map([
  ["طماط", "طماطم"],
  ["نعنع", "نعناع"],
  ["فروله", "فراوله"],
  ["شكولاته", "شوكولاته"],
  ["شوكولا", "شوكولاته"],
]);
export function productWords(s: string) {
  return [
    ...new Set(
      (s.match(/[\p{L}\p{M}]+/gu) ?? [])
        .filter(w => w.length > 1 && !unitsAndFillers.has(w))
        .map(w => (w.length > 4 ? w.replace(/^ال/, "") : w).replace(/ة$/, "ه").replace(/ى$/, "ي"))
        .map(w => suggestionSpelling.get(w) ?? w)
    ),
  ];
}

export function productName(s: string | null) {
  return digits(norm(s)).replace(/\s*[*×]\s*/gu, "×");
}
