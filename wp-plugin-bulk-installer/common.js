// 共通モジュール — simple / cannon 両スキンから読み込む
const WPBI = {};

// ===== スキン設定(sync: PC間で同期) =====
WPBI.getSkin = async () => (await chrome.storage.sync.get({ skin: 'simple' })).skin;

// ===== 累計インストール数(sync: 階級の元データ) =====
WPBI.getTotalInstalls = async () =>
  (await chrome.storage.sync.get({ totalInstalls: 0 })).totalInstalls;

// n 件加算して新しい累計を返す(1回の実行につき1回だけ呼ぶ)
WPBI.addTotalInstalls = async (n) => {
  const total = (await WPBI.getTotalInstalls()) + n;
  await chrome.storage.sync.set({ totalInstalls: total });
  return total;
};

// ===== 階級(砲撃スキンで表示。累計は常に記録される) =====
// tier: 演出・テーマの派手さ段階(0=控えめ 〜 7=最大)
// 最初の昇進は20件。以降も同程度のペース感で段階的に間隔が広がる
WPBI.RANKS = [
  { at: 0,     icon: '🔰', name: '新兵',     tier: 0 },
  { at: 20,    icon: '🎖️', name: '二等砲兵', tier: 0 },
  { at: 45,    icon: '🎖️', name: '一等砲兵', tier: 0 },
  { at: 75,    icon: '🎖️', name: '上等砲兵', tier: 0 },
  { at: 110,   icon: '🪖', name: '砲兵伍長', tier: 1 },
  { at: 160,   icon: '🪖', name: '砲兵軍曹', tier: 1 },
  { at: 220,   icon: '🪖', name: '砲兵曹長', tier: 1 },
  { at: 300,   icon: '⭐', name: '砲兵少尉', tier: 2 },
  { at: 400,   icon: '⭐', name: '砲兵中尉', tier: 2 },
  { at: 520,   icon: '⭐', name: '砲兵大尉', tier: 2 },
  { at: 670,   icon: '🌟', name: '砲兵少佐', tier: 3 },
  { at: 850,   icon: '🌟', name: '砲兵中佐', tier: 3 },
  { at: 1100,  icon: '🌟', name: '砲兵大佐', tier: 3 },
  { at: 1400,  icon: '🏅', name: '准将',     tier: 4 },
  { at: 1800,  icon: '🏅', name: '少将',     tier: 4 },
  { at: 2300,  icon: '🏅', name: '中将',     tier: 4 },
  { at: 3200,  icon: '🎗️', name: '大将',     tier: 5 },
  { at: 4800,  icon: '👑', name: '砲兵元帥', tier: 6 },
  { at: 7000,  icon: '👑', name: '大元帥',   tier: 6 },
  { at: 10000, icon: '🔱', name: '砲神',     tier: 7 },
];

WPBI.rankOf = (n) => {
  let cur = WPBI.RANKS[0], next = null;
  for (const r of WPBI.RANKS) { if (n >= r.at) cur = r; else { next = r; break; } }
  return { cur, next };
};

