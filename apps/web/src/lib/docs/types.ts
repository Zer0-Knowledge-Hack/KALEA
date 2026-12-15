import type { Lang } from './highlight';

export interface Tab {
  /** Unique id fragment. */
  id: string;
  label: string;
  code: string;
  lang: Lang;
}
