/* 主界面与托盘面板共享的日期、周期与状态逻辑 */

const FONT_STACKS = {
  system: 'system-ui, "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif',
  yahei: '"Microsoft YaHei UI", "Microsoft YaHei", "Segoe UI", sans-serif',
  dengxian: '"DengXian", "等线", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif',
  hei: '"SimHei", "Heiti SC", "黑体", "Microsoft YaHei", sans-serif',
  song: '"SimSun", "Songti SC", "宋体", "Noto Serif SC", serif',
  fangsong: '"FangSong", "STFangsong", "FangSong_GB2312", "仿宋", serif',
  kai: '"KaiTi", "STKaiti", "Kaiti SC", "楷体", serif',
  yuan: '"YouYuan", "Yuanti SC", "幼圆", "圆体-简", "Microsoft YaHei", sans-serif',
  lishu: '"LiSu", "STLiti", "隶书", "SimSun", serif',
  xiaobiaosong: '"FZXiaoBiaoSong-B05S", "FZXiaoBiaoSong-B05", "STZhongsong", "华文中宋", "SimSun", serif',
};

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function parseDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function fmt(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function daysUntil(s) {
  return Math.round((parseDate(s) - parseDate(todayStr())) / 86400000);
}
function daysInMonth(y, mIndex) {
  return new Date(y, mIndex + 1, 0).getDate();
}
function dateAtDay(y, mIndex, day) {
  return new Date(y, mIndex, Math.min(day, daysInMonth(y, mIndex)));
}
function shiftMonths(date, delta) {
  const d = new Date(date.getFullYear(), date.getMonth() + delta, 1);
  d.setDate(Math.min(date.getDate(), daysInMonth(d.getFullYear(), d.getMonth())));
  return d;
}
const RECURRING_TYPES = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'];
/* 周期以到期日（dueStr）为锚点：返回严格晚于 afterStr（缺省今天）的下一个到期日 */
function nextDue(rule, dueStr, afterStr) {
  const type = rule?.type;
  if (!RECURRING_TYPES.includes(type)) return dueStr;
  const due = parseDate(dueStr);
  const after = parseDate(afterStr || todayStr());
  const base = due > after ? due : after;
  if (type === 'daily' || type === 'weekly') {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + (type === 'daily' ? 1 : 7));
    return fmt(d);
  }
  const anchorDay = Number(rule.anchorDay) || due.getDate();
  const anchorMonth = (Number(rule.anchorMonth) || due.getMonth() + 1) - 1;
  if (type === 'yearly') {
    let cand = dateAtDay(base.getFullYear(), anchorMonth, anchorDay);
    if (cand <= base) cand = dateAtDay(base.getFullYear() + 1, anchorMonth, anchorDay);
    return fmt(cand);
  }
  if (type === 'quarterly') {
    let y = base.getFullYear();
    let m = anchorMonth % 3;
    let cand = dateAtDay(y, m, anchorDay);
    while (cand <= base) {
      m += 3;
      if (m > 11) { y += 1; m -= 12; }
      cand = dateAtDay(y, m, anchorDay);
    }
    return fmt(cand);
  }
  let y = base.getFullYear();
  let m = base.getMonth();
  let cand = dateAtDay(y, m, anchorDay);
  if (cand <= base) {
    m += 1;
    if (m > 11) { m = 0; y += 1; }
    cand = dateAtDay(y, m, anchorDay);
  }
  return fmt(cand);
}
function isRecurring(task) {
  return RECURRING_TYPES.includes(task?.rule?.type);
}
/* 临时调整只覆盖本次到期日，原周期 dueDate 保持不变 */
function effectiveDue(task) {
  return task?.tempDue || task?.dueDate;
}
function finishedToday(task) {
  if (task.status === 'active' || !task.completedAt) return false;
  const d = new Date(task.completedAt);
  return !Number.isNaN(d.getTime()) && fmt(d) === todayStr();
}
function dueLabel(s) {
  const n = daysUntil(s);
  const md = `${parseDate(s).getMonth() + 1}月${parseDate(s).getDate()}日`;
  if (n < 0) return `已过期 ${-n} 天 · ${md}`;
  if (n === 0) return `今天 · ${md}`;
  if (n === 1) return `明天 · ${md}`;
  return `${n} 天后 · ${md}`;
}
function urgencyClass(task) {
  if (task.status !== 'active') return 'urgency-done';
  const n = daysUntil(effectiveDue(task));
  if (n <= 0) return 'urgency-today';
  if (n <= 7) return 'urgency-week';
  return 'urgency-far';
}

