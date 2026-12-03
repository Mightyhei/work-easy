#!/usr/bin/env node
/*
 * 工作易 Work Easy · MCP 数据服务
 * 通过 stdio（换行分隔 JSON-RPC 2.0）向 Agent 客户端提供工作事项数据。
 * 查询类工具只读取 %APPDATA%\work-board\data.json；唯一的写入能力是 add_task 添加事项，
 * 且需用户在设置中单独开启「添加事项」权限。添加请求写入 mcp-inbox 目录，由工作易主进程
 * 在数秒内导入看板（应用未运行时则下次启动导入）。遵守设置里的 MCP 总开关与数据权限。
 * 仅依赖 Node 内置模块，可直接用 node 运行，也可用工作易安装包自带的 exe 以 ELECTRON_RUN_AS_NODE=1 运行。
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

const SERVER_NAME = 'work-easy';
const SERVER_TITLE = '工作易 Work Easy';
const SERVER_VERSION = '1.4.0';
const PROTOCOL_VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18'];

const RULE_LABELS = {
  once: '单次',
  daily: '每天',
  weekly: '每周',
  monthly: '每月',
  quarterly: '每季度',
  yearly: '每年',
};
const RECURRING_TYPES = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'];
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

const INSTRUCTIONS = [
  '这是「工作易 Work Easy」的工作看板接口（服务名 work-easy）。',
  '回答工作安排类问题前，先调用工具读取真实数据，不要凭记忆猜测：',
  'get_overview（今日/本周/可选事项、分类统计、最近完成总览）、get_tasks（按范围或分类列表）、',
  'search_tasks（关键字搜索）、get_task_detail（单个事项完整详情：事项内容、工作目录、链接、完成情况）、',
  'get_recent_log（工作日志）。',
  'add_task 可向看板添加新事项，但需用户在工作易设置中开启「添加事项」权限；除添加外数据只读，不能修改或删除事项，也不要声称已替用户完成或修改事项。',
  '引用事项时保留原始标题；执行某事项前逐条对照“事项内容”，并按“工作目录”定位文件。',
  '如果工具提示权限受限，请告知用户在工作易「设置 → AI 助手接入（MCP）」中开启对应权限。',
].join('');

/* ---------- 数据读取（每次调用都重新读，保证与看板一致） ---------- */
function dataFile() {
  if (process.env.WORK_EASY_DATA) return path.resolve(process.env.WORK_EASY_DATA);
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'work-board', 'data.json');
}

class McpError extends Error {}

function loadStore() {
  const file = dataFile();
  let text;
  try {
    text = fs.readFileSync(file, 'utf-8').replace(/^\uFEFF/, '');
  } catch {
    throw new McpError(`无法读取工作易数据文件：${file}。请先启动一次工作易，让数据文件生成。`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new McpError(`工作易数据文件格式不正确：${file}`);
  }
  const settings = raw && typeof raw === 'object' && raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
  const mcp = settings.mcp && typeof settings.mcp === 'object' ? settings.mcp : {};
  return {
    file,
    perms: {
      enabled: mcp.enabled === true,
      steps: mcp.steps !== false,
      dirs: mcp.dirs !== false,
      links: mcp.links !== false,
      log: mcp.log !== false,
      write: mcp.write === true,
    },
    categories: raw.categories && typeof raw.categories === 'object' ? raw.categories : {},
    tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
    log: Array.isArray(raw.log) ? raw.log : [],
  };
}

function requireEnabled(store) {
  if (!store.perms.enabled) {
    throw new McpError('MCP 数据接口已在「工作易」设置中关闭。请打开工作易 → 设置中心 → AI 助手接入（MCP），勾选「启用 MCP 数据接口」后再试。');
  }
}

/* ---------- 添加事项：请求投递到 mcp-inbox 目录，由工作易主进程导入 ---------- */
function inboxDir() {
  return path.join(path.dirname(dataFile()), 'mcp-inbox');
}
function enqueueAddRequest(task) {
  const dir = inboxDir();
  fs.mkdirSync(dir, { recursive: true });
  let count = 0;
  try {
    count = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).length;
  } catch {
    count = 0;
  }
  if (count >= 100) {
    throw new McpError('待同步的添加请求过多（≥100 个），请先打开工作易完成导入后再试。');
  }
  const request = { requestId: crypto.randomUUID(), at: new Date().toISOString(), task };
  const target = path.join(dir, `${request.requestId}.json`);
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(request, null, 2), 'utf-8');
  fs.renameSync(tmp, target); // 原子落盘，工作易不会读到半个文件
  return request;
}

