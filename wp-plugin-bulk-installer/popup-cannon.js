// 砲撃キャノンスキン — インストール機能はシンプルスキンと同一、見た目と演出だけ差し替え
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let zipEntries = []; // {name, size, getFile}
let selected = new Set(); // 装填中(=選択中)の zip ファイル名
let currentTab = null;
let settings = { defSelectAll: false, defOverwrite: true, defActivate: true };
let aliases = {};
let tags = {};
let tagList = [];
let activeTag = null;
let zipMeta = {};
let firing = false;
let totalInstalls = 0; // chrome.storage.sync から復元
let pendingPromo = null;
let streak = 0;

const pop = $('pop');

/* ================= 設定・データ読み込み ================= */
async function loadPrefs() {
  const data = await chrome.storage.local.get(['settings', 'aliases', 'tags', 'tagList']);
  settings = { ...settings, ...(data.settings || {}) };
  aliases = data.aliases || {};
  tags = data.tags || {};
  tagList = data.tagList || [];
  $('optOverwrite').checked = settings.defOverwrite;
  $('optActivate').checked = settings.defActivate;
}

function logLine(msg) {
  $('log').textContent = msg + '\n' + $('log').textContent;
}

function showNotice(msg) {
  $('notice').textContent = msg;
  $('notice').classList.toggle('on', !!msg);
}

async function checkTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTab = tab;
  const url = tab?.url || '';
  const m = url.match(/^(https?:\/\/[^/]+(?:\/.*?)?)\/wp-admin\//);
  if (m) {
    $('site').textContent = '砲撃目標: ' + m[1];
    return true;
  }
  $('site').textContent = '';
  showNotice('WordPress 管理画面(/wp-admin/)のタブで開いてください。');
  return false;
}

async function enrichMeta() {
  const { zipMeta: stored = {} } = await chrome.storage.local.get('zipMeta');
  zipMeta = stored;
  renderList(); // キャッシュ済みのプラグイン名を即反映(初回描画はキャッシュ読込前のため)
  let changed = false;
  for (const z of zipEntries) {
    const cached = zipMeta[z.name];
    if (cached && cached.size === z.size) continue;
    const meta = await WPBI.extractPluginMeta(await z.getFile());
    zipMeta[z.name] = { size: z.size, pluginName: meta?.pluginName || '', description: meta?.description || '' };
    changed = true;
  }
  const names = new Set(zipEntries.map((z) => z.name));
  for (const key of Object.keys(zipMeta)) {
    if (!names.has(key)) { delete zipMeta[key]; changed = true; }
  }
  if (changed) {
    await chrome.storage.local.set({ zipMeta });
    renderList();
  }
}

async function listInternalZips() {
  const dir = await WPBI.getInternalPluginsDir();
  if (!dir) {
    showNotice('拡張フォルダ内に plugins フォルダが見つかりません。wp-plugin-bulk-installer/plugins/ を作成して zip を入れてください。');
    return false;
  }
  zipEntries = [];
  for (const entry of await WPBI.readAllEntries(dir)) {
    if (entry.isFile && entry.name.toLowerCase().endsWith('.zip')) {
      const file = await WPBI.entryToFile(entry);
      zipEntries.push({ name: entry.name, size: file.size, getFile: () => WPBI.entryToFile(entry) });
    }
  }
  zipEntries.sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  if (settings.defSelectAll && !listInternalZips._initialized) {
    zipEntries.forEach((z) => selected.add(z.name));
  }
  listInternalZips._initialized = true;
  const names = new Set(zipEntries.map((z) => z.name));
  selected.forEach((n) => { if (!names.has(n)) selected.delete(n); });
  renderList();
  enrichMeta();
  return true;
}

/* ================= 一覧描画(装填ラック方式) ================= */
function visibleEntries() {
  const terms = $('search').value.toLowerCase().split(/\s+/).filter(Boolean);
  return zipEntries.filter((z) => {
    if (activeTag && !(tags[z.name] || []).includes(activeTag)) return false;
    if (terms.length) {
      const meta = zipMeta[z.name] || {};
      const haystack = [aliases[z.name] || '', z.name, meta.pluginName || '', meta.description || ''].join(' ').toLowerCase();
      if (!terms.every((t) => haystack.includes(t))) return false;
    }
    return true;
  });
}

function renderTagChips() {
  const box = $('tagFilter');
  box.innerHTML = '';
  const all = [...new Set([...tagList, ...zipEntries.flatMap((z) => tags[z.name] || [])])];
  if (activeTag && !all.includes(activeTag)) activeTag = null;
  if (all.length === 0) return;
  const make = (label, value) => {
    const chip = document.createElement('button');
    chip.className = 'chip' + ((activeTag === value) ? ' on' : '');
    chip.textContent = label;
    chip.addEventListener('click', () => { activeTag = value; renderList(); });
    box.appendChild(chip);
  };
  const lbl = document.createElement('span');
  lbl.className = 'label';
  lbl.textContent = '絞り込み:';
  box.appendChild(lbl);
  make('すべて', null);
  all.forEach((t) => make(t, t));
}

// 一覧と同じ表示名ルール(ログ・失敗表示用)
function dispNameOf(name) {
  return aliases[name] || (zipMeta[name] || {}).pluginName || name;
}

function rowOf(name) {
  return $('zipList').querySelector(`.zipItem[data-name="${CSS.escape(name)}"]`);
}
function statusOf(name) {
  return rowOf(name)?.querySelector('.status') || { set textContent(v) {}, set className(v) {}, classList: { contains: () => false } };
}

function renderList() {
  renderTagChips();
  const list = $('zipList');
  list.innerHTML = '';
  visibleEntries().forEach((z) => {
    const row = document.createElement('div');
    row.className = 'zipItem' + (selected.has(z.name) ? ' loaded' : '');
    row.dataset.name = z.name;

    const shell = document.createElement('span');
    shell.className = 'shellIcon';
    shell.textContent = '🚀';

    // メイン: 表示名(書き換え)> zip内のプラグイン名 > ファイル名。サブ: ファイル名(重複時は省略)
    const label = document.createElement('label');
    const meta = zipMeta[z.name] || {};
    const main = aliases[z.name] || meta.pluginName || z.name;
    label.textContent = main;
    label.title = meta.description || z.name;
    if (main !== z.name) {
      const sub = document.createElement('span');
      sub.className = 'file';
      sub.textContent = z.name;
      label.appendChild(sub);
    }

    const boomMark = document.createElement('span');
    boomMark.className = 'boomMark';
    boomMark.textContent = '💥';

    const reload = document.createElement('button');
    reload.className = 'reload';
    reload.textContent = '🔄 再装填';
    reload.addEventListener('click', (e) => { e.stopPropagation(); refireOne(z); });

    const size = document.createElement('span');
    size.className = 'size';
    size.textContent = WPBI.fmtSize(z.size);

    const status = document.createElement('span');
    status.className = 'status';

    row.append(shell, label, boomMark, reload, size, status);
    row.addEventListener('click', () => {
      if (firing) return;
      if (selected.has(z.name)) selected.delete(z.name);
      else selected.add(z.name);
      row.classList.toggle('loaded', selected.has(z.name));
      syncRack();
    });
    list.appendChild(row);
  });
  syncRack();
}

/* ================= 弾倉ラック ================= */
const rackShells = new Map(); // zip 名 → ラック内の砲弾要素

function syncRack() {
  const rackSlots = $('rackSlots');
  // 追加
  for (const name of selected) {
    if (!rackShells.has(name)) {
      const s = document.createElement('span');
      s.className = 'rackShell';
      s.textContent = '🚀';
      rackSlots.appendChild(s);
      rackShells.set(name, s);
    }
  }
  // 削除
  for (const [name, s] of [...rackShells]) {
    if (!selected.has(name)) {
      rackShells.delete(name);
      s.classList.add('out');
      setTimeout(() => s.remove(), 350);
    }
  }
  const n = selected.size;
  $('ammoText').textContent = n === 0 ? '装填なし — 行をクリックして装填' : `装填: ${n}発`;
  $('ammoText').classList.toggle('empty', n === 0);
  $('fireSwitch').classList.toggle('disabled', n === 0 || firing);
  const vis = visibleEntries();
  $('selectAll').checked = vis.length > 0 && vis.every((z) => selected.has(z.name));
}

$('selectAll').addEventListener('change', (e) => {
  if (firing) return;
  const vis = visibleEntries();
  if (e.target.checked) vis.forEach((z) => selected.add(z.name));
  else vis.forEach((z) => selected.delete(z.name));
  renderList();
});
$('search').addEventListener('input', () => renderList());
$('refresh').addEventListener('click', () => listInternalZips());
$('openOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());

/* ================= 発射演出パーツ ================= */
function cannonFire() {
  const cannon = $('cannon');
  cannon.classList.remove('recoil'); void cannon.getBoundingClientRect(); cannon.classList.add('recoil');
  const puff = $('muzzlePuff');
  puff.classList.remove('go'); void puff.offsetWidth; puff.classList.add('go');
}

function flyShell(name) {
  const row = rowOf(name);
  if (!row) return;
  const s = document.createElement('span');
  s.className = 'shell';
  s.textContent = '📦';
  const r = row.getBoundingClientRect(), p = pop.getBoundingClientRect();
  s.style.top = (r.top - p.top + 8) + 'px';
  pop.appendChild(s);
  requestAnimationFrame(() => s.classList.add('go'));
  setTimeout(() => s.remove(), 700);
}

function spendRackShell(name) {
  const s = rackShells.get(name);
  if (!s) return;
  rackShells.delete(name);
  s.classList.add('spent');
  setTimeout(() => s.remove(), 400);
}

const COMBO = ['', '', 'DOUBLE!', 'TRIPLE!', 'QUAD!!', 'PENTA!!!', 'HEXA!!!'];
function comboPop(name) {
  streak++;
  const txt = COMBO[Math.min(streak, COMBO.length - 1)];
  if (!txt) return;
  const row = rowOf(name);
  if (!row) return;
  const c = document.createElement('span');
  c.className = 'comboPop';
  const r = row.getBoundingClientRect(), p = pop.getBoundingClientRect();
  c.style.top = (r.top - p.top + 4) + 'px';
  c.style.fontSize = (14 + Math.min(streak, 6) * 2) + 'px';
  c.textContent = txt;
  pop.appendChild(c);
  requestAnimationFrame(() => c.classList.add('go'));
  setTimeout(() => c.remove(), 1100);
}

function rowBoom(name) {
  const b = rowOf(name)?.querySelector('.boomMark');
  if (!b) return;
  b.classList.remove('go'); void b.offsetWidth; b.classList.add('go');
}

function boomFinale() {
  pop.classList.remove('shake'); void pop.offsetWidth; pop.classList.add('shake');
  for (let k = 0; k < 4; k++) {
    const b = document.createElement('span');
    b.className = 'bigBoom'; b.textContent = '💥';
    b.style.left = (15 + Math.random() * 70) + '%';
    b.style.top = (15 + Math.random() * 55) + '%';
    pop.appendChild(b);
    setTimeout(() => b.classList.add('go'), k * 120);
    setTimeout(() => b.remove(), 1300 + k * 120);
  }
  for (let k = 0; k < 3; k++) {
    const sm = document.createElement('span');
    sm.className = 'smoke'; sm.textContent = '💨';
    sm.style.left = (20 + Math.random() * 55) + '%';
    sm.style.top = (30 + Math.random() * 40) + '%';
    pop.appendChild(sm);
    setTimeout(() => sm.classList.add('go'), 500 + k * 250);
    setTimeout(() => sm.remove(), 3200 + k * 250);
  }
}

/* ================= 実インストール(1件) ================= */
async function installZip(z, opts) {
  const file = await z.getFile();
  const b64 = WPBI.bufToB64(await file.arrayBuffer());
  const [res] = await chrome.scripting.executeScript({
    target: { tabId: currentTab.id },
    func: WPBI.installOneInPage,
    args: [b64, z.name, opts],
  });
  return res.result;
}

// 発射1発分: 演出 + 実インストール
async function fireOne(z, opts) {
  const st = statusOf(z.name);
  const dispName = dispNameOf(z.name);
  rowOf(z.name)?.querySelector('.reload')?.classList.remove('on');
  st.textContent = '実行中…';
  st.className = 'status load';
  cannonFire();
  flyShell(z.name);
  spendRackShell(z.name);
  let r;
  try {
    r = await installZip(z, opts);
  } catch (e) {
    r = { ok: false, detail: e.message };
  }
  if (r.ok) {
    st.textContent = r.summary;
    st.className = 'status hit';
    rowBoom(z.name);
    comboPop(z.name);
    logLine(`✔ ${dispName}: ${r.detail}`);
  } else {
    streak = 0;
    st.textContent = '失敗';
    st.className = 'status dud';
    rowOf(z.name)?.querySelector('.reload')?.classList.add('on');
    logLine(`✘ ${dispName}: ${r.detail}`);
  }
  return r.ok;
}

/* ================= 戦果報告(爆発文字+レア演出) ================= */
const kaboomOverlay = $('kaboomOverlay');

// レア演出: 全弾命中時のみ発生。1/100 と 1/1000 の抽選
function rollRare() {
  const r = Math.random();
  if (r < 1 / 1000) return ['meteor', 'dragon', 'duck'][Math.floor(Math.random() * 3)];
  if (r < 1 / 100) return ['gold', 'cat', 'ufo', 'fireworks', 'rainbow', 'gnu', 'daimyo'][Math.floor(Math.random() * 7)];
  return null;
}

let reportGen = 0; // 再生の世代番号: 古い再生のタイマーが新しい再生を消さないようにする

function showReport(hits, duds, dudNames) {
  const gen = ++reportGen;
  // 前回の再生の残骸(レア演出の要素など)を掃除。固定要素(id付き)は残す
  [...kaboomOverlay.children].forEach((el) => { if (!el.id) el.remove(); });
  // この再生専用の生成関数: 世代が古くなっていたら画面に追加しない
  const kaboomSpawn = (cls, text, style = {}) => {
    const el = document.createElement('span');
    el.className = cls;
    el.textContent = text;
    Object.assign(el.style, style);
    if (gen === reportGen) kaboomOverlay.appendChild(el);
    return el;
  };
  const txt = $('kaboomText');
  const sub = $('kaboomSub');
  kaboomOverlay.classList.remove('on', 'warn', 'fail', 'gold', 'rainbow', 'long'); void kaboomOverlay.offsetWidth;
  let rare = null;
  if (duds === 0) {
    rare = rollRare();
    txt.textContent = '全弾命中!!';
    sub.textContent = `${hits} 件すべてインストール成功`;
  } else if (hits === 0) {
    txt.textContent = '全弾不発…';
    sub.textContent = `${duds} 件すべて失敗`;
    kaboomOverlay.classList.add('fail');
  } else {
    txt.textContent = '不発あり!';
    sub.textContent = `成功 ${hits} 件 / 失敗 ${duds} 件`;
    kaboomOverlay.classList.add('warn');
  }
  let dur = 1900;
  const cleanup = [];
  if (rare) kaboomOverlay.classList.add('long');
  if (rare === 'gold') {
    kaboomOverlay.classList.add('gold');
    txt.textContent = '超☆全弾命中!!';
    sub.textContent = '✨ 黄金の砲撃!(1/100)✨ ' + sub.textContent;
    cleanup.push(kaboomSpawn('flashGold go', ''));
    for (let i = 0; i < 50; i++) {
      cleanup.push(kaboomSpawn('promoConfetti', '', { left: Math.random() * 100 + '%',
        background: ['#ffd75e', '#ffc83c', '#fff3c4', '#b8860b'][i % 4],
        animation: `promoConfFall ${1.2 + Math.random()}s linear ${Math.random() * 2}s forwards` }));
    }
    dur = 4400;
  } else if (rare === 'rainbow') {
    kaboomOverlay.classList.add('rainbow');
    sub.textContent = '🌈 虹色の砲撃!(1/100)🌈 ' + sub.textContent;
    for (let i = 0; i < 60; i++) {
      cleanup.push(kaboomSpawn('promoConfetti', '', { left: Math.random() * 100 + '%',
        background: ['#ff5722', '#ffd75e', '#37d67a', '#6ab0f3', '#b06af3'][i % 5],
        animation: `promoConfFall ${1.2 + Math.random()}s linear ${Math.random() * 2}s forwards` }));
    }
    dur = 4400;
  } else if (rare === 'dragon') {
    txt.textContent = 'ドラゴン飛来!!';
    sub.textContent = `🐉 竜の祝福!(1/1000)🐉 ${hits} 件すべてインストール成功`;
    const sky = kaboomSpawn('meteorSky', '');
    requestAnimationFrame(() => sky.classList.add('go'));
    cleanup.push(sky);
    const heat = kaboomSpawn('heatPulse', '');
    requestAnimationFrame(() => heat.classList.add('go'));
    cleanup.push(heat);
    const dragon = kaboomSpawn('dragonEl', '');
    dragon.innerHTML = '<span class="dbody">🐉</span>';
    setTimeout(() => dragon.classList.add('go'), 300);
    cleanup.push(dragon);
    const w = pop.clientWidth, h = pop.clientHeight;
    for (let i = 0; i < 18; i++) {
      setTimeout(() => {
        const t = i / 17;
        const f = kaboomSpawn('flameDrop', '🔥', {
          left: (-50 + (w + 100) * t + Math.random() * 36) + 'px',
          top: (h * .24 + 50 + Math.random() * 40) + 'px',
          fontSize: (16 + Math.random() * 12) + 'px' });
        requestAnimationFrame(() => f.classList.add('go'));
        cleanup.push(f);
        if (i % 4 === 0) { pop.classList.remove('shake'); void pop.offsetWidth; pop.classList.add('shake'); }
      }, 450 + i * 185);
    }
    for (let i = 0; i < 14; i++) {
      setTimeout(() => {
        const e = kaboomSpawn('ember', '', {
          left: (20 + Math.random() * (w - 40)) + 'px',
          top: (h * .4 + Math.random() * h * .45) + 'px' });
        requestAnimationFrame(() => e.classList.add('go'));
        cleanup.push(e);
      }, 600 + Math.random() * 3400);
    }
    dur = 5400;
  } else if (rare === 'duck') {
    txt.textContent = 'カルガモ行進!!';
    sub.textContent = `🦆 ぴよぴよ護衛隊が通ります(1/1000)🐤 ${hits} 件すべてインストール成功`;
    const sky = kaboomSpawn('duckSky', '');
    requestAnimationFrame(() => sky.classList.add('go'));
    cleanup.push(sky);
    ['🦆', '🐤', '🐤', '🐤', '🐥'].forEach((bird, i) => {
      const d = kaboomSpawn('duckEl', '');
      d.innerHTML = `<span class="body" style="font-size:${i === 0 ? 34 : 20}px">${bird}</span>`;
      d.style.animationDelay = (i * .38) + 's';
      setTimeout(() => d.classList.add('go'), 200);
      cleanup.push(d);
    });
    [['ガアッ', 22, 900], ['ぴよ', 40, 1800], ['ぴよぴよ', 58, 2700], ['ぴよ…', 72, 3600]].forEach(([msg, xPct, delay]) => {
      setTimeout(() => {
        const q = kaboomSpawn('quack', msg, { left: xPct + '%', top: '38%' });
        requestAnimationFrame(() => q.classList.add('go'));
        cleanup.push(q);
      }, delay);
    });
    dur = 5600;
  } else if (rare === 'gnu') {
    txt.textContent = 'ヌーの川渡り!!';
    sub.textContent = `🦬 大移動の季節がやってきた(1/100)🌊 ${hits} 件すべてインストール成功`;
    const river = kaboomSpawn('riverBand', '');
    requestAnimationFrame(() => river.classList.add('go'));
    cleanup.push(river);
    for (let i = 0; i < 20; i++) {
      setTimeout(() => {
        const d = kaboomSpawn('gnuEl', '');
        d.innerHTML = `<span class="body" style="font-size:${30 + Math.random() * 18}px">🦬</span>`;
        d.style.top = (43 + Math.random() * 24) + '%';
        d.style.setProperty('--speed', (1.3 + Math.random() * .7) + 's');
        requestAnimationFrame(() => d.classList.add('go'));
        cleanup.push(d);
      }, 300 + i * 180);
    }
    for (let i = 0; i < 16; i++) {
      setTimeout(() => {
        const s = kaboomSpawn('splash', '💦', { left: (5 + Math.random() * 90) + '%', top: (46 + Math.random() * 22) + '%' });
        requestAnimationFrame(() => s.classList.add('go'));
        cleanup.push(s);
      }, 500 + Math.random() * 3600);
    }
    dur = 5400;
  } else if (rare === 'daimyo') {
    txt.textContent = '参勤交代!!';
    sub.textContent = `🏮 御一行様のお通りである(1/100)🏮 ${hits} 件すべてインストール成功`;
    const sky = kaboomSpawn('edoSky', '');
    requestAnimationFrame(() => sky.classList.add('go'));
    cleanup.push(sky);
    [['🏮', 24], ['🚶', 22], ['🚶', 22], ['🐴', 32], ['🚶', 22]].forEach(([member, size], i) => {
      const d = kaboomSpawn('daimyoEl', '');
      d.innerHTML = `<span class="body" style="font-size:${size}px">${member}</span>`;
      d.style.animationDelay = (i * .5) + 's';
      setTimeout(() => d.classList.add('go'), 200);
      cleanup.push(d);
    });
    [['下にー、下にー', 18, 1000], ['下にー', 42, 2300], ['ははーっ', 64, 3400], ['…お通りだ', 78, 4400]].forEach(([msg, xPct, delay]) => {
      setTimeout(() => {
        const q = kaboomSpawn('quack', msg, { left: xPct + '%', top: '38%' });
        requestAnimationFrame(() => q.classList.add('go'));
        cleanup.push(q);
      }, delay);
    });
    dur = 6000;
  } else if (rare === 'meteor') {
    txt.textContent = 'メテオ直撃!!';
    sub.textContent = `☄️ 天変地異クラスの砲撃!(1/1000)☄️ ${hits} 件すべてインストール成功`;
    const sky = kaboomSpawn('meteorSky', '');
    requestAnimationFrame(() => sky.classList.add('go'));
    cleanup.push(sky);
    for (let i = 0; i < 7; i++) {
      setTimeout(() => {
        const w = pop.clientWidth, h = pop.clientHeight;
        const ix = 30 + Math.random() * (w - 60);
        const iy = 60 + Math.random() * (h * .6);
        const m = kaboomSpawn('meteor', '', { left: ix + 'px', top: iy + 'px' });
        m.innerHTML = '<span class="trail"></span><span class="rock">🪨</span>';
        requestAnimationFrame(() => m.classList.add('go'));
        cleanup.push(m);
        setTimeout(() => {
          cleanup.push(kaboomSpawn('impactGlow go', '', { left: ix + 'px', top: iy + 'px' }));
          pop.classList.remove('shake'); void pop.offsetWidth; pop.classList.add('shake');
        }, 480);
      }, 300 + i * 520);
    }
    dur = 5200;
  } else if (rare === 'cat') {
    txt.textContent = 'にゃんこ砲!!';
    sub.textContent = `🐾 猫の帝国より祝電(1/100)🐾 ${hits} 件すべてインストール成功`;
    const jack = kaboomSpawn('catJack', '');
    const face = document.createElement('span');
    face.className = 'catFace';
    face.textContent = ['😸', '😻', '🙀'][Math.floor(Math.random() * 3)];
    jack.appendChild(face);
    requestAnimationFrame(() => jack.classList.add('go'));
    cleanup.push(jack);
    for (let i = 0; i < 18; i++) {
      const p = kaboomSpawn('pawFall', '🐾', { left: Math.random() * 96 + '%',
        fontSize: (13 + Math.random() * 12) + 'px' });
      setTimeout(() => p.classList.add('go'), Math.random() * 2600);
      cleanup.push(p);
    }
    dur = 5000;
  } else if (rare === 'ufo') {
    txt.textContent = '未確認砲撃物体!?';
    sub.textContent = `🛸 プラグインは回収された(1/100)🛸 ${hits} 件すべてインストール成功`;
    const dark = kaboomSpawn('ufoDark', ''); cleanup.push(dark);
    const scene = kaboomSpawn('ufoScene', '');
    scene.innerHTML = '<span class="ship">🛸</span><div class="beam"></div>';
    cleanup.push(scene);
    requestAnimationFrame(() => { dark.classList.add('go'); scene.classList.add('go'); });
    dur = 5600;
  } else if (rare === 'fireworks') {
    txt.textContent = '祝砲、打ち上げ!!';
    sub.textContent = `🎆 祝砲花火大会!(1/100)🎆 ${hits} 件すべてインストール成功`;
    const sky = kaboomSpawn('fwSky', '');
    requestAnimationFrame(() => sky.classList.add('go'));
    cleanup.push(sky);
    const FW_COLORS = ['#ffd75e', '#ff6b5e', '#37d67a', '#6ab0f3', '#b06af3', '#fff3c4'];
    for (let i = 0; i < 8; i++) {
      setTimeout(() => {
        const w = pop.clientWidth, h = pop.clientHeight;
        const x = 40 + Math.random() * (w - 80);
        const burstY = 60 + Math.random() * (h * .45);
        const r = kaboomSpawn('fwRocket', '', { left: x + 'px' });
        r.style.setProperty('--rise', -(h - burstY - 6) + 'px');
        requestAnimationFrame(() => r.classList.add('go'));
        cleanup.push(r);
        setTimeout(() => {
          cleanup.push(kaboomSpawn('fwFlash go', '', { left: x + 'px', top: burstY + 'px' }));
          const wrap = kaboomSpawn('fwBoomWrap', '', { left: x + 'px', top: burstY + 'px' });
          const color = FW_COLORS[i % FW_COLORS.length];
          const n = 14;
          for (let k = 0; k < n; k++) {
            const s = document.createElement('span');
            s.className = 'fwP';
            s.style.color = color;
            s.style.setProperty('--a', (k * 360 / n + Math.random() * 12) + 'deg');
            s.style.setProperty('--d', -(34 + Math.random() * 30) + 'px');
            wrap.appendChild(s);
            requestAnimationFrame(() => s.classList.add('go'));
          }
          cleanup.push(wrap);
        }, 650);
      }, 300 + i * 620);
    }
    dur = 6800;
  }
  txt.dataset.text = txt.textContent; // 背面ストローク用の複製テキスト
  // 失敗は消えない赤帯で残す(誤解防止)
  const fb = $('failBar');
  fb.classList.toggle('on', duds > 0);
  fb.textContent = duds > 0 ? `⚠ 未インストール: ${(dudNames || []).join(' / ')} — 行の「🔄 再装填」で撃ち直せます` : '';
  kaboomOverlay.classList.add('on');
  setTimeout(() => {
    if (gen !== reportGen) return; // すでに新しい再生が始まっていたら触らない
    kaboomOverlay.classList.remove('on');
    cleanup.forEach((el) => el.remove());
    flushPromo();
  }, dur);
}

/* ================= 称号(累計は chrome.storage.sync に保存) ================= */
function renderRank() {
  const { cur, next } = WPBI.rankOf(totalInstalls);
  $('rankIcon').textContent = cur.icon;
  $('rankName').textContent = cur.name;
  if (next) {
    $('rankFill').style.width = ((totalInstalls - cur.at) / (next.at - cur.at) * 100) + '%';
    $('rankNext').textContent = `${totalInstalls.toLocaleString()} / ${next.at.toLocaleString()}件(次: ${next.name})`;
  } else {
    $('rankFill').style.width = '100%';
    $('rankNext').textContent = `${totalInstalls.toLocaleString()}件・最高位`;
  }
}

// 成功件数を累計へ加算(保存は1回)。昇進していればセレモニーを予約
async function addInstalls(n) {
  if (n <= 0) return;
  const before = WPBI.rankOf(totalInstalls).cur;
  totalInstalls = await WPBI.addTotalInstalls(n);
  const after = WPBI.rankOf(totalInstalls).cur;
  renderRank();
  const foot = $('rankFoot');
  foot.classList.remove('up'); void foot.offsetWidth; foot.classList.add('up');
  if (after !== before) pendingPromo = { from: before, to: after };
}

/* ================= 昇進セレモニー ================= */
const promoOverlay = $('promoOverlay');
const TIER_FX = [
  { title: '昇 進',   confetti: 0,  colors: ['#aab2bd'],                                   fw: 0,  quake: false, flash: false, bolts: 0 },
  { title: '昇 進',   confetti: 12, colors: ['#d59a63', '#b0713a', '#e8c49a'],             fw: 0,  quake: false, flash: false, bolts: 0 },
  { title: '昇 進',   confetti: 20, colors: ['#e8eef7', '#b8c4d6', '#ffffff'],             fw: 0,  quake: false, flash: false, bolts: 0 },
  { title: '昇 進',   confetti: 30, colors: ['#ffd75e', '#ffb020', '#ff9d2f', '#fff3c4'],  fw: 3,  quake: false, flash: false, bolts: 0 },
  { title: '昇 進',   confetti: 40, colors: ['#ffd75e', '#ffb020', '#ff9d2f', '#fff3c4'],  fw: 5,  quake: true,  flash: false, bolts: 0 },
  { title: '大 昇 進', confetti: 50, colors: ['#ff5722', '#ffd75e', '#ff9d2f', '#fff3c4'], fw: 8,  quake: true,  flash: false, bolts: 0 },
  { title: '大 昇 進', confetti: 65, colors: ['#ffd75e', '#e8eef7', '#fff3c4', '#ffffff'], fw: 10, quake: true,  flash: true,  bolts: 0 },
  { title: '神 昇 格', confetti: 90, colors: ['#ff5722', '#ffd75e', '#37d67a', '#6ab0f3', '#b06af3'], fw: 14, quake: true, flash: true, bolts: 6 },
];

function flushPromo() {
  if (!pendingPromo) return;
  const { from, to } = pendingPromo;
  pendingPromo = null;
  const tier = to.tier ?? 3;
  const fx = TIER_FX[tier];
  const card = promoOverlay.querySelector('.promoCard');
  card.className = 'promoCard t' + tier;
  $('promoTitle').textContent = fx.title;
  $('promoIcon').textContent = to.icon;
  $('promoFrom').textContent = from.name;
  $('promoTo').textContent = to.name;
  $('promoSub').textContent = `累計 ${totalInstalls.toLocaleString()} 件のインストールを達成`;
  promoOverlay.classList.add('on');
  if (fx.flash) {
    const f = document.createElement('div');
    f.className = 'flashWhite go';
    promoOverlay.appendChild(f);
    setTimeout(() => f.remove(), 600);
  }
  if (fx.quake) {
    promoOverlay.classList.remove('quake'); void promoOverlay.offsetWidth;
    setTimeout(() => promoOverlay.classList.add('quake'), 350);
    setTimeout(() => promoOverlay.classList.remove('quake'), 900);
  }
  for (let i = 0; i < fx.confetti; i++) {
    const c = document.createElement('span');
    c.className = 'promoConfetti';
    c.style.left = Math.random() * 100 + '%';
    c.style.background = fx.colors[i % fx.colors.length];
    c.style.animation = `promoConfFall ${1.2 + Math.random()}s linear ${Math.random() * .8}s forwards`;
    promoOverlay.appendChild(c);
    setTimeout(() => c.remove(), 3000);
  }
  for (let i = 0; i < fx.fw; i++) {
    const w = document.createElement('span');
    w.className = 'fw'; w.textContent = ['🎆', '🎇', '✨'][i % 3];
    w.style.left = (5 + Math.random() * 90) + '%';
    w.style.top = (5 + Math.random() * 80) + '%';
    promoOverlay.appendChild(w);
    setTimeout(() => w.classList.add('go'), 200 + i * 180);
    setTimeout(() => w.remove(), 1600 + i * 180);
  }
  for (let i = 0; i < fx.bolts; i++) {
    const b = document.createElement('span');
    b.className = 'bolt'; b.textContent = '⚡';
    b.style.left = (10 + Math.random() * 80) + '%';
    b.style.top = (5 + Math.random() * 70) + '%';
    promoOverlay.appendChild(b);
    setTimeout(() => b.classList.add('go'), i * 260);
    setTimeout(() => b.remove(), 700 + i * 260);
  }
}

$('promoClose').addEventListener('click', () => {
  promoOverlay.classList.remove('on');
  // 拝命した瞬間に新しい階級帯のテーマへ切り替わる
  applyTheme(WPBI.rankOf(totalInstalls).cur.tier ?? 0);
});

/* ================= 階級ティアテーマ ================= */
// 階級帯ごとの絵文字透かし壁紙(t0/t1 は無し)
const TIER_WALLS = { 2: ['⭐', '🗡️'], 3: ['🌟', '🏵️'], 4: ['🏅', '🫡'], 5: ['🎗️', '🔥'], 6: ['👑', '⚜️'], 7: ['🔱', '✨'] };

function emojiWall(e1, e2) {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='84' height='84'>` +
    `<text x='8' y='30' font-size='20'>${e1}</text>` +
    `<text x='50' y='72' font-size='14'>${e2}</text></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

function applyTheme(tier) {
  pop.classList.remove('tv0', 'tv1', 'tv2', 'tv3', 'tv4', 'tv5', 'tv6', 'tv7');
  pop.classList.add('themed', 'tv' + tier);
  const wall = TIER_WALLS[tier];
  if (wall) pop.style.setProperty('--wall', emojiWall(wall[0], wall[1]));
  else pop.style.removeProperty('--wall');
}

/* ================= 発射シーケンス ================= */
$('switchCover').addEventListener('click', async () => {
  if (firing) return;
  const targets = zipEntries.filter((z) => selected.has(z.name));
  if (!targets.length) return;
  if (!(await checkTab())) return;
  firing = true;
  streak = 0;
  showNotice('');
  $('failBar').classList.remove('on');
  const opts = { overwrite: $('optOverwrite').checked, activate: $('optActivate').checked };
  const fireSwitch = $('fireSwitch');
  const switchBtn = $('switchBtn');
  const fuse = $('fuse'), burn = $('fuseBurn'), spark = $('spark');
  fireSwitch.classList.add('open');
  await sleep(420);
  switchBtn.classList.add('pressed');
  await sleep(260);
  fuse.classList.add('on');
  let hits = 0, duds = 0;
  const dudNames = [];
  for (let i = 0; i < targets.length; i++) {
    const pct = ((i + 1) / targets.length) * 100;
    burn.style.width = pct + '%';
    spark.style.left = pct + '%';
    if (await fireOne(targets[i], opts)) hits++;
    else { duds++; dudNames.push(dispNameOf(targets[i].name)); }
    $('ammoText').textContent = `装填: ${targets.length - i - 1}発`;
  }
  fuse.classList.remove('on'); burn.style.width = '0%'; spark.style.left = '0%';
  logLine(`完了: 成功 ${hits} / 失敗 ${duds}`);
  await addInstalls(hits); // 累計を保存(昇進チェック込み)
  boomFinale();
  await sleep(900);
  showReport(hits, duds, dudNames);
  switchBtn.classList.remove('pressed');
  await sleep(300);
  fireSwitch.classList.remove('open');
  // 撃った弾は装填解除
  targets.forEach((z) => selected.delete(z.name));
  document.querySelectorAll('.zipItem.loaded').forEach((row) => {
    if (!selected.has(row.dataset.name)) row.classList.remove('loaded');
  });
  firing = false;
  syncRack();
});

/* ================= 再装填(1発だけ撃ち直し) ================= */
async function refireOne(z) {
  if (firing) return;
  if (!(await checkTab())) return;
  firing = true;
  const opts = { overwrite: $('optOverwrite').checked, activate: $('optActivate').checked };
  // ラックに一瞬だけ弾を戻してから撃つ
  selected.add(z.name);
  rowOf(z.name)?.classList.add('loaded');
  syncRack();
  await sleep(500);
  const fuse = $('fuse'), burn = $('fuseBurn'), spark = $('spark');
  fuse.classList.add('on'); burn.style.width = '100%'; spark.style.left = '100%';
  const ok = await fireOne(z, opts);
  fuse.classList.remove('on'); burn.style.width = '0%'; spark.style.left = '0%';
  const rows = [...document.querySelectorAll('.zipItem')];
  const hits = rows.filter((r) => r.querySelector('.status').classList.contains('hit')).length;
  const dudRows = rows.filter((r) => r.querySelector('.status').classList.contains('dud'));
  logLine(`完了: 成功 ${hits} / 失敗 ${dudRows.length}`);
  if (ok) await addInstalls(1);
  boomFinale();
  await sleep(900);
  showReport(hits, dudRows.length, dudRows.map((r) => dispNameOf(r.dataset.name)));
  selected.delete(z.name);
  rowOf(z.name)?.classList.remove('loaded');
  firing = false;
  syncRack();
}

/* ================= 初期化 ================= */
(async () => {
  await loadPrefs();
  totalInstalls = await WPBI.getTotalInstalls();
  renderRank();
  applyTheme(WPBI.rankOf(totalInstalls).cur.tier ?? 0); // 前回の階級テーマで開く
  await checkTab();
  await listInternalZips();
})();
