const {
  app, BrowserWindow, ipcMain, shell, dialog, Menu,
  Tray, nativeImage, nativeTheme, screen, clipboard,
} = require('electron');
const path = require('path');
const fs = require('fs');

const DATA_FILE = () => path.join(app.getPath('userData'), 'data.json');
const SEED_FILE = path.join(__dirname, 'seed.json');
const APP_ICON = path.join(__dirname, 'assets', 'icon.ico');
// Windows 对 ICO 小图的透明解码有缺陷（任务栏会出现白角），窗口/任务栏改用 PNG
const WINDOW_ICON = path.join(__dirname, 'assets', 'icon.png');

const FONT_VALUES = ['theme', 'system', 'yahei', 'dengxian', 'hei', 'song', 'fangsong', 'kai', 'yuan', 'lishu', 'xiaobiaosong'];

const DEFAULT_SETTINGS = {
  theme: 'apple',
  appearance: 'system',
  fontUi: 'theme',
  fontTitle: 'theme',
  fontBody: 'theme',
  fontSize: 14,
  autoStart: false,
  closeToTray: true,
  reminderTime: '09:00',
  mcp: { enabled: false, steps: true, dirs: true, links: true, log: true, write: false },
};

// 固定数据目录：开发版与安装版共用同一份数据
app.setPath('userData', path.join(app.getPath('appData'), 'work-board'));
// v1.3.1 起换新 AppID：Windows 按 AppID 缓存任务栏图标，旧缓存里是白底旧图，清不掉
if (process.platform === 'win32') app.setAppUserModelId('com.sanshan.workeasy');

let win = null;
let tray = null;
let trayPanel = null;
let dataCache = null;
let reminderTimer = null;
let mcpInboxTimer = null;
let quitting = false;

const RULE_TYPES = ['once', 'daily', 'weekly', 'monthly', 'quarterly', 'yearly'];
const RULE_LABELS = {
  once: '单次',
  daily: '每天',
  weekly: '每周',
  monthly: '每月',
  quarterly: '每季度',
  yearly: '每年',
};
const LEGACY_RULE_TYPES = { monthEnd: 'monthly', quarterEnd: 'quarterly', months: 'yearly' };
const REMINDER_OFFSETS = ['same', '1d', '3d', '1w', '1m'];

function normalizeRule(value, dueDate) {
  let type = value && typeof value === 'object' ? String(value.type || '') : '';
  type = LEGACY_RULE_TYPES[type] || type;
  if (!RULE_TYPES.includes(type)) type = 'once';
  const rule = { type, label: RULE_LABELS[type] };
  if (type === 'monthly' || type === 'quarterly' || type === 'yearly') {
    const d = new Date(`${dueDate}T00:00:00`);
    const day = Number(value?.anchorDay);
    const month = Number(value?.anchorMonth);
    rule.anchorDay = Number.isInteger(day) && day >= 1 && day <= 31 ? day : d.getDate();
    rule.anchorMonth = Number.isInteger(month) && month >= 1 && month <= 12 ? month : d.getMonth() + 1;
  }
  return rule;
}

function normalizeReminder(value) {
  if (!value || typeof value !== 'object' || !value.at) return null;
  const time = new Date(value.at);
  if (Number.isNaN(time.getTime())) return null;
  const reminder = {
    enabled: value.enabled === true,
    at: value.at,
    firedAt: typeof value.firedAt === 'string' ? value.firedAt : null,
  };
  if (REMINDER_OFFSETS.includes(value.offset)) reminder.offset = value.offset;
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(value.time || '')) reminder.time = value.time;
  return reminder;
}

