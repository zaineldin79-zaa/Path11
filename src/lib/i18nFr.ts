import { FR_PART_1 } from './i18nFrPart1';
import { FR_PART_2 } from './i18nFrPart2';
import { FR_PART_3 } from './i18nFrPart3';

const FR_DICTIONARY: Record<string, string> = {
  ...FR_PART_1,
  ...FR_PART_2,
  ...FR_PART_3,
};

export function lookupFrench(en: string): string {
  const direct = FR_DICTIONARY[en];
  if (direct !== undefined) return direct;
  const trimmed = en.trim();
  const trimmedHit = FR_DICTIONARY[trimmed];
  if (trimmedHit !== undefined) {
    return en.replace(trimmed, trimmedHit);
  }
  return en;
}

export const FRENCH_TRANSLATION_COUNT = Object.keys(FR_DICTIONARY).length;
