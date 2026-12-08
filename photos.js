// 照片：存在這台電腦的瀏覽器 (IndexedDB)，不會上傳到任何地方
const DB_NAME = 'xmas-tree';
const STORE = 'photos';
export const MAX_PHOTOS = 30;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function tx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    const out = fn(store);
    t.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
    t.onerror = () => reject(t.error);
  });
}

// 每張照片存：原圖（縮到最長邊 1600）＋ 裁切設定 { cx, cy, zoom }
//   cx, cy：顯示範圍中心在原圖裡的位置（0~1）；zoom：1 = 以短邊為準的最大正方形，越大越放大
export const DEFAULT_CROP = { cx: 0.5, cy: 0.5, zoom: 1 };
export async function loadPhotos() {
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const out = [];
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return resolve(out);
        const v = c.value;
        // 舊版只存了裁好的正方形圖
        if (v instanceof Blob) out.push({ key: c.key, orig: v, crop: { ...DEFAULT_CROP } });
        else out.push({ key: c.key, orig: v.orig, crop: { ...DEFAULT_CROP, ...(v.crop || {}) }, file: v.file });
        c.continue();
      };
      req.onerror = () => reject(req.error);
    });
  } catch (e) {
    console.warn('無法讀取已存的照片', e);
    return [];
  }
}
export async function addPhotos(blobs) {
  const db = await openDB();
  await tx(db, 'readwrite', s => { for (const b of blobs) s.add({ orig: b, crop: { ...DEFAULT_CROP } }); });
}
export async function updatePhotoCrop(rec, crop) {
  const db = await openDB();
  await tx(db, 'readwrite', s => s.put({ orig: rec.orig, crop: { ...crop }, ...(rec.file ? { file: rec.file } : {}) }, rec.key));
}
export async function clearPhotos() {
  const db = await openDB();
  await tx(db, 'readwrite', s => s.clear());
}

// 保留整張原圖（不裁切），縮小後存成 JPEG，之後才能重新調整位置和大小
export async function fileToPhotoBlob(file, max = 1600) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));
}

// 讓顯示範圍不超出原圖
export function clampCrop(crop, W, H) {
  const zoom = Math.min(Math.max(crop.zoom, 1), 6);
  const S = Math.min(W, H) / zoom;
  const hx = S / 2 / W, hy = S / 2 / H;
  return { zoom, cx: Math.min(Math.max(crop.cx, hx), 1 - hx), cy: Math.min(Math.max(crop.cy, hy), 1 - hy) };
}
// 依裁切設定把原圖畫成正方形
export function drawCrop(g, img, crop, size) {
  const W = img.width, H = img.height;
  const c = clampCrop(crop, W, H);
  const S = Math.min(W, H) / c.zoom;
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, c.cx * W - S / 2, c.cy * H - S / 2, S, S, 0, 0, size, size);
}
export async function photoCanvas(rec, size = 512) {
  const bmp = await createImageBitmap(rec.orig);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  drawCrop(c.getContext('2d'), bmp, rec.crop, size);
  bmp.close?.();
  return c;
}

export async function blobToCanvas(blob, size = 512) {
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  c.getContext('2d').drawImage(bmp, 0, 0, size, size);
  bmp.close?.();
  return c;
}

// 沒有照片時的空相框內容
export function placeholderCanvas(size = 512) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, size, size);
  grd.addColorStop(0, '#05070d');
  grd.addColorStop(1, '#0d1424');
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  g.fillStyle = 'rgba(190,210,255,0.22)';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `${size * 0.16}px serif`;
  g.fillText('❄', size / 2, size * 0.43);
  g.font = `700 ${size * 0.06}px ${SERIF_TC}`;
  g.fillText('上傳照片', size / 2, size * 0.62);
  return c;
}

