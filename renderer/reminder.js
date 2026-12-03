const boardApi = window.api;
const $ = (id) => document.getElementById(id);

let systemAppearance = 'light';
let themeSettings = null;
let expanded = false;

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 2200);
}

function pathBaseName(p) {
  const parts = String(p).split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : p;
}

function buildCard(task, toggle = null) {
  const card = document.createElement('div');
  card.className = `card reminder-card ${urgencyClass(task)} status-${task.status}`;

  const head = document.createElement('div');
  head.className = 'card-head';
  const title = document.createElement('span');
  title.className = 'card-title';
  title.textContent = task.title;
  head.appendChild(title);
  card.appendChild(head);

  const due = document.createElement('div');
  due.className = 'card-due';
  const pill = document.createElement('span');
  pill.className = 'due-pill';
  const dueValue = effectiveDue(task);
  const parsed = parseDate(dueValue);
  pill.textContent = task.status === 'active'
    ? dueLabel(dueValue)
    : `${parsed.getMonth() + 1}月${parsed.getDate()}日`;
  due.appendChild(pill);
  if (task.trigger) {
    const tr = document.createElement('span');
    tr.className = 'card-trigger';
    tr.textContent = task.trigger;
    due.appendChild(tr);
  }
  card.appendChild(due);

  const ul = document.createElement('ul');
  ul.className = 'card-steps';
  for (const s of task.steps || []) {
    const li = document.createElement('li');
    li.textContent = s;
    ul.appendChild(li);
  }
  card.appendChild(ul);

  if ((task.dirs && task.dirs.length) || (task.links && task.links.length)) {
    const links = document.createElement('div');
    links.className = 'card-links';
    for (const dir of task.dirs || []) {
      const b = document.createElement('button');
      b.className = 'link-btn dir-link-btn';
      b.textContent = '📁 ' + pathBaseName(dir);
      b.title = dir;
      b.onclick = async (e) => {
        e.stopPropagation();
        if (!(await boardApi.dirExists(dir))) { toast('目录不存在，可在主界面重新定向'); return; }
        const r = await boardApi.openPath(dir);
        if (!r.ok) toast('打开失败：' + r.error);
      };
      links.appendChild(b);
    }
    for (const l of task.links || []) {
      const b = document.createElement('button');
      b.className = 'link-btn';
      b.textContent = l.label;
      b.title = l.url;
      b.onclick = async (e) => {
        e.stopPropagation();
        const r = await boardApi.openLink(l.url);
        if (r && !r.ok) toast('打开失败：' + r.error);
      };
      links.appendChild(b);
    }
    card.appendChild(links);
  }

  const close = document.createElement('button');
  close.className = 'reminder-close';
  close.textContent = '✕';
  close.title = '关闭这条提醒';
  close.setAttribute('aria-label', '关闭提醒');
  close.onclick = async (e) => {
    e.stopPropagation();
    try { await boardApi.reminderDismiss(task.id); } catch {}
  };
  card.appendChild(close);

  if (toggle) {
    const btn = document.createElement('button');
    btn.className = 'stack-toggle';
    btn.title = toggle.expanded ? '收起为卡片堆叠' : `展开全部 ${toggle.count} 条提醒`;
    btn.setAttribute('aria-label', btn.title);
    btn.innerHTML = toggle.expanded
      ? '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
      : '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="m6 15 6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    btn.onclick = (e) => {
      e.stopPropagation();
      toggle.onClick();
    };
    card.appendChild(btn);
    card.classList.add('has-stack-toggle');
  }

  return card;
}

function buildStackGhost(task, index, ghostCount, total) {
  const ghost = document.createElement('div');
  ghost.className = `stack-ghost ${urgencyClass(task)}`;
  ghost.style.top = `${8 + (ghostCount - index) * 24}px`;
  ghost.style.zIndex = String(3 - index);
  ghost.style.transform = `scale(${1 - index * 0.06})`;
  ghost.setAttribute('aria-hidden', 'true');
  const label = document.createElement('div');
  label.className = 'stack-ghost-title';
  label.textContent = index === 2 && total > 3 ? `还有 ${total - 2} 条提醒` : task.title;
  ghost.appendChild(label);
  return ghost;
}

async function render(opts = {}) {
  const tasks = await boardApi.reminderList();
  const box = $('reminderList');
  box.innerHTML = '';
  if (!tasks.length) { box.classList.remove('stacked'); return; }
  const multi = tasks.length > 1;
  const stacked = multi && !expanded;
  box.classList.toggle('stacked', stacked);
  const makeToggle = (expandedNow) => ({
    expanded: expandedNow,
    count: tasks.length,
    onClick: () => { expanded = !expandedNow; render(); },
  });
  if (stacked) {
    const ghostCount = Math.min(tasks.length - 1, 2);
    for (let i = ghostCount; i >= 1; i -= 1) box.appendChild(buildStackGhost(tasks[i], i, ghostCount, tasks.length));
    const card = buildCard(tasks[0], makeToggle(false));
    card.classList.add('stack-main');
    card.style.marginTop = `${ghostCount * 24}px`;
    box.appendChild(card);
  } else {
    tasks.forEach((task, index) => {
      box.appendChild(buildCard(task, multi && index === 0 ? makeToggle(true) : null));
    });
  }
  requestAnimationFrame(() => {
    const maxH = Math.max(120, window.screen.availHeight - 64);
    const natural = box.scrollHeight;
    if (natural > maxH) {
      box.style.maxHeight = maxH + 'px';
      box.style.overflowY = 'auto';
      boardApi.reminderResize(maxH);
    } else {
      box.style.maxHeight = '';
      box.style.overflowY = '';
      boardApi.reminderResize(natural);
    }
    if (opts.scrollToEnd && box.scrollHeight > box.clientHeight) box.scrollTop = box.scrollHeight;
  });
}

function applyLook() {
  applyTheme(document.documentElement, themeSettings, systemAppearance);
}

boardApi.onReminderChanged(() => render({ scrollToEnd: true }));
boardApi.onAppearanceChanged((mode) => {
  systemAppearance = mode;
  applyLook();
});
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
  systemAppearance = e.matches ? 'dark' : 'light';
  applyLook();
});

(async function init() {
  try {
    const info = await boardApi.trayToday();
    systemAppearance = info.dark ? 'dark' : 'light';
    const s = await boardApi.getSettings();
    themeSettings = s.settings;
  } catch {}
  applyLook();
  await render();
})();