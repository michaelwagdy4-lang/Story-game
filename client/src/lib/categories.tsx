// Shared card-category presentation helpers.
//
// The four categories are data (id/code/name/colour/icon come from the API), so
// every screen renders the same identity from the same source instead of
// hard-coding colours. The label is always shown next to the colour, never a
// colour alone.

import type { CSSProperties } from "react";
import { uiLanguage } from "./uiText";
import {
  CalendarClock,
  Compass,
  HeartHandshake,
  MessageCircle,
  Tag,
  type LucideIcon,
} from "lucide-react";

export type CardCategory = {
  id: number;
  code: string;
  nameAr: string;
  nameEn: string;
  color: string;
  icon: string | null;
  description?: string | null;
  displayOrder: number;
  isActive: boolean;
};

/** Icons named by the seeded categories, with a neutral fallback. */
export const CATEGORY_ICONS: Record<string, LucideIcon> = {
  PRAYER: HeartHandshake,
  SITUATION: Compass,
  RESPONSE: MessageCircle,
  PRESENT: CalendarClock,
};

export function categoryIcon(category: Pick<CardCategory, "code"> | undefined): LucideIcon {
  return (category && CATEGORY_ICONS[category.code]) || Tag;
}

/** Category name in the active interface language (story data stays Arabic). */
export function categoryLabel(
  category: Pick<CardCategory, "nameAr" | "nameEn"> | undefined
): string {
  if (!category) return "";
  return uiLanguage() === "en" ? category.nameEn || category.nameAr : category.nameAr;
}

export function categoryMap(categories: readonly CardCategory[] | undefined) {
  return new Map((categories ?? []).map(category => [category.id, category]));
}

/** Inline style carrying the category colour to CSS (`--category-color`). */
export function categoryStyle(color: string | undefined): CSSProperties {
  return { ["--category-color" as string]: color ?? "#8B5CF6" } as CSSProperties;
}
