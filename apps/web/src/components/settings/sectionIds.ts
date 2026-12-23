// The sections Settings has, apart from the dialog so the app can read a URL without loading it.
export const SECTIONS = ["general", "profile", "appearance", "notifications", "models", "marketplace", "developer"] as const;
export type SectionId = (typeof SECTIONS)[number];
