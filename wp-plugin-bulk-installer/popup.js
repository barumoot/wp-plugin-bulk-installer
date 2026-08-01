const $ = (id) => document.getElementById(id);
let zipEntries = []; // {name, size, getFile}
let selected = new Set(); // 選択中の zip ファイル名(絞り込み・検索をまたいで保持)
let currentTab = null;
let settings = { defSelectAll: false, defOverwrite: true, defActivate: true };
let aliases = {}; // { "ファイル名.zip": "表示名" }
let tags = {};     // { "ファイル名.zip": ["タグ1", "タグ2"] }
let tagList = [];  // 定義済みタグ(オプションで管理)
let activeTag = null; // 絞り込み中のタグ(null = すべて)
let zipMeta = {};  // { "ファイル名.zip": {size, pluginName, description} } — zip内ヘッダーのキャッシュ

// 一覧の zip のヘッダー情報をキャッシュ込みで揃える(抽出処理は common.js)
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
  // フォルダから消えた zip のキャッシュを掃除
  const names = new Set(zipEntries.map((z) => z.name));
  for (const key of Object.keys(zipMeta)) {
    if (!names.has(key)) { delete zipMeta[key]; changed = true; }
  }
  if (changed) {
    await chrome.storage.local.set({ zipMeta });
    renderList();
  }
}

async function loadPrefs() {
  const data = await chrome.storage.local.get(['settings', 'aliases', 'tags', 'tagList']);
  settings = { ...settings, ...(data.settings || {}) };
  aliases = data.aliases || {};
  tags = data.tags || {};
  tagList = data.tagList || [];
  $('optOverwrite').checked = settings.defOverwrite;
  $('optActivate').checked = settings.defActivate;
}

