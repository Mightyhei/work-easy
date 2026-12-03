const boardApi = window.api;
const $ = (id) => document.getElementById(id);

let state = null;
let systemAppearance = 'light';
let expandedId = null;
let postponeFor = null;

const WEEKDAY_NAMES = ['日', '一', '二', '三', '四', '五', '六'];

function todayTasks() {
  const today = todayStr();
  return state.tasks
    .filter((t) => t.status === 'active' && effectiveDue(t) <= today)
    .sort((a, b) => effectiveDue(a).localeCompare(effectiveDue(b)) || a.id - b.id);
}

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 2200);
}

function buildStrip(task) {
  const item = document.createElement('div');
  item.className = 'tray-item';

  const strip = document.createElement('div');
  strip.className = `tray-card ${urgencyClass(task)}` + (expandedId === task.id ? ' expanded' : '');
  strip.tabIndex = 0;
  strip.setAttribute('role', 'button');
  const title = document.createElement('span');
  title.className = 'tray-card-title';
  title.textContent = task.title;
  const due = document.createElement('span');
  due.className = 'tray-card-due';
  due.textContent = dueLabel(effectiveDue(task));
  strip.append(title, due);
  strip.onclick = () => {
    expandedId = expandedId === task.id ? null : task.id;
    postponeFor = null;
    render();
  };
  item.appendChild(strip);

  if (expandedId === task.id) {
    if (postponeFor === task.id) {
      item.appendChild(buildPostponeRow(task));
    } else {
      const actions = document.createElement('div');
      actions.className = 'tray-actions';
      const defs = [
        ['done', isRecurring(task) ? '本次完成' : '完成', 'tray-act-done'],
        ['postpone', '推迟', ''],
        ['cancelled', isRecurring(task) ? '取消本次' : '取消', ''],
        ['delete', '删除', 'tray-act-delete'],
      ];
      for (const [action, label, extra] of defs) {
        const b = document.createElement('button');
        b.className = 'tray-action' + (extra ? ' ' + extra : '');
        b.textContent = label;
        b.onclick = () => handleAction(task, action);
        actions.appendChild(b);
      }
      item.appendChild(actions);
    }
  }
  return item;
}

function buildPostponeRow(task) {
  const row = document.createElement('div');
  row.className = 'tray-postpone';
  const base = () => {
    const today = parseDate(todayStr());
    const due = parseDate(effectiveDue(task));
    return due > today ? due : today;
  };
  for (const [days, label] of [[1, '明天'], [3, '3天后'], [7, '一周后'], [30, '一月后']]) {
    const b = document.createElement('button');
    b.className = 'tray-action';
    b.textContent = label;
    b.onclick = async () => {
      const d = base();
      d.setDate(d.getDate() + days);
      postponeTaskTo(task, fmt(d));
      await save();
      expandedId = null;
      postponeFor = null;
      render();
      toast(`「${task.title}」已推迟到 ${fmt(d)}`);
    };
    row.appendChild(b);
  }
  const custom = document.createElement('input');
  custom.type = 'date';
  custom.className = 'tray-postpone-date';
  custom.title = '自选日期，选定即推迟';
  const d = base();
  d.setDate(d.getDate() + 1);
  custom.value = fmt(d);
  custom.onchange = async () => {
    if (!custom.value) return;
    postponeTaskTo(task, custom.value);
    await save();
    expandedId = null;
    postponeFor = null;
    render();
    toast(`「${task.title}」已推迟到 ${custom.value}`);
  };
  row.appendChild(custom);
  return row;
}

async function handleAction(task, action) {
  if (action === 'postpone') {
    postponeFor = task.id;
    render();
    return;
  }
  if (action === 'delete') {
    const ok = await trayConfirm(`确定删除「${task.title}」？此操作不可恢复。`);
    if (!ok) return;
    state.tasks = state.tasks.filter((t) => t.id !== task.id);
    await save();
    expandedId = null;
    render();
    toast(`「${task.title}」已删除`);
    return;
  }
  const message = applyStatusChange(state, task, action);
  await save();
  expandedId = null;
  render();
  if (message) toast(message);
}

let confirmResolve = null;
function trayConfirm(text, yesText = '删除') {
  $('trayConfirmText').textContent = text;
  $('trayConfirmYes').textContent = yesText;
  $('trayConfirm').classList.remove('hidden');
  return new Promise((res) => { confirmResolve = res; });
}
$('trayConfirmYes').onclick = () => {
  $('trayConfirm').classList.add('hidden');
  confirmResolve && confirmResolve(true);
};
$('trayConfirmNo').onclick = () => {
  $('trayConfirm').classList.add('hidden');
  confirmResolve && confirmResolve(false);
};

async function save() {
  await boardApi.saveData(state);
}

function render() {
  if (!state) return;
  applyTheme(document.documentElement, state.settings, systemAppearance);
  const now = new Date();
  $('trayDate').textContent = `${now.getMonth() + 1}月${now.getDate()}日 周${WEEKDAY_NAMES[now.getDay()]}`;
  const tasks = todayTasks();
  $('trayCount').textContent = tasks.length ? `${tasks.length} 项` : '';
  const list = $('trayList');
  list.innerHTML = '';
  if (!tasks.length) {
    const empty = document.createElement('div');
    empty.className = 'tray-empty';
    empty.textContent = '今天没有需要完成的事项';
    list.appendChild(empty);
    return;
  }
  for (const task of tasks) list.appendChild(buildStrip(task));
}

async function refresh() {
  state = await boardApi.loadData();
  const info = await boardApi.trayToday();
  systemAppearance = info.dark ? 'dark' : 'light';
  render();
}

document.querySelectorAll('.tray-foot-btn[data-open]').forEach((b) => {
  b.onclick = () => boardApi.trayOpenMain(b.dataset.open);
});
$('trayQuit').onclick = async () => {
  const ok = await trayConfirm('确定退出工作易？已设置的内容会自动保存。', '退出');
  if (ok) await boardApi.quitApp();
};
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('trayConfirm').classList.contains('hidden')) {
    $('trayConfirmNo').click();
  } else {
    boardApi.trayHide();
  }
});

boardApi.onTrayShown(async () => {
  expandedId = null;
  postponeFor = null;
  await refresh();
});
boardApi.onDataChanged(refresh);
boardApi.onRemindersFired(refresh);

refresh();