/* ---------- 日期与分组逻辑（与 renderer/common.js 保持一致） ---------- */
const pad2 = (n) => String(n).padStart(2, '0');
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function parseDate(s) {
  const [y, m, d] = String(s || '').split('-').map(Number);
  return new Date(y || 1970, (m || 1) - 1, d || 1);
}
function fmt(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function validDay(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
}
function daysUntil(s) {
  return Math.round((parseDate(s) - parseDate(todayStr())) / 86400000);
}
function effectiveDue(task) {
  return task.tempDue || task.dueDate;
}
function dueLabel(s) {
  if (!validDay(s)) return '日期未知';
  const n = daysUntil(s);
  const d = parseDate(s);
  const md = `${d.getMonth() + 1}月${d.getDate()}日`;
  if (n < 0) return `已过期 ${-n} 天（${md}）`;
  if (n === 0) return `今天（${md}）`;
  if (n <= 7) return `${n} 天后（${md}）`;
  return `${md}（${n} 天后）`;
}
function fmtAt(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value || '');
  return `${fmt(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function ruleText(task) {
  const type = task.rule && RULE_LABELS[task.rule.type] ? task.rule.type : 'once';
  return RULE_LABELS[type];
}
function isRecurring(task) {
  return !!(task.rule && RECURRING_TYPES.includes(task.rule.type));
}
function finishedToday(task) {
  if (task.status === 'active' || !task.completedAt) return false;
  const d = new Date(task.completedAt);
  return !Number.isNaN(d.getTime()) && fmt(d) === todayStr();
}
function recurringDoneEntry(task, log) {
  if (task.status !== 'active' || !isRecurring(task)) return null;
  const today = todayStr();
  return log.find((entry) => String(entry.id) === String(task.id) && fmt(new Date(entry.at)) === today) || null;
}

function cmpTasks(a, b) {
  return String(effectiveDue(a)).localeCompare(String(effectiveDue(b))) || (Number(a.id) || 0) - (Number(b.id) || 0);
}

function withTodayOrder(list) {
  const ordered = list
    .filter((t) => Number.isFinite(Number(t.todayOrder)))
    .sort((a, b) => Number(a.todayOrder) - Number(b.todayOrder));
  const rest = list.filter((t) => !Number.isFinite(Number(t.todayOrder))).sort(cmpTasks);
  return [...ordered, ...rest];
}

function collectBoard(store) {
  const today = [];
  const week = [];
  const optional = [];
  const doneToday = [];
  for (const task of store.tasks) {
    if (!task || typeof task !== 'object' || typeof task.title !== 'string' || !task.title.trim()) continue;
    if (task.status === 'active') {
      const doneEntry = recurringDoneEntry(task, store.log);
      if (doneEntry) {
        doneToday.push({ task, at: doneEntry.at, recurring: true });
        continue;
      }
      const n = daysUntil(effectiveDue(task));
      if (n <= 0) today.push(task);
      else if (n <= 7) week.push(task);
      else optional.push(task);
    } else if (finishedToday(task)) {
      doneToday.push({ task, at: task.completedAt, recurring: false });
    }
  }
  return {
    today: withTodayOrder(today),
    week: week.sort(cmpTasks),
    optional: optional.sort(cmpTasks),
    doneToday: doneToday.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
  };
}

function categorySummary(store, board) {
  const rows = new Map();
  const ensure = (name) => {
    const key = String(name || '未分类');
    if (!rows.has(key)) {
      const emoji = store.categories[key] && typeof store.categories[key].emoji === 'string' ? store.categories[key].emoji : '🗂️';
      rows.set(key, { category: key, emoji, today: 0, week: 0, optional: 0 });
    }
    return rows.get(key);
  };
  for (const name of Object.keys(store.categories)) ensure(name);
  for (const t of board.today) ensure(t.category).today += 1;
  for (const t of board.week) ensure(t.category).week += 1;
  for (const t of board.optional) ensure(t.category).optional += 1;
  return [...rows.values()]
    .map((row) => ({ ...row, total: row.today + row.week + row.optional }))
    .filter((row) => row.total > 0 || Object.keys(store.categories).includes(row.category))
    .sort((a, b) => b.total - a.total || a.category.localeCompare(b.category, 'zh-CN'));
}

/* ---------- 结构化事项 ---------- */
function taskItem(task, perms, extras = {}) {
  const due = effectiveDue(task);
  const item = {
    id: task.id,
    title: String(task.title).trim(),
    category: task.category,
    dueDate: validDay(due) ? due : '',
    dueText: dueLabel(due),
    recurring: isRecurring(task),
    rule: ruleText(task),
    status: task.status,
  };
  if (task.tempDue && task.dueDate && task.tempDue !== task.dueDate) item.originalDueDate = task.dueDate;
  if (typeof task.trigger === 'string' && task.trigger.trim()) item.trigger = task.trigger;
  if (perms.steps && Array.isArray(task.steps) && task.steps.length) item.steps = task.steps.map(String);
  if (perms.dirs && Array.isArray(task.dirs) && task.dirs.length) item.dirs = task.dirs.filter((d) => typeof d === 'string' && d);
  if (perms.links && Array.isArray(task.links) && task.links.length) {
    const links = task.links
      .filter((l) => l && typeof l.url === 'string' && l.url)
      .map((l) => ({ label: typeof l.label === 'string' && l.label ? l.label : l.url, url: l.url }));
    if (links.length) item.links = links;
  }
  if (task.reminder && task.reminder.enabled === true && task.reminder.at) item.reminderAt = task.reminder.at;
  if (task.completedAt) item.completedAt = task.completedAt;
  return Object.assign(item, extras);
}

/* ---------- Markdown / 列表渲染 ---------- */
function mdTaskLines(task, perms, number, extras = {}) {
  const item = taskItem(task, perms, extras);
  const lines = [];
  const head = `**${item.title}**　〔${item.category} ｜ ${item.rule} ｜ ${item.dueText}〕`;
  lines.push(`${number}. ${head}`);
  if (extras.finishedAt) {
    const next = extras.recurring && item.recurring && validDay(task.dueDate)
      ? `，下一次 ${task.dueDate}`
      : '';
    lines.push(`   - ✅ 今日完成（${fmtAt(extras.finishedAt)}${next}）`);
  }
  if (item.originalDueDate) lines.push(`   - 临时调整：原到期日 ${item.originalDueDate}`);
  if (item.trigger) lines.push(`   - 触发说明：${item.trigger}`);
  if (item.steps) {
    lines.push('   - 工作内容：');
    for (const step of item.steps) lines.push(`     - ${step}`);
  }
  if (item.dirs) for (const dir of item.dirs) lines.push(`   - 工作目录：\`${dir}\``);
  if (item.links) for (const link of item.links) lines.push(`   - 链接：[${link.label}](${link.url})`);
  if (item.reminderAt) lines.push(`   - 提醒：${fmtAt(item.reminderAt)}`);
  return lines;
}