// 拍立得白框（中間挖空，下方寫字）
// 中文（含中英混合）用思源宋體粗體，跟海報標題那種字一樣；純英文維持手寫體
export const POLAROID = { w: 1, h: 1.22, inset: 0.07, photo: 0.86 };
export const SERIF_TC = '"Noto Serif TC", "Source Han Serif TC", "Songti TC", "PMingLiU", serif';
const HAS_CJK = /[　-鿿豈-﫿＀-￯]/;
export function captionFont(caption, px) {
  return HAS_CJK.test(caption) ? `900 ${px}px ${SERIF_TC}` : `${px}px "Great Vibes", ${SERIF_TC}`;
}
// 先把相框文字用到的字形載入（Google 字型是依用到的字分批下載）
export function loadCaptionFont(caption) {
  if (!caption || !document.fonts?.load) return Promise.resolve();
  return document.fonts.load(captionFont(caption, 80), caption).catch(() => {});
}
// 相框文字字級（相對於相框寬度）：中文 0.0605 ≈ 原本「10/15 我忘記店名的義大利麵」那張的大小
export const CAPTION_SIZE = { cjk: 0.0605, latin: 0.1 };
// 斷行：中文可以在字與字之間換行；英文單字、數字（例如 10/15、Tim）不拆開；標點不放在行首
const NO_LINE_START = /^[，。、！？；：）」』》〉】．,.!?;:)\]}%]/;
const CJK_CHAR = '\u3000-\u9fff\uf900-\ufaff\uff00-\uffef';
const TOKEN_RE = new RegExp('[' + CJK_CHAR + ']|[^\\s' + CJK_CHAR + ']+|\\s+', 'g');
function wrapCaption(g, text, maxW) {
  const tokens = text.match(TOKEN_RE) || [text];
  const lines = [];
  let cur = '';
  for (const tk of tokens) {
    const next = cur + tk;
    if (!cur || g.measureText(next.trimEnd()).width <= maxW || NO_LINE_START.test(tk)) { cur = next; continue; }
    lines.push(cur.trimEnd());
    cur = tk.trimStart();
  }
  if (cur.trim()) lines.push(cur.trimEnd());
  return lines.slice(0, 3);
}
export function borderCanvas(caption, c = document.createElement('canvas')) {
  const W = 1024, Hh = Math.round(W * POLAROID.h);
  c.width = W; c.height = Hh;
  const g = c.getContext('2d');
  g.fillStyle = '#fbf8f1';
  g.fillRect(0, 0, W, Hh);
  const ins = W * POLAROID.inset, ph = W * POLAROID.photo;
  g.clearRect(ins, ins, ph, ph);
  if (caption) {
    const cjk = HAS_CJK.test(caption);
    g.fillStyle = '#5a3018';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    if ('letterSpacing' in g) g.letterSpacing = cjk ? `${Math.round(W * 0.006)}px` : '0px';
    // 固定字級（不再依字數縮放）；放不下就換行
    const fs = Math.round(W * (cjk ? CAPTION_SIZE.cjk : CAPTION_SIZE.latin));
    g.font = captionFont(caption, fs);
    const lines = wrapCaption(g, caption, W * 0.88);
    const lh = fs * (cjk ? 1.32 : 1.05);
    const cy = ins + ph + (Hh - ins - ph) / 2 + W * 0.004;
    lines.forEach((ln, k) => g.fillText(ln, W / 2, cy + (k - (lines.length - 1) / 2) * lh));
  }
  return c;
}

// ───────────── 存進專案資料夾（photos/）：由 serve.mjs 寫檔；換瀏覽器時從資料夾還原 ─────────────
// 檔名用照片內容的雜湊，同一張照片永遠同一個檔名
async function fileNameFor(rec) {
  if (rec.file) return rec.file;
  const buf = await rec.orig.arrayBuffer();
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  rec.file = 'photo-' + Array.from(h.slice(0, 6), b => b.toString(16).padStart(2, '0')).join('') + '.jpg';
  return rec.file;
}
export async function fetchFolderManifest() {
  try {
    const r = await fetch('photos/manifest.json', { cache: 'no-store' });
    if (!r.ok) return null;
    const m = await r.json();
    return m && Array.isArray(m.photos) ? m : null;
  } catch { return null; }
}
let folderKnown = null;   // 資料夾裡已經有的照片檔
const put = (name, body, type) => fetch(`api/photos/${name}`, { method: 'PUT', body, headers: { 'Content-Type': type, 'X-Xmas-Save': '1' } })
  .then(r => { if (!r.ok) throw new Error(`寫入 ${name} 失敗 (${r.status})`); });
export async function saveToFolder(recs, extra = {}) {
  if (!folderKnown) folderKnown = new Set(((await fetchFolderManifest())?.photos || []).map(p => p.file));
  const photos = [];
  for (const rec of recs) {
    const file = await fileNameFor(rec);
    if (!folderKnown.has(file)) { await put(file, rec.orig, 'image/jpeg'); folderKnown.add(file); }
    photos.push({ file, crop: rec.crop });
  }
  const manifest = { version: 1, savedAt: new Date().toISOString(), photos, ...extra };
  await put('manifest.json', JSON.stringify(manifest), 'application/json');
  folderKnown = new Set(photos.map(p => p.file));
  return photos.length;
}
export async function importFromFolder(manifest) {
  const items = [];
  for (const p of manifest.photos.slice(0, MAX_PHOTOS)) {
    try {
      const r = await fetch(`photos/${encodeURIComponent(p.file)}`, { cache: 'no-store' });
      if (r.ok) items.push({ orig: await r.blob(), crop: { ...DEFAULT_CROP, ...(p.crop || {}) }, file: p.file });
    } catch (e) { console.warn('無法讀取', p.file, e); }
  }
  if (!items.length) return 0;
  const db = await openDB();
  await tx(db, 'readwrite', s => { for (const it of items) s.add(it); });
  return items.length;
}
