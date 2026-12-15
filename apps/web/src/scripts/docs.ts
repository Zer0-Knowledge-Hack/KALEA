/**
 * Enhancements for the documentation pages: section highlighting in the sidebar, search, interactive flows,
 * the order state explorer, the production checklist and the live demo request. Everything degrades to
 * readable static content without JavaScript.
 */

// Sidebar: mark the section in view (aria-current="location").
const tocLinks = [...document.querySelectorAll<HTMLAnchorElement>('[data-toc-link]')];
if (tocLinks.length) {
  const targets = [...new Set(tocLinks.map((a) => a.hash.slice(1)))]
    .map((id) => document.getElementById(id))
    .filter((el): el is HTMLElement => el !== null);
  const mark = () => {
    const current =
      targets.filter((s) => s.getBoundingClientRect().top <= innerHeight * 0.3).pop() ?? targets[0];
    tocLinks.forEach((a) => {
      if (current && a.hash === `#${current.id}`) a.setAttribute('aria-current', 'location');
      else a.removeAttribute('aria-current');
    });
    document.querySelectorAll<HTMLElement>('[data-toc-group]').forEach((g) => {
      g.toggleAttribute('data-open', !!current && !!g.querySelector(`a[href="#${current.id}"]`));
    });
  };
  addEventListener('scroll', mark, { passive: true });
  mark();
}

// Search: client-side filter over the index embedded in the page (built from the dictionaries).
interface Item {
  title: string;
  hint: string;
  href: string;
  text: string;
}
const form = document.querySelector<HTMLElement>('[data-search]');
const dataEl = document.getElementById('docs-search-data');
if (form && dataEl) {
  const items: Item[] = JSON.parse(dataEl.textContent ?? '[]');
  const input = form.querySelector<HTMLInputElement>('input')!;
  const box = form.querySelector<HTMLElement>('#docs-search-results')!;
  const list = box.querySelector<HTMLElement>('[data-search-list]')!;
  const status = box.querySelector<HTMLElement>('[data-search-status]')!;
  const fill = (tpl: string, v: Record<string, string>) =>
    tpl.replace(/\{(\w+)\}/g, (m, k: string) => v[k] ?? m);
  const run = () => {
    const q = input.value.trim().toLowerCase();
    list.replaceChildren();
    if (!q) {
      box.hidden = true;
      return;
    }
    const words = q.split(/\s+/);
    const hits = items
      .filter((i) => words.every((w) => i.text.includes(w)))
      .sort(
        (a, b) =>
          Number(b.title.toLowerCase().includes(q)) - Number(a.title.toLowerCase().includes(q)),
      )
      .slice(0, 12);
    box.hidden = false;
    status.textContent = hits.length
      ? fill(input.dataset.searchCount ?? '{n}', { n: String(hits.length) })
      : fill(input.dataset.searchEmpty ?? '{q}', { q: input.value.trim() });
    for (const h of hits) {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = h.href;
      a.className = 'block px-4 py-2.5 hover:bg-white/5 focus:bg-white/10';
      const t = document.createElement('span');
      t.className = 'block break-words text-sm font-medium text-white';
      t.textContent = h.title;
      const s = document.createElement('span');
      s.className = 'block font-mono text-[11px] text-deep-muted';
      s.textContent = h.hint;
      a.append(t, s);
      li.append(a);
      list.append(li);
    }
  };
  input.addEventListener('input', run);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      list.querySelector<HTMLAnchorElement>('a')?.focus();
    } else if (e.key === 'Enter') {
      list.querySelector<HTMLAnchorElement>('a')?.click();
    } else if (e.key === 'Escape') {
      input.value = '';
      run();
    }
  });
  list.addEventListener('keydown', (e) => {
    const links = [...list.querySelectorAll<HTMLAnchorElement>('a')];
    const i = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (e.key === 'ArrowDown' && i < links.length - 1) (e.preventDefault(), links[i + 1].focus());
    else if (e.key === 'ArrowUp') (e.preventDefault(), (i > 0 ? links[i - 1] : input).focus());
    else if (e.key === 'Escape') (input.focus(), (box.hidden = true));
  });
  document.addEventListener('click', (e) => {
    if (!form.contains(e.target as Node)) box.hidden = true;
  });
  list.addEventListener('click', () => {
    box.hidden = true;
  });
  addEventListener('keydown', (e) => {
    const el = document.activeElement;
    const typing =
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement;
    if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      input.focus();
    }
  });
}

// Interactive flow: step buttons select a single detail panel. Without JavaScript all panels are visible.
document.querySelectorAll<HTMLElement>('[data-flow]').forEach((root) => {
  const steps = [...root.querySelectorAll<HTMLButtonElement>('[data-flow-step]')];
  const panels = [...root.querySelectorAll<HTMLElement>('[data-flow-panel]')];
  if (!steps.length || steps.length !== panels.length) return;
  const select = (index: number) => {
    steps.forEach((s, i) => s.setAttribute('aria-expanded', String(i === index)));
    panels.forEach((p, i) => (p.hidden = i !== index));
  };
  steps.forEach((s, i) => {
    s.addEventListener('click', () => select(i));
    s.addEventListener('keydown', (e) => {
      const to =
        e.key === 'ArrowRight' || e.key === 'ArrowDown'
          ? i + 1
          : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
            ? i - 1
            : -1;
      if (to < 0 || to >= steps.length) return;
      e.preventDefault();
      steps[to].focus();
      select(to);
    });
  });
  select(0);
});