function listTaskLines(task, perms, extras = {}) {
  const item = taskItem(task, perms, extras);
  const lines = [];
  const prefix = extras.finishedAt ? '[x]' : '[ ]';
  lines.push(`- ${prefix} ${item.title}（${item.category} ｜ ${item.rule} ｜ ${item.dueText}）`);
  if (extras.finishedAt) lines.push(`  完成：${fmtAt(extras.finishedAt)}`);
  if (item.steps) lines.push(`  内容：${item.steps.join('；')}`);
  if (item.dirs) lines.push(`  目录：${item.dirs.join('；')}`);
  if (item.links) lines.push(`  链接：${item.links.map((l) => `${l.label} ${l.url}`).join('；')}`);
  return lines;
}

function permissionFooter(perms) {
  const missing = [];
  if (!perms.steps) missing.push('事项内容');
  if (!perms.dirs) missing.push('工作目录');
  if (!perms.links) missing.push('链接');
  if (!perms.log) missing.push('完成记录');
  if (!missing.length) return [];
  return ['', `> 数据权限提示：${missing.join('、')}未向 AI 分享，可在「工作易 → 设置 → AI 助手接入（MCP）」中开启。`];
}

function renderGroupsMd(store, board, sections, perms) {
  const lines = [`# 工作易 · 工作总览（${todayStr()} ${WEEKDAYS[new Date().getDay()]}）`, ''];
  for (const section of sections) {
    const list = board[section.key];
    lines.push(`## ${section.title}（${list.length}）`);
    if (!list.length) {
      lines.push('（暂无）', '');
      continue;
    }
    if (section.key === 'doneToday') {
      list.forEach((entry, i) => {
        lines.push(...mdTaskLines(entry.task, perms, i + 1, {
          finishedAt: entry.at,
          recurring: entry.recurring,
          status: entry.task.status,
        }));
      });
    } else {
      list.forEach((task, i) => lines.push(...mdTaskLines(task, perms, i + 1)));
    }
    lines.push('');
  }
  return lines;
}

function renderGroupsList(store, board, sections, perms) {
  const lines = [`工作易 · 总览 ${todayStr()}`];
  for (const section of sections) {
    const list = board[section.key];
    lines.push('', `【${section.title}】${list.length} 项`);
    if (!list.length) {
      lines.push('（暂无）');
      continue;
    }
    if (section.key === 'doneToday') {
      for (const entry of list) {
        lines.push(...listTaskLines(entry.task, perms, { finishedAt: entry.at, recurring: entry.recurring }));
      }
    } else {
      for (const task of list) lines.push(...listTaskLines(task, perms));
    }
  }
  return lines;
}

function renderCategoriesMd(cats) {
  const lines = ['## 分类情况', '', '| 分类 | 今日 | 本周 | 可选 | 合计 |', '| --- | --: | --: | --: | --: |'];
  for (const row of cats) lines.push(`| ${row.emoji} ${row.category} | ${row.today} | ${row.week} | ${row.optional} | ${row.total} |`);
  return lines;
}

