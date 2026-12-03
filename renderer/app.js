const boardApi = window.api;

let state = null;
let filterCat = null;
let filterUrgency = null;
let searchQuery = '';
let settingsRuntime = {};
let systemAppearance = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

const THEME_NAMES = {
  apple: '默认风格',
  organic: '自然有机',
  glass: '玻璃拟态',
  flat: '极简扁平',
  editorial: '编辑杂志',
};

const FONT_OPTIONS = [
  { value: 'theme', label: '跟随主题' },
  { value: 'system', label: '系统默认' },
  { value: 'yahei', label: '微软雅黑' },
  { value: 'dengxian', label: '等线' },
  { value: 'hei', label: '黑体' },
  { value: 'song', label: '宋体' },
  { value: 'fangsong', label: '仿宋' },
  { value: 'kai', label: '楷体' },
  { value: 'yuan', label: '圆体（幼圆）' },
  { value: 'lishu', label: '隶书' },
  { value: 'xiaobiaosong', label: '小标宋' },
];

const $ = (id) => document.getElementById(id);

function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

/* ---------- 日志 ---------- */
function logStamp(iso) {
  const d = new Date(iso);
  return `${fmt(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function renderLog() {
  const entries = [...(state.log || [])].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const list = $('logList');
  list.innerHTML = '';
  if (!entries.length) {
    const empty = document.createElement('div');
    empty.className = 'log-empty';
    empty.textContent = '暂无完成记录。事项标记完成后会记入这里。';
    list.appendChild(empty);
  } else {
    for (const entry of entries) {
      const row = document.createElement('div');
      row.className = 'log-entry';
      const time = document.createElement('span');
      time.className = 'log-time';
      time.textContent = logStamp(entry.at);
      const title = document.createElement('span');
      title.className = 'log-title';
      title.textContent = entry.title;
      row.append(time, title);
      list.appendChild(row);
    }
  }
  $('logCount').textContent = `共 ${entries.length} 条`;
  $('logExport').disabled = !entries.length;
}
/* ---------- 持久化 ---------- */
async function save() {
  await boardApi.saveData(state);
}

/* ---------- 主题与外观 ---------- */
function applyVisualSettings() {
  const root = document.documentElement;
  applyTheme(root, state?.settings, systemAppearance);
  document.querySelectorAll('[data-theme-choice]').forEach((button) => {
    button.classList.toggle('active', button.dataset.themeChoice === root.dataset.theme);
  });
}

async function withBusy(button, label, action) {
  if (!button || button.disabled) return;
  const oldText = button.textContent;
  const started = Date.now();
  button.disabled = true;
  button.textContent = label;
  try {
    return await action();
  } finally {
    await delay(Math.max(0, 700 - (Date.now() - started)));
    button.disabled = false;
    button.textContent = oldText;
  }
}

/* ---------- 渲染 ---------- */
function renderFilters() {
  const box = $('filters');
  box.innerHTML = '';
  const all = document.createElement('button');
  all.className = 'chip' + (filterCat === null ? ' active' : '');
  all.textContent = '全部';
  all.onclick = () => { filterCat = null; render(); };
  box.appendChild(all);
  for (const [name, cat] of Object.entries(state.categories)) {
    const b = document.createElement('button');
    b.className = 'chip' + (filterCat === name ? ' active' : '');
    b.textContent = name;
    b.title = '单击筛选；右键重命名或删除分类';
    b.onclick = () => { filterCat = filterCat === name ? null : name; render(); };
    b.oncontextmenu = (e) => {
      e.preventDefault();
      boardApi.categoryMenu(name);
    };
    box.appendChild(b);
  }
  const add = document.createElement('button');
  add.className = 'chip add-category-chip';
  add.textContent = '＋';
  add.title = '新增分类';
  add.setAttribute('aria-label', '新增分类');
  add.onclick = () => openCategoryEdit('add');
  box.appendChild(add);
}

/* 周期性事项完成当天：用一条灰色记录代替下一期卡片，次日恢复显示下一期 */
function recurringDoneToday(task) {
  if (task.status !== 'active' || !isRecurring(task)) return null;
  const today = todayStr();
  return (state.log || []).find((entry) => String(entry.id) === String(task.id) && fmt(new Date(entry.at)) === today) || null;
}

function displayTask(task) {
  const entry = recurringDoneToday(task);
  if (!entry) return task;
  return {
    ...task,
    status: 'done',
    dueDate: todayStr(),
    completedAt: entry.at,
    reminder: null,
    tempDue: undefined,
    todayOrder: undefined,
    _completionOnly: true,
  };
}

function sortedTasks() {
  const rank = (t) => (t.status === 'active' ? 0 : t.status === 'done' ? 1 : 2);
  const q = searchQuery.trim().toLowerCase();
  return state.tasks.map(displayTask)
    .filter((t) => (filterUrgency === 'done' ? true : (t.status === 'active' || finishedToday(t))))
    .filter((t) => !filterCat || t.category === filterCat)
    .filter((t) => !filterUrgency || urgencyClass(t) === 'urgency-' + filterUrgency)
    .filter((t) => {
      if (!q) return true;
      const hay = [t.title, t.trigger, ...(t.steps || []), ...(t.dirs || [])].join('\n').toLowerCase();
      return hay.includes(q);
    })
    .sort((a, b) => rank(a) - rank(b) || effectiveDue(a).localeCompare(effectiveDue(b)) || a.id - b.id);
}

const BOARD_GROUPS = [
  {
    key: 'today',
    name: '今日事项',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  },
  {
    key: 'week',
    name: '本周事项',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M8.5 3v4M15.5 3v4"/></svg>',
  },
  {
    key: 'later',
    name: '可选事项',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 3.5h11v17l-5.5-3.8-5.5 3.8z"/></svg>',
  },
];

function groupKeyOf(task) {
  const n = daysUntil(effectiveDue(task));
  if (n <= 0) return 'today';
  if (n <= 7) return 'week';
  return 'later';
}

const TODAY_EMPTY_POEMS = [
  '若无闲事挂心头\n便是人间好时节',
  '此时情绪此时天\n无事小神仙',
  '山中无一事\n吃茶度岁年',
  '采菊东篱下\n悠然见南山',
  '迟日江山丽\n春风花草香',
  '明月松间照\n清泉石上流',
  '行到水穷处\n坐看云起时',
];
const todayEmptyPoem = TODAY_EMPTY_POEMS[Math.floor(Math.random() * TODAY_EMPTY_POEMS.length)];

function render() {
  renderFilters();
  const board = $('board');
  const prevLeft = board.scrollLeft;
  const prevTop = board.scrollTop;
  board.innerHTML = '';
  const tasks = sortedTasks();
  if (filterUrgency) {
    const section = document.createElement('section');
    section.className = 'board-group board-flat';
    const cols = document.createElement('div');
    cols.className = 'group-cols';
    section.appendChild(cols);
    board.appendChild(section);
    layoutGroupColumns(cols, tasks, 'flat');
  } else {
    const buckets = { today: [], week: [], later: [] };
    for (const task of tasks) buckets[groupKeyOf(task)].push(task);
    buckets.today = withTodayOrder(buckets.today);
    const pending = [];
    for (const group of BOARD_GROUPS) {
      const section = document.createElement('section');
      section.className = `board-group group-${group.key}`;
      const head = document.createElement('div');
      head.className = 'group-head';
      const icon = document.createElement('span');
      icon.className = 'group-icon';
      icon.innerHTML = group.icon;
      const name = document.createElement('span');
      name.className = 'group-name';
      name.textContent = group.name;
      const count = document.createElement('span');
      count.className = 'group-count';
      count.textContent = String(buckets[group.key].length);
      head.append(icon, name, count);
      const cols = document.createElement('div');
      cols.className = 'group-cols';
      section.append(head, cols);
      board.appendChild(section);
      pending.push([cols, buckets[group.key], group.key]);
    }
    for (const [cols, tasks, key] of pending) layoutGroupColumns(cols, tasks, key);
  }
  board.scrollLeft = Math.min(prevLeft, Math.max(0, board.scrollWidth - board.clientWidth));
  board.scrollTop = Math.min(prevTop, Math.max(0, board.scrollHeight - board.clientHeight));
}

/* 今日分组内的手动落点顺序优先，其余项保持日期排序 */
function withTodayOrder(tasks) {
  const ordered = tasks.filter((t) => Number.isFinite(t.todayOrder)).sort((a, b) => a.todayOrder - b.todayOrder);
  const rest = tasks.filter((t) => !Number.isFinite(t.todayOrder));
  return [...ordered, ...rest];
}

const COLUMN_GAP = 12;

function layoutGroupColumns(colsBox, tasks, groupKey) {
  if (!tasks.length) {
    const empty = document.createElement('div');
    empty.className = 'group-empty';
    if (groupKey === 'today') {
      empty.classList.add('poem');
      empty.textContent = todayEmptyPoem;
    } else if (groupKey === 'flat') {
      empty.textContent = '没有符合筛选的事项';
    } else {
      empty.textContent = '暂无事项';
    }
    colsBox.appendChild(empty);
    return;
  }
  const maxHeight = Math.max(colsBox.clientHeight, 160);
  let col = document.createElement('div');
  col.className = 'group-col';
  colsBox.appendChild(col);
  let used = 0;
  for (const task of tasks) {
    const card = buildCard(task);
    col.appendChild(card);
    const h = card.offsetHeight;
    if (used > 0 && used + COLUMN_GAP + h > maxHeight) {
      col.removeChild(card);
      col = document.createElement('div');
      col.className = 'group-col';
      colsBox.appendChild(col);
      col.appendChild(card);
      used = h;
    } else {
      used += (used ? COLUMN_GAP : 0) + h;
    }
  }
}

function buildCard(task) {
  const card = document.createElement('div');
  card.className = `card ${urgencyClass(task)} status-${task.status}`;
  card.dataset.id = task.id;
  const completionOnly = task._completionOnly === true;
  if (completionOnly) {
    card.classList.add('completion-today');
    card.title = '今天的完成记录';
  }

  const head = document.createElement('div');
  head.className = 'card-head';
  const title = document.createElement('span');
  title.className = 'card-title';
  title.textContent = task.title;
  head.append(title);
  if (task.status === 'done') {
    const b = document.createElement('span');
    b.className = 'status-badge';
    b.textContent = '✅ 已完成';
    head.appendChild(b);
  } else if (task.status === 'cancelled') {
    const b = document.createElement('span');
    b.className = 'status-badge';
    b.textContent = '🚫 已取消';
    head.appendChild(b);
  }
  card.appendChild(head);

  if (isReminderActive(task)) {
    card.classList.add('has-reminder');
    const bell = document.createElement('button');
    bell.className = 'reminder-badge';
    bell.innerHTML = '<svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true"><path fill="currentColor" d="M12 22a2.2 2.2 0 0 0 2.2-2.2H9.8A2.2 2.2 0 0 0 12 22Zm7-6.1V11c0-3.2-1.8-5.9-5-6.6V3.7a1.5 1.5 0 0 0-3 0v.7c-3.2.7-5 3.4-5 6.6v4.9l-1.7 1.7a1 1 0 0 0 .7 1.8h14a1 1 0 0 0 .7-1.8Z"/></svg>';
    bell.title = `到期提醒：${formatReminder(task.reminder.at)}（点击修改）`;
    bell.setAttribute('aria-label', bell.title);
    bell.onclick = (event) => {
      event.stopPropagation();
      openReminderModal(task);
    };
    card.appendChild(bell);
  }

  const due = document.createElement('div');
  due.className = 'card-due';
  const pill = document.createElement('span');
  pill.className = 'due-pill clickable';
  const dueValue = effectiveDue(task);
  pill.title = task.tempDue && task.status === 'active'
    ? `点击设置到期提醒 · 已临时调整，原到期日 ${task.dueDate}`
    : '点击设置到期提醒';
  pill.textContent = task.status === 'active' ? dueLabel(dueValue) : `${parseDate(dueValue).getMonth() + 1}月${parseDate(dueValue).getDate()}日`;
  if (completionOnly) {
    pill.classList.remove('clickable');
    pill.title = '今天的完成记录';
  } else {
    pill.onclick = (event) => {
      event.stopPropagation();
      openReminderModal(task);
    };
  }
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
        await openTaskDir(task, dir);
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

  if (!completionOnly) {
    card.onclick = () => openEditModal(task);
    card.oncontextmenu = (e) => {
      e.preventDefault();
      boardApi.contextMenu({
        id: task.id,
        status: task.status,
        category: task.category,
        recurring: isRecurring(task),
        effectiveGroup: groupKeyOf(task),
        hasTempDue: !!task.tempDue,
      });
    };
  }

  if (task.status === 'active') attachCardDrag(card, task);

  return card;
}

/* ---------- 卡片拖动（指针拖拽，可落入今日事项并保持落点） ---------- */
let drag = null;
let dragScrollRaf = 0;

function attachCardDrag(card, task) {
  card.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || drag) return;
    if (e.target.closest('button, a, .due-pill')) return;
    drag = {
      task,
      card,
      startX: e.clientX,
      startY: e.clientY,
      x: e.clientX,
      y: e.clientY,
      started: false,
      ghost: null,
      placeholder: null,
      height: 0,
    };
    window.addEventListener('pointermove', onDragMove);
    window.addEventListener('pointerup', onDragEnd);
    window.addEventListener('pointercancel', onDragCancel);
  });
}

function onDragMove(e) {
  if (!drag) return;
  if (!drag.started) {
    if (Math.abs(e.clientX - drag.startX) < 5 && Math.abs(e.clientY - drag.startY) < 5) return;
    beginDrag(e);
  }
  drag.x = e.clientX;
  drag.y = e.clientY;
  positionGhost();
  updateDropTarget();
}

function beginDrag(e) {
  drag.started = true;
  const card = drag.card;
  const rect = card.getBoundingClientRect();
  drag.grabDx = drag.startX - rect.left;
  drag.grabDy = drag.startY - rect.top;
  drag.height = rect.height;
  const ghost = card.cloneNode(true);
  ghost.classList.add('drag-ghost');
  ghost.style.width = `${rect.width}px`;
  document.body.appendChild(ghost);
  drag.ghost = ghost;
  card.classList.add('drag-source-gone');
  document.body.classList.add('task-dragging');
  reflowColumns(card.closest('.group-cols'));
  drag.x = e.clientX;
  drag.y = e.clientY;
  positionGhost();
  updateDropTarget();
  dragScrollRaf = requestAnimationFrame(dragScrollTick);
  window.addEventListener('keydown', onDragKey);
  window.addEventListener('blur', onDragCancel);
}

function positionGhost() {
  if (!drag?.ghost) return;
  drag.ghost.style.left = `${drag.x - drag.grabDx}px`;
  drag.ghost.style.top = `${drag.y - drag.grabDy}px`;
}

/* 移走源卡片后按高度重新分列，让空位立刻被其他卡片填补 */
function reflowColumns(colsBox) {
  if (!colsBox) return;
  const cards = [...colsBox.querySelectorAll('.card')].filter((c) => !c.classList.contains('drag-source-gone'));
  for (const col of [...colsBox.querySelectorAll('.group-col')]) col.remove();
  if (!cards.length) return;
  const maxHeight = Math.max(colsBox.clientHeight, 160);
  let col = document.createElement('div');
  col.className = 'group-col';
  colsBox.appendChild(col);
  let used = 0;
  for (const card of cards) {
    col.appendChild(card);
    const h = card.offsetHeight;
    if (used > 0 && used + COLUMN_GAP + h > maxHeight) {
      col.removeChild(card);
      col = document.createElement('div');
      col.className = 'group-col';
      colsBox.appendChild(col);
      col.appendChild(card);
      used = h;
    } else {
      used += (used ? COLUMN_GAP : 0) + h;
    }
  }
}

function ensurePlaceholder() {
  if (drag.placeholder) return drag.placeholder;
  const ph = document.createElement('div');
  ph.className = 'drag-placeholder';
  ph.style.height = `${drag.height}px`;
  drag.placeholder = ph;
  return ph;
}

function clearPlaceholder() {
  if (!drag) return;
  const ph = drag.placeholder;
  if (ph) {
    const col = ph.parentElement;
    ph.remove();
    if (col && !col.querySelector('.card')) col.remove();
    drag.placeholder = null;
  }
  const section = document.querySelector('.board-group.group-today');
  if (section) {
    section.classList.remove('task-drop-target');
    const emptyEl = section.querySelector('.group-empty');
    if (emptyEl) emptyEl.classList.remove('hidden');
  }
}

function updateDropTarget() {
  if (!drag?.started) return;
  const section = document.querySelector('.board-group.group-today');
  if (!section) { clearPlaceholder(); return; }
  const rect = section.getBoundingClientRect();
  const inside = drag.x >= rect.left - 10 && drag.x <= rect.right + 10
    && drag.y >= rect.top - 6 && drag.y <= rect.bottom + 6;
  if (!inside) { clearPlaceholder(); return; }
  section.classList.add('task-drop-target');
  const cols = section.querySelector('.group-cols');
  const emptyEl = cols.querySelector('.group-empty');
  if (emptyEl) emptyEl.classList.add('hidden');
  const ph = ensurePlaceholder();
  let col = null;
  const columns = [...cols.querySelectorAll('.group-col')];
  if (!columns.length) {
    col = document.createElement('div');
    col.className = 'group-col';
    cols.appendChild(col);
  } else {
    let bestDist = Infinity;
    for (const c of columns) {
      const r = c.getBoundingClientRect();
      const dist = drag.x < r.left ? r.left - drag.x : drag.x > r.right ? drag.x - r.right : 0;
      if (dist < bestDist) { bestDist = dist; col = c; }
    }
  }
  const cards = [...col.children].filter((c) => c.classList.contains('card') && !c.classList.contains('drag-source-gone'));
  let ref = null;
  for (const c of cards) {
    const r = c.getBoundingClientRect();
    if (drag.y < r.top + r.height / 2) { ref = c; break; }
  }
  if (ph.parentElement !== col || ph.nextElementSibling !== ref) {
    const oldCol = ph.parentElement;
    col.insertBefore(ph, ref);
    if (oldCol && oldCol !== col && !oldCol.querySelector('.card')) oldCol.remove();
  }
}

function dragScrollTick() {
  if (!drag?.started) return;
  const board = $('board');
  const r = board.getBoundingClientRect();
  const edge = 56;
  let dx = 0;
  let dy = 0;
  if (drag.x < r.left + edge) dx = -Math.ceil((r.left + edge - drag.x) / 5);
  else if (drag.x > r.right - edge) dx = Math.ceil((drag.x - (r.right - edge)) / 5);
  if (drag.y < r.top + edge) dy = -Math.ceil((r.top + edge - drag.y) / 7);
  else if (drag.y > r.bottom - edge) dy = Math.ceil((drag.y - (r.bottom - edge)) / 7);
  if (board.scrollWidth <= board.clientWidth) dx = 0;
  if (board.scrollHeight <= board.clientHeight) dy = 0;
  if (dx || dy) {
    board.scrollLeft += dx;
    board.scrollTop += dy;
    updateDropTarget();
  }
  dragScrollRaf = requestAnimationFrame(dragScrollTick);
}

function onDragKey(e) {
  if (e.key === 'Escape') onDragCancel();
}

function onDragCancel() {
  if (!drag) return;
  const started = drag.started;
  if (started) render();
  cleanupDrag(started);
}

function onDragEnd() {
  if (!drag) return;
  if (!drag.started) { cleanupDrag(false); return; }
  const task = drag.task;
  const ph = drag.placeholder;
  let dropped = false;
  if (ph) {
    const section = ph.closest('.board-group');
    const ids = [];
    if (section) {
      for (const col of section.querySelectorAll('.group-col')) {
        for (const child of col.children) {
          if (child === ph) ids.push(task.id);
          else if (child.classList.contains('card') && !child.classList.contains('drag-source-gone')) ids.push(Number(child.dataset.id));
        }
      }
      const wasToday = groupKeyOf(task) === 'today';
      if (!wasToday) {
        task.tempDue = todayStr();
        toast(`「${task.title}」已添加到今天事项`);
      }
      const card = buildCard(task);
      ph.parentElement.insertBefore(card, ph);
      ph.remove();
      delete drag.placeholder;
      ids.forEach((id, index) => {
        const item = state.tasks.find((t) => t.id === id);
        if (item) item.todayOrder = index;
      });
      refreshSectionMeta();
      save();
      dropped = true;
    }
  }
  if (!dropped) render();
  cleanupDrag(true);
}

function cleanupDrag(suppressClick) {
  if (dragScrollRaf) cancelAnimationFrame(dragScrollRaf);
  dragScrollRaf = 0;
  document.body.classList.remove('task-dragging');
  if (drag.ghost) drag.ghost.remove();
  if (drag.placeholder) drag.placeholder.remove();
  const today = document.querySelector('.board-group.group-today');
  if (today) {
    today.classList.remove('task-drop-target');
    const emptyEl = today.querySelector('.group-empty');
    if (emptyEl) emptyEl.classList.remove('hidden');
  }
  window.removeEventListener('pointermove', onDragMove);
  window.removeEventListener('pointerup', onDragEnd);
  window.removeEventListener('pointercancel', onDragCancel);
  window.removeEventListener('keydown', onDragKey);
  window.removeEventListener('blur', onDragCancel);
  drag = null;
  if (suppressClick) suppressNextClick();
}

function suppressNextClick() {
  const stop = (e) => {
    e.stopPropagation();
    e.preventDefault();
    window.removeEventListener('click', stop, true);
  };
  window.addEventListener('click', stop, true);
  setTimeout(() => window.removeEventListener('click', stop, true), 0);
}

/* 落点后按当前 DOM 顺序更新时间/空状态 */
function refreshSectionMeta() {
  for (const section of document.querySelectorAll('.board-group')) {
    if (section.classList.contains('board-flat')) continue;
    section.classList.remove('task-drop-target');
    const cols = section.querySelector('.group-cols');
    if (!cols) continue;
    const cards = [...cols.querySelectorAll('.card')].filter((c) => !c.classList.contains('drag-source-gone'));
    const count = section.querySelector('.group-count');
    if (count) count.textContent = String(cards.length);
    const empty = cols.querySelector('.group-empty');
    if (cards.length) {
      if (empty) empty.remove();
    } else if (!empty) {
      const key = section.classList.contains('group-today') ? 'today' : '';
      const el = document.createElement('div');
      el.className = 'group-empty';
      if (key === 'today') {
        el.classList.add('poem');
        el.textContent = todayEmptyPoem;
      } else {
        el.textContent = '暂无事项';
      }
      cols.appendChild(el);
    } else {
      empty.classList.remove('hidden');
    }
    for (const col of [...cols.querySelectorAll('.group-col')]) {
      if (!col.querySelector('.card')) col.remove();
    }
  }
}

/* ---------- 目录打开 ---------- */
function pathBaseName(p) {
  const parts = String(p).split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : p;
}
async function openTaskDir(task, targetDir) {
  if (!task.dirs || !task.dirs.length) { toast('该事项未设置工作目录，可在编辑中添加'); return; }
  const dir = targetDir || task.dirs[0];
  const exists = await boardApi.dirExists(dir);
  if (!exists) {
    const ok = await confirmDialog('目录不存在', `未找到「${dir}」，可能已被移动或重命名。是否重新选择该工作目录的位置？`, { yesText: '重新定向' });
    if (!ok) return;
    const picked = await boardApi.chooseFolder();
    if (!picked) return;
    const idx = task.dirs.indexOf(dir);
    if (idx >= 0) task.dirs[idx] = picked;
    task.dirs = Array.from(new Set(task.dirs));
    await save();
    render();
    toast('工作目录已重新定向');
    const opened = await boardApi.openPath(picked);
    if (!opened.ok) toast('打开失败：' + opened.error);
    return;
  }
  const r = await boardApi.openPath(dir);
  if (!r.ok) toast('打开失败：' + r.error);
}

/* ---------- 右键动作 ---------- */
boardApi.onTaskAction(async (msg) => {
  const { id, action, payload } = msg;
  const task = state.tasks.find((t) => t.id === id);
  if (!task) return;
  switch (action) {
    case 'status': {
      const message = applyStatusChange(state, task, payload);
      if (message) toast(message);
      break;
    }
    case 'reminder':
      openReminderModal(task);
      return;
    case 'edit':
      openEditModal(task);
      return;
    case 'postpone':
      openPostponeModal(task);
      return;
    case 'openDir':
      await openTaskDir(task);
      return;
    case 'today':
      if (task.status !== 'active' || groupKeyOf(task) === 'today') return;
      task.tempDue = todayStr();
      toast(`「${task.title}」已添加到今天事项`);
      break;
    case 'untemp':
      delete task.tempDue;
      toast(`「${task.title}」已移出今天事项`);
      break;
    case 'delete': {
      const ok = await confirmDialog('删除事项', `确定删除「${task.title}」？此操作不可恢复。`, { yesText: '删除' });
      if (!ok) return;
      state.tasks = state.tasks.filter((t) => t.id !== id);
      break;
    }
  }
  await save();
  render();
});

/* ---------- 推迟（自选日期，默认 1 天） ---------- */
let postponeTask = null;
function postponeBase(task) {
  const today = parseDate(todayStr());
  const due = parseDate(effectiveDue(task));
  return due > today ? due : today;
}
function setPostponeDays(n) {
  const d = postponeBase(postponeTask);
  d.setDate(d.getDate() + n);
  $('postponeDate').value = fmt(d);
  document.querySelectorAll('#postponeModal .quick-chip').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.days) === n);
  });
}
function openPostponeModal(task) {
  postponeTask = task;
  $('postponeInfo').textContent = `「${task.title}」当前到期日：${effectiveDue(task)}`;
  setPostponeDays(1);
  show('postponeModal');
}
document.querySelectorAll('#postponeModal .quick-chip').forEach((b) => {
  b.onclick = () => setPostponeDays(Number(b.dataset.days));
});
$('postponeDate').oninput = () => {
  document.querySelectorAll('#postponeModal .quick-chip').forEach((b) => b.classList.remove('active'));
};
$('postponeSave').onclick = async () => {
  if (!postponeTask || !$('postponeDate').value) return;
  postponeTaskTo(postponeTask, $('postponeDate').value);
  await save();
  hide('postponeModal');
  render();
  toast(`已推迟到 ${effectiveDue(postponeTask)}`);
};

/* ---------- 到期提醒 ---------- */
function isReminderActive(task) {
  return task.status === 'active' && task.reminder?.enabled === true && !task.reminder.firedAt && !!task.reminder.at;
}
function formatReminder(at) {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function reminderDefaultDate(task, kind = 'tomorrow') {
  const d = kind === 'due' ? parseDate(effectiveDue(task)) : new Date();
  if (kind === 'hour') {
    return new Date(Date.now() + 3600000);
  }
  if (kind === 'tomorrow') {
    d.setDate(d.getDate() + 1);
  }
  const [h, m] = (state.settings?.reminderTime || '09:00').split(':').map(Number);
  d.setHours(h || 0, m || 0, 0, 0);
  // 默认时间必须是未来时刻：今天默认钟点已过则顺延，直到晚于当前时间
  while (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
  return d;
}
let reminderTask = null;
function openReminderModal(task) {
  reminderTask = task;
  const staleInfo = task.reminder?.enabled && (task.reminder.firedAt || new Date(task.reminder.at).getTime() <= Date.now()) ? '（已失效）' : '';
  $('reminderInfo').textContent = `「${task.title}」${task.reminder?.enabled ? '　当前提醒：' + formatReminder(task.reminder.at) + staleInfo : '　尚未启用提醒'}`;
  const savedAt = task.reminder?.enabled ? new Date(task.reminder.at) : null;
  const stillValid = !!savedAt && !Number.isNaN(savedAt.getTime()) && savedAt.getTime() > Date.now() && !task.reminder.firedAt;
  const initial = stillValid ? savedAt : reminderDefaultDate(task, 'tomorrow');
  $('reminderDate').value = fmt(initial);
  $('reminderClock').value = `${String(initial.getHours()).padStart(2, '0')}:${String(initial.getMinutes()).padStart(2, '0')}`;
  $('reminderDisable').classList.toggle('hidden', !task.reminder?.enabled);
  document.querySelectorAll('#reminderModal .quick-chip').forEach((b) => b.classList.remove('active'));
  show('reminderModal');
}
document.querySelectorAll('#reminderModal .quick-chip').forEach((b) => {
  b.onclick = () => {
    if (!reminderTask) return;
    const d = reminderDefaultDate(reminderTask, b.dataset.reminder);
    $('reminderDate').value = fmt(d);
    $('reminderClock').value = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    document.querySelectorAll('#reminderModal .quick-chip').forEach((x) => x.classList.toggle('active', x === b));
  };
});
$('reminderSave').onclick = async () => {
  if (!reminderTask) return;
  const date = $('reminderDate').value;
  const clock = $('reminderClock').value;
  if (!date || !clock) { toast('请选择提醒日期和时间'); return; }
  const at = new Date(`${date}T${clock}:00`);
  if (Number.isNaN(at.getTime())) { toast('提醒时间无效'); return; }
  if (at.getTime() <= Date.now()) { toast('提醒时间必须晚于当前时间'); return; }
  reminderTask.reminder = { enabled: true, at: toLocalInput(at), firedAt: null };
  await save();
  hide('reminderModal');
  render();
  toast(`将在 ${formatReminder(at)} 提醒「${reminderTask.title}」`);
};
$('reminderDisable').onclick = async () => {
  if (!reminderTask) return;
  reminderTask.reminder = reminderTask.reminder ? { ...reminderTask.reminder, enabled: false, firedAt: null } : null;
  await save();
  hide('reminderModal');
  render();
  toast('已关闭该事项的提醒');
};
boardApi.onRemindersFired((fired) => {
  for (const item of fired || []) {
    const task = state.tasks.find((t) => t.id === item.id);
    if (task?.reminder) task.reminder.firedAt = item.firedAt;
  }
  render();
  toast('有事项到达提醒时间，已在屏幕右下角弹出提醒');
});

/* ---------- 设置中心 ---------- */
function initFontSelects() {
  for (const id of ['fontUiSelect', 'fontTitleSelect', 'fontBodySelect']) {
    const select = $(id);
    if (!select || select.options.length) continue;
    for (const option of FONT_OPTIONS) {
      const item = document.createElement('option');
      item.value = option.value;
      item.textContent = option.label;
      select.appendChild(item);
    }
  }
}

function renderSettingsControls() {
  const s = state.settings || {};
  $('appearanceSelect').value = s.appearance || 'system';
  $('fontUiSelect').value = s.fontUi || 'theme';
  $('fontTitleSelect').value = s.fontTitle || 'theme';
  $('fontBodySelect').value = s.fontBody || 'theme';
  $('fontSizeRange').value = s.fontSize || 14;
  $('fontSizeValue').textContent = `${s.fontSize || 14} px`;
  $('autoStartToggle').checked = s.autoStart === true;
  $('closeToTrayToggle').checked = s.closeToTray !== false;
  $('defaultReminderTime').value = s.reminderTime || '09:00';
  $('autoStartState').textContent = settingsRuntime.actualAutoStart === false && s.autoStart
    ? '系统设置未生效，可关闭后重新开启'
    : '登录 Windows 后自动打开看板';
  renderMcpControls();
  applyVisualSettings();
}
async function updateSetting(patch) {
  Object.assign(state.settings, patch);
  applyVisualSettings();
  renderSettingsControls();
  await boardApi.updateSettings(patch);
  settingsRuntime = await boardApi.getSettings();
}
$('logBtn').onclick = () => {
  renderLog();
  show('logModal');
};
$('logExport').onclick = async () => {
  await withBusy($('logExport'), '正在导出…', async () => {
    const r = await boardApi.exportLog();
    if (r.canceled) return;
    toast(r.ok ? `已导出 ${r.count} 条工作日志` : '导出失败');
  });
};
$('settingsBtn').onclick = async () => {
  settingsRuntime = await boardApi.getSettings();
  renderSettingsControls();
  loadMcpInfo();
  show('settingsModal');
};
document.querySelectorAll('[data-theme-choice]').forEach((button) => {
  button.onclick = () => updateSetting({ theme: button.dataset.themeChoice });
});
$('appearanceSelect').onchange = (e) => updateSetting({ appearance: e.target.value });
$('fontUiSelect').onchange = (e) => updateSetting({ fontUi: e.target.value });
$('fontTitleSelect').onchange = (e) => updateSetting({ fontTitle: e.target.value });
$('fontBodySelect').onchange = (e) => updateSetting({ fontBody: e.target.value });
$('fontSizeRange').oninput = (e) => {
  const size = Number(e.target.value);
  $('fontSizeValue').textContent = `${size} px`;
  state.settings.fontSize = size;
  applyVisualSettings();
};
$('fontSizeRange').onchange = (e) => updateSetting({ fontSize: Number(e.target.value) });
$('autoStartToggle').onchange = (e) => updateSetting({ autoStart: e.target.checked });
$('closeToTrayToggle').onchange = (e) => updateSetting({ closeToTray: e.target.checked });
$('defaultReminderTime').onchange = (e) => updateSetting({ reminderTime: e.target.value || '09:00' });
$('testNotificationBtn').onclick = async () => {
  await withBusy($('testNotificationBtn'), '正在准备…', async () => {
    const r = await boardApi.testNotification();
    toast(r.ok ? '已在屏幕右下角弹出测试提醒' : '发送失败：' + r.error);
  });
};

/* ---------- AI 助手接入（MCP） ---------- */
let mcpInfo = null;

function mcpPatch(part) {
  return { mcp: { ...(state.settings.mcp || {}), ...part } };
}
function renderMcpControls() {
  const mcp = state.settings?.mcp || {};
  $('mcpEnabledToggle').checked = mcp.enabled === true;
  $('mcpStepsToggle').checked = mcp.steps !== false;
  $('mcpDirsToggle').checked = mcp.dirs !== false;
  $('mcpLinksToggle').checked = mcp.links !== false;
  $('mcpLogToggle').checked = mcp.log !== false;
  $('mcpWriteToggle').checked = mcp.write === true;
  for (const id of ['mcpStepsToggle', 'mcpDirsToggle', 'mcpLinksToggle', 'mcpLogToggle', 'mcpWriteToggle']) {
    $(id).disabled = mcp.enabled !== true;
  }
}
async function loadMcpInfo() {
  try {
    mcpInfo = await boardApi.getMcpInfo();
  } catch {}
}
function connectionPrompt() {
  const config = mcpInfo && mcpInfo.configJson
    ? mcpInfo.configJson
    : '（连接配置获取失败，请重新打开设置中心后再点复制）';
  return `请帮我把「工作易」工作看板接入为你的 MCP 数据源，并在接入后完成自检。

一、写入 MCP 连接配置
把下面这段配置加入你的 MCP 服务器设置（如 Claude Desktop 的 claude_desktop_config.json、Cursor/Qoder 的 mcp.json，或客户端里的「添加 MCP 服务器」界面）。服务名保持 work-easy；command 是工作易自带的运行程序，不需要另外安装 Node.js：

${config}

二、创建使用规则
如果你支持 Skills、项目规则或自定义指令，请创建一个名为 work-easy 的 skill/规则文件并写入以下要点；否则请把这些要点记入你的长期记忆或项目说明：
1. 工具：get_overview（今日/本周/可选事项、分类统计、最近完成）、get_tasks（按范围或分类）、search_tasks（关键字搜索）、get_task_detail（单个事项详情：事项内容、工作目录、链接、完成情况）、get_recent_log（完成记录），均支持 format=markdown/list/json；add_task 可向看板新增事项（需用户在工作易设置中开启「添加事项」权限）。除 add_task 外数据只读，不能修改或删除事项。
2. 回答工作安排类问题前，先调用工具读取真实数据，不要凭记忆猜测；引用事项时保留原始标题。
3. 执行某件事前，逐条对照该事项的「事项内容」，并按「工作目录」定位文件。
4. 如果工具提示权限受限，请提醒用户去「工作易 → 设置中心 → AI 助手接入（MCP）」开启对应权限。

三、常用场景（用户可直接这样问）
- 今天有哪些工作？按分类帮我列出来。
- 本周还剩哪些事项？哪些已经逾期？
- 「XXX」这项工作需要完成哪些步骤？带我按步骤处理。
- 搜索和「报账」有关的事项。
- 帮我按事项内容一步步完成「XXX」，需要操作文件时到它的工作目录里找。
- 汇总我最近一周完成的工作，写一份工作小结。
- 根据我的可选事项，帮我安排接下来的计划。
- 帮我在工作易里新建事项：「XXX」，分类 XX，到期日 X 月 X 日，事项内容 1)… 2)…

