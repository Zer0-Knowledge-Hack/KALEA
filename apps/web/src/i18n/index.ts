import { en, type Dictionary } from './en';
import { es } from './es';
import { ptBr } from './pt-br';
import { docsEn, type DocsDictionary } from './docs-en';
import { docsEs } from './docs-es';
import { docsPtBr } from './docs-pt-br';
import { dashboardEn, type DashboardDictionary } from './dashboard-en';
import { dashboardEs } from './dashboard-es';
import { dashboardPtBr } from './dashboard-pt-br';
export { fill, joinList } from './format';
import { DEFAULT_LOCALE, LOCALES, LOCALE_META, type Locale } from './locales';

export {
  DEFAULT_LOCALE,
  LOCALES,
  LOCALE_META,
  type DashboardDictionary,
  type Dictionary,
  type DocsDictionary,
  type Locale,
};

const dictionaries: Record<Locale, Dictionary> = { en, es, 'pt-br': ptBr };

const docsDictionaries: Record<Locale, DocsDictionary> = {
  en: docsEn,
  es: docsEs,
  'pt-br': docsPtBr,
};

const dashboardDictionaries: Record<Locale, DashboardDictionary> = {
  en: dashboardEn,
  es: dashboardEs,
  'pt-br': dashboardPtBr,
};

/** The documentation dictionary for a locale (How it works, API reference, guide, architecture). */
export const useDocs = (locale: Locale): DocsDictionary => docsDictionaries[locale];

/** The merchant dashboard dictionary for a locale. */
export const useDashboard = (locale: Locale): DashboardDictionary => dashboardDictionaries[locale];

export const isLocale = (value: string | undefined): value is Locale =>
  LOCALES.some((l) => l === value);

/** Locale from `Astro.currentLocale` (set by the `i18n` config), falling back to the default. */
export const getLocale = (value: string | undefined): Locale =>
  isLocale(value) ? value : DEFAULT_LOCALE;

/** The landing dictionary for a locale. */
export const useTranslations = (locale: Locale): Dictionary => dictionaries[locale];

/** Root-relative path for a locale: the default locale is unprefixed (`/`), others get `/<locale>/`. */
export const localizedPath = (locale: Locale, path = '/'): string => {
  const clean = path.startsWith('/') ? path : `/${path}`;
  return locale === DEFAULT_LOCALE ? clean : `/${locale}${clean}`;
};