function logEntriesView(store, days, limit) {
  const since = Date.now() - Math.max(1, Math.min(365, days)) * 86400000;
  return store.log
    .filter((e) => e && typeof e.title === 'string' && typeof e.at === 'string' && !Number.isNaN(Date.parse(e.at)) && Date.parse(e.at) >= since)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, Math.max(1, Math.min(200, limit)))
    .map((e) => ({ title: e.title, at: e.at, atText: fmtAt(e.at) }));
}

/* ---------- 工具实现 ---------- */
function pickFormat(args) {
  const f = String(args && args.format ? args.format : 'markdown').toLowerCase();
  return ['markdown', 'md', 'list', 'json'].includes(f) ? (f === 'md' ? 'markdown' : f) : 'markdown';
}

const ALL_SECTIONS = [
  { key: 'today', title: '今日事项' },
  { key: 'week', title: '本周事项' },
  { key: 'optional', title: '可选事项' },
  { key: 'doneToday', title: '今天已完成' },
];

function toolOverview(args) {
  const store = loadStore();
  requireEnabled(store);
  const format = pickFormat(args);
  const board = collectBoard(store);
  const cats = categorySummary(store, board);
  const recentLog = store.perms.log ? logEntriesView(store, 7, 10) : [];

  if (format === 'json') {
    return JSON.stringify({
      generatedAt: new Date().toISOString(),
      permissions: store.perms,
      today: board.today.map((t) => taskItem(t, store.perms)),
      week: board.week.map((t) => taskItem(t, store.perms)),
      optional: board.optional.map((t) => taskItem(t, store.perms)),
      doneToday: board.doneToday.map((e) => taskItem(e.task, store.perms, { finishedAt: e.at, recurring: e.recurring })),
      categories: cats,
      recentLog,
    }, null, 2);
  }
  const lines = format === 'markdown'
    ? renderGroupsMd(store, board, ALL_SECTIONS, store.perms)
    : renderGroupsList(store, board, ALL_SECTIONS, store.perms);
  if (format === 'markdown') {
    lines.push(...renderCategoriesMd(cats), '');
    if (recentLog.length) {
      lines.push('## 最近完成记录（近 7 天）');
      for (const entry of recentLog) lines.push(`- ${entry.atText}　${entry.title}`);
      lines.push('');
    }
  } else {
    const catLine = cats.filter((c) => c.total > 0).map((c) => `${c.category}：今日${c.today}/本周${c.week}/可选${c.optional}`).join('　');
    lines.push('', `【分类情况】${catLine || '（暂无）'}`);
    if (recentLog.length) lines.push('', `【最近完成】${recentLog.map((e) => `${e.atText} ${e.title}`).join('；')}`);
  }
  lines.push(...permissionFooter(store.perms));
  return lines.join('\n');
}

function toolGetTasks(args) {
  const store = loadStore();
  requireEnabled(store);
  const format = pickFormat(args);
  const scope = ['today', 'week', 'optional', 'all'].includes(args.scope) ? args.scope : 'all';
  const categoryFilter = typeof args.category === 'string' && args.category.trim() ? args.category.trim() : '';
  const board = collectBoard(store);
  const matchCat = (t) => !categoryFilter || String(t.category || '').toLowerCase().includes(categoryFilter.toLowerCase());

  const sections = scope === 'all' ? ALL_SECTIONS.slice(0, 3).concat([{ key: 'doneToday', title: '今天已完成' }]) : ALL_SECTIONS.filter((s) => s.key === scope);
  const filtered = { today: [], week: [], optional: [], doneToday: [] };
  for (const section of sections) {
    if (section.key === 'doneToday') filtered.doneToday = board.doneToday.filter((e) => matchCat(e.task));
    else filtered[section.key] = board[section.key].filter(matchCat);
  }

  if (format === 'json') {
    const out = { generatedAt: new Date().toISOString(), scope, category: categoryFilter || null, permissions: store.perms };
    for (const section of sections) {
      out[section.key] = section.key === 'doneToday'
        ? filtered.doneToday.map((e) => taskItem(e.task, store.perms, { finishedAt: e.at, recurring: e.recurring }))
        : filtered[section.key].map((t) => taskItem(t, store.perms));
    }
    return JSON.stringify(out, null, 2);
  }
  if (scope !== 'all') {
    const title = sections[0].title;
    const list = filtered[scope];
    if (format === 'list') {
      const lines = [`工作易 · ${title}（${categoryFilter ? '分类：' + categoryFilter + ' ' : ''}${list.length} 项）`];
      if (!list.length) lines.push('（暂无）');
      else if (scope === 'doneToday') for (const e of list) lines.push(...listTaskLines(e.task, store.perms, { finishedAt: e.at, recurring: e.recurring }));
      else for (const t of list) lines.push(...listTaskLines(t, store.perms));
      lines.push(...permissionFooter(store.perms));
      return lines.join('\n');
    }
    const lines = [`# 工作易 · ${title}（${todayStr()}）`, '', `共 ${list.length} 项${categoryFilter ? `，分类筛选：${categoryFilter}` : ''}`, ''];
    if (!list.length) lines.push('（暂无）');
    else if (scope === 'doneToday') list.forEach((e, i) => lines.push(...mdTaskLines(e.task, store.perms, i + 1, { finishedAt: e.at, recurring: e.recurring })));
    else list.forEach((t, i) => lines.push(...mdTaskLines(t, store.perms, i + 1)));
    lines.push(...permissionFooter(store.perms));
    return lines.join('\n');
  }
  const lines = format === 'markdown'
    ? renderGroupsMd(store, { ...filtered }, sections, store.perms)
    : renderGroupsList(store, { ...filtered }, sections, store.perms);
  if (categoryFilter && lines.length === 1) lines.push('（该分类下暂无事项）');
  lines.push(...permissionFooter(store.perms));
  return lines.join('\n');
}

function keywordScore(task, keyword) {
  const hay = [
    task.title,
    task.category,
    task.trigger,
    ...(Array.isArray(task.steps) ? task.steps : []),
    ...(Array.isArray(task.dirs) ? task.dirs : []),
    ...(Array.isArray(task.links) ? task.links.map((l) => `${l && l.label ? l.label : ''} ${l && l.url ? l.url : ''}`) : []),
  ].join('\n').toLowerCase();
  return hay.includes(keyword);
}

function toolSearchTasks(args) {
  const store = loadStore();
  requireEnabled(store);
  const keyword = typeof args.keyword === 'string' ? args.keyword.trim().toLowerCase() : '';
  if (!keyword) throw new McpError('请提供搜索关键字 keyword。');
  const format = pickFormat(args);
  const matched = store.tasks
    .filter((t) => t && typeof t.title === 'string' && keywordScore(t, keyword))
    .slice(0, 50);

  if (format === 'json') {
    return JSON.stringify({
      generatedAt: new Date().toISOString(),
      keyword,
      count: matched.length,
      tasks: matched.map((t) => taskItem(t, store.perms, {
        group: t.status === 'active' ? groupKeyText(t) : (t.status === 'done' ? '已完成' : '已取消'),
        recurringDoneToday: !!recurringDoneEntry(t, store.log),
      })),
    }, null, 2);
  }
  const lines = [`# 搜索「${args.keyword.trim()}」：${matched.length} 个事项`, ''];
  if (!matched.length) {
    lines.push('没有找到匹配的事项。可以尝试更短的关键字，或调用 get_overview 查看全部事项。');
  } else {
    matched.forEach((t, i) => {
      if (format === 'list') {
        const isDoneRecurring = !!recurringDoneEntry(t, store.log);
        lines.push(...listTaskLines(t, store.perms, isDoneRecurring ? { finishedAt: t.completedAt || todayStr() } : {}));
        return;
      }
      const item = mdTaskLines(t, store.perms, i + 1);
      const notes = [];
      if (t.status !== 'active') notes.push(`   - 状态：${t.status === 'done' ? '已完成' : '已取消'}${t.completedAt ? `（${fmtAt(t.completedAt)}）` : ''}`);
      if (recurringDoneEntry(t, store.log)) notes.push('   - 本次已完成，今天从看板顺延到下一期');
      if (notes.length) item.splice(1, 0, ...notes);
      lines.push(...item);
    });
  }
  lines.push(...permissionFooter(store.perms));
  return lines.join('\n');
}

function groupKeyText(task) {
  if (task.status !== 'active') return task.status === 'done' ? '已完成' : '已取消';
  const n = daysUntil(effectiveDue(task));
  if (n <= 0) return '今日';
  if (n <= 7) return '本周';
  return '可选';
}

function findTaskCandidates(store, query) {
  const q = String(query || '').trim();
  if (!q) throw new McpError('请提供要查询的事项：query 可以是事项 id，也可以是标题中的关键字。');
  const idNum = Number(q);
  const valid = store.tasks.filter((t) => t && typeof t.title === 'string');
  if (Number.isInteger(idNum) && String(idNum) === q) {
    const hit = valid.find((t) => Number(t.id) === idNum);
    return hit ? [hit] : [];
  }
  const lower = q.toLowerCase();
  const exact = valid.filter((t) => t.title.trim().toLowerCase() === lower);
  if (exact.length) return exact;
  return valid.filter((t) => t.title.toLowerCase().includes(lower)
    || (typeof t.category === 'string' && t.category.toLowerCase().includes(lower)));
}

