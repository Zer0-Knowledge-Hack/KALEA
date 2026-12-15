import { localizedPath, useDocs, type Locale } from '../../i18n';
import { ENDPOINTS, ERROR_CODES } from './endpoints';
import { docsToc } from './toc';

export interface SearchItem {
  title: string;
  hint: string;
  href: string;
  /** Lower-cased text the query is matched against. */
  text: string;
}

/** Search index of the documentation for one locale, built from the dictionaries at build time. */
export function searchIndex(locale: Locale): SearchItem[] {
  const d = useDocs(locale);
  const docs = localizedPath(locale, '/docs/');
  const items: SearchItem[] = [];
  const add = (title: string, hint: string, href: string, extra = '') =>
    items.push({ title, hint, href, text: `${title} ${hint} ${extra}`.toLowerCase() });

  for (const group of docsToc(locale))
    for (const s of group.sections) add(s.title, group.title, `${docs}#${s.id}`);
  for (const e of ENDPOINTS) {
    const c = d.endpoints[e.id as keyof typeof d.endpoints];
    add(`${e.method} ${e.path}`, c.summary, `${docs}#ep-${e.id}`, c.purpose);
  }
  for (const { code } of ERROR_CODES)
    add(code, d.ui.errors, `${docs}#api-errors`, d.errors[code as keyof typeof d.errors]);
  return items;
}