function normalizeData(input) {
  if (!input || typeof input !== 'object' || !input.categories || typeof input.categories !== 'object' || !Array.isArray(input.tasks)) {
    throw new Error('备份格式不正确：缺少分类或事项数据');
  }
  const categoryNames = Object.keys(input.categories);
  if (!categoryNames.length) throw new Error('备份中没有任何分类');

  const categories = {};
  for (const [name, value] of Object.entries(input.categories)) {
    if (!name.trim()) continue;
    categories[name] = {
      emoji: typeof value?.emoji === 'string' && value.emoji ? value.emoji : '🗂️',
      color: typeof value?.color === 'string' && /^#[0-9a-f]{6}$/i.test(value.color) ? value.color : '#8b93b8',
    };
  }
  const names = Object.keys(categories);
  if (!names.length) throw new Error('备份中没有有效分类');

  const ids = new Set();
  const tasks = input.tasks.map((task, index) => {
    if (!task || typeof task !== 'object' || typeof task.title !== 'string' || !task.title.trim()) {
      throw new Error(`备份中的第 ${index + 1} 个事项无效`);
    }
    let id = Number.isFinite(Number(task.id)) ? Number(task.id) : index + 1;
    while (ids.has(id)) id += 1;
    ids.add(id);
    const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(task.dueDate || '') ? task.dueDate : new Date().toISOString().slice(0, 10);
    return {
      ...task,
      id,
      title: task.title.trim(),
      category: categories[task.category] ? task.category : names[0],
      steps: Array.isArray(task.steps) ? task.steps.map(String) : [],
      links: Array.isArray(task.links) ? task.links.filter((link) => link && typeof link.url === 'string').map((link) => ({
        emoji: typeof link.emoji === 'string' ? link.emoji : '🔗',
        label: typeof link.label === 'string' ? link.label : '打开链接',
        url: link.url,
      })) : [],
      dirs: Array.isArray(task.dirs) ? task.dirs.filter((dir) => typeof dir === 'string' && dir) : [],
      trigger: typeof task.trigger === 'string' ? task.trigger : '',
      dueDate,
      status: ['active', 'done', 'cancelled'].includes(task.status) ? task.status : 'active',
      completedAt: typeof task.completedAt === 'string' && !Number.isNaN(Date.parse(task.completedAt)) ? task.completedAt : null,
      dateConfirmed: task.dateConfirmed === true,
      tempDue: /^\d{4}-\d{2}-\d{2}$/.test(task.tempDue || '') ? task.tempDue : undefined,
      todayOrder: Number.isFinite(Number(task.todayOrder)) ? Number(task.todayOrder) : undefined,
      rule: normalizeRule(task.rule, dueDate),
      reminder: normalizeReminder(task.reminder),
    };
  });

  const log = Array.isArray(input.log)
    ? input.log
      .filter((entry) => entry && typeof entry.title === 'string' && typeof entry.at === 'string' && !Number.isNaN(Date.parse(entry.at)))
      .map((entry) => ({ id: Number(entry.id) || 0, at: entry.at, title: entry.title }))
    : [];

  const settings = { ...DEFAULT_SETTINGS };
  const incoming = input.settings && typeof input.settings === 'object' ? input.settings : {};
  if (['apple', 'organic', 'glass', 'flat', 'editorial'].includes(incoming.theme)) settings.theme = incoming.theme;
  if (['light', 'dark', 'system'].includes(incoming.appearance)) settings.appearance = incoming.appearance;
  const legacyFont = FONT_VALUES.includes(incoming.fontFamily) ? incoming.fontFamily : 'theme';
  for (const field of ['fontUi', 'fontTitle', 'fontBody']) {
    settings[field] = FONT_VALUES.includes(incoming[field]) ? incoming[field] : legacyFont;
  }
  if (Number.isFinite(Number(incoming.fontSize))) settings.fontSize = Math.min(18, Math.max(12, Number(incoming.fontSize)));
  settings.autoStart = incoming.autoStart === true;
  settings.closeToTray = incoming.closeToTray !== false;
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(incoming.reminderTime || '')) settings.reminderTime = incoming.reminderTime;
  const incomingMcp = incoming.mcp && typeof incoming.mcp === 'object' ? incoming.mcp : {};
  settings.mcp = {
    enabled: incomingMcp.enabled === true,
    steps: incomingMcp.steps !== false,
    dirs: incomingMcp.dirs !== false,
    links: incomingMcp.links !== false,
    log: incomingMcp.log !== false,
    write: incomingMcp.write === true,
  };

  return { ...input, categories, tasks, settings, log };
}

