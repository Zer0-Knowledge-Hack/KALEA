/**
 * Tiny build-time syntax highlighter for the static documentation samples (JSON, shell, JavaScript, Python).
 * Input is trusted repository content; output is escaped HTML with token classes (see `.tok-*` in global.css).
 */
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const span = (cls: string, s: string) => `<span class="tok-${cls}">${esc(s)}</span>`;

/** Runs `rules` (first match wins at each position) over `code`; unmatched text is escaped as is. */
function tokenize(code: string, rules: [string, RegExp][]): string {
  let out = '';
  let rest = code;
  while (rest.length) {
    let hit: [string, string] | undefined;
    for (const [cls, re] of rules) {
      const m = re.exec(rest);
      if (m && m.index === 0 && m[0].length) {
        hit = [cls, m[0]];
        break;
      }
    }
    if (hit) {
      out += hit[0] === 'plain' ? esc(hit[1]) : span(hit[0], hit[1]);
      rest = rest.slice(hit[1].length);
    } else {
      out += esc(rest[0]);
      rest = rest.slice(1);
    }
  }
  return out;
}

const json: [string, RegExp][] = [
  ['key', /^"(?:[^"\\]|\\.)*"(?=\s*:)/],
  ['str', /^"(?:[^"\\]|\\.)*"/],
  ['num', /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/],
  ['kw', /^(?:true|false|null)\b/],
];
const shell: [string, RegExp][] = [
  ['com', /^#[^\n]*/],
  ['str', /^'(?:[^'\\]|\\.)*'|^"(?:[^"\\]|\\.)*"/],
  ['flag', /^-{1,2}[A-Za-z][\w-]*/],
  ['kw', /^(?:curl|export)\b/],
];
const js: [string, RegExp][] = [
  ['com', /^\/\/[^\n]*/],
  ['str', /^'(?:[^'\\]|\\.)*'|^"(?:[^"\\]|\\.)*"|^`(?:[^`\\]|\\.)*`/],
  ['kw', /^(?:const|let|await|async|import|from|return|function|if|throw|new)\b/],
  ['num', /^\d+(?:\.\d+)?/],
];
const py: [string, RegExp][] = [
  ['com', /^#[^\n]*/],
  ['str', /^'(?:[^'\\]|\\.)*'|^"(?:[^"\\]|\\.)*"/],
  ['kw', /^(?:import|from|def|return|if|raise|with|as|None|True|False)\b/],
  ['num', /^\d+(?:\.\d+)?/],
];

export type Lang = 'json' | 'shell' | 'js' | 'py' | 'text';
export function highlight(code: string, lang: Lang): string {
  const rules = { json, shell, js, py, text: [] as [string, RegExp][] }[lang];
  return tokenize(code, rules);
}

export const toJson = (value: unknown) => JSON.stringify(value, null, 2);