四、自检
配置完成后请提示我重启或重新连接客户端；重新连上后调用 get_overview，用中文告诉我今天有哪些工作，并列出你能使用的工具。`;
}
function copyWithToast(text, label) {
  boardApi.copyText(text)
    .then(() => toast(`${label}已复制，可直接粘贴给 AI 助手`))
    .catch(() => toast('复制失败'));
}
$('mcpEnabledToggle').onchange = (e) => updateSetting(mcpPatch({ enabled: e.target.checked }));
$('mcpStepsToggle').onchange = (e) => updateSetting(mcpPatch({ steps: e.target.checked }));
$('mcpDirsToggle').onchange = (e) => updateSetting(mcpPatch({ dirs: e.target.checked }));
$('mcpLinksToggle').onchange = (e) => updateSetting(mcpPatch({ links: e.target.checked }));
$('mcpLogToggle').onchange = (e) => updateSetting(mcpPatch({ log: e.target.checked }));
$('mcpWriteToggle').onchange = (e) => updateSetting(mcpPatch({ write: e.target.checked }));
$('copyMcpPromptBtn').onclick = async () => {
  if (!mcpInfo) await loadMcpInfo();
  copyWithToast(connectionPrompt(), '连接提示词');
};

/* ---------- 分类管理（主界面） ---------- */
let categoryDeleteName = null;
let categoryEditMode = 'add';
let categoryEditOriginal = '';
let categoryEditTask = null;
let pendingCategoryForForm = false;
function openCategoryEdit(mode, task = null, forForm = false) {
  categoryEditMode = mode;
  categoryEditTask = task;
  pendingCategoryForForm = forForm;
  categoryEditOriginal = mode === 'rename' ? task?.category : '';
  const current = mode === 'rename' ? state.categories[categoryEditOriginal] : null;
  $('categoryEditTitle').textContent = mode === 'rename' ? '重命名分类' : '新增分类';
  $('categoryEditName').value = current ? categoryEditOriginal : '';
  show('categoryEditModal');
  setTimeout(() => $('categoryEditName').focus(), 0);
}
$('categoryEditSave').onclick = async () => {
  await withBusy($('categoryEditSave'), '正在保存…', async () => {
    const name = $('categoryEditName').value.trim();
    if (!name) { toast('请输入分类名称'); return; }
    if (name !== categoryEditOriginal && state.categories[name]) { toast('该分类已存在'); return; }
    if (categoryEditMode === 'add') {
      state.categories[name] = { emoji: '🗂️', color: '#8b93b8' };
      if (categoryEditTask) categoryEditTask.category = name;
      if (pendingCategoryForForm && editTask) {
        refreshEditCategoryOptions(name);
        pendingCategoryForForm = false;
      }
      toast(`已添加分类「${name}」`);
    } else {
      const existing = state.categories[categoryEditOriginal] || { emoji: '🗂️', color: '#8b93b8' };
      const entries = Object.entries(state.categories).map(([key, value]) => [key === categoryEditOriginal ? name : key, key === categoryEditOriginal ? existing : value]);
      state.categories = Object.fromEntries(entries);
      for (const task of state.tasks) {
        if (task.category === categoryEditOriginal) task.category = name;
      }
      if (filterCat === categoryEditOriginal) filterCat = name;
      toast(`分类已重命名为「${name}」`);
    }
    await save();
    hide('categoryEditModal');
    render();
  });
};
$('categoryEditName').onkeydown = (e) => {
  if (e.key === 'Enter') $('categoryEditSave').click();
  if (e.key === 'Escape') hide('categoryEditModal');
};
boardApi.onCategoryAction(({ name, action }) => {
  if (!state.categories[name]) return;
  if (action === 'rename') {
    openCategoryEdit('rename', { category: name });
  } else if (action === 'delete') {
    openCategoryDelete(name);
  }
});
function openCategoryDelete(name) {
  categoryDeleteName = name;
  const count = state.tasks.filter((t) => t.category === name).length;
  $('categoryDeleteInfo').textContent = count
    ? `「${name}」中有 ${count} 个事项。删除后，这些事项会迁移到你选择的分类。`
    : `确定删除空分类「${name}」？`;
  const select = $('categoryMoveTarget');
  select.innerHTML = '';
  for (const other of Object.keys(state.categories)) {
    if (other === name) continue;
    const option = document.createElement('option');
    option.value = other;
    option.textContent = other;
    select.appendChild(option);
  }
  show('categoryDeleteModal');
}
$('categoryDeleteConfirm').onclick = async () => {
  if (!categoryDeleteName) return;
  const name = categoryDeleteName;
  const target = $('categoryMoveTarget').value;
  if (!target || !state.categories[target]) { toast('请选择迁移分类'); return; }
  delete state.categories[name];
  for (const task of state.tasks) {
    if (task.category === name) task.category = target;
  }
  if (filterCat === name) filterCat = null;
  await save();
  hide('categoryDeleteModal');
  render();
  toast(`分类「${name}」已删除，事项已迁移到「${target}」`);
};

/* ---------- 配置备份与恢复 ---------- */
$('exportBackupBtn').onclick = async () => {
  await withBusy($('exportBackupBtn'), '正在导出…', async () => {
    const r = await boardApi.exportBackup();
    if (r.ok && !r.canceled) toast('备份已导出：' + r.path);
  });
};
$('restoreBackupBtn').onclick = async () => {
  await withBusy($('restoreBackupBtn'), '正在读取…', async () => {
    const r = await boardApi.previewBackup();
    if (r.canceled) return;
    if (!r.ok) { toast('无法读取备份：' + r.error); return; }
    const s = r.summary;
    const text = `备份文件：${r.path}\n包含 ${s.tasks} 个事项、${s.categories} 个分类、${s.reminders} 个已启用提醒。\n恢复会替换当前全部配置；系统会先自动保留当前数据的安全副本。`;
    const ok = await confirmDialog('恢复配置备份', text, { yesText: '恢复备份' });
    if (!ok) return;
    $('restoreBackupBtn').textContent = '正在恢复…';
    const restored = await boardApi.restoreBackup(r.path);
    if (!restored.ok) { toast('恢复失败：' + restored.error); return; }
    state = await boardApi.loadData();
    filterCat = null;
    filterUrgency = null;
    searchQuery = '';
    clearSearch();
    hide('settingsModal');
    settingsRuntime = await boardApi.getSettings();
    applyVisualSettings();
    render();
    toast('配置已恢复，原数据已保留安全副本');
  });
};
$('quitAppBtn').onclick = async () => {
  const ok = await confirmDialog('退出程序', '确定退出日常工作看板？已设置的内容会自动保存。', { yesText: '退出' });
  if (ok) await boardApi.quitApp();
};

/* ---------- 编辑事项 ---------- */
const CYCLE_LABELS = { once: '单次', daily: '每天', weekly: '每周', monthly: '每月', quarterly: '每季度', yearly: '每年' };
const LEGACY_CYCLE = { monthEnd: 'monthly', quarterEnd: 'quarterly', months: 'yearly' };
let editTask = null;
let editIsNew = false;
let editCategoryChoice = '';
let editDirs = [];
let editLinks = [];

/* 到期日期是周期的第一次起点；月/季/年记录锚定日与锚定月 */
function cycleRule(type, dueDate) {
  const kind = CYCLE_LABELS[type] ? type : 'once';
  const rule = { type: kind, label: CYCLE_LABELS[kind] };
  if (kind === 'monthly' || kind === 'quarterly' || kind === 'yearly') {
    const d = parseDate(dueDate);
    rule.anchorDay = d.getDate();
    rule.anchorMonth = d.getMonth() + 1;
  }
  return rule;
}

function updateReminderPreview() {
  const enabled = $('editReminderEnabled').checked;
  const preview = $('editReminderPreview');
  $('editReminderOffset').disabled = !enabled;
  $('editReminderClock').disabled = !enabled;
  if (!enabled) {
    preview.textContent = '勾选后可设置提前量和提醒时间';
    preview.classList.remove('reminder-past');
    return;
  }
  const dueDate = $('editDate').value;
  if (!dueDate) {
    preview.textContent = '请先选择到期日期';
    preview.classList.remove('reminder-past');
    return;
  }
  const at = reminderAtFor(dueDate, $('editReminderOffset').value, $('editReminderClock').value || '09:00');
  const past = at.getTime() <= Date.now();
  preview.textContent = `将在 ${formatReminder(toLocalInput(at))} 提醒${past ? '（时间已过，请调整）' : ''}`;
  preview.classList.toggle('reminder-past', past);
}

function renderEditDirs() {
  const box = $('editDirList');
  box.innerHTML = '';
  if (!editDirs.length) {
    const p = document.createElement('div');
    p.className = 'dir-empty';
    p.textContent = '还没有工作目录，点击下方按钮选择';
    box.appendChild(p);
    return;
  }
  editDirs.forEach((dir, i) => {
    const row = document.createElement('div');
    row.className = 'dir-edit-row';
    const span = document.createElement('span');
    span.textContent = dir;
    const x = document.createElement('button');
    x.className = 'dir-remove';
    x.textContent = '✕';
    x.title = '移除该目录';
    x.onclick = () => { editDirs.splice(i, 1); renderEditDirs(); };
    row.append(span, x);
    box.appendChild(row);
  });
}

function renderEditLinks() {
  const box = $('editLinkList');
  box.innerHTML = '';
  if (!editLinks.length) {
    const p = document.createElement('div');
    p.className = 'dir-empty';
    p.textContent = '还没有链接按钮，点击下方按钮添加';
    box.appendChild(p);
    return;
  }
  editLinks.forEach((link, i) => {
    const row = document.createElement('div');
    row.className = 'link-edit-row';
    const name = document.createElement('input');
    name.type = 'text';
    name.className = 'link-name-input';
    name.placeholder = '按钮名称';
    name.maxLength = 20;
    name.value = link.label || '';
    name.oninput = () => { link.label = name.value; };
    const url = document.createElement('input');
    url.type = 'text';
    url.className = 'link-url-input';
    url.placeholder = '链接（网址、smb:// 或 ftp:// 地址）';
    url.value = link.url || '';
    url.oninput = () => { link.url = url.value; };
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'dir-remove';
    x.textContent = '✕';
    x.title = '移除该链接';
    x.onclick = () => { editLinks.splice(i, 1); renderEditLinks(); };
    row.append(name, url, x);
    box.appendChild(row);
  });
}

function refreshEditCategoryOptions(selected) {
  const sel = $('editCategory');
  sel.innerHTML = '';
  for (const name of Object.keys(state.categories)) {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = name;
    sel.appendChild(option);
  }
  const addOption = document.createElement('option');
  addOption.value = '__new__';
  addOption.textContent = '＋ 新增分类';
  sel.appendChild(addOption);
  sel.value = state.categories[selected] ? selected : Object.keys(state.categories)[0] || '__new__';
  editCategoryChoice = sel.value;
}

function openEditModal(task = null) {
  editIsNew = !task;
  if (task) {
    editTask = task;
  } else {
    const defaultCategory = filterCat && state.categories[filterCat] ? filterCat : Object.keys(state.categories)[0] || '';
    editTask = {
      id: 0,
      title: '',
      category: defaultCategory,
      steps: [],
      links: [],
      dirs: [],
      trigger: '',
      rule: { type: 'once', label: '单次' },
      dueDate: todayStr(),
      dateConfirmed: true,
      status: 'active',
      reminder: null,
      completedAt: null,
    };
  }
  editDirs = [...(editTask.dirs || [])];
  const rule = editTask.rule || { type: 'once' };
  const ruleType = CYCLE_LABELS[rule.type] ? rule.type : LEGACY_CYCLE[rule.type] || 'once';

  refreshEditCategoryOptions(editTask.category);

  $('editHeading').textContent = editIsNew ? '新增事项' : '编辑事项';
  $('editSave').textContent = editIsNew ? '添加' : '保存修改';
  $('editTitle').value = editTask.title || '';
  $('editDate').value = editTask.dueDate;
  $('editCycle').value = ruleType;

  // 已过期或已触发过的提醒视为失效，不再阻塞保存
  const savedReminder = editTask.reminder?.enabled === true && !!editTask.reminder.at
    ? new Date(editTask.reminder.at)
    : null;
  const reminderValid = !!savedReminder
    && !Number.isNaN(savedReminder.getTime())
    && savedReminder.getTime() > Date.now()
    && !editTask.reminder.firedAt;
  const storedOffset = savedReminder && REMINDER_OFFSETS.some((o) => o.value === editTask.reminder.offset)
    ? editTask.reminder.offset
    : null;
  const derived = savedReminder && !Number.isNaN(savedReminder.getTime())
    ? deriveReminderOffset(editTask.dueDate, savedReminder)
    : null;
  const defaultClock = /^\d{2}:\d{2}$/.test(state.settings?.reminderTime || '') ? state.settings.reminderTime : '09:00';
  $('editReminderEnabled').checked = reminderValid;
  $('editReminderOffset').value = storedOffset || derived?.offset || 'same';
  $('editReminderClock').value = derived?.time || defaultClock;
  const staleReminder = !!savedReminder && !reminderValid;
  $('editReminderHint').classList.toggle('hidden', !staleReminder);
  $('editReminderHint').textContent = staleReminder
    ? `原提醒 ${formatReminder(editTask.reminder.at)} 已${editTask.reminder.firedAt ? '提醒过' : '过期'}，未勾选时保存会自动关闭；如需提醒请重新勾选并设置`
    : '';

  $('editSteps').value = (editTask.steps || []).join('\n');
  editLinks = (editTask.links || []).map((l) => ({ label: l.label || '', url: l.url || '' }));

  updateReminderPreview();
  renderEditDirs();
  renderEditLinks();
  show('editModal');
}

$('editCategory').onchange = (e) => {
  if (e.target.value !== '__new__') {
    editCategoryChoice = e.target.value;
    return;
  }
  const fallback = state.categories[editCategoryChoice] ? editCategoryChoice : Object.keys(state.categories)[0] || '';
  e.target.value = fallback;
  openCategoryEdit('add', null, true);
};

$('editReminderEnabled').onchange = updateReminderPreview;
$('editReminderOffset').onchange = updateReminderPreview;
$('editReminderClock').oninput = updateReminderPreview;
$('editDate').onchange = updateReminderPreview;
$('editDirAdd').onclick = async () => {
  const p = await boardApi.chooseFolder();
  if (!p) return;
  if (!editDirs.includes(p)) editDirs.push(p);
  renderEditDirs();
};
$('editLinkAdd').onclick = () => {
  editLinks.push({ label: '', url: '' });
  renderEditLinks();
  const inputs = $('editLinkList').querySelectorAll('.link-name-input');
  if (inputs.length) inputs[inputs.length - 1].focus();
};
$('editSave').onclick = async () => {
  if (!editTask) return;
  const title = $('editTitle').value.trim();
  if (!title) { toast('请填写事项名称'); return; }
  const dueDate = $('editDate').value;
  if (!dueDate) { toast('请选择到期日期'); return; }
  const type = $('editCycle').value;

  let reminder = null;
  if ($('editReminderEnabled').checked) {
    const offset = $('editReminderOffset').value;
    const time = $('editReminderClock').value || '09:00';
    const at = reminderAtFor(dueDate, offset, time);
    if (at.getTime() <= Date.now()) { toast('提醒时间已过，请调整日期提前量或提醒时间'); return; }
    reminder = { enabled: true, at: toLocalInput(at), firedAt: null, offset, time };
  }

  const links = [];
  for (const l of editLinks) {
    const label = (l.label || '').trim();
    const url = (l.url || '').trim();
    if (!label && !url) continue;
    if (!url) { toast(`链接按钮「${label || '未命名'}」缺少链接`); return; }
    links.push({ label: label || url, url });
  }

  const prevRule = editTask.rule || {};
  const sameCycle = (CYCLE_LABELS[prevRule.type] ? prevRule.type : LEGACY_CYCLE[prevRule.type]) === type;
  const dueChanged = editTask.dueDate !== dueDate;
  let nextRule;
  if (sameCycle && !dueChanged) {
    nextRule = { ...prevRule, type, label: CYCLE_LABELS[type] };
    if (type === 'monthly' || type === 'quarterly' || type === 'yearly') {
      const d = parseDate(dueDate);
      if (!Number(prevRule.anchorDay)) nextRule.anchorDay = d.getDate();
      if (!Number(prevRule.anchorMonth)) nextRule.anchorMonth = d.getMonth() + 1;
    }
  } else {
    nextRule = cycleRule(type, dueDate);
  }

  editTask.title = title;
  editTask.category = $('editCategory').value;
  if (dueChanged) {
    delete editTask.tempDue;
    delete editTask.todayOrder;
  }
  editTask.dueDate = dueDate;
  editTask.dateConfirmed = true;
  editTask.rule = nextRule;
  editTask.reminder = reminder;
  editTask.dirs = editDirs.slice();
  editTask.steps = $('editSteps').value.split('\n').map((s) => s.trim()).filter(Boolean);
  editTask.links = links;
  editTask.completedAt = editTask.completedAt || null;

  if (editIsNew) {
    editTask.id = Math.max(0, ...state.tasks.map((t) => t.id)) + 1;
    editTask.status = 'active';
    editTask.trigger = editTask.trigger || '';
    state.tasks.push(editTask);
  }

  await save();
  hide('editModal');
  render();
  toast(editIsNew ? `已添加「${title}」` : `「${title}」已保存`);
};

/* ---------- 新增事项 ---------- */
$('addTaskBtn').onclick = () => openEditModal(null);

/* ---------- 首次启动日期向导 ---------- */
let wizList = [];
let wizIndex = 0;
function startWizard() {
  wizList = state.tasks.filter((t) => !t.dateConfirmed && t.status === 'active');
  wizIndex = 0;
  if (!wizList.length) return;
  showWizardItem();
  show('wizard');
}
function showWizardItem() {
  const t = wizList[wizIndex];
  $('wizProgress').textContent = `首次使用：确认各事项的到期日期（${wizIndex + 1} / ${wizList.length}）`;
  $('wizTitle').textContent = `${state.categories[t.category]?.emoji || ''} ${t.title}`;
  $('wizMeta').textContent = `触发时间：${t.trigger || '无'}　·　${(t.steps || []).length} 项细分工作`;
  $('wizSuggest').textContent = t.dueDate;
  $('wizRule').textContent = t.rule ? `按规则「${t.rule.label}」推算` : '';
  $('wizDate').value = t.dueDate;
  $('wizNext').textContent = wizIndex === wizList.length - 1 ? '确认，完成 ✓' : '确认，下一个 →';
}
async function wizAdvance(useInput) {
  const t = wizList[wizIndex];
  if (useInput && $('wizDate').value) t.dueDate = $('wizDate').value;
  t.dateConfirmed = true;
  wizIndex += 1;
  if (wizIndex >= wizList.length) {
    await save();
    hide('wizard');
    render();
    toast('日期确认完毕，看板已就绪');
    return;
  }
  showWizardItem();
}
$('wizNext').onclick = () => wizAdvance(true);
$('wizSkip').onclick = () => wizAdvance(false);

/* ---------- 通用弹窗 / toast ---------- */
function show(id) { $(id).classList.remove('hidden'); }
function hide(id) { $(id).classList.add('hidden'); }
document.querySelectorAll('[data-close]').forEach((b) => {
  b.onclick = () => hide(b.dataset.close);
});

let confirmResolve = null;
function confirmDialog(title, text, opts = {}) {
  $('confirmTitle').textContent = title;
  $('confirmText').textContent = text;
  $('confirmYes').textContent = opts.yesText || '确定';
  show('confirmModal');
  return new Promise((res) => { confirmResolve = res; });
}
$('confirmYes').onclick = () => { hide('confirmModal'); confirmResolve && confirmResolve(true); };
$('confirmNo').onclick = () => { hide('confirmModal'); confirmResolve && confirmResolve(false); };

let toastTimer = null;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

/* ---------- 侧栏：颜色筛选 / 搜索 ---------- */
document.querySelectorAll('.color-btn').forEach((b) => {
  b.onclick = () => {
    const v = b.dataset.urgency;
    filterUrgency = filterUrgency === v ? null : v;
    document.querySelectorAll('.color-btn').forEach((x) => {
      x.classList.toggle('active', x.dataset.urgency === filterUrgency);
    });
    render();
  };
});

function setSearchOpen(open) {
  $('searchWrap').classList.toggle('hidden', !open);
  document.body.classList.toggle('search-open', open);
  render();
}
$('searchBtn').onclick = () => {
  if ($('searchWrap').classList.contains('hidden')) {
    setSearchOpen(true);
    $('searchInput').focus();
  } else if (!searchQuery) {
    setSearchOpen(false);
  } else {
    $('searchInput').focus();
  }
};
$('searchInput').oninput = (e) => {
  searchQuery = e.target.value;
  $('searchBtn').classList.toggle('active', !!searchQuery.trim());
  render();
};
$('searchInput').onkeydown = (e) => {
  if (e.key === 'Escape') clearSearch();
};
$('searchClear').onclick = clearSearch;
function clearSearch() {
  searchQuery = '';
  $('searchInput').value = '';
  setSearchOpen(false);
  $('searchBtn').classList.remove('active');
}

/* 看板横向滚动：滚轮上下滚动转为左右滚动 */
$('board').addEventListener('wheel', (e) => {
  if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
  e.preventDefault();
  e.currentTarget.scrollLeft += e.deltaY;
}, { passive: false });

/* 窗口尺寸变化后按新的可用高度重新分列 */
let relayoutTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(relayoutTimer);
  relayoutTimer = setTimeout(() => {
    if (!document.hidden) render();
  }, 150);
});

/* 禁止整页默认拖拽行为（避免拖文件时窗口跳走） */
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

/* ---------- 托盘面板联动 ---------- */
boardApi.onDataChanged(async () => {
  if (document.querySelector('.overlay:not(.hidden)')) return;
  state = await boardApi.loadData();
  applyVisualSettings();
  render();
});
boardApi.onMcpAdded((titles) => {
  if (!Array.isArray(titles) || !titles.length) return;
  toast(`Agent 已向看板添加：${titles.join('、')}`);
});
boardApi.onPanelOpen(async (target) => {
  if (target === 'log') {
    renderLog();
    show('logModal');
  } else if (target === 'settings') {
    settingsRuntime = await boardApi.getSettings();
    renderSettingsControls();
    loadMcpInfo();
    show('settingsModal');
  } else if (target === 'search') {
    setSearchOpen(true);
    $('searchInput').focus();
  }
});

/* ---------- 启动 ---------- */
boardApi.onAppearanceChanged((mode) => {
  systemAppearance = mode;
  applyVisualSettings();
});
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
  systemAppearance = e.matches ? 'dark' : 'light';
  applyVisualSettings();
});
(async function init() {
  initFontSelects();
  state = await boardApi.loadData();
  applyVisualSettings();
  try {
    settingsRuntime = await boardApi.getSettings();
    $('dataFileHint').textContent = '数据文件：' + await boardApi.dataFile();
  } catch {}
  render();
  startWizard();
})();
