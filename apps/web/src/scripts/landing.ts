/**
 * Small progressive enhancements for the static landing (no framework): mobile menu, reveal-on-scroll, count-up numbers, FAQ tabs and the magnetic CTA.
 */
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

// Mobile navigation: a plain disclosure list under the header. Escape closes it and returns focus to the button.
const toggle = document.querySelector<HTMLButtonElement>('[data-nav-toggle]');
const menu = document.getElementById('nav-menu');
if (toggle && menu) {
  const setOpen = (open: boolean) => {
    toggle.setAttribute('aria-expanded', String(open));
    menu.hidden = !open;
  };
  toggle.addEventListener('click', () => setOpen(menu.hidden !== false));
  menu.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => setOpen(false)));
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menu.hidden) {
      setOpen(false);
      toggle.focus();
    }
  });
}

// Active section: mark the nav links of the section in view (the last one whose top passed 35% of the viewport).
const sectionLinks = [...document.querySelectorAll<HTMLAnchorElement>('[data-section-link]')];
if (sectionLinks.length) {
  const ids = [...new Set(sectionLinks.map((a) => a.dataset.sectionLink ?? ''))];
  const sections = ids
    .map((id) => document.getElementById(id))
    .filter((el): el is HTMLElement => el !== null);
  const mark = () => {
    const current = sections
      .filter((s) => s.getBoundingClientRect().top <= innerHeight * 0.35)
      .pop();
    sectionLinks.forEach((a) => {
      if (current && a.dataset.sectionLink === current.id) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
    });
  };
  addEventListener('scroll', mark, { passive: true });
  mark();
}

// Scroll to top: appears after most of a screen of scrolling; instant when the reader prefers reduced motion.
const topButton = document.getElementById('scroll-top');
if (topButton) {
  const sync = () => topButton.classList.toggle('is-visible', scrollY > innerHeight * 0.8);
  addEventListener('scroll', sync, { passive: true });
  sync();
  topButton.addEventListener('click', () => {
    scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
  });
}

// Code blocks: copy to clipboard with visible feedback (textarea fallback on insecure origins).
async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;opacity:0';
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
}
document.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((btn) => {
  const label = btn.querySelector<HTMLElement>('[data-copy-text]');
  let timer: ReturnType<typeof setTimeout>;
  btn.addEventListener('click', async () => {
    const source = document.getElementById(btn.dataset.copy ?? '');
    if (!source) return;
    await copyText((source.textContent ?? '').trim());
    btn.setAttribute('data-copied', '');
    if (label) label.textContent = btn.dataset.copiedLabel ?? '';
    clearTimeout(timer);
    timer = setTimeout(() => {
      btn.removeAttribute('data-copied');
      if (label) label.textContent = btn.dataset.copyLabel ?? '';
    }, 1800);
  });
});

// API example tabs (request / response). Without JavaScript both panels stay visible.
document.querySelectorAll<HTMLElement>('[data-codetabs]').forEach((root) => {
  const list = root.querySelector<HTMLElement>('[data-tablist]');
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('[data-tablist] button')];
  const panels = [...root.querySelectorAll<HTMLElement>('[data-tabpanel]')];
  if (!list || tabs.length !== panels.length) return;
  list.hidden = false;
  list.setAttribute('role', 'tablist');
  const select = (index: number, focus = false) => {
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
      panels[i].hidden = i !== index;
    });
    if (focus) tabs[index].focus();
  };
  tabs.forEach((tab, i) => {
    tab.setAttribute('role', 'tab');
    panels[i].setAttribute('role', 'tabpanel');
    panels[i].setAttribute('aria-labelledby', tab.id);
    tab.addEventListener('click', () => select(i));
    tab.addEventListener('keydown', (e) => {
      const last = tabs.length - 1;
      const next =
        e.key === 'ArrowRight'
          ? i === last
            ? 0
            : i + 1
          : e.key === 'ArrowLeft'
            ? i === 0
              ? last
              : i - 1
            : -1;
      if (next < 0) return;
      e.preventDefault();
      select(next, true);
    });
  });
  select(0);
});

// Language switcher: keep the reader's place. Anchors are identical across locales, so the link
// gets the id of the section currently in view (the last one whose top passed 35% of the viewport).
document.querySelectorAll<HTMLAnchorElement>('[data-locale-link]').forEach((link) => {
  link.addEventListener('click', () => {
    const inView = [...document.querySelectorAll<HTMLElement>('main section[id]')]
      .filter((s) => s.getBoundingClientRect().top <= innerHeight * 0.35)
      .pop();
    const url = new URL(link.href);
    url.hash = inView ? inView.id : '';
    link.href = url.href;
  });
});

// Count-up numbers, eased over 1.6 s once visible.
function countUp(el: HTMLElement) {
  const to = Number(el.dataset.count);
  const decimals = Number(el.dataset.decimals ?? 0);
  const suffix = el.dataset.suffix ?? '';
  const start = performance.now();
  const step = (t: number) => {
    const p = Math.min(1, (t - start) / 1600);
    el.textContent = `${(to * (1 - (1 - p) ** 3)).toFixed(decimals)}${suffix}`;
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// Reveal on scroll, once.
const observer = new IntersectionObserver(
  (entries) => {
    for (const { target, isIntersecting } of entries) {
      const el = target as HTMLElement;
      if (el.hasAttribute('data-count')) {
        if (isIntersecting) {
          observer.unobserve(el);
          if (!reduceMotion) countUp(el);
        }
        continue;
      }
      if (isIntersecting) {
        el.classList.add('in');
        observer.unobserve(el);
      }
    }
  },
  { threshold: 0.3 },
);
document
  .querySelectorAll<HTMLElement>('[data-reveal], [data-count]')
  .forEach((el) => observer.observe(el));

// FAQ tabs (WAI-ARIA tabs pattern). Without JavaScript every group stays visible with its heading.
document.querySelectorAll<HTMLElement>('[data-tabs]').forEach((root) => {
  const list = root.querySelector<HTMLElement>('[data-tablist]');
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('[data-tablist] button')];
  const panels = [...root.querySelectorAll<HTMLElement>('[data-tabpanel]')];
  if (!list || !tabs.length || tabs.length !== panels.length) return;
  list.hidden = false;
  list.setAttribute('role', 'tablist');
  root.classList.add('tabs-on');
  const select = (index: number, focus = false) => {
    tabs.forEach((tab, i) => {
      const on = i === index;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      panels[i].hidden = !on;
    });
    if (focus) tabs[index].focus();
  };
  tabs.forEach((tab, i) => {
    tab.setAttribute('role', 'tab');
    panels[i].setAttribute('role', 'tabpanel');
    panels[i].setAttribute('aria-labelledby', tab.id);
    panels[i].tabIndex = 0;
    tab.addEventListener('click', () => select(i));
    tab.addEventListener('keydown', (e) => {
      const last = tabs.length - 1;
      const next = (<Record<string, number>>{
        ArrowRight: i === last ? 0 : i + 1,
        ArrowLeft: i === 0 ? last : i - 1,
        Home: 0,
        End: last,
      })[e.key];
      if (next === undefined) return;
      e.preventDefault();
      select(next, true);
    });
  });
  select(0);
});

// CTA: the button leans toward the cursor.
if (!reduceMotion) {
  document.querySelectorAll<HTMLElement>('[data-magnetic]').forEach((el) => {
    el.addEventListener('mousemove', (e) => {
      const r = el.getBoundingClientRect();
      el.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * 0.35}px, ${(e.clientY - r.top - r.height / 2) * 0.35}px)`;
    });
    el.addEventListener('mouseleave', () => {
      el.style.transform = '';
    });
  });
}

// Waitlist form: sent in place; the answer is announced below it.
const waitlist = document.querySelector<HTMLFormElement>('[data-waitlist]');
const waitlistStatus = document.querySelector<HTMLElement>('[data-waitlist-status]');
if (waitlist && waitlistStatus) {
  const button = waitlist.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const say = (text = '') => (waitlistStatus.textContent = text);
  button.disabled = false;
  waitlist.addEventListener('submit', async (event) => {
    event.preventDefault();
    const invalid = waitlist.querySelector<HTMLElement>('input:invalid, select:invalid');
    if (invalid) {
      say(waitlist.dataset.invalid);
      invalid.focus();
      return;
    }
    say();
    button.disabled = true;
    try {
      const res = await fetch('/api/waitlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...Object.fromEntries(new FormData(waitlist)),
          locale: waitlist.dataset.locale,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        waitlist.hidden = true;
        say(waitlist.dataset.success);
      } else say(res.status === 400 ? waitlist.dataset.invalid : waitlist.dataset.failed);
    } catch {
      say(waitlist.dataset.failed);
    } finally {
      button.disabled = false;
    }
  });
}