// Order state explorer: shows the statuses reachable from the selected one.
document.querySelectorAll<HTMLElement>('[data-states]').forEach((root) => {
  const buttons = [...root.querySelectorAll<HTMLButtonElement>('[data-state]')];
  const out = root.querySelector<HTMLElement>('[data-state-result]');
  if (!out) return;
  const choose = (btn: HTMLButtonElement) => {
    buttons.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    const next = (btn.dataset.next ?? '').split(',').filter(Boolean);
    out.replaceChildren();
    const p = document.createElement('p');
    if (!next.length) {
      p.textContent = out.dataset.terminalLabel ?? '';
      out.append(p);
      return;
    }
    p.textContent = `${out.dataset.nextLabel ?? ''}:`;
    const ul = document.createElement('ul');
    ul.className = 'mt-2 flex flex-wrap gap-2';
    for (const n of next) {
      const li = document.createElement('li');
      li.className =
        'rounded-[6px] border border-deep-line px-2.5 py-1 font-mono text-[13px] text-white';
      li.textContent = n;
      ul.append(li);
    }
    out.append(p, ul);
  };
  buttons.forEach((b) => b.addEventListener('click', () => choose(b)));
  choose(buttons[0]);
});

// Production checklist: ticks are kept on the page only (nothing is stored).
document.querySelectorAll<HTMLElement>('[data-checklist]').forEach((root) => {
  const boxes = [...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  const count = root.querySelector<HTMLElement>('[data-checklist-count]');
  const update = () => {
    if (count) count.textContent = `${boxes.filter((b) => b.checked).length} / ${boxes.length}`;
  };
  boxes.forEach((b) => b.addEventListener('change', update));
  update();
});

// Live demo request against a base URL the reader controls (default: the local API).
// Handles loading (spinner, disabled button, no duplicate sends), success, API errors, timeout and offline.
document.querySelectorAll<HTMLElement>('[data-explorer]').forEach((root) => {
  const base = root.querySelector<HTMLInputElement>('[data-explorer-base]');
  const body = root.querySelector<HTMLTextAreaElement>('[data-explorer-body]');
  const send = root.querySelector<HTMLButtonElement>('[data-explorer-send]');
  const out = root.querySelector<HTMLElement>('[data-explorer-out]');
  const badge = root.querySelector<HTMLElement>('[data-explorer-status]');
  const note = root.querySelector<HTMLElement>('[data-explorer-note]');
  if (!base || !body || !send || !out || !badge) return;
  const label = send.querySelector<HTMLElement>('[data-label]') ?? send;
  const idle = label.textContent ?? '';
  const say = (kind: 'ok' | 'error', text: string) => {
    if (!note) return;
    note.textContent = text;
    note.dataset.kind = kind;
    note.hidden = !text;
  };
  send.addEventListener('click', async () => {
    if (send.disabled) return;
    send.disabled = true;
    send.setAttribute('aria-busy', 'true');
    label.textContent = send.dataset.sending ?? idle;
    say('ok', '');
    badge.textContent = '';
    out.textContent = '';
    try {
      if (!navigator.onLine) throw new DOMException('offline', 'OfflineError');
      const res = await fetch(`${base.value.replace(/\/+$/, '')}/v1/demo/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body.value,
        signal: AbortSignal.timeout(8000),
      });
      badge.textContent = String(res.status);
      const text = await res.text();
      try {
        out.textContent = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        out.textContent = text;
      }
      say(
        res.ok ? 'ok' : 'error',
        res.ok ? (send.dataset.success ?? '') : (send.dataset.apiError ?? ''),
      );
    } catch (e) {
      const name = e instanceof DOMException ? e.name : '';
      badge.textContent = '—';
      say(
        'error',
        name === 'TimeoutError'
          ? (send.dataset.timeout ?? '')
          : name === 'OfflineError'
            ? (send.dataset.offline ?? '')
            : (send.dataset.failed ?? ''),
      );
    } finally {
      send.disabled = false;
      send.removeAttribute('aria-busy');
      label.textContent = idle;
    }
  });
});

// API reference: open the endpoint a link or hash points to, and expand or collapse all endpoints.
const endpoints = [...document.querySelectorAll<HTMLDetailsElement>('details.endpoint')];
const openFromHash = () => {
  const target = location.hash ? document.getElementById(location.hash.slice(1)) : null;
  if (target instanceof HTMLDetailsElement) {
    target.open = true;
    target.scrollIntoView();
  }
};
if (endpoints.length) {
  addEventListener('hashchange', openFromHash);
  openFromHash();
  document.querySelector<HTMLButtonElement>('[data-expand-all]')?.addEventListener('click', () => {
    const open = endpoints.some((e) => !e.open);
    endpoints.forEach((e) => (e.open = open));
  });
}

// Copy a link to a section: a "#" button next to every section heading.
const article = document.querySelector<HTMLElement>('article[data-copy-link-label]');
if (article) {
  const label = article.dataset.copyLinkLabel ?? '';
  const done = article.dataset.linkCopied ?? '';
  article.querySelectorAll<HTMLElement>('section[id] > h2').forEach((h) => {
    const id = h.parentElement?.id;
    if (!id) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'copy-anchor';
    btn.textContent = '#';
    btn.setAttribute('aria-label', label);
    btn.title = label;
    let timer: ReturnType<typeof setTimeout>;
    btn.addEventListener('click', async () => {
      const url = `${location.origin}${location.pathname}#${id}`;
      try {
        await navigator.clipboard.writeText(url);
      } catch {
        history.replaceState(null, '', `#${id}`);
      }
      btn.setAttribute('data-copied', '');
      btn.setAttribute('aria-label', done);
      btn.title = done;
      clearTimeout(timer);
      timer = setTimeout(() => {
        btn.removeAttribute('data-copied');
        btn.setAttribute('aria-label', label);
        btn.title = label;
      }, 1800);
    });
    h.append(btn);
  });
}