function renderTagChips() {
  const box = $('tagFilter');
  box.innerHTML = '';
  // 定義済みタグ + 実際に付いているタグ(定義から消された残りも見えるように)
  const all = [...new Set([...tagList, ...zipEntries.flatMap((z) => tags[z.name] || [])])];
  if (activeTag && !all.includes(activeTag)) activeTag = null;
  if (all.length === 0) return;
  const make = (label, value) => {
    const chip = document.createElement('button');
    chip.className = 'chip' + ((activeTag === value) ? ' on' : '');
    chip.textContent = label;
    chip.title = value ? `「${value}」タグの zip だけ表示` : 'すべて表示';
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

function logLine(msg) {
  $('log').textContent += msg + '\n';
  $('log').scrollTop = $('log').scrollHeight;
}

function showNotice(msg) {
  $('notice').textContent = msg;
  $('notice').style.display = msg ? 'block' : 'none';
}

// ===== 対象タブ(wp-admin)の確認 =====
async function checkTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTab = tab;
  const url = tab?.url || '';
  const m = url.match(/^(https?:\/\/[^/]+(?:\/.*?)?)\/wp-admin\//);
  if (m) {
    $('site').textContent = 'インストール先: ' + m[1];
    return true;
  }
  $('site').textContent = '';
  showNotice('WordPress 管理画面(/wp-admin/)のタブで開いてください。');
  return false;
}

// ===== 拡張内 plugins/ フォルダ(あれば自動使用) =====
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
  // 設定「全選択を ON にする」は初回読み込み時のみ適用
  if (settings.defSelectAll && !listInternalZips._initialized) {
    zipEntries.forEach((z) => selected.add(z.name));
  }
  listInternalZips._initialized = true;
  // フォルダから消えた zip を選択から外す
  const names = new Set(zipEntries.map((z) => z.name));
  selected.forEach((n) => { if (!names.has(n)) selected.delete(n); });
  renderList();
  enrichMeta();
  return true;
}

// 現在の絞り込み(タグ+検索)で表示される zip を返す
function visibleEntries() {
  const terms = $('search').value.toLowerCase().split(/\s+/).filter(Boolean);
  return zipEntries.map((z, i) => ({ z, i })).filter(({ z }) => {
    if (activeTag && !(tags[z.name] || []).includes(activeTag)) return false;
    if (terms.length) {
      const meta = zipMeta[z.name] || {};
      const haystack = [aliases[z.name] || '', z.name, meta.pluginName || '', meta.description || ''].join(' ').toLowerCase();
      if (!terms.every((t) => haystack.includes(t))) return false;
    }
    return true;
  });
}

// 全選択チェックの表示と実行ボタンの状態を選択内容に同期する
function updateControls() {
  const vis = visibleEntries();
  const visSelected = vis.filter(({ z }) => selected.has(z.name)).length;
  const sa = $('selectAll');
  sa.checked = vis.length > 0 && visSelected === vis.length;
  sa.indeterminate = visSelected > 0 && visSelected < vis.length;
  const btn = $('install');
  btn.disabled = selected.size === 0;
  btn.textContent = selected.size ? `インストール実行 (${selected.size})` : 'インストール実行';
}

function renderList() {
  renderTagChips();
  const list = $('zipList');
  list.innerHTML = '';
  visibleEntries().forEach(({ z, i }) => {
    const row = document.createElement('div');
    row.className = 'zipItem';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.dataset.i = i;
    cb.id = 'zip' + i;
    cb.checked = selected.has(z.name);
    cb.addEventListener('change', () => {
      if (cb.checked) selected.add(z.name);
      else selected.delete(z.name);
      updateControls();
    });

    // メイン: 表示名(書き換え)> zip内のプラグイン名 > ファイル名。サブ: ファイル名(重複時は省略)
    const label = document.createElement('label');
    label.htmlFor = 'zip' + i;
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

    const size = document.createElement('span');
    size.className = 'size';
    size.textContent = WPBI.fmtSize(z.size);

    const status = document.createElement('span');
    status.className = 'status';
    status.id = 'st' + i;

    row.append(cb, label, size, status);
    list.appendChild(row);
  });
  updateControls();
}

$('refresh').addEventListener('click', () => listInternalZips());

$('search').addEventListener('input', () => renderList());

// 全選択 = いま表示されている zip だけを対象に選択/解除(非表示の選択は維持)
$('selectAll').addEventListener('change', (e) => {
  const vis = visibleEntries();
  if (e.target.checked) vis.forEach(({ z }) => selected.add(z.name));
  else vis.forEach(({ z }) => selected.delete(z.name));
  renderList();
});

// ===== インストール実行 =====
$('install').addEventListener('click', async () => {
  if (!(await checkTab())) return;
  // 対象は選択中の全 zip(絞り込みで非表示のものも含む — ボタンの件数表示と一致)
  const targets = zipEntries.map((z, i) => ({ z, i })).filter(({ z }) => selected.has(z.name));
  if (targets.length === 0) return;
  $('install').disabled = true;
  const opts = { overwrite: $('optOverwrite').checked, activate: $('optActivate').checked };
  let ok = 0, ng = 0;
  for (const { z, i } of targets) {
    const st = $('st' + i) || { set textContent(v) {}, set className(v) {} }; // 非表示行は表示更新なし
    st.textContent = '実行中…';
    st.className = 'status run';
    try {
      const file = await z.getFile();
      const b64 = WPBI.bufToB64(await file.arrayBuffer());
      const [res] = await chrome.scripting.executeScript({
        target: { tabId: currentTab.id },
        func: WPBI.installOneInPage,
        args: [b64, z.name, opts],
      });
      const r = res.result;
      if (r.ok) {
        ok++;
        st.textContent = r.summary;
        st.className = 'status ok';
        logLine(`✔ ${z.name}: ${r.detail}`);
      } else {
        ng++;
        st.textContent = '失敗';
        st.className = 'status err';
        logLine(`✘ ${z.name}: ${r.detail}`);
      }
    } catch (e) {
      ng++;
      st.textContent = '失敗';
      st.className = 'status err';
      logLine(`✘ ${z.name}: ${e.message}`);
    }
  }
  logLine(`完了: 成功 ${ok} / 失敗 ${ng}`);
  // 累計は常に記録(シンプルスキンでは表示しないが、砲撃スキンの階級として育つ)
  if (ok > 0) await WPBI.addTotalInstalls(ok);
  updateControls();
});

// ===== 初期化 =====
$('openOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());

(async () => {
  // 砲撃キャノンスキンが選択されていれば専用ポップアップへ切り替え
  if ((await WPBI.getSkin()) === 'cannon') {
    location.replace('popup-cannon.html');
    return;
  }
  await loadPrefs();
  await checkTab();
  await listInternalZips();
})();