/* ---------- XML 配置备份 ---------- */
function xmlEscape(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
  })[char]);
}
function xmlUnescape(value) {
  return String(value ?? '').replace(/&#(x[0-9a-f]+|\d+);|&(amp|lt|gt|quot|apos);/gi, (match, numeric, named) => {
    if (numeric) {
      const code = numeric[0].toLowerCase() === 'x' ? parseInt(numeric.slice(1), 16) : parseInt(numeric, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[named.toLowerCase()];
  });
}
function parseXmlAttrs(source) {
  const attrs = {};
  const regex = /([:\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = regex.exec(source))) attrs[match[1]] = xmlUnescape(match[2] ?? match[3] ?? '');
  return attrs;
}
function serializeBackupXml(data) {
  const s = data.settings;
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<work-board-backup version="1" exportedAt="${xmlEscape(new Date().toISOString())}">`,
    `  <settings theme="${xmlEscape(s.theme)}" appearance="${xmlEscape(s.appearance)}" fontUi="${xmlEscape(s.fontUi)}" fontTitle="${xmlEscape(s.fontTitle)}" fontBody="${xmlEscape(s.fontBody)}" fontSize="${s.fontSize}" autoStart="${s.autoStart}" closeToTray="${s.closeToTray}" reminderTime="${xmlEscape(s.reminderTime)}" mcpEnabled="${s.mcp?.enabled === true}" mcpSteps="${s.mcp?.steps !== false}" mcpDirs="${s.mcp?.dirs !== false}" mcpLinks="${s.mcp?.links !== false}" mcpLog="${s.mcp?.log !== false}" mcpWrite="${s.mcp?.write === true}" />`,
    '  <categories>',
  ];
  for (const [name, cat] of Object.entries(data.categories)) {
    lines.push(`    <category name="${xmlEscape(name)}" emoji="${xmlEscape(cat.emoji)}" color="${xmlEscape(cat.color)}" />`);
  }
  lines.push('  </categories>', '  <tasks>');
  for (const task of data.tasks) {
    lines.push(`    <task id="${task.id}" title="${xmlEscape(task.title)}" category="${xmlEscape(task.category)}" trigger="${xmlEscape(task.trigger)}" dueDate="${xmlEscape(task.dueDate)}" tempDue="${xmlEscape(task.tempDue || '')}" dateConfirmed="${task.dateConfirmed === true}" status="${xmlEscape(task.status)}" completedAt="${xmlEscape(task.completedAt || '')}">`);
    lines.push('      <steps>');
    for (const step of task.steps || []) lines.push(`        <step>${xmlEscape(step)}</step>`);
    lines.push('      </steps>', '      <links>');
    for (const link of task.links || []) {
      lines.push(`        <link emoji="${xmlEscape(link.emoji)}" label="${xmlEscape(link.label)}" url="${xmlEscape(link.url)}" />`);
    }
    lines.push('      </links>', '      <dirs>');
    for (const dir of task.dirs || []) lines.push(`        <dir>${xmlEscape(dir)}</dir>`);
    lines.push('      </dirs>');
    if (task.rule && typeof task.rule === 'object') {
      lines.push(`      <rule type="${xmlEscape(task.rule.type || 'once')}" label="${xmlEscape(task.rule.label || '')}" anchorDay="${Number(task.rule.anchorDay) || ''}" anchorMonth="${Number(task.rule.anchorMonth) || ''}" />`);
    }
    if (task.reminder) {
      lines.push(`      <reminder enabled="${task.reminder.enabled === true}" at="${xmlEscape(task.reminder.at)}" firedAt="${xmlEscape(task.reminder.firedAt || '')}" offset="${xmlEscape(task.reminder.offset || '')}" time="${xmlEscape(task.reminder.time || '')}" />`);
    }
    lines.push('    </task>');
  }
  lines.push('  </tasks>', '  <log>');
  for (const entry of data.log || []) {
    lines.push(`    <entry id="${entry.id}" at="${xmlEscape(entry.at)}" title="${xmlEscape(entry.title)}" />`);
  }
  lines.push('  </log>', '</work-board-backup>', '');
  return lines.join('\n');
}
function parseBackupXml(text) {
  const root = text.match(/<work-board-backup\b([^>]*)>/i);
  if (!root) throw new Error('XML 备份格式不正确：缺少 work-board-backup 根节点');
  const rootAttrs = parseXmlAttrs(root[1]);
  const settings = {};
  const settingsMatch = text.match(/<settings\b([^>]*)\/?>/i);
  if (settingsMatch) {
    Object.assign(settings, parseXmlAttrs(settingsMatch[1]));
    settings.autoStart = settings.autoStart === 'true';
    settings.closeToTray = settings.closeToTray !== 'false';
    if (settings.fontSize) settings.fontSize = Number(settings.fontSize);
    settings.mcp = {
      enabled: settings.mcpEnabled === 'true',
      steps: settings.mcpSteps !== 'false',
      dirs: settings.mcpDirs !== 'false',
      links: settings.mcpLinks !== 'false',
      log: settings.mcpLog !== 'false',
      write: settings.mcpWrite === 'true',
    };
  }
  const categories = {};
  for (const match of text.matchAll(/<category\b([^>]*)\/?>/gi)) {
    const attrs = parseXmlAttrs(match[1]);
    if (!attrs.name) continue;
    categories[attrs.name] = { emoji: attrs.emoji || '🗂️', color: attrs.color || '#8b93b8' };
  }
  const tasks = [];
  for (const match of text.matchAll(/<task\b([^>]*)>([\s\S]*?)<\/task>/gi)) {
    const attrs = parseXmlAttrs(match[1]);
    const body = match[2];
    const task = {
      ...attrs,
      id: Number(attrs.id),
      dateConfirmed: attrs.dateConfirmed === 'true',
      steps: Array.from(body.matchAll(/<step(?:\s[^>]*)?>([\s\S]*?)<\/step>/gi), (item) => xmlUnescape(item[1])),
      links: Array.from(body.matchAll(/<link\b([^>]*)\/?>/gi), (item) => parseXmlAttrs(item[1])),
      dirs: Array.from(body.matchAll(/<dir(?:\s[^>]*)?>([\s\S]*?)<\/dir>/gi), (item) => xmlUnescape(item[1])),
    };
    const ruleMatch = body.match(/<rule\b([^>]*)\/?>/i);
    if (ruleMatch) {
      const rule = parseXmlAttrs(ruleMatch[1]);
      task.rule = {
        type: rule.type || 'once',
        label: rule.label || '',
        anchorDay: Number(rule.anchorDay) || undefined,
        anchorMonth: Number(rule.anchorMonth) || undefined,
      };
    }
    const reminderMatch = body.match(/<reminder\b([^>]*)\/?>/i);
    if (reminderMatch) {
      const reminder = parseXmlAttrs(reminderMatch[1]);
      task.reminder = {
        enabled: reminder.enabled === 'true',
        at: reminder.at,
        firedAt: reminder.firedAt || null,
        offset: reminder.offset || undefined,
        time: reminder.time || undefined,
      };
    }
    tasks.push(task);
  }
  const log = [];
  const logMatch = text.match(/<log\b[^>]*>([\s\S]*?)<\/log>/i);
  if (logMatch) {
    for (const match of logMatch[1].matchAll(/<entry\b([^>]*)\/?>/gi)) {
      const attrs = parseXmlAttrs(match[1]);
      log.push({ id: Number(attrs.id) || 0, at: attrs.at, title: attrs.title });
    }
  }
  return { data: normalizeData({ categories, tasks, settings, log }), exportedAt: rootAttrs.exportedAt || '' };
}

function createWindow() {
  win = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: '工作易 Work Easy',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#15171a' : '#f5f5f7',
    autoHideMenuBar: false,
    icon: WINDOW_ICON,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.removeMenu();
  win.setMenuBarVisibility(false);
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    console.log(`[renderer:${level}] ${message} (${sourceId}:${line})`);
  });
  win.webContents.on('preload-error', (_e, preloadPath, error) => {
    console.log('[preload-error]', preloadPath, error);
  });
  win.webContents.on('did-fail-load', (_e, code, desc) => {
    console.log('[did-fail-load]', code, desc);
  });
  win.on('close', (event) => {
    if (!quitting && dataCache?.settings.closeToTray) {
      event.preventDefault();
      win.hide();
    }
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

function showWindow() {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/* ---------- 托盘小面板 ---------- */
const TRAY_PANEL_WIDTH = 360;
const TRAY_PANEL_MAX_HEIGHT = 560;

function ensureTrayPanel() {
  if (trayPanel && !trayPanel.isDestroyed()) return trayPanel;
  trayPanel = new BrowserWindow({
    width: TRAY_PANEL_WIDTH,
    height: TRAY_PANEL_MAX_HEIGHT,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#17181b' : '#f5f5f7',
    icon: WINDOW_ICON,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  trayPanel.loadFile(path.join(__dirname, 'renderer', 'tray.html'));
  trayPanel.on('blur', () => {
    if (trayPanel && !trayPanel.isDestroyed()) trayPanel.hide();
  });
  return trayPanel;
}

function toggleTrayPanel() {
  const panel = ensureTrayPanel();
  if (panel.isVisible()) { panel.hide(); return; }
  const bounds = tray.getBounds();
  const display = screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y });
  const area = display.workArea;
  const height = Math.min(TRAY_PANEL_MAX_HEIGHT, area.height - 16);
  panel.setSize(TRAY_PANEL_WIDTH, height);
  let x = Math.round(bounds.x + bounds.width / 2 - TRAY_PANEL_WIDTH / 2);
  x = Math.max(area.x + 8, Math.min(x, area.x + area.width - TRAY_PANEL_WIDTH - 8));
  const y = Math.round(bounds.y > area.y + area.height / 2
    ? bounds.y - height - 8
    : bounds.y + bounds.height + 8);
  panel.setPosition(x, Math.max(area.y + 8, Math.min(y, area.y + area.height - height - 8)));
  panel.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#17181b' : '#f5f5f7');
  if (!panel.webContents.isDestroyed()) panel.webContents.send('tray:shown');
  panel.show();
  panel.focus();
}

function createTray() {
  const trayIcon = path.join(__dirname, 'assets', 'tray.png');
  if (tray || process.platform === 'win32' && !fs.existsSync(trayIcon)) return;
  // 用 64px 源图交给 Windows 自行缩放，16px 直接缩放会裁掉圆角底边
  const image = nativeImage.createFromPath(trayIcon);
  tray = new Tray(image);
  tray.setToolTip('工作易');
  tray.on('click', showWindow);
  tray.on('right-click', toggleTrayPanel);
}

function applySettings(settings) {
  nativeTheme.themeSource = ['light', 'dark', 'system'].includes(settings.appearance) ? settings.appearance : 'system';
  if (process.platform === 'win32' && app.isReady()) {
    app.setLoginItemSettings({ openAtLogin: settings.autoStart === true });
  }
  if (win) win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#15171a' : '#f5f5f7');
}

function writeData(data) {
  const f = DATA_FILE();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmp, f);
}

function loadData() {
  const f = DATA_FILE();
  if (!fs.existsSync(f)) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.copyFileSync(SEED_FILE, f);
  }
  dataCache = normalizeData(JSON.parse(fs.readFileSync(f, 'utf-8')));
  return dataCache;
}

function saveData(data) {
  dataCache = normalizeData(data);
  writeData(dataCache);
  applySettings(dataCache.settings);
  return true;
}

function broadcastDataChanged(sender) {
  for (const w of [win, trayPanel]) {
    if (w && !w.isDestroyed() && !w.webContents.isDestroyed() && w.webContents !== sender) {
      w.webContents.send('data:changed');
    }
  }
}

/* ---------- MCP 添加事项：导入 mcp-inbox 目录（mcp-server.js 投递） ---------- */
const mcpProcessed = new Set();
function mcpInboxDir() {
  return path.join(path.dirname(DATA_FILE()), 'mcp-inbox');
}
function mergeMcpInbox() {
  if (!dataCache) return 0;
  const dir = mcpInboxDir();
  let files;
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return 0;
  }
  if (!files.length) return 0;
  const names = Object.keys(dataCache.categories);
  if (!names.length) return 0;
  let nextId = Math.max(0, ...dataCache.tasks.map((t) => Number(t.id) || 0));
  const added = [];
  for (const file of files) {
    const full = path.join(dir, file);
    let request;
    try {
      request = JSON.parse(fs.readFileSync(full, 'utf-8').replace(/^\uFEFF/, ''));
    } catch {
      try { fs.renameSync(full, `${full}.bad`); } catch {}
      continue;
    }
    try { fs.unlinkSync(full); } catch {}
    const task = request && request.task;
    if (!task || typeof task.title !== 'string' || !task.title.trim()) continue;
    const requestId = typeof request.requestId === 'string' ? request.requestId : '';
    // MCP 写入与导入并发时同一个请求文件可能被重复读入，按 requestId 去重
    if (requestId && mcpProcessed.has(requestId)) continue;
    if (requestId) {
      mcpProcessed.add(requestId);
      if (mcpProcessed.size > 500) mcpProcessed.delete(mcpProcessed.values().next().value);
    }
    nextId += 1;
    added.push({
      id: nextId,
      title: task.title.trim(),
      category: names.includes(task.category) ? task.category : names[0],
      trigger: typeof task.trigger === 'string' ? task.trigger : '',
      steps: Array.isArray(task.steps) ? task.steps.map(String) : [],
      links: Array.isArray(task.links) ? task.links : [],
      dirs: Array.isArray(task.dirs) ? task.dirs.filter((d) => typeof d === 'string' && d) : [],
      dueDate: /^\d{4}-\d{2}-\d{2}$/.test(task.dueDate || '') ? task.dueDate : new Date().toISOString().slice(0, 10),
      status: 'active',
      completedAt: null,
      dateConfirmed: true,
      rule: { type: RULE_TYPES.includes(task.rule) ? task.rule : 'once' },
      reminder: null,
    });
  }
  if (!added.length) return 0;
  saveData({ ...dataCache, tasks: [...dataCache.tasks, ...added] });
  broadcastDataChanged(null);
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
    win.webContents.send('mcp:added', added.map((t) => t.title));
  }
  return added.length;
}

function readBackup(filePath) {
  const stat = fs.statSync(filePath);
  if (stat.size > 10 * 1024 * 1024) throw new Error('备份文件过大（最大 10 MB）');
  const text = fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, '');
  if (text.trimStart().startsWith('<')) return parseBackupXml(text);
  const raw = JSON.parse(text);
  if (raw && raw.format === 'work-board-backup' && raw.data) {
    return { data: normalizeData(raw.data), exportedAt: raw.exportedAt || '' };
  }
  return { data: normalizeData(raw), exportedAt: '' };
}

function activeReminder(task) {
  return task.status === 'active' && task.reminder?.enabled === true && !task.reminder.firedAt;
}

/* ---------- 右下角卡片提醒 ---------- */
const REMINDER_WIN_WIDTH = 285;
let reminderWin = null;
let reminderQueue = [];
let reminderTopTimer = null;

function ensureReminderWin() {
  if (reminderWin && !reminderWin.isDestroyed()) return;
  reminderWin = new BrowserWindow({
    width: REMINDER_WIN_WIDTH,
    height: 160,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  reminderWin.loadFile(path.join(__dirname, 'renderer', 'reminder.html'));
  reminderWin.on('closed', () => {
    reminderWin = null;
    clearTimeout(reminderTopTimer);
  });
}

function sendReminderUpdate() {
  if (reminderWin && !reminderWin.isDestroyed()) reminderWin.webContents.send('reminder:changed');
}

function showReminderWin() {
  ensureReminderWin();
  // 新提醒弹出时临时置顶约 2.5 秒，之后回到普通窗口层级，避免长期遮挡其他窗口
  reminderWin.setAlwaysOnTop(true);
  clearTimeout(reminderTopTimer);
  reminderTopTimer = setTimeout(() => {
    if (reminderWin && !reminderWin.isDestroyed()) reminderWin.setAlwaysOnTop(false);
  }, 2500);
  if (reminderWin.webContents.isLoading()) {
    reminderWin.webContents.once('did-finish-load', sendReminderUpdate);
  } else {
    sendReminderUpdate();
  }
}

ipcMain.handle('reminder:list', () => reminderQueue);

ipcMain.handle('reminder:dismiss', (_e, id) => {
  reminderQueue = reminderQueue.filter((t) => String(t.id) !== String(id));
  if (!reminderQueue.length) {
    if (reminderWin && !reminderWin.isDestroyed()) reminderWin.close();
    else reminderWin = null;
  } else {
    sendReminderUpdate();
  }
  return reminderQueue.length;
});

ipcMain.handle('reminder:resize', (_e, height) => {
  if (!reminderWin || reminderWin.isDestroyed()) return;
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const width = REMINDER_WIN_WIDTH;
  const h = Math.max(80, Math.min(Math.round(Number(height) || 160), area.height - 32));
  const x = Math.round(area.x + area.width - width - 16);
  const y = Math.round(area.y + area.height - h - 16);
  reminderWin.setBounds({ x, y, width, height: h });
  if (!reminderWin.isVisible()) reminderWin.showInactive();
});

function checkReminders() {
  if (!dataCache) return;
  const now = Date.now();
  const fired = [];
  let changed = false;
  for (const task of dataCache.tasks) {
    if (!activeReminder(task)) continue;
    const due = new Date(task.reminder.at).getTime();
    if (!Number.isFinite(due) || due > now) continue;
    task.reminder.firedAt = new Date(now).toISOString();
    fired.push({ id: task.id, firedAt: task.reminder.firedAt });
    if (!reminderQueue.some((t) => String(t.id) === String(task.id))) reminderQueue.push(structuredClone(task));
    changed = true;
  }
  if (changed) {
    writeData(dataCache);
    if (win && !win.webContents.isDestroyed()) win.webContents.send('reminders:fired', fired);
    showReminderWin();
  }
}

ipcMain.handle('data:load', () => loadData());
ipcMain.handle('data:save', (e, data) => {
  const result = saveData(data);
  broadcastDataChanged(e.sender);
  setTimeout(checkReminders, 50);
  return result;
});
ipcMain.handle('data:file', () => DATA_FILE());

ipcMain.handle('settings:get', () => {
  if (!dataCache) loadData();
  let actualAutoStart = false;
  try { actualAutoStart = process.platform === 'win32' ? app.getLoginItemSettings().openAtLogin : false; } catch {}
  return {
    settings: { ...dataCache.settings },
    actualAutoStart,
    closeToTray: dataCache.settings.closeToTray,
  };
});

ipcMain.handle('settings:update', (e, patch) => {
  if (!dataCache) loadData();
  const next = normalizeData({ ...dataCache, settings: { ...dataCache.settings, ...(patch || {}) } });
  const result = saveData(next);
  broadcastDataChanged(e.sender);
  return result;
});

/* ---------- MCP 数据接口 ---------- */
function mcpServerPath() {
  if (!__dirname.includes('app.asar')) return path.join(__dirname, 'mcp-server.js');
  // 打包后脚本被 asarUnpack 解出到 app.asar.unpacked，外部 node / Agent 客户端才能读取
  return path.join(__dirname.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked'), 'mcp-server.js');
}

ipcMain.handle('mcp:info', () => {
  if (!dataCache) loadData();
  const script = mcpServerPath();
  const command = process.execPath;
  const config = {
    mcpServers: {
      'work-easy': {
        command,
        args: [script],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      },
    },
  };
  return {
    enabled: dataCache.settings.mcp.enabled === true,
    script,
    command,
    configJson: JSON.stringify(config, null, 2),
    nodeCommand: `node "${script}"`,
    dataFile: DATA_FILE(),
  };
});

ipcMain.handle('clipboard:write', (_e, text) => {
  clipboard.writeText(String(text ?? ''));
  return true;
});

ipcMain.handle('notification:test', () => {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const sample = {
    id: 'reminder-test',
    title: '卡片提醒效果测试',
    category: '测试',
    trigger: '提醒测试',
    steps: ['到期提醒会以这样的卡片出现在屏幕右下角', '卡片上的目录、链接按钮都可以直接点击'],
    links: [{ label: '示例链接', url: 'https://example.com/' }],
    dirs: [],
    dueDate: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    status: 'active',
    reminder: {
      enabled: true,
      at: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`,
      firedAt: now.toISOString(),
    },
  };
  reminderQueue = reminderQueue.filter((t) => t.id !== 'reminder-test');
  reminderQueue.push(sample);
  showReminderWin();
  return { ok: true };
});

