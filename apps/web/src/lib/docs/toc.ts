import { useDocs, type Locale } from '../../i18n';

export interface TocSection {
  id: string;
  title: string;
}
export interface TocGroup {
  id: string;
  title: string;
  sections: TocSection[];
}

/** Section id prefixes of the four reference bodies (keeps ids unique on the single documentation page). */
export const PREFIX = { how: 'how', guide: 'guide', api: 'api', arch: 'arch' } as const;

/** Sidebar structure of the documentation page, in reading order. */
export function docsToc(locale: Locale): TocGroup[] {
  const d = useDocs(locale);
  const g = d.portal.groups;
  const sec = (prefix: string, s: Record<string, { title: string }>, ids: readonly string[]) =>
    ids.map((id) => ({ id: `${prefix}-${id}`, title: s[id].title }));
  return [
    {
      id: 'intro',
      title: g.intro,
      sections: [{ id: 'intro', title: d.portal.introduction.title }],
    },
    {
      id: 'concepts',
      title: g.concepts,
      sections: [
        { id: 'how-flow', title: d.how.flowTitle },
        ...sec(PREFIX.how, d.how.s, [
          'integrate',
          'request',
          'quote',
          'order',
          'funds',
          'rails',
          'settlement',
          'states',
          'errors',
          'trust',
        ]),
      ],
    },
    {
      id: 'start',
      title: g.start,
      sections: d.guide.steps.map((s, i) => ({
        id: `${PREFIX.guide}-${s.id}`,
        title: `${i + 1}. ${s.title}`,
      })),
    },
    {
      id: 'api',
      title: g.api,
      sections: sec(PREFIX.api, d.api.s, [
        'overview',
        'authentication',
        'conventions',
        'errors',
        'limits',
        'endpoints',
        'explorer',
        'webhooks',
        'sdk',
      ]),
    },
    {
      id: 'arch',
      title: g.arch,
      sections: sec(PREFIX.arch, d.arch.s, [
        'overview',
        'components',
        'frontend',
        'backend',
        'persistence',
        'security',
        'infrastructure',
        'requestLifecycle',
        'quoteLifecycle',
        'orderLifecycle',
        'settlementFlow',
        'integrations',
      ]),
    },
    {
      id: 'coverage',
      title: g.coverage,
      sections: [{ id: 'coverage', title: d.portal.coverage.title }],
    },
    { id: 'faq', title: g.faq, sections: [{ id: 'faq', title: d.portal.faqTitle }] },
    {
      id: 'limitations',
      title: g.limits,
      sections: [{ id: 'limitations', title: d.portal.limits.title }],
    },
  ];
}