function toolTaskDetail(args) {
  const store = loadStore();
  requireEnabled(store);
  const format = pickFormat(args);
  const candidates = findTaskCandidates(store, args.query);
  if (!candidates.length) {
    throw new McpError(`没有找到与「${args.query}」匹配的事项。可先调用 search_tasks 搜索，再用标题或 id 查询详情。`);
  }
  if (candidates.length > 1) {
    const lines = [`找到 ${candidates.length} 个匹配「${args.query}」的事项，请用更完整的标题或 id 再查一次：`, ''];
    for (const t of candidates.slice(0, 15)) lines.push(`- id=${t.id}　${t.title}　（${t.category || '未分类'} ｜ ${dueLabel(effectiveDue(t))}）`);
    return lines.join('\n');
  }
  const task = candidates[0];
  const doneEntry = recurringDoneEntry(task, store.log);
  const history = store.perms.log
    ? store.log
      .filter((e) => e && String(e.id) === String(task.id))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      .slice(0, 5)
      .map((e) => ({ at: e.at, atText: fmtAt(e.at), title: e.title }))
    : [];

  if (format === 'json') {
    const detail = taskItem(task, store.perms, {
      trigger: task.trigger || undefined,
      group: groupKeyText(task),
      recurringDoneToday: !!doneEntry,
      nextDueDate: doneEntry && isRecurring(task) ? task.dueDate : undefined,
      recentLog: history,
    });
    detail.dueDate = validDay(task.dueDate) ? task.dueDate : '';
    detail.rawDueDate = task.dueDate;
    if (task.tempDue) detail.tempDue = task.tempDue;
    detail.dateConfirmed = task.dateConfirmed === true;
    return JSON.stringify(detail, null, 2);
  }

  const lines = [`# ${task.title}`, ''];
  lines.push(`- 分类：${task.category || '未分类'}`);
  lines.push(`- 到期日期：${dueLabel(effectiveDue(task))}（${effectiveDue(task)}）`);
  if (task.tempDue) lines.push(`- 临时调整：本次推迟到 ${task.tempDue}，原到期日 ${task.dueDate}`);
  lines.push(`- 周期：${ruleText(task)}${isRecurring(task) ? '（完成后自动顺延下一期）' : ''}`);
  if (task.trigger) lines.push(`- 触发说明：${task.trigger}`);
  const statusText = task.status === 'active' ? '进行中' : task.status === 'done' ? '已完成' : '已取消';
  lines.push(`- 状态：${statusText}${task.completedAt && task.status !== 'active' ? `（${fmtAt(task.completedAt)}）` : ''}`);
  if (doneEntry) lines.push(`- 本次完成：${todayStr()} 已完成并记入工作日志，下一次到期 ${task.dueDate}`);
  if (task.reminder && task.reminder.enabled === true && task.reminder.at) lines.push(`- 到期提醒：${fmtAt(task.reminder.at)}`);
  lines.push('');
  if (store.perms.steps) {
    lines.push('## 事项内容（按顺序完成）');
    const steps = Array.isArray(task.steps) ? task.steps : [];
    if (!steps.length) lines.push('（该事项没有填写事项内容）');
    else steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
  } else {
    lines.push('## 事项内容', '（未向 AI 分享，可在工作易设置中开启「事项内容」权限）');
  }
  lines.push('', '## 工作目录');
  if (!store.perms.dirs) lines.push('（未向 AI 分享，可在工作易设置中开启「工作目录」权限）');
  else if (!Array.isArray(task.dirs) || !task.dirs.length) lines.push('（未设置工作目录）');
  else for (const dir of task.dirs) lines.push(`- \`${dir}\``);
  lines.push('', '## 链接');
  if (!store.perms.links) lines.push('（未向 AI 分享，可在工作易设置中开启「链接」权限）');
  else if (!Array.isArray(task.links) || !task.links.length) lines.push('（未设置链接）');
  else for (const l of task.links) if (l && l.url) lines.push(`- [${l.label || l.url}](${l.url})`);
  if (history.length) {
    lines.push('', '## 最近完成记录（该事项）');
    for (const e of history) lines.push(`- ${e.atText}　${e.title}`);
  }
  lines.push(...permissionFooter(store.perms));
  return lines.join('\n');
}

function toolRecentLog(args) {
  const store = loadStore();
  requireEnabled(store);
  if (!store.perms.log) {
    throw new McpError('「完成记录」权限未开启，无法读取工作日志。可在工作易 → 设置 → AI 助手接入（MCP）中开启。');
  }
  const days = Number(args.days) > 0 ? Number(args.days) : 7;
  const limit = Number(args.limit) > 0 ? Number(args.limit) : 30;
  const format = pickFormat(args);
  const entries = logEntriesView(store, days, limit);
  if (format === 'json') return JSON.stringify({ generatedAt: new Date().toISOString(), days: Math.min(365, days), count: entries.length, entries }, null, 2);
  const lines = [`# 最近 ${Math.min(365, days)} 天完成记录（${entries.length} 条）`, ''];
  if (!entries.length) lines.push('（这段时间没有完成记录）');
  else for (const e of entries) lines.push(`- ${e.atText}　${e.title}`);
  return lines.join('\n');
}