// ===== 表示ユーティリティ =====
WPBI.fmtSize = (n) => {
  if (n > 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
  return Math.max(1, Math.round(n / 1024)) + ' KB';
};

WPBI.bufToB64 = (buf) => {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
};

// ===== 拡張内 plugins/ フォルダ =====
WPBI.getInternalPluginsDir = () =>
  new Promise((res) => {
    chrome.runtime.getPackageDirectoryEntry((root) => {
      root.getDirectory('plugins', {}, (dir) => res(dir), () => res(null));
    });
  });

WPBI.readAllEntries = (dir) =>
  new Promise((res, rej) => {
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

WPBI.entryToFile = (entry) => new Promise((res, rej) => entry.file(res, rej));

// ===== zip 一覧(拡張内 plugins/) =====
// 戻り値: { source: 'internal'|'none', zips: [{name,size,getFile}] }
WPBI.listZips = async () => {
  const dir = await WPBI.getInternalPluginsDir();
  if (!dir) return { source: 'none', zips: [] };
  const zips = [];
  for (const entry of await WPBI.readAllEntries(dir)) {
    if (entry.isFile && entry.name.toLowerCase().endsWith('.zip')) {
      const file = await WPBI.entryToFile(entry);
      zips.push({ name: entry.name, size: file.size, getFile: () => WPBI.entryToFile(entry) });
    }
  }
  zips.sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  return { source: 'internal', zips };
};

// ===== ポップアップのショートカットボタン(設定ページで登録) =====
// shortcutPath: 入力パスをコピーする 📁 ボタン / shortcutLink: {url, icon} URLを開くボタン
// icon は絵文字、または下記の画像キー(Google ドライブ・Notion 等のロゴ)
WPBI.SHORTCUT_ICON_IMGS = {
  drive: 'icons/shortcut-drive.png',
  notion: 'icons/shortcut-notion.png',
};

WPBI.setShortcutIcon = (el, icon) => {
  const src = WPBI.SHORTCUT_ICON_IMGS[icon];
  if (src) {
    el.textContent = '';
    const img = document.createElement('img');
    img.src = src;
    img.alt = icon;
    img.style.cssText = 'width:15px; height:15px; vertical-align:-2px;';
    el.appendChild(img);
  } else {
    el.textContent = icon;
  }
};
WPBI.addShortcutButtons = async (beforeEl, btnClass) => {
  const { shortcutPath = '', shortcutLink = null } = await chrome.storage.local.get(['shortcutPath', 'shortcutLink']);
  const parent = beforeEl.parentElement;
  if (shortcutPath) {
    const b = document.createElement('button');
    b.className = btnClass;
    b.textContent = '📁';
    b.title = 'パスをコピー: ' + shortcutPath;
    b.addEventListener('click', async () => {
      await navigator.clipboard.writeText(shortcutPath);
      b.textContent = '✓';
      setTimeout(() => (b.textContent = '📁'), 1200);
    });
    parent.insertBefore(b, beforeEl);
  }
  if (shortcutLink && shortcutLink.url) {
    const b = document.createElement('button');
    b.className = btnClass;
    WPBI.setShortcutIcon(b, shortcutLink.icon || '🔗');
    b.title = shortcutLink.url;
    b.addEventListener('click', () => chrome.tabs.create({ url: shortcutLink.url }));
    parent.insertBefore(b, beforeEl);
  }
};

// ===== zip 内のプラグインヘッダー(Plugin Name / Description)抽出 =====
// 壊れた zip・ヘッダー無しは null を返して静かにスキップ
WPBI.extractPluginMeta = async (file) => {
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    const dv = new DataView(buf.buffer);
    // EOCD(End of Central Directory)を末尾から探す
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65536); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return null;
    const count = dv.getUint16(eocd + 10, true);
    let off = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    const candidates = [];
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(off, true) !== 0x02014b50) break;
      const method = dv.getUint16(off + 10, true);
      const compSize = dv.getUint32(off + 20, true);
      const nameLen = dv.getUint16(off + 28, true);
      const extraLen = dv.getUint16(off + 30, true);
      const commentLen = dv.getUint16(off + 32, true);
      const localOff = dv.getUint32(off + 42, true);
      const name = dec.decode(buf.subarray(off + 46, off + 46 + nameLen));
      // ルート直下 or 1階層目の .php のみ対象
      if (/^([^/]+\/)?[^/]+\.php$/.test(name)) candidates.push({ name, method, compSize, localOff });
      off += 46 + nameLen + extraLen + commentLen;
    }
    // フォルダ名と同名の PHP を優先(メインファイルの慣習)
    candidates.sort((a, b) => {
      const main = (c) => { const m = c.name.match(/^([^/]+)\/([^/]+)\.php$/); return m && m[1] === m[2] ? 0 : 1; };
      return main(a) - main(b);
    });
    for (const c of candidates.slice(0, 10)) {
      try {
        if (dv.getUint32(c.localOff, true) !== 0x04034b50) continue;
        const nLen = dv.getUint16(c.localOff + 26, true);
        const eLen = dv.getUint16(c.localOff + 28, true);
        const start = c.localOff + 30 + nLen + eLen;
        const raw = buf.subarray(start, start + c.compSize);
        let text;
        if (c.method === 0) {
          text = dec.decode(raw.subarray(0, 8192));
        } else if (c.method === 8) {
          const ds = new DecompressionStream('deflate-raw');
          const stream = new Blob([raw]).stream().pipeThrough(ds);
          const out = new Uint8Array(await new Response(stream).arrayBuffer());
          text = dec.decode(out.subarray(0, 8192));
        } else continue;
        const nameM = text.match(/Plugin Name:\s*(.+)/i);
        if (nameM) {
          const descM = text.match(/Description:\s*(.+)/i);
          return { pluginName: nameM[1].trim(), description: descM ? descM[1].trim() : '' };
        }
      } catch (e) { /* このファイルはスキップ */ }
    }
    return null;
  } catch (e) {
    return null;
  }
};

