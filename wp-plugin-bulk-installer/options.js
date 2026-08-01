const DEFAULT_SETTINGS = { defSelectAll: false, defOverwrite: true, defActivate: true };
const $ = (id) => document.getElementById(id);

function flashSaved() {
  const el = $('saved');
  el.style.visibility = 'visible';
  clearTimeout(flashSaved._t);
  flashSaved._t = setTimeout(() => (el.style.visibility = 'hidden'), 1200);
}

// ===== スキン解放ギミック(sync: PC間で同期) =====
// 初期状態ではスキン欄を隠し、ページ下の爆弾スイッチを押すと解放される。
// 既に cannon を使っている(=過去に解放済み or 旧バージョン利用者)なら最初から表示。
async function initSkinUnlock() {
  const { skin = 'simple', skinUnlocked = false } = await chrome.storage.sync.get(['skin', 'skinUnlocked']);
  if (skinUnlocked || skin !== 'simple') {
    $('skinCard').style.display = '';
    return;
  }
  $('bombCard').style.display = '';
  $('bombCover').addEventListener('click', () => $('bombSwitchBox').classList.add('open'));
  $('bombBtn').addEventListener('click', () => $('bombDialog').classList.add('show'));
  $('bombNo').addEventListener('click', () => $('bombDialog').classList.remove('show'));
  $('bombDialog').addEventListener('click', (e) => {
    if (e.target === $('bombDialog')) $('bombDialog').classList.remove('show');
  });
  $('bombYes').addEventListener('click', async () => {
    $('bombDialog').classList.remove('show');
    $('bombBtn').classList.add('pressed');
    await chrome.storage.sync.set({ skinUnlocked: true });
    setTimeout(playBoom, 250);
  });
}

function playBoom() {
  const ov = $('boomOverlay');
  // 爆発の中心をスイッチの位置(画面上の見た目の位置)に合わせる
  const r = $('bombSwitchBox').getBoundingClientRect();
  ov.style.setProperty('--cx', (r.left + r.width / 2) + 'px');
  ov.style.setProperty('--cy', (r.top + r.height / 2) + 'px');
  ov.classList.add('show');
  document.body.classList.add('shake');
  // 破片パーティクルを放射状に飛ばす
  const pieces = ['🔥', '✦', '💥', '★', '·'];
  for (let i = 0; i < 24; i++) {
    const p = document.createElement('span');
    p.className = 'boomP';
    p.textContent = pieces[i % pieces.length];
    const ang = (i / 24) * Math.PI * 2 + Math.random() * 0.3;
    const dist = 120 + Math.random() * 240;
    p.style.setProperty('--dx', Math.cos(ang) * dist + 'px');
    p.style.setProperty('--dy', Math.sin(ang) * dist + 'px');
    ov.appendChild(p);
  }
  setTimeout(() => {
    ov.classList.remove('show');
    document.body.classList.remove('shake');
    ov.querySelectorAll('.boomP').forEach((el) => el.remove());
    $('bombCard').style.display = 'none';
    const card = $('skinCard');
    card.style.display = '';
    card.classList.add('reveal');
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, 1150);
}

// ===== スキン選択(sync: PC間で同期) =====
async function loadSkin() {
  const { skin = 'simple' } = await chrome.storage.sync.get('skin');
  const radios = document.querySelectorAll('input[name=skin]');
  for (const r of radios) {
    r.checked = r.value === skin;
    r.addEventListener('change', async () => {
      if (!r.checked) return;
      await chrome.storage.sync.set({ skin: r.value });
      flashSaved();
    });
  }
}

// ===== デフォルト設定 =====
async function loadSettings() {
  const { settings = {} } = await chrome.storage.local.get('settings');
  const s = { ...DEFAULT_SETTINGS, ...settings };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    const cb = $(key);
    cb.checked = s[key];
    cb.addEventListener('change', async () => {
      const { settings = {} } = await chrome.storage.local.get('settings');
      settings[key] = cb.checked;
      await chrome.storage.local.set({ settings });
      flashSaved();
    });
  }
}

// ===== タグの作成・削除 =====
async function loadTagList() {
  const { tagList = [] } = await chrome.storage.local.get('tagList');
  const box = $('tagListBox');
  box.innerHTML = '';
  if (!tagList.length) {
    box.innerHTML = '<span style="color:#787c82;font-size:12px;">まだタグがありません。上の欄から追加してください。</span>';
    return;
  }
  for (const tag of tagList) {
    const chip = document.createElement('span');
    chip.className = 'tagChip';
    chip.textContent = tag;
    const del = document.createElement('button');
    del.textContent = '✕';
    del.title = 'タグを削除(zip への割り当ても外れます)';
    del.addEventListener('click', async () => {
      const { tagList = [], tags = {} } = await chrome.storage.local.get(['tagList', 'tags']);
      const newList = tagList.filter((t) => t !== tag);
      for (const file of Object.keys(tags)) {
        tags[file] = tags[file].filter((t) => t !== tag);
        if (!tags[file].length) delete tags[file];
      }
      await chrome.storage.local.set({ tagList: newList, tags });
      flashSaved();
      loadTagList();
      renderZipTable();
    });
    chip.appendChild(del);
    box.appendChild(chip);
  }
}

async function addTag() {
  const input = $('newTag');
  const tag = input.value.trim();
  if (!tag) return;
  const { tagList = [] } = await chrome.storage.local.get('tagList');
  if (!tagList.includes(tag)) {
    tagList.push(tag);
    await chrome.storage.local.set({ tagList });
    flashSaved();
  }
  input.value = '';
  loadTagList();
  renderZipTable();
}

$('addTag').addEventListener('click', addTag);
$('newTag').addEventListener('keydown', (e) => { if (e.key === 'Enter') addTag(); });

// ===== zip 一覧の取得(拡張内 plugins/) =====
function getInternalPluginsDir() {
  return new Promise((res) => {
    chrome.runtime.getPackageDirectoryEntry((root) => {
      root.getDirectory('plugins', {}, (dir) => res(dir), () => res(null));
    });
  });
}

function readAllEntries(dir) {
  return new Promise((res, rej) => {
    const reader = dir.createReader();
    const all = [];
    (function next() {
      reader.readEntries((entries) => {
        if (!entries.length) return res(all);
        all.push(...entries);
        next();
      }, rej);
    })();
  });
}

let zipFiles = []; // {name, size}

async function loadZips() {
  zipFiles = [];
  const internal = await getInternalPluginsDir();
  if (internal) {
    for (const entry of await readAllEntries(internal)) {
      if (entry.isFile && entry.name.toLowerCase().endsWith('.zip')) {
        const file = await new Promise((res, rej) => entry.file(res, rej));
        zipFiles.push({ name: entry.name, size: file.size });
      }
    }
  }
  zipFiles.sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  renderZipTable();
}

// ===== plugins フォルダのパス表示・コピー =====
// 拡張は自身のディスク上のパスを取得できないため、既定値を保存しつつ編集可能にする
const DEFAULT_PLUGINS_PATH = 'C:\\Users\\(ユーザー名)\\…\\wp-plugin-bulk-installer\\plugins';

async function initPathRow() {
  const { pluginsPath } = await chrome.storage.local.get('pluginsPath');
  const input = $('pluginsPath');
  input.value = pluginsPath || DEFAULT_PLUGINS_PATH;
  input.addEventListener('change', async () => {
    await chrome.storage.local.set({ pluginsPath: input.value.trim() });
    flashSaved();
  });
  $('copyPath').addEventListener('click', async () => {
    await navigator.clipboard.writeText(input.value.trim());
    const btn = $('copyPath');
    const orig = btn.textContent;
    btn.textContent = '✓ コピーしました';
    setTimeout(() => (btn.textContent = orig), 1200);
  });
}
initPathRow();

function fmtSize(n) {
  if (n > 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
  return Math.max(1, Math.round(n / 1024)) + ' KB';
}

// ===== 表示名 + タグチェックボックスの表 =====
async function renderZipTable() {
  const { aliases = {}, tags = {}, tagList = [] } = await chrome.storage.local.get(['aliases', 'tags', 'tagList']);
  const table = $('zipTable');
  const empty = $('zipEmpty');
  const body = $('zipBody');
  body.innerHTML = '';
  table.style.display = zipFiles.length ? '' : 'none';
  empty.style.display = zipFiles.length ? 'none' : '';
  for (const z of zipFiles) {
    const tr = document.createElement('tr');

    const tdFile = document.createElement('td');
    tdFile.className = 'file';
    tdFile.title = z.name;
    tdFile.textContent = z.name;
    const size = document.createElement('span');
    size.className = 'size';
    size.textContent = fmtSize(z.size);
    tdFile.appendChild(size);

    const tdAlias = document.createElement('td');
    const aliasIn = document.createElement('input');
    aliasIn.type = 'text';
    aliasIn.placeholder = '(ファイル名のまま)';
    aliasIn.value = aliases[z.name] || '';
    aliasIn.addEventListener('change', async () => {
      const { aliases = {} } = await chrome.storage.local.get('aliases');
      if (aliasIn.value.trim()) aliases[z.name] = aliasIn.value.trim();
      else delete aliases[z.name];
      await chrome.storage.local.set({ aliases });
      flashSaved();
    });
    tdAlias.appendChild(aliasIn);

    const tdTags = document.createElement('td');
    tdTags.className = 'tagCell';
    if (!tagList.length) {
      tdTags.innerHTML = '<span style="color:#a7aaad;">(タグ未作成)</span>';
    }
    for (const tag of tagList) {
      const label = document.createElement('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = (tags[z.name] || []).includes(tag);
      cb.addEventListener('change', async () => {
        const { tags = {} } = await chrome.storage.local.get('tags');
        const cur = tags[z.name] || [];
        if (cb.checked) { if (!cur.includes(tag)) tags[z.name] = [...cur, tag]; }
        else {
          tags[z.name] = cur.filter((t) => t !== tag);
          if (!tags[z.name].length) delete tags[z.name];
        }
        await chrome.storage.local.set({ tags });
        flashSaved();
      });
      label.append(cb, document.createTextNode(tag));
      tdTags.appendChild(label);
    }

    tr.append(tdFile, tdAlias, tdTags);
    body.appendChild(tr);
  }
}

$('reload').addEventListener('click', loadZips);

initSkinUnlock();
loadSkin();
loadSettings();
loadTagList();
loadZips();
