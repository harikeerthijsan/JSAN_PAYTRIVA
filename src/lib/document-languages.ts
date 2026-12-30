export const DOCUMENT_LANGUAGES = [
  { code: "auto", label: "Automatic (English, French, German, Spanish)" },
  { code: "eng", label: "English" },
  { code: "fra", label: "French" },
  { code: "deu", label: "German" },
  { code: "spa", label: "Spanish" },
  { code: "ita", label: "Italian" },
  { code: "por", label: "Portuguese" },
  { code: "nld", label: "Dutch" },
] as const;
export type DocumentLanguage = (typeof DOCUMENT_LANGUAGES)[number]["code"];
export function isDocumentLanguage(value: unknown): value is DocumentLanguage {
  return typeof value === "string" && DOCUMENT_LANGUAGES.some((language) => language.code === value);
}