function toolAddTask(args) {
  const store = loadStore();
  requireEnabled(store);
  if (!store.perms.write) {
    throw new McpError('「添加事项」权限未开启，无法向看板添加。请在工作易 → 设置中心 → AI 助手接入（MCP）中勾选「添加事项」后再试。');
  }
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  if (!title) throw new McpError('请提供事项标题 title（必填）。');
  if (title.length > 200) throw new McpError('事项标题过长（最多 200 字）。');
  const names = Object.keys(store.categories);
  if (!names.length) throw new McpError('工作易里还没有任何分类，请先打开工作易添加一个分类。');
  let category = typeof args.category === 'string' ? args.category.trim() : '';
  if (category && !names.includes(category)) {
    throw new McpError(`分类「${category}」不存在。现有分类：${names.join('、')}。请使用其中之一，或不传 category（默认归入「${names[0]}」）。`);
  }
  if (!category) category = names[0];
  const dueDate = typeof args.dueDate === 'string' && validDay(args.dueDate.trim()) ? args.dueDate.trim() : todayStr();
  const rule = ['once', 'daily', 'weekly', 'monthly', 'quarterly', 'yearly'].includes(args.rule) ? args.rule : 'once';
  const steps = Array.isArray(args.steps) ? args.steps.map((s) => String(s).trim()).filter(Boolean) : [];
  const dirs = Array.isArray(args.dirs)
    ? args.dirs.filter((d) => typeof d === 'string' && d.trim()).map((d) => d.trim())
    : [];
  const links = Array.isArray(args.links)
    ? args.links
        .filter((l) => l && typeof l.url === 'string' && l.url.trim())
        .map((l) => ({
          label: typeof l.label === 'string' && l.label.trim() ? l.label.trim() : l.url.trim(),
          url: l.url.trim(),
        }))
    : [];
  const trigger = typeof args.trigger === 'string' ? args.trigger.trim() : '';
  enqueueAddRequest({ title, category, dueDate, rule, steps, dirs, links, trigger });
  const lines = [
    `已提交添加事项：**${title}**`,
    `- 分类：${category}`,
    `- 到期日期：${dueDate}（${RULE_LABELS[rule]}${rule === 'once' ? '' : '，完成后自动顺延下一期'}）`,
  ];
  if (steps.length) lines.push(`- 事项内容：${steps.length} 条`);
  if (dirs.length) lines.push(`- 工作目录：${dirs.length} 个`);
  if (links.length) lines.push(`- 链接：${links.length} 个`);
  lines.push(
    '',
    '工作易正在运行时会立即同步到看板（通常数秒内出现）；若看板未打开，会在下次启动时自动导入。事项 id 由工作易分配，可稍后用 search_tasks 或 get_tasks 查询确认。'
  );
  return lines.join('\n');
}