/* ---------- 提醒时间（提前量 + 当天时刻） ---------- */
const REMINDER_OFFSETS = [
  { value: 'same', label: '当天', days: 0 },
  { value: '1d', label: '前1天', days: 1 },
  { value: '3d', label: '前3天', days: 3 },
  { value: '1w', label: '前1周', days: 7 },
  { value: '1m', label: '前1个月', days: 0, months: 1 },
];
function toLocalInput(date) {
  return `${fmt(date)}T${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
function reminderAtFor(dueStr, offset, time) {
  const def = REMINDER_OFFSETS.find((o) => o.value === offset) || REMINDER_OFFSETS[0];
  const due = parseDate(dueStr);
  const d = def.months ? shiftMonths(due, -def.months) : new Date(due.getFullYear(), due.getMonth(), due.getDate() - def.days);
  const [h, m] = String(time || '09:00').split(':').map(Number);
  d.setHours(Number.isFinite(h) ? h : 9, Number.isFinite(m) ? m : 0, 0, 0);
  return d;
}
function deriveReminderOffset(dueStr, at) {
  const due = parseDate(dueStr);
  const dayOnly = new Date(at.getFullYear(), at.getMonth(), at.getDate());
  let offset = 'same';
  let bestDiff = Infinity;
  for (const def of REMINDER_OFFSETS) {
    const target = def.months ? shiftMonths(due, -def.months) : new Date(due.getFullYear(), due.getMonth(), due.getDate() - def.days);
    const diff = Math.abs((dayOnly - target) / 86400000);
    if (diff < bestDiff) { bestDiff = diff; offset = def.value; }
  }
  return {
    offset,
    time: `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`,
  };
}

/* 状态变更（含周期事项推进与日志），返回 toast 文案或 null */
function applyStatusChange(state, task, status) {
  if ((status === 'done' || status === 'cancelled') && isRecurring(task)) {
    const today = todayStr();
    task.status = 'active';
    task.dueDate = nextDue(task.rule, task.dueDate, task.dueDate > today ? task.dueDate : today);
    task.dateConfirmed = true;
    task.reminder = null;
    task.completedAt = null;
    delete task.tempDue;
    delete task.todayOrder;
    if (status === 'done') {
      state.log = state.log || [];
      state.log.push({ id: task.id, at: new Date().toISOString(), title: task.title });
    }
    return status === 'done'
      ? `「${task.title}」本次完成，已记入工作日志，下次 ${dueLabel(task.dueDate)}`
      : `「${task.title}」本次已取消，下次 ${dueLabel(task.dueDate)}`;
  }
  task.status = status;
  if (status === 'done' || status === 'cancelled') {
    if (task.reminder) task.reminder.enabled = false;
    task.completedAt = new Date().toISOString();
    delete task.tempDue;
    delete task.todayOrder;
    if (status === 'done') {
      state.log = state.log || [];
      state.log.push({ id: task.id, at: new Date().toISOString(), title: task.title });
    }
    return status === 'done' ? `「${task.title}」已完成` : `「${task.title}」已取消`;
  }
  if (status === 'active') {
    task.completedAt = null;
    state.log = (state.log || []).filter((entry) => entry.id !== task.id);
    if (daysUntil(task.dueDate) < 0) task.dueDate = nextDue(task.rule, task.dueDate, todayStr());
  }
  return null;
}

/* 推迟到指定日期，并把到期提醒一并平移 */
function postponeTaskTo(task, date) {
  if (task.tempDue) {
    task.tempDue = date;
    if (date !== todayStr()) delete task.todayOrder;
    return;
  }
  const oldDate = task.dueDate;
  task.dueDate = date;
  const reminder = task.reminder;
  if (task.status === 'active' && reminder?.enabled === true && !reminder.firedAt) {
    if (reminder.offset && reminder.time) {
      const at = reminderAtFor(date, reminder.offset, reminder.time);
      if (at.getTime() > Date.now()) reminder.at = toLocalInput(at);
    } else if (reminder.at?.startsWith(oldDate + 'T')) {
      reminder.at = date + reminder.at.slice(10);
    }
  }
}

function applyTheme(root, settings, systemAppearance) {
  const s = settings || {};
  root.dataset.theme = ['apple', 'organic', 'glass', 'flat', 'editorial'].includes(s.theme) ? s.theme : 'apple';
  root.dataset.appearance = s.appearance === 'system' || !s.appearance ? systemAppearance : s.appearance;
  for (const [property, value] of [
    ['--font-ui', s.fontUi],
    ['--font-title', s.fontTitle],
    ['--font-body', s.fontBody],
  ]) {
    if (FONT_STACKS[value]) root.style.setProperty(property, FONT_STACKS[value]);
    else root.style.removeProperty(property);
  }
  root.style.setProperty('--font-size', `${s.fontSize || 14}px`);
}