// ===== ページ内で実行される関数(wp-admin タブに注入) =====
// 注意: この関数は独立して直列化されるため、外部の変数・関数を参照しないこと
WPBI.installOneInPage = async function installOneInPage(b64, zipName, opts) {
  try {
    const adminMatch = location.pathname.match(/^(.*\/wp-admin)\//);
    if (!adminMatch) return { ok: false, detail: 'wp-admin ページではありません' };
    const admin = adminMatch[1];

    // base64 → Blob
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const zip = new Blob([bytes], { type: 'application/zip' });

    const parse = (html) => new DOMParser().parseFromString(html, 'text/html');
    const wrapText = (doc) => (doc.querySelector('.wrap')?.textContent || '').replace(/\s+/g, ' ').trim();

    // 1. アップロードフォームから nonce 取得
    const upPage = await (await fetch(admin + '/plugin-install.php?tab=upload', { credentials: 'same-origin' })).text();
    const nonce = parse(upPage).querySelector('form[enctype="multipart/form-data"] input[name=_wpnonce]')?.value;
    if (!nonce) return { ok: false, detail: 'nonce が取得できません(ログイン切れ?)' };

    // 2. zip を POST
    const fd = new FormData();
    fd.append('_wpnonce', nonce);
    fd.append('pluginzip', zip, zipName);
    fd.append('install-plugin-submit', 'Install Now');
    let res = await fetch(admin + '/update.php?action=upload-plugin', { method: 'POST', body: fd, credentials: 'same-origin' });
    let doc = parse(await res.text());
    let steps = ['インストール'];

    // 3. 既存プラグインなら「置き換え」リンクを辿る
    const overwriteLink = doc.querySelector('.wrap a[href*="overwrite=update-plugin"]');
    if (overwriteLink) {
      if (!opts.overwrite) return { ok: false, detail: 'インストール済み(置き換えオフのためスキップ)' };
      const href = overwriteLink.getAttribute('href');
      const url = href.startsWith('http') ? href : admin + '/' + href.replace(/^\/+/, '');
      res = await fetch(url, { credentials: 'same-origin' });
      doc = parse(await res.text());
      steps = ['置き換え'];
    }

    // 4. 成否判定
    const text = wrapText(doc);
    const activateLink = doc.querySelector('.wrap a[href*="action=activate"]');
    const success = /完了しました|成功しました/.test(text) || !!activateLink;
    if (!success) {
      const err = doc.querySelector('.wrap .error, .wrap .notice-error')?.textContent.trim() || text.slice(0, 200);
      return { ok: false, detail: err || 'インストール失敗(詳細不明)' };
    }

    // 5. 有効化(リンクがある = まだ無効。更新で有効状態維持ならリンクなし)
    if (opts.activate && activateLink) {
      const href = activateLink.getAttribute('href');
      const url = href.startsWith('http') ? href : admin + '/' + href.replace(/^\/+/, '');
      const ar = await fetch(url, { credentials: 'same-origin' });
      if (ar.ok) steps.push('有効化');
      else steps.push('有効化失敗(' + ar.status + ')');
    } else if (!activateLink) {
      steps.push('有効状態維持');
    }

    return { ok: true, summary: steps.join('+') + ' ✓', detail: steps.join(' → ') + ' 完了' };
  } catch (e) {
    return { ok: false, detail: e.message };
  }
};