/* ---------- 工具清单 ---------- */
const FORMAT_SCHEMA = {
  type: 'string',
  enum: ['markdown', 'list', 'json'],
  description: '输出格式：markdown（默认，结构化报告）、list（简洁列表）、json（机器可读）',
};
const TOOLS = [
  {
    name: 'get_overview',
    description: '获取工作看板总览：今日事项、本周事项、可选事项、今天已完成、分类统计和最近完成记录。回答“今天有哪些工作”“本周安排”“还有什么没做”等问题时优先调用。',
    inputSchema: { type: 'object', properties: { format: FORMAT_SCHEMA } },
  },
  {
    name: 'get_tasks',
    description: '按范围获取事项列表：scope=today（今日，含已过期）、week（7 天内）、optional（7 天以外）、all（全部，默认）。可用 category 按分类名称筛选（支持部分匹配）。',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['today', 'week', 'optional', 'all'], description: '事项范围，默认 all' },
        category: { type: 'string', description: '分类名称，可选，支持部分匹配' },
        format: FORMAT_SCHEMA,
      },
    },
  },
  {
    name: 'search_tasks',
    description: '按关键字搜索事项（匹配标题、分类、事项内容、工作目录和链接），返回事项及完成状态。适合“查询和报账有关的工作”这类问题。',
    inputSchema: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '搜索关键字' },
        format: FORMAT_SCHEMA,
      },
      required: ['keyword'],
    },
  },
  {
    name: 'get_task_detail',
    description: '获取单个事项的完整详情：标题、分类、到期日期、周期、事项内容（逐条步骤）、工作目录、链接、提醒与完成情况。query 传事项 id 或标题关键字；多个匹配时会返回候选列表。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '事项 id 或标题关键字，例如 “32” 或 “月度报表”' },
        format: FORMAT_SCHEMA,
      },
      required: ['query'],
    },
  },
  {
    name: 'get_recent_log',
    description: '读取最近的工作日志（已完成记录），用于工作小结、进度统计。days 默认 7 天，limit 默认 30 条。',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'number', description: '统计最近多少天，默认 7' },
        limit: { type: 'number', description: '最多返回多少条，默认 30' },
        format: FORMAT_SCHEMA,
      },
    },
  },
  {
    name: 'add_task',
    description: '向工作易看板添加一个新事项（需要用户在工作易设置中开启「添加事项」权限）。title 必填；category 必须与现有分类完全一致（可先调用 get_overview 查看分类）；dueDate 默认今天；rule 支持 once/daily/weekly/monthly/quarterly/yearly；steps 为事项内容（逐条步骤）；dirs 为工作目录绝对路径；links 为链接按钮。添加后看板会在数秒内同步显示，事项 id 由工作易分配。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '事项标题（必填）' },
        category: { type: 'string', description: '分类名称，必须与现有分类完全一致；不传则归入第一个分类' },
        dueDate: { type: 'string', description: '到期日期 YYYY-MM-DD，默认今天' },
        rule: { type: 'string', enum: ['once', 'daily', 'weekly', 'monthly', 'quarterly', 'yearly'], description: '周期，默认单次 once' },
        steps: { type: 'array', items: { type: 'string' }, description: '事项内容，逐条步骤' },
        dirs: { type: 'array', items: { type: 'string' }, description: '工作目录绝对路径列表' },
        links: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: '链接名称' },
              url: { type: 'string', description: '链接地址' },
            },
            required: ['url'],
          },
          description: '链接按钮列表',
        },
        trigger: { type: 'string', description: '触发说明（可选）' },
      },
      required: ['title'],
    },
  },
];

const HANDLERS = {
  get_overview: toolOverview,
  get_tasks: toolGetTasks,
  search_tasks: toolSearchTasks,
  get_task_detail: toolTaskDetail,
  get_recent_log: toolRecentLog,
  add_task: toolAddTask,
};

/* ---------- JSON-RPC over stdio ---------- */
function send(message) {
  try {
    process.stdout.write(`${JSON.stringify(message)}\n`);
  } catch {
    process.exit(0);
  }
}
function reply(id, result) {
  send({ jsonrpc: '2.0', id, result });
}
function replyError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

function handleMessage(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    replyError(null, -32600, 'Invalid Request');
    return;
  }
  const { id } = message;
  const method = message.method;
  if (typeof method !== 'string') return; // 客户端对本服务的反向响应，忽略
  const isNotification = id === undefined || id === null;

  try {
    switch (method) {
      case 'initialize': {
        const requested = message.params && message.params.protocolVersion;
        const protocolVersion = PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : PROTOCOL_VERSIONS[PROTOCOL_VERSIONS.length - 1];
        reply(id, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, title: SERVER_TITLE, version: SERVER_VERSION },
          instructions: INSTRUCTIONS,
        });
        return;
      }
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return;
      case 'ping':
        if (!isNotification) reply(id, {});
        return;
      case 'tools/list':
        reply(id, { tools: TOOLS });
        return;
      case 'tools/call': {
        const params = message.params || {};
        const name = params.name;
        const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
        const handler = HANDLERS[name];
        if (!handler) {
          reply(id, { content: [{ type: 'text', text: `未知工具：${name}` }], isError: true });
          return;
        }
        try {
          const text = handler(args);
          reply(id, { content: [{ type: 'text', text }] });
        } catch (error) {
          const text = error instanceof McpError ? error.message : `执行工具 ${name} 时出错：${error.message}`;
          reply(id, { content: [{ type: 'text', text }], isError: true });
        }
        return;
      }
      case 'resources/list':
        if (!isNotification) reply(id, { resources: [] });
        return;
      case 'resources/templates/list':
        if (!isNotification) reply(id, { resourceTemplates: [] });
        return;
      case 'prompts/list':
        if (!isNotification) reply(id, { prompts: [] });
        return;
      default:
        if (!isNotification) replyError(id, -32601, `Method not found: ${method}`);
    }
  } catch (error) {
    if (!isNotification) replyError(id, -32603, error.message || 'Internal error');
  }
}

function start() {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on('line', (line) => {
    const text = line.replace(/^\uFEFF/, '').trim();
    if (!text) return;
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      replyError(null, -32700, 'Parse error');
      return;
    }
    handleMessage(message);
  });
  rl.on('close', () => process.exit(0));
  process.stdin.on('error', () => process.exit(0));
  process.stdout.on('error', () => process.exit(0));
  process.on('uncaughtException', (error) => {
    process.stderr.write(`[work-easy-mcp] ${error && error.stack ? error.stack : error}\n`);
  });
}

start();