ipcMain.handle('backup:export', async () => {
  if (!dataCache) loadData();
  const day = new Date();
  const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
  const result = await dialog.showSaveDialog(win, {
    title: '导出配置备份',
    defaultPath: path.join(app.getPath('documents'), `工作易备份-${date}.xml`),
    filters: [
      { name: 'XML 看板备份', extensions: ['xml'] },
      { name: '旧版 JSON 备份', extensions: ['json'] },
    ],
  });
  if (result.canceled || !result.filePath) return { ok: true, canceled: true };
  const content = path.extname(result.filePath).toLowerCase() === '.json'
    ? JSON.stringify({ format: 'work-board-backup', exportedAt: new Date().toISOString(), data: dataCache }, null, 2)
    : serializeBackupXml(dataCache);
  fs.writeFileSync(result.filePath, content, 'utf-8');
  return { ok: true, path: result.filePath };
});

ipcMain.handle('log:export', async () => {
  if (!dataCache) loadData();
  const entries = [...(dataCache.log || [])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const day = new Date();
  const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
  const result = await dialog.showSaveDialog(win, {
    title: '导出工作日志',
    defaultPath: path.join(app.getPath('documents'), `工作日志-${date}.txt`),
    filters: [{ name: '文本文件', extensions: ['txt'] }],
  });
  if (result.canceled || !result.filePath) return { ok: true, canceled: true };
  const lines = entries.map((entry) => {
    const d = new Date(entry.at);
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    return `${stamp} - ${entry.title}`;
  });
  fs.writeFileSync(result.filePath, '\ufeff' + lines.join('\r\n') + (lines.length ? '\r\n' : ''), 'utf-8');
  return { ok: true, path: result.filePath, count: lines.length };
});

ipcMain.handle('backup:preview', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: '选择看板配置备份',
    properties: ['openFile'],
    filters: [
      { name: 'XML 看板备份', extensions: ['xml'] },
      { name: '旧版 JSON 备份', extensions: ['json'] },
    ],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: true, canceled: true };
  try {
    const { data, exportedAt } = readBackup(result.filePaths[0]);
    return {
      ok: true,
      path: result.filePaths[0],
      summary: {
        tasks: data.tasks.length,
        categories: Object.keys(data.categories).length,
        reminders: data.tasks.filter((task) => task.reminder?.enabled).length,
        theme: data.settings.theme,
        exportedAt,
      },
    };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

ipcMain.handle('backup:restore', (e, filePath) => {
  try {
    if (!dataCache) loadData();
    if (!filePath || !fs.existsSync(filePath)) throw new Error('备份文件不存在');
    const { data } = readBackup(filePath);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safetyFile = path.join(app.getPath('userData'), `data.before-restore-${stamp}.json`);
    if (fs.existsSync(DATA_FILE())) fs.copyFileSync(DATA_FILE(), safetyFile);
    saveData(data);
    checkReminders();
    return { ok: true, safetyFile };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

ipcMain.handle('path:open', async (_e, p) => {
  if (!p) return { ok: false, error: '未设置目录' };
  if (!fs.existsSync(p)) return { ok: false, error: '路径不存在：' + p };
  const err = await shell.openPath(p);
  return err ? { ok: false, error: err } : { ok: true };
});

ipcMain.handle('link:open', async (_e, url) => {
  if (typeof url !== 'string' || !url.trim()) return { ok: false, error: '链接为空' };
  let target = url.trim();
  // smb://server/share → UNC 路径，交给资源管理器打开
  if (/^smb:\/\//i.test(target)) {
    target = '\\\\' + target.replace(/^smb:\/\//i, '').replace(/\//g, '\\');
  }
  // Windows 的 shell.openExternal 不支持 ftp，借资源管理器打开
  if (process.platform === 'win32' && /^ftp:\/\//i.test(target)) {
    const err = await shell.openPath(target);
    return err ? { ok: false, error: err } : { ok: true };
  }
  if (/^[A-Za-z]:\\/.test(target) || /^\\\\/.test(target)) {
    if (!fs.existsSync(target)) return { ok: false, error: '路径不存在或网络位置不可达：' + target };
    const err = await shell.openPath(target);
    return err ? { ok: false, error: err } : { ok: true };
  }
  try {
    await shell.openExternal(target);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('folder:choose', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('dir:exists', (_e, p) => {
  try { return fs.existsSync(p) && fs.statSync(p).isDirectory(); } catch { return false; }
});

ipcMain.handle('task:contextmenu', (e, task) => {
  return new Promise((resolve) => {
    const send = (action, payload) => e.sender.send('task:action', { id: task.id, action, payload });
    const statusItems = task.status === 'active'
      ? [
          { label: task.recurring ? '本次完成' : '标记已完成', click: () => send('status', 'done') },
          { label: '推迟…', click: () => send('postpone') },
          { label: '取消本次', click: () => send('status', 'cancelled') },
          { label: '删除', click: () => send('delete') },
        ]
      : [
          { label: '恢复为进行中', click: () => send('status', 'active') },
          { label: '删除', click: () => send('delete') },
        ];
    const tempItems = [];
    if (task.status === 'active' && task.effectiveGroup !== 'today') {
      tempItems.push({ label: '添加到今天事项', click: () => send('today') });
    }
    if (task.status === 'active' && task.hasTempDue) {
      tempItems.push({ label: '移出今天事项', click: () => send('untemp') });
    }
    const menu = Menu.buildFromTemplate([
      ...tempItems,
      ...(tempItems.length ? [{ type: 'separator' }] : []),
      ...statusItems,
      { type: 'separator' },
      { label: '编辑…', click: () => send('edit') },
      { label: '设置提醒', click: () => send('reminder') },
      { label: '打开目录', click: () => send('openDir') },
    ]);
    menu.popup({ window: BrowserWindow.fromWebContents(e.sender), callback: () => resolve(true) });
  });
});

ipcMain.handle('category:contextmenu', (e, name) => {
  return new Promise((resolve) => {
    if (!dataCache?.categories[name]) { resolve(true); return; }
    const send = (action) => e.sender.send('category:action', { name, action });
    const onlyCategory = Object.keys(dataCache.categories).length <= 1;
    const menu = Menu.buildFromTemplate([
      { label: '重命名分类…', click: () => send('rename') },
      { label: '删除分类…', enabled: !onlyCategory, click: () => send('delete') },
    ]);
    menu.popup({ window: BrowserWindow.fromWebContents(e.sender), callback: () => resolve(true) });
  });
});

nativeTheme.on('updated', () => {
  if (win) {
    win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#15171a' : '#f5f5f7');
    if (!win.webContents.isDestroyed()) win.webContents.send('appearance:changed', nativeTheme.shouldUseDarkColors ? 'dark' : 'light');
  }
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  loadData();
  applySettings(dataCache.settings);
  mergeMcpInbox();
  createWindow();
  createTray();
  setTimeout(checkReminders, 1200);
  reminderTimer = setInterval(checkReminders, 15000);
  mcpInboxTimer = setInterval(mergeMcpInbox, 2500);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else showWindow();
  });
});

app.on('before-quit', () => {
  quitting = true;
  if (reminderTimer) clearInterval(reminderTimer);
  if (mcpInboxTimer) clearInterval(mcpInboxTimer);
  if (tray) tray.destroy();
});

ipcMain.handle('app:quit', () => {
  quitting = true;
  app.quit();
  return true;
});

/* ---------- 托盘面板专用 IPC ---------- */
ipcMain.handle('tray:today', () => ({ dark: nativeTheme.shouldUseDarkColors }));

ipcMain.handle('tray:open-main', (_e, target) => {
  if (trayPanel && !trayPanel.isDestroyed()) trayPanel.hide();
  showWindow();
  if (win && !win.webContents.isDestroyed()) win.webContents.send('panel:open', target || '');
  return true;
});

ipcMain.handle('tray:hide', () => {
  if (trayPanel && !trayPanel.isDestroyed()) trayPanel.hide();
  return true;
});
