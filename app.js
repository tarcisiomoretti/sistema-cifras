'use strict';

/* ============================================================
   Sistema de Cifras — protótipo corrigido (etapa 1)
   - Dados locais em IndexedDB (metadados, arquivos e texto separados)
   - PDFs renderizados sob demanda
   - Bibliotecas de PDF/DOCX locais (funciona offline)
   - Download comum, compartilhamento, tema persistente e PWA
   ============================================================ */

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));

const DB_NAME = 'cifras';
const DB_VERSION = 4;
const THEME_KEY = 'cifras-theme';
const OPEN_LIST_KEY = 'cifras-open-list';
const SESSION_KEY = 'cifras-session';
const SESSION_TTL = 12 * 60 * 60 * 1000; // restaura a sessão por até 12 h
const MAX_FILE_BYTES = 100 * 1024 * 1024; // 100 MB por arquivo
const MAX_CANVAS_PIXELS = 6_000_000;
const MAX_IMAGE_PIXELS = 24_000_000; // limita a conversão de imagens para PNG
const MAX_ZIP_BYTES = 100 * 1024 * 1024; // aviso antes de montar zip muito grande
const INDEX_FILENAME = '.cifras-indice.json';
let searchIndex = { versao: 1, geradoEm: 0, entradas: {} };
let indexRefreshRunning = false;
const PRELOAD_RADIUS = 1; // músicas vizinhas pré-carregadas para cada lado
const PDF_OPTIONS = { isEvalSupported: false };

/* ---------- estado ---------- */
let db = null;
let storageWarningShown = false;
const mem = {
  songs: new Map(),
  lists: new Map(),
  files: new Map(),
  texts: new Map(),
  originals: new Map()
};

let songs = [];
let lists = [];
let view = 'lib';
let q = '';
let tag = '';
let sortMode = 'name';
let openList = null;
let editingList = null;
let currentFolderPath = '';
let activeArea = 'bank';
let folderEntriesCache = { path: null, area: 'bank', folders: [], files: [] };

function exposeState() {
  window.__state = {
    get view() { return view; },
    get q() { return q; },
    get currentFolderPath() { return currentFolderPath; },
    get activeArea() { return activeArea; },
    get queue() { return queue.slice(); },
    get qi() { return qi; },
    get queueSource() { return queueSource; },
    get viewerOpen() { return typeof viewerOpen !== 'undefined' ? viewerOpen : false; },
    get activeSongId() { return typeof activeSongId !== 'undefined' ? activeSongId : null; },
  };
  window.__actions = {
    pickLibraryFolder, pickRootFolder, openFolder, readFolderEntriesForPath, getDirHandleForPath,
    getDirHandleForAreaPath, readAreaEntries, openAreaFolder, setActiveArea,
    createRepertoire, deleteRepertoire,
    addSongToRepertoire, removeSongFromRepertoire, updateRepertoireCopy,
    renderLibrary, loadSearchIndex, refreshSearchIndexInBackground,
    rootHandle: (area) => rootHandle(area),
    songsSnapshot: () => songs.map((s) => ({ id: s.id, rootKey: s.rootKey || (s.folderPath ? 'bank' : null), originId: s.originId || s.id, folderPath: s.folderPath || '' })),
  };
  // Compat for tests/diagnostics (top-level let bindings aren't on window).
  window.viewerOpen = typeof viewerOpen !== 'undefined' ? viewerOpen : false;
  window.queue = queue.slice();
  window.queueSource = queueSource;
  window.currentFolderPath = currentFolderPath;
  window.activeArea = activeArea;
  window.q = q;
  window.searchIndex = searchIndex;
  window.__preload = {
    pdfCount: () => preloadedPdfDocs.size,
    filesCount: () => preloadedFiles.size,
    hasPdf: (id) => preloadedPdfDocs.has(id),
  };
}

let dragState = null;
const addQ = {};

let queue = [];
let qi = 0;
let queueSource = 'library';
let zoom = 1;
let invert = false;
let viewerOpen = false;
let currentDoc = null;
let currentDocSongId = null;
let renderGeneration = 0;
let preloadToken = 0;
let swipeState = null;
let pinchState = null;
const preloadedFiles = new Map();
const preloadedPdfDocs = new Map();
const preloadPromises = new Map();
let pageObserver = null;
let pageElements = [];
const renderedPages = new Map(); // número da página -> { canvas, page, task }
const renderingPages = new Set(); // páginas com desenho em andamento
let editingSongId = null;
let deferredInstall = null;
let searchTimer = 0;
let toastTimer = 0;
let resizeTimer = 0;
let importing = false;
let exporting = false;
let currentBlob = null;
let currentBlobSongId = null;
let currentObjectUrl = null; // imagem aberta no visualizador
let pendingExport = null; // { kind, filename, blob } pronto para compartilhar/baixar
let wakeLock = null;
let sessionReady = false;
let sessionTimer = 0;
let lastBackAt = 0;
let exitArmed = false;
let navSkipGuard = 0;
let modalReturnFocus = null;
let toastActionHandler = null;


/* ---------- utilidades ---------- */
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"]/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;'
  }[ch]));
}

function norm(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function songById(id) {
  return songs.find((song) => song.id === id);
}

function listById(id) {
  return lists.find((list) => list.id === id);
}

function naturalNameCompare(a, b) {
  return String(a || '').localeCompare(String(b || ''), 'pt', { numeric: true, sensitivity: 'base' });
}

function parentFolderPath(path) {
  const clean = String(path || '').replace(/\/+$/g, '');
  const idx = clean.lastIndexOf('/');
  return idx < 0 ? '' : clean.slice(0, idx);
}

async function getDirHandleForAreaPath(area, path) {
  let handle = rootHandle(area);
  if (!handle) return null;
  const clean = String(path || '').replace(/^\/+|\/+$/g, '');
  if (!clean) return handle;
  for (const part of clean.split('/').filter(Boolean)) {
    handle = await handle.getDirectoryHandle(part);
  }
  return handle;
}

async function getDirHandleForPath(path) {
  return getDirHandleForAreaPath('bank', path);
}

async function readAreaEntries(area, path) {
  const current = String(path || '').replace(/^\/+|\/+$/g, '');
  const root = rootHandle(area);
  if (!root) {
    if (area === 'bank') {
      const files = songs.filter((song) => !song.missing && (song.rootKey || 'bank') !== 'general')
        .sort((a, b) => naturalNameCompare(a.name || a.file, b.name || b.file));
      folderEntriesCache = { path: current, area, folders: [], files };
      return folderEntriesCache;
    }
    folderEntriesCache = { path: current, area, folders: [], files: [] };
    return folderEntriesCache;
  }
  const handle = await getDirHandleForAreaPath(area, current);
  if (!handle) return { folders: [], files: [] };
  const folders = [];
  const files = [];
  if (area === 'general' && !current) {
    // Raiz da geral: somente diretórios de primeiro nível como repertórios.
    const repertoires = [];
    for await (const entry of handle.values()) {
      if (entry.name.startsWith('.')) continue;
      if (entry.kind === 'directory') repertoires.push({ name: entry.name, path: entry.name, isRepertoire: true });
    }
    repertoires.sort((a, b) => naturalNameCompare(a.name, b.name));
    folderEntriesCache = { path: current, area, folders: [], files: repertoires };
    return folderEntriesCache;
  }
  for await (const entry of handle.values()) {
    if (entry.name.startsWith('.')) continue;
    if (entry.kind === 'directory') {
      const childPath = current ? current + '/' + entry.name : entry.name;
      folders.push({ name: entry.name, path: childPath });
      continue;
    }
    if (entry.kind !== 'file') continue;
    const type = fileType(entry.name);
    if (!type) continue;
    const filePath = current ? current + '/' + entry.name : entry.name;
    let song = songs.find((item) => item.folderPath === filePath && (item.rootKey || 'bank') === area);
    if (!song) {
      const id = uid();
      song = {
        id, name: entry.name.replace(/\.[^.]+$/, ''), file: entry.name,
        type, size: 0, addedAt: Date.now(), fav: false, artist: '', key: '', tags: [],
        text: '', folderPath: filePath, rootKey: area
      };
      songs.push(song);
      mem.songs.set(id, song);
      mem.texts.set(id, '');
      buildHay(song);
    } else {
      song.missing = false;
      song.file = entry.name;
      song.rootKey = area;
    }
    files.push(song);
  }
  folders.sort((a, b) => naturalNameCompare(a.name, b.name));
  files.sort((a, b) => naturalNameCompare(a.file || a.name, b.file || b.name));
  folderEntriesCache = { path: current, area, folders, files };
  return folderEntriesCache;
}

async function readFolderEntriesForPath(path) {
  return readAreaEntries('bank', path);
}

function isValidRepertoireName(name) {
  const n = String(name || '').trim();
  if (!n) return false;
  if (n.includes('/')) return false;
  if (n.startsWith('.')) return false;
  return true;
}

async function createRepertoire(name) {
  const raw = String(name || '');
  const n = raw.trim();
  if (!isValidRepertoireName(n)) {
    const err = new Error('INVALID_NAME');
    err.code = 'INVALID_NAME';
    throw err;
  }
  const ok = await ensureRootPermission('general');
  if (!ok || !rootHandle('general')) {
    const err = new Error('NO_GENERAL_ROOT');
    err.code = 'NO_GENERAL_ROOT';
    throw err;
  }
  const entries = await readAreaEntries('general', '');
  const exists = (entries.files || []).some((r) => r && r.isRepertoire && r.name === n);
  if (exists) {
    const err = new Error('ALREADY_EXISTS');
    err.code = 'ALREADY_EXISTS';
    throw err;
  }
  // create only after checagem
  const root = rootHandle('general');
  await root.getDirectoryHandle(n, { create: true });
  currentFolderPath = n;
  activeArea = 'general';
  await renderLibrary();
  saveSession();
  return { name: n, path: n };
}

async function deleteRepertoire(path) {
  const clean = String(path || '').replace(/^\/+|\/+$/g, '');
  if (!clean || clean.includes('/') || clean.startsWith('.')) {
    const err = new Error('INVALID_NAME');
    err.code = 'INVALID_NAME';
    throw err;
  }
  const ok = await ensureRootPermission('general');
  if (!ok) {
    const err = new Error('NO_GENERAL_ROOT');
    err.code = 'NO_GENERAL_ROOT';
    throw err;
  }
  const dir = await getDirHandleForAreaPath('general', clean);
  if (!dir) {
    const err = new Error('NOT_FOUND');
    err.code = 'NOT_FOUND';
    throw err;
  }
  // Collect real entries (files/dirs) up to depth 12
  async function walk(handle, prefix, depth, out) {
    if (depth > 12) { out.push(prefix + '/*'); return; }
    for await (const entry of handle.values()) {
      const p = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.kind === 'file') out.push(p);
      else if (entry.kind === 'directory') {
        out.push(p + '/');
        await walk(entry, p, depth + 1, out);
      }
    }
  }
  const real = [];
  await walk(dir, clean, 1, real);
  const realFiles = real.filter((p) => !p.endsWith('/'));
  // Only records created as explicit copies by the app count as known.
  // readAreaEntries() synthesizes in-memory records for arbitrary files while
  // navigating; those must not become "known" for deletion safety.
  const known = new Set(
    songs
      .filter((s) => (s.rootKey || 'bank') === 'general' && s.source === 'repertoire' && typeof s.folderPath === 'string' && s.folderPath.startsWith(clean + '/'))
      .map((s) => String(s.folderPath))
  );
  const unknown = [];
  // any real file without a matching registered copy record is unknown
  for (const p of realFiles) {
    if (!known.has(p)) unknown.push(p);
  }
  // any real directory that is not on the path to any known file is suspicious
  for (const p of real) {
    if (!p.endsWith('/')) continue;
    const dirPath = p.slice(0, -1);
    const hasKnownInside = Array.from(known).some((k) => k === dirPath || k.startsWith(dirPath + '/'));
    if (!hasKnownInside) unknown.push(dirPath);
  }
  if (unknown.length) {
    const err = new Error('UNKNOWN_FILES');
    err.code = 'UNKNOWN_FILES';
    err.files = unknown;
    throw err;
  }

  // safe to delete: remove registered files then directories bottom-up
  const toRemove = songs.filter((s) => (s.rootKey || 'bank') === 'general' && s.source === 'repertoire' && typeof s.folderPath === 'string' && (s.folderPath === clean || s.folderPath.startsWith(clean + '/')));
  let removed = 0;
  async function removeKnownFiles(handle, prefix, depth) {
    if (depth > 12) return;
    const dirs = [];
    for await (const entry of handle.values()) {
      const p = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.kind === 'file') {
        if (known.has(p)) { await handle.removeEntry(entry.name); removed++; }
      } else if (entry.kind === 'directory') {
        dirs.push({ name: entry.name, handle: entry, path: p });
      }
    }
    for (const d of dirs) {
      await removeKnownFiles(d.handle, d.path, depth + 1);
      try { await handle.removeEntry(d.name); } catch (e) { try { await handle.removeEntry(d.name, { recursive: false }); } catch (_) {} }
    }
  }
  await removeKnownFiles(dir, clean, 1);
  // finally remove the repertoire directory itself
  const root = rootHandle('general');
  try { await root.removeEntry(clean); } catch (e) {
    try { await root.removeEntry(clean, { recursive: false }); } catch (_) { /* best effort */ }
  }
  // remove song records
  const removeIds = new Set(toRemove.map((s) => s.id));
  if (removeIds.size) {
    songs = songs.filter((s) => !removeIds.has(s.id));
    for (const id of removeIds) {
      try { await deleteOne('songs', id); } catch (_) { /* best effort */ }
      try { mem.songs.delete(id); mem.texts.delete(id); } catch (_) { /* ignore */ }
    }
  }
  if (currentFolderPath === clean || currentFolderPath.startsWith(clean + '/')) {
    currentFolderPath = '';
  }
  render();
  saveSession();
  return { removed };
}


/* ---------- cópias em repertórios (pasta geral) ---------- */
const removedCopies = new Map();

function copyError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

async function getFileHandleForAreaPath(area, path) {
  const clean = String(path || '').replace(/^\/+|\/+$/g, '');
  const idx = clean.lastIndexOf('/');
  const parent = idx < 0 ? '' : clean.slice(0, idx);
  const name = idx < 0 ? clean : clean.slice(idx + 1);
  if (!name) return null;
  const dir = await getDirHandleForAreaPath(area, parent);
  if (!dir) return null;
  try {
    return await dir.getFileHandle(name);
  } catch (err) {
    return null;
  }
}

function nextCopyName(folderEntries, desiredName) {
  const names = new Set((folderEntries || []).map((entry) =>
    String(typeof entry === 'string' ? entry : (entry && (entry.name || entry.file)) || '')));
  const wanted = String(desiredName || 'cifra.pdf');
  if (!names.has(wanted)) return wanted;
  const dot = wanted.lastIndexOf('.');
  const base = dot > 0 ? wanted.slice(0, dot) : wanted;
  const ext = dot > 0 ? wanted.slice(dot) : '';
  for (let n = 2; n < 1000; n++) {
    const candidate = base + ' (' + n + ')' + ext;
    if (!names.has(candidate)) return candidate;
  }
  throw copyError('TOO_MANY_COPIES');
}

async function writeCopyFile(dir, name, file) {
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  await writable.write(file);
  if (typeof writable.close === 'function') await writable.close();
  const stored = await handle.getFile();
  return { handle, stored };
}

function originForCopy(song) {
  if (!song) return null;
  if (song.rootKey === 'general' && song.originId) return songById(song.originId) || song;
  return song;
}

async function addSongToRepertoire(songId, repertoirePath) {
  const source = originForCopy(songById(songId));
  if (!source) throw copyError('SOURCE_MISSING');
  const file = await loadFile(source, { fresh: true });
  if (!file) throw copyError('SOURCE_MISSING');

  const ok = await ensureRootPermission('general');
  if (!ok || !rootHandle('general')) throw copyError('NO_GENERAL_ROOT');
  const clean = String(repertoirePath || '').replace(/^\/+|\/+$/g, '');
  const dir = await getDirHandleForAreaPath('general', clean);
  if (!dir) throw copyError('NOT_FOUND');

  const entries = [];
  for await (const entry of dir.values()) entries.push(entry);
  const name = nextCopyName(entries, source.file || source.name || file.name);
  const { stored } = await writeCopyFile(dir, name, file);
  const filePath = clean ? clean + '/' + name : name;
  const copy = {
    id: uid(), name: source.name || name.replace(/\.[^.]+$/, ''), file: name,
    type: source.type || fileType(name), size: stored.size,
    addedAt: Date.now(), fav: false, artist: source.artist || '', key: source.key || '',
    tags: Array.from(source.tags || []), text: source.text || '',
    folderPath: filePath, rootKey: 'general', originId: source.id, source: 'repertoire',
    storage: 'folder', missing: false,
    copyModified: stored.lastModified, copySize: stored.size
  };
  buildHay(copy);
  songs.push(copy);
  await saveMeta(copy);
  activeArea = 'general';
  currentFolderPath = clean;
  render();
  saveSession();
  return copy;
}

async function removeSongFromRepertoire(songId, options = {}) {
  const copy = songById(songId) || removedCopies.get(songId);
  if (!copy || copy.rootKey !== 'general') throw copyError('NOT_FOUND');
  const filePath = String(copy.folderPath || '');
  const handle = await getFileHandleForAreaPath('general', filePath);
  let current = null;
  try { current = handle ? await handle.getFile() : null; } catch (err) { current = null; }
  const undoAvailable = Boolean(current &&
    Number(copy.copySize == null ? copy.size : copy.copySize) === Number(current.size) &&
    Number(copy.copyModified || 0) === Number(current.lastModified || 0));

  if (handle && current) {
    const idx = filePath.lastIndexOf('/');
    const name = idx < 0 ? filePath : filePath.slice(idx + 1);
    const parent = await getDirHandleForAreaPath('general', idx < 0 ? '' : filePath.slice(0, idx));
    if (parent) {
      try { await parent.removeEntry(name); } catch (err) { /* arquivo já ausente */ }
    }
  }
  songs = songs.filter((item) => item.id !== copy.id);
  try { await deleteOne('songs', copy.id); } catch (err) { /* segue */ }
  try { mem.songs.delete(copy.id); mem.texts.delete(copy.id); mem.files.delete(copy.id); } catch (err) { /* segue */ }
  removedCopies.set(copy.id, copy);

  if (options.undo && undoAvailable) {
    const origin = originForCopy(copy);
    const file = origin ? await loadFile(origin, { fresh: true }) : null;
    if (file) {
      const idx = filePath.lastIndexOf('/');
      const name = idx < 0 ? filePath : filePath.slice(idx + 1);
      const parent = await getDirHandleForAreaPath('general', idx < 0 ? '' : filePath.slice(0, idx));
      if (parent) {
        const { stored } = await writeCopyFile(parent, name, file);
        const restored = { ...copy, size: stored.size, copySize: stored.size, copyModified: stored.lastModified, missing: false };
        buildHay(restored);
        songs.push(restored);
        await saveMeta(restored);
        removedCopies.delete(copy.id);
      }
    }
  }
  render();
  saveSession();
  return { removed: true, undoAvailable };
}

async function updateRepertoireCopy(songId) {
  const copy = songById(songId);
  if (!copy || copy.rootKey !== 'general') throw copyError('NOT_FOUND');
  const origin = originForCopy(copy);
  const file = origin ? await loadFile(origin, { fresh: true }) : null;
  if (!file) throw copyError('SOURCE_MISSING');
  const handle = await getFileHandleForAreaPath('general', copy.folderPath);
  if (!handle) throw copyError('NOT_FOUND');
  const writable = await handle.createWritable();
  await writable.write(file);
  if (typeof writable.close === 'function') await writable.close();
  const stored = await handle.getFile();
  copy.size = stored.size;
  copy.copySize = stored.size;
  copy.copyModified = stored.lastModified;
  copy.missing = false;
  await saveMeta(copy);
  render();
  return copy;
}

function openAreaFolder(area, path) {
  const next = String(path || '').replace(/^\/+|\/+$/g, '');
  if (area !== 'bank' && area !== 'general') return Promise.resolve();
  activeArea = area;
  // validate relative path stays within area (no .. / absolute)
  if (next.split('/').some((p) => p === '..' || p === '.')) {
    currentFolderPath = '';
  } else {
    currentFolderPath = next;
  }
  render();
  saveSession();
  return Promise.resolve();
}

function setActiveArea(area) {
  return openAreaFolder(area, '');
}

function openFolder(path) {
  return openAreaFolder(activeArea, path);
}

function openFromFolder(song, folderFiles) {
  queue = folderFiles.map((item) => item.id);
  qi = Math.max(0, queue.indexOf(song.id));
  queueSource = 'folder';
  openViewer();
}

// Forward-looking stub: full repertoire-queue behavior is owned by Task 7.
// Exists so open-song in general never throws on a missing symbol.
function openFromRepertoire(song, folderFiles) {
  return openFromFolder(song, folderFiles);
}

function openFromSearch(song) {
  const visible = filtered();
  queue = visible.map((item) => item.id);
  qi = Math.max(0, queue.indexOf(song.id));
  queueSource = 'search';
  openViewer();
}


function currentSong() {
  return songById(queue[qi]);
}

function subtitle(song) {
  const onde = song.missing ? 'ausente' : '';
  return [song.artist, song.type ? song.type.toUpperCase() : '', onde, ...(song.tags || [])]
    .filter(Boolean)
    .join(' · ');
}

function buildHay(song) {
  song._hay = norm([
    song.name,
    song.artist,
    song.file,
    song.key,
    (song.tags || []).join(' '),
    song.text || ''
  ].join(' '));
}

function mimeOf(filename) {
  const lower = String(filename || '').toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (lower.endsWith('.doc')) return 'application/msword';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'application/octet-stream';
}

function fileType(filename) {
  const lower = String(filename || '').toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.doc')) return 'doc';
  if (/\.(png|jpe?g|webp)$/.test(lower)) return 'image';
  return null;
}

function isSupportedFile(filename) {
  return Boolean(fileType(filename));
}

function extensionOf(song) {
  const match = String(song && song.file || '').match(/\.([a-z0-9]+)$/i);
  if (match) return '.' + match[1].toLowerCase();
  if (song && song.type === 'pdf') return '.pdf';
  if (song && song.type === 'docx') return '.docx';
  if (song && song.type === 'doc') return '.doc';
  if (song && song.type === 'image') return '.png';
  return '.pdf';
}

function baseName(filename) {
  return String(filename || '')
    .replace(/\.(pdf|docx?|png|jpe?g|webp)$/i, '')
    .replace(/[_]+/g, ' ')
    .trim();
}

function comparablePath(value) {
  return String(value || '')
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .normalize('NFC')
    .toLowerCase();
}

function comparableName(value) {
  return String(value || '').normalize('NFC').toLowerCase();
}

function sanitizeFileName(value, fallback = 'cifra') {
  let name = String(value == null ? '' : value)
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .trim();
  if (!name) name = fallback;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) name = '_' + name;
  return (name.slice(0, 120).trim() || fallback);
}

function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '0 MB';
  const units = ['B', 'KB', 'MB', 'GB'];
  let size = value;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index++;
  }
  return size.toFixed(index === 0 || size >= 10 ? 0 : 1) + ' ' + units[index];
}

function hideToast() {
  const el = $('#toast');
  if (!el) return;
  el.hidden = true;
  el.textContent = '';
  toastActionHandler = null;
}

function toast(message, type = '') {
  const el = $('#toast');
  toastActionHandler = null;
  el.textContent = message;
  el.className = 'toast' + (type ? ' ' + type : '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, type === 'error' ? 5500 : 2800);
}

/* Aviso com botão de ação (ex.: desfazer uma exclusão). */
function toastWithAction(message, label, handler, duration = 8000) {
  const el = $('#toast');
  el.textContent = '';
  el.className = 'toast';
  const text = document.createElement('span');
  text.textContent = message;
  const action = document.createElement('button');
  action.type = 'button';
  action.className = 'toast-action';
  action.textContent = label;
  toastActionHandler = handler;
  action.addEventListener('click', async () => {
    const run = toastActionHandler;
    hideToast();
    if (run) {
      try { await run(); } catch (err) {
        console.error(err);
        toast('Não foi possível desfazer.', 'error');
      }
    }
  });
  el.appendChild(text);
  el.appendChild(action);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, duration);
}

function setProgress(fraction, message = '') {
  const wrap = $('#progress');
  const bar = $('#progressBar');
  const label = $('#progressText');
  if (fraction == null) {
    wrap.hidden = true;
    bar.style.width = '0%';
    if (label) label.textContent = '';
    return;
  }
  wrap.hidden = false;
  bar.style.width = Math.max(0, Math.min(1, fraction)) * 100 + '%';
  if (label) label.textContent = message;
}

/* ============================================================
   Navegação (botão voltar do Android / histórico)
   ============================================================ */
function historyState() {
  try { return history.state || {}; } catch (err) { return {}; }
}

function pushNav(layer, extra) {
  const depth = (Number(historyState().depth) || 0) + 1;
  try {
    history.pushState(Object.assign({ cifras: layer, depth, view, openList: openList || null, t: Date.now() }, extra || {}), '');
  } catch (err) { /* ignore */ }
}

function backNav(layer) {
  if (historyState().cifras !== layer) return;
  navSkipGuard++;
  try { history.back(); } catch (err) { navSkipGuard--; }
}

function initHistory() {
  try {
    history.replaceState({ cifras: 'root', view, depth: 0 }, '');
    history.pushState({ cifras: 'root', view, depth: 0 }, '');
  } catch (err) { /* ignore */ }
}

function viewFromState(state) {
  if (!state) return view;
  return state.view === 'lists' || state.view === 'lib' ? state.view : view;
}

/* Troca de aba sincronizada com o histórico: voltar de Repertórios leva à
   Biblioteca em vez de fechar o app. */
function setView(next, options = {}) {
  if (next !== 'lib' && next !== 'lists') return;
  const changed = view !== next;
  view = next;
  if (changed) render();
  if (options.fromHistory) return;
  if (next === 'lists') {
    if (changed) pushNav('tab', { view: 'lists' });
  } else {
    const depth = Number(historyState().depth) || 0;
    if (depth > 0) {
      navSkipGuard++;
      try { history.go(-depth); } catch (err) { navSkipGuard--; }
    }
  }
  saveSession();
}

function handlePopState() {
  const state = historyState();
  const target = state.cifras || 'root';

  // A própria interface fechou a camada e chamou history.back(): não trata
  // esse retorno como tentativa de sair do app.
  if (navSkipGuard > 0) {
    navSkipGuard--;
    applyHistoryState(state);
    return;
  }

  const hadLayers = viewerOpen || view !== 'lib' || Boolean(openList) ||
    $('#modal').classList.contains('show') ||
    ($('#viewerMenu') && !$('#viewerMenu').hidden);

  if (viewerOpen && target !== 'viewer') {
    closeViewer({ fromHistory: true });
  }

  if ($('#viewerMenu') && !$('#viewerMenu').hidden && target !== 'menu') {
    closeViewerMenu({ fromHistory: true });
  }
  if ($('#modal').classList.contains('show') && target !== 'modal') {
    closeModal({ fromHistory: true });
  }

  applyHistoryState(state);

  if (!hadLayers && target === 'root') {
    if (currentFolderPath) {
      openFolder(parentFolderPath(currentFolderPath));
      pushNav('root', { view });
      return;
    }
    if (activeArea === 'general') {
      setActiveArea('bank');
      pushNav('root', { view });
      return;
    }
    const now = Date.now();
    if (exitArmed && now - lastBackAt < 2500) {
      exitArmed = false;
      // Já estamos na entrada do app: este voltar sai de fato.
      try { history.back(); } catch (err) { /* ignore */ }
      return;
    }
    lastBackAt = now;
    exitArmed = true;
    pushNav('root', { view });
    toast('Toque em voltar novamente para sair.');
  } else {
    exitArmed = false;
  }
}

function applyHistoryState(state) {
  const wantedView = viewFromState(state);
  if (wantedView !== view) {
    view = wantedView;
    render();
  }
  if (state.openList && listById(state.openList)) {
    if (openList !== state.openList) {
      openList = state.openList;
      rememberOpenList();
      render();
    }
  } else if (openList) {
    openList = null;
    editingList = null;
    rememberOpenList();
    render();
  }
}

/* ============================================================
   Sessão: mantém a tela atual ao minimizar ou depois de o Android
   encerrar o processo por falta de memória.
   ============================================================ */
function readSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') return null;
    if (data.ts && Date.now() - data.ts > SESSION_TTL) return null;
    return data;
  } catch (err) {
    return null;
  }
}

function saveSession() {
  if (!sessionReady) return;
  clearTimeout(sessionTimer);
  sessionTimer = 0;
  const body = $('#viewerBody');
  let viewer = null;
  if (viewerOpen && queue.length) {
    // Guarda uma janela ao redor da música atual para não exceder o
    // localStorage em repertórios muito grandes.
    const start = queue.length > 400
      ? Math.max(0, Math.min(qi - 200, queue.length - 400))
      : 0;
    viewer = {
      queue: queue.slice(start, start + 400),
      source: queueSource,
      qi: qi - start,
      scrollTop: body ? body.scrollTop : 0,
      scrollLeft: body ? body.scrollLeft : 0
    };
  }
  const session = {
    ts: Date.now(),
    view,
    q,
    tag,
    sortMode,
    openList,
    editingList,
    zoom,
    invert,
    folderPath: currentFolderPath,
    viewer
  };
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch (err) { /* ignore */ }
}

function saveSessionSoon() {
  if (!sessionReady || sessionTimer) return;
  sessionTimer = setTimeout(() => { sessionTimer = 0; saveSession(); }, 500);
}

function applySessionUi(session) {
  if (!session) return;
  if (session.view === 'lists' || session.view === 'lib') view = session.view;
  if (typeof session.q === 'string') q = session.q;
  if (typeof session.tag === 'string') tag = session.tag;
  if (['name', 'recent', 'artist', 'type'].includes(session.sortMode)) sortMode = session.sortMode;
  if (Number.isFinite(session.zoom)) zoom = Math.max(0.5, Math.min(3, session.zoom));
  invert = Boolean(session.invert);
  if (session.openList && listById(session.openList)) openList = session.openList;
  if (session.editingList && session.editingList === openList) editingList = session.editingList;
}

async function restoreViewerSession(session) {
  if (!session || !session.viewer || !Array.isArray(session.viewer.queue)) return false;
  const ordered = session.viewer.queue.filter((id) => songById(id));
  if (!ordered.length) return false;
  queue = ordered;
  qi = Math.max(0, Math.min(ordered.length - 1, Number(session.viewer.qi) || 0));
  const src = session.viewer.source;
  queueSource = (src === 'list' || src === 'folder' || src === 'search' || src === 'library') ? src : 'library';
  await openViewer({
    scrollTop: Number(session.viewer.scrollTop) || 0,
    scrollLeft: Number(session.viewer.scrollLeft) || 0
  });
  return true;
}

/* ============================================================
   Tela acesa durante o modo palco
   ============================================================ */
async function updateWakeLock() {
  if (!('wakeLock' in navigator)) return;
  const shouldHold = viewerOpen && document.visibilityState === 'visible';
  if (!shouldHold) {
    if (wakeLock) {
      try { await wakeLock.release(); } catch (err) { /* ignore */ }
      wakeLock = null;
    }
    return;
  }
  if (wakeLock && !wakeLock.released) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch (err) {
    wakeLock = null;
  }
}

/* ============================================================
   Memória: mantém apenas as músicas vizinhas pré-carregadas
   ============================================================ */
function prunePreload() {
  if (!viewerOpen) return;
  const keep = new Set();
  for (let offset = -PRELOAD_RADIUS; offset <= PRELOAD_RADIUS; offset++) {
    const id = queue[qi + offset];
    if (id) keep.add(id);
  }
  for (const [id, doc] of Array.from(preloadedPdfDocs.entries())) {
    if (!keep.has(id) && doc !== currentDoc) {
      preloadedPdfDocs.delete(id);
      destroyPdfDoc(doc);
    }
  }
  for (const id of Array.from(preloadedFiles.keys())) {
    if (!keep.has(id) && id !== currentBlobSongId) preloadedFiles.delete(id);
  }
}

async function requestPersistence() {
  if (!navigator.storage || !navigator.storage.persist) return;
  try {
    // Alguns navegadores (e o modo headless) podem deixar essa promessa pendente.
    const work = (async () => {
      if (!(await navigator.storage.persisted())) await navigator.storage.persist();
    })();
    const timeout = new Promise((resolve) => setTimeout(resolve, 1500));
    await Promise.race([work, timeout]);
  } catch (err) {
    /* sem problema: alguns navegadores não permitem */
  }
}

/* ---------- índice da pasta ---------- */
async function getFolderIndex() { return null; }
async function saveFolderIndex() { return; }
async function clearFolderIndex() { return; }

function normalizeIndex(raw) {
  const entradas = (raw && typeof raw === 'object' && raw.entradas && typeof raw.entradas === 'object') ? raw.entradas : {};
  return { versao: 1, geradoEm: Number((raw && raw.geradoEm) || 0), entradas };
}

function ensureSongFromIndexEntry(path, entry) {
  const clean = String(path || '').replace(/^\/+|\/+$/g, '');
  if (!clean) return null;
  let song = songs.find((item) => item.folderPath === clean);
  const file = clean.split('/').pop() || clean;
  if (!song) {
    const id = uid();
    song = {
      id,
      name: (entry && entry.nome) || file.replace(/\.[^.]+$/, ''),
      file,
      type: fileType(file),
      size: Number((entry && entry.tamanho) || 0),
      addedAt: Date.now(),
      fav: !!(entry && entry.favorita),
      artist: (entry && entry.artista) || '',
      key: (entry && entry.tom) || '',
      tags: Array.isArray(entry && entry.etiquetas) ? entry.etiquetas.slice() : [],
      text: (entry && entry.texto) || '',
      folderPath: clean
    };
    songs.push(song);
    mem.songs.set(id, song);
  } else {
    if (entry) {
      if (entry.nome) song.name = entry.nome;
      if (entry.artista) song.artist = entry.artista;
      if (entry.tom) song.key = entry.tom;
      if (Array.isArray(entry.etiquetas)) song.tags = entry.etiquetas.slice();
      if (typeof entry.favorita === 'boolean') song.fav = entry.favorita;
      if (entry.texto) song.text = entry.texto;
    }
  }
  mem.texts.set(song.id, song.text || '');
  buildHay(song);
  return song;
}

async function loadSearchIndex() {
  searchIndex = { versao: 1, geradoEm: 0, entradas: {} };
  if (!bankHandle) return searchIndex;
  try {
    const handle = await bankHandle.getFileHandle(INDEX_FILENAME);
    const file = await handle.getFile();
    const text = await file.text();
    const parsed = JSON.parse(text);
    searchIndex = normalizeIndex(parsed);
  } catch (err) {
    searchIndex = { versao: 1, geradoEm: 0, entradas: {} };
  }
  for (const [path, entry] of Object.entries(searchIndex.entradas || {})) {
    ensureSongFromIndexEntry(path, entry);
  }
  try { exposeState(); } catch (err) {}
  return searchIndex;
}

async function writeSearchIndex(index) {
  if (!bankHandle) return false;
  const payload = JSON.stringify(index);
  const tmpName = INDEX_FILENAME + '.tmp';
  const tmp = await bankHandle.getFileHandle(tmpName, { create: true });
  const writable = await tmp.createWritable();
  await writable.write(payload);
  await writable.close();
  // overwrite final
  const finalHandle = await bankHandle.getFileHandle(INDEX_FILENAME, { create: true });
  const fw = await finalHandle.createWritable();
  await fw.write(payload);
  await fw.close();
  try { await bankHandle.removeEntry(tmpName); } catch (err) { /* ignore */ }
  return true;
}

function indexedEntryFor(song) {
  const path = song && song.folderPath ? song.folderPath : '';
  const entry = path && searchIndex && searchIndex.entradas ? searchIndex.entradas[path] : null;
  if (!entry) return song;
  return Object.assign({}, song, {
    name: entry.nome || song.name,
    artist: entry.artista || song.artist || '',
    key: entry.tom || song.key || '',
    tags: Array.isArray(entry.etiquetas) && entry.etiquetas.length ? entry.etiquetas : (song.tags || []),
    fav: typeof entry.favorita === 'boolean' ? entry.favorita : !!song.fav,
    text: entry.texto || song.text || '',
    size: typeof entry.tamanho === 'number' ? entry.tamanho : song.size,
    modified: typeof entry.modificado === 'number' ? entry.modificado : song.modified
  });
}

async function refreshSearchIndexInBackground() {
  if (!bankHandle || indexRefreshRunning) return { changed: 0, skipped: 0 };
  indexRefreshRunning = true;
  try { window.indexRefreshRunning = true; } catch (err) {}
  try {
    const loaded = searchIndex && searchIndex.entradas ? searchIndex : await loadSearchIndex();
    const oldEntries = loaded.entradas || {};
    const files = [];
    await collectFolderFiles(bankHandle, '', 0, files);
    const nextEntries = {};
    let changed = 0;
    let scanned = 0;
    for (const item of files) {
      scanned++;
      const path = item.path;
      let file;
      try { file = await item.handle.getFile(); } catch (err) { continue; }
      const prev = oldEntries[path];
      const same = prev && Number(prev.tamanho || 0) === Number(file.size || 0) && Number(prev.modificado || 0) === Number(file.lastModified || 0);
      if (same) {
        // keep metadata edits if song exists, but preserve previous text
        const song = songs.find((s) => s.folderPath === path);
        nextEntries[path] = {
          nome: (song && song.name) || prev.nome || item.name.replace(/\.[^.]+$/, ''),
          artista: (song && song.artist) || prev.artista || '',
          tom: (song && song.key) || prev.tom || '',
          etiquetas: (song && song.tags && song.tags.length ? song.tags : prev.etiquetas) || [],
          favorita: (song && typeof song.fav === 'boolean') ? song.fav : !!prev.favorita,
          texto: prev.texto || '',
          tamanho: Number(file.size || 0),
          modificado: Number(file.lastModified || 0)
        };
        continue;
      }
      changed++;
      const song = songs.find((s) => s.folderPath === path);
      let text = (prev && prev.texto) || '';
      const type = fileType(item.name);
      if (type === 'pdf' || type === 'docx') {
        try {
          const buf = await file.arrayBuffer();
          const extracted = await extractText(file, buf);
          if (typeof extracted === 'string' && extracted.trim()) text = extracted;
        } catch (err) { /* keep previous text */ }
      }
      nextEntries[path] = {
        nome: (song && song.name) || (prev && prev.nome) || item.name.replace(/\.[^.]+$/, ''),
        artista: (song && song.artist) || (prev && prev.artista) || '',
        tom: (song && song.key) || (prev && prev.tom) || '',
        etiquetas: (song && song.tags && song.tags.length ? song.tags : (prev && prev.etiquetas)) || [],
        favorita: (song && typeof song.fav === 'boolean') ? song.fav : !!(prev && prev.favorita),
        texto: text || '',
        tamanho: Number(file.size || 0),
        modificado: Number(file.lastModified || 0)
      };
    }
    const next = { versao: 1, geradoEm: Date.now(), entradas: nextEntries };
    searchIndex = next;
    try { await writeSearchIndex(next); } catch (err) { console.warn('Falha ao gravar índice', err); }
    // update in-memory song text for search
    songs.forEach((song) => {
      const e = nextEntries[song.folderPath];
      if (e && e.texto) { song.text = e.texto; mem.texts.set(song.id, e.texto); buildHay(song); }
    });
    try { exposeState(); } catch (err) {}
    return { changed, scanned };
  } finally {
    indexRefreshRunning = false;
    try { window.indexRefreshRunning = false; } catch (err) {}
  }
}

/* ============================================================
   IndexedDB (com memória como reserva)
   ============================================================ */
function req(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Falha no banco de dados'));
  });
}

function openDB() {
  return new Promise((resolve) => {
    if (!('indexedDB' in window)) {
      resolve(null);
      return;
    }

    let request;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      resolve(null);
      return;
    }

    let settled = false;
    let timer = 0;
    const settle = (value) => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      resolve(value);
      return true;
    };
    // Se outra aba estiver segurando uma versão antiga, não deixa a abertura presa.
    timer = setTimeout(() => settle(null), 5000);

    request.onupgradeneeded = (event) => {
      const database = event.target.result;
      const transaction = event.target.transaction;

      if (!database.objectStoreNames.contains('songs')) {
        database.createObjectStore('songs', { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains('lists')) {
        database.createObjectStore('lists', { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains('files')) {
        database.createObjectStore('files', { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains('texts')) {
        database.createObjectStore('texts', { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains('originals')) {
        database.createObjectStore('originals', { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains('handles')) {
        database.createObjectStore('handles');
      }

      // Migração da versão 1: separa blobs e texto dos metadados.
      if (event.oldVersion === 1) {
        const songsStore = transaction.objectStore('songs');
        const filesStore = transaction.objectStore('files');
        const textsStore = transaction.objectStore('texts');

        songsStore.openCursor().onsuccess = (cursorEvent) => {
          const cursor = cursorEvent.target.result;
          if (!cursor) return;
          const song = cursor.value;
          if (song.blob) {
            filesStore.put({ id: song.id, blob: song.blob });
            delete song.blob;
          }
          if (song.text) {
            textsStore.put({ id: song.id, text: song.text });
            delete song.text;
          }
          song.updatedAt = song.updatedAt || song.added || Date.now();
          song.source = song.source || 'local';
          cursor.update(song);
          cursor.continue();
        };
      }
    };

    request.onsuccess = () => {
      if (settled) {
        try { request.result.close(); } catch (err) { /* ignore */ }
        return;
      }
      db = request.result;
      db.onversionchange = () => {
        try { db.close(); } catch (err) { /* ignore */ }
        db = null;
        toast('O app foi atualizado em outra aba. Recarregue a página.', 'error');
      };
      settle(db);
    };

    request.onerror = () => settle(null);
    request.onblocked = () => {
      toast('Feche outras abas do app para atualizar o banco de dados.', 'error');
    };
  });
}

function tx(names, mode, fn) {
  names = Array.isArray(names) ? names : [names];
  if (!db) return Promise.resolve(fn(null));

  return new Promise((resolve, reject) => {
    let transaction;
    try {
      transaction = db.transaction(names, mode);
    } catch (err) {
      reject(err);
      return;
    }

    const stores = names.map((name) => transaction.objectStore(name));
    let result;
    try {
      result = fn(stores, transaction);
    } catch (err) {
      try { transaction.abort(); } catch (ignore) { /* ignore */ }
      reject(err);
      return;
    }

    Promise.resolve(result).then(
      (value) => { result = value; },
      (err) => {
        try { transaction.abort(); } catch (ignore) { /* ignore */ }
        reject(err);
      }
    );

    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error || new Error('Falha ao gravar no banco de dados'));
    transaction.onabort = () => reject(transaction.error || new Error('Gravação cancelada'));
  });
}

async function getAll(store) {
  if (!db) return Array.from(mem[store].values());
  return tx(store, 'readonly', (stores) => req(stores[0].getAll()));
}

async function getOne(store, key) {
  if (!db) return mem[store].get(key);
  return tx(store, 'readonly', (stores) => req(stores[0].get(key)));
}

async function putOne(store, value) {
  if (!db) {
    mem[store].set(value.id, value);
    return;
  }
  await tx(store, 'readwrite', (stores) => req(stores[0].put(value)));
}

async function deleteOne(store, key) {
  if (!db) {
    mem[store].delete(key);
    return;
  }
  await tx(store, 'readwrite', (stores) => req(stores[0].delete(key)));
}

function metaOf(song) {
  const { _hay, text, ...meta } = song;
  return meta;
}

/* ============================================================
   Pastas das cifras: banco (leitura/indexação) e geral (repertórios).
   O app só LÊ os arquivos; nada é copiado, movido ou apagado.
   ============================================================ */
const LIBRARY_DIR_KEY = 'cifras-pasta';
const OLD_DIR_KEY = 'cifras-dir';
const HIDDEN_KEY = 'cifras-ocultas';
const MAX_FOLDER_FILES = 5000;
const MAX_FOLDER_DEPTH = 12;
const ROOT_CONFIG = {
  bank: { key: 'bank', pickerId: 'cifras-banco', label: 'Banco' },
  general: { key: 'general', pickerId: 'cifras-geral', label: 'Geral' }
};

let bankHandle = null;
let generalHandle = null;
let pendingBankHandle = null;
let pendingGeneralHandle = null;
let folderScanning = false;
let folderIndexing = false;
let backupTimer = 0;
const indexingIds = new Set();

function rootState(area) {
  if (area === 'general') return { get handle() { return generalHandle; }, set handle(v) { generalHandle = v; }, get pending() { return pendingGeneralHandle; }, set pending(v) { pendingGeneralHandle = v; } };
  return { get handle() { return bankHandle; }, set handle(v) { bankHandle = v; }, get pending() { return pendingBankHandle; }, set pending(v) { pendingBankHandle = v; } };
}
function setRootHandle(area, handle) { if (area === 'general') generalHandle = handle; else bankHandle = handle; }
function setPendingRootHandle(area, handle) { if (area === 'general') pendingGeneralHandle = handle; else pendingBankHandle = handle; }
function getRootHandle(area) { return area === 'general' ? generalHandle : bankHandle; }
function getPendingRootHandle(area) { return area === 'general' ? pendingGeneralHandle : pendingBankHandle; }

function rootHandle(area) {
  return getRootHandle(area) || null;
}

function scheduleBackup() {
  clearTimeout(backupTimer);
  backupTimer = 0;
}

async function runAutoBackup() { return; }

function folderSupported() {
  return typeof window.showDirectoryPicker === 'function';
}

function folderEnabled() {
  try {
    return localStorage.getItem(LIBRARY_DIR_KEY) === 'sim' ||
      localStorage.getItem(OLD_DIR_KEY) === 'sim';
  } catch (err) {
    return false;
  }
}

function setFolderEnabled(on) {
  try {
    if (on) localStorage.setItem(LIBRARY_DIR_KEY, 'sim');
    else localStorage.removeItem(LIBRARY_DIR_KEY);
    localStorage.removeItem(OLD_DIR_KEY);
  } catch (err) { /* segue em memória */ }
}

/* O handle não vai para o localStorage; guardamos no IndexedDB. */
async function saveRootHandle(area, handle) {
  try {
    if (!db) return;
    await tx(['handles'], 'readwrite', (stores) => req(stores[0].put(handle, area)));
  } catch (err) { /* alguns navegadores recusam guardar o handle */ }
}

async function saveDirHandle(handle) { return saveRootHandle('bank', handle); }

async function restoreRootHandle(area) {
  const existing = getRootHandle(area);
  if (existing) return existing;
  if (area === 'bank' && !folderEnabled()) return null;

  try {
    if (!db) return null;
    let handle = await getOne('handles', area);
    if (!handle && area === 'bank') handle = await getOne('handles', 'library');
    if (!handle && area === 'bank') handle = await getOne('handles', 'dir');
    if (!handle) return null;

    const permission = await handle.queryPermission({ mode: 'readwrite' });
    if (permission === 'granted') {
      setRootHandle(area, handle);
      setPendingRootHandle(area, null);
    } else if (permission === 'prompt') {
      setPendingRootHandle(area, handle);
    } else {
      return null;
    }
    // Migração read-only: adota library/dir sem apagar a chave antiga.
    if (area === 'bank') {
      if (!(await getOne('handles', 'bank'))) await saveRootHandle('bank', handle);
      setFolderEnabled(true);
    }
    return getRootHandle(area) || handle;
  } catch (err) {
    console.warn('Não foi possível revincular a pasta das cifras.', err);
    return null;
  }
}

async function restoreDirHandle() { return restoreRootHandle('bank'); }

async function ensureRootPermission(area) {
  const current = getRootHandle(area);
  if (current) {
    try {
      if (await current.queryPermission({ mode: 'readwrite' }) === 'granted') return true;
    } catch (err) { /* tenta pedir de novo */ }
  }

  const handle = getPendingRootHandle(area) || current;
  if (!handle) return false;

  try {
    const asked = await handle.requestPermission({ mode: 'readwrite' });
    if (asked === 'granted') {
      setRootHandle(area, handle);
      setPendingRootHandle(area, null);
      await saveRootHandle(area, handle);
      if (area === 'bank') setFolderEnabled(true);
      return true;
    }
  } catch (err) {
    console.warn('Permissão da pasta negada.', err);
  }
  return false;
}

async function ensureFolderPermission() { return ensureRootPermission('bank'); }

async function pickRootFolder(area) {
  if (!folderSupported()) {
    toast('Este navegador não deixa escolher uma pasta. Use “Importar arquivos”.', 'error');
    return false;
  }
  const cfg = ROOT_CONFIG[area] || ROOT_CONFIG.bank;
  try {
    let handle;
    try {
      handle = await window.showDirectoryPicker({ id: cfg.pickerId, mode: 'readwrite', startIn: 'documents' });
    } catch (err) {
      if (err && err.name === 'AbortError') return false;
      // Navegadores mais antigos não aceitam as opções.
      handle = await window.showDirectoryPicker();
    }
    setRootHandle(area, handle);
    setPendingRootHandle(area, null);
    await saveRootHandle(area, handle);
    if (area === 'bank') {
      setFolderEnabled(true);
      // Compatibilidade: não restauramos cifras-backup.json automaticamente.
      // O índice oficial é .cifras-indice.json; backups antigos permanecem na pasta.
    }
    return true;
  } catch (err) {
    if (err && err.name === 'AbortError') return false;
    console.error('Falha ao escolher a pasta', err);
    toast('Não foi possível usar essa pasta.', 'error');
    return false;
  }
}

async function pickLibraryFolder() { return pickRootFolder('bank'); }

async function forgetRootFolder(area) {
  setRootHandle(area, null);
  setPendingRootHandle(area, null);
  try {
    await deleteOne('handles', area);
    // library/dir são fontes de migração legadas read-only: não apagar.
    if (area === 'bank') {
      setFolderEnabled(false);
      await clearFolderIndex();
    }
  } catch (err) { /* ignore */ }
}

async function forgetLibraryFolder() { return forgetRootFolder('bank'); }

function hiddenPaths() {
  try {
    const raw = localStorage.getItem(HIDDEN_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch (err) {
    return [];
  }
}

function setHiddenPaths(list) {
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(Array.from(new Set(list))));
  } catch (err) { /* ignore */ }
}

function hideFolderPath(path) {
  if (!path) return;
  const list = hiddenPaths();
  list.push(path);
  setHiddenPaths(list);
}

async function getFileByPath(path) {
  if (!bankHandle || !path) return null;
  const parts = String(path).split('/').filter(Boolean);
  if (!parts.length) return null;
  try {
    let folder = bankHandle;
    for (let index = 0; index < parts.length - 1; index++) {
      folder = await folder.getDirectoryHandle(parts[index]);
    }
    const handle = await folder.getFileHandle(parts[parts.length - 1]);
    return await handle.getFile();
  } catch (err) {
    return null;
  }
}

function originalPathForSong() { return null; }

async function originalBlobForSong() { return null; }

async function ensureOriginalBackup() { return null; }

async function removeOriginalPath() { return null; }

/* Remove a cópia limpa quando o PDF foi trocado por outro arquivo. */
async function clearOriginalBackup() { return null; }

/* Mantém a cópia limpa quando o arquivo só mudou de pasta/nome. */
async function moveOriginalBackup() { return null; }

/* Procura pelo nome/tamanho quando o caminho guardado no backup está velho. */
async function findFolderFileByMeta(song) {
  if (!bankHandle || !song) return null;
  const wantedName = song.file || String(song.folderPath || '').split('/').pop();
  if (!wantedName) return null;
  const wanted = comparableName(wantedName);
  let items;
  try {
    items = await collectFolderFiles(bankHandle, '', 0, []);
  } catch (err) {
    return null;
  }
  const matches = [];
  for (const item of items) {
    if (comparableName(item.name) !== wanted) continue;
    let file;
    try {
      file = await item.handle.getFile();
    } catch (err) {
      continue;
    }
    if (song.size && file.size && Number(song.size) !== file.size) continue;
    matches.push({ path: item.path, file });
  }
  return matches.length === 1 ? matches[0] : null;
}

/* Lê o arquivo da pasta mapeada; se não houver, usa o armazenamento interno. */
async function loadFile(song, options = {}) {
  if (!song) return null;
  const fresh = !!options.fresh;
  if (!fresh && preloadedFiles.has(song.id)) return preloadedFiles.get(song.id);
  const hadFolder = Boolean(bankHandle);
  if (song.folderPath && !bankHandle) {
    // Depois de reiniciar/reinstalar, o navegador pode deixar a pasta apenas
    // com permissão "prompt". A abertura da cifra é um gesto do usuário,
    // então aproveitamos para pedir o acesso antes de dizer que sumiu.
    await restoreDirHandle();
    if (!bankHandle && pendingBankHandle) await ensureFolderPermission();
  }
  if (!hadFolder && bankHandle && song.folderPath) {
    // A pasta acabou de ser reconectada. Não re-sincroniza toda a biblioteca
    // automaticamente ao abrir um arquivo; use "Atualizar lista" se precisar.
  }
  if (song.folderPath && bankHandle) {
    const file = await getFileByPath(song.folderPath);
    if (file) return file;
    const found = await findFolderFileByMeta(song);
    if (found) {
      song.folderPath = found.path;
      song.missing = false;
      await saveMeta(song);
      return found.file;
    }
  }
  if (song.storage === 'folder' && bankHandle && song.file) {
    // Compatibilidade com arquivos gravados na raiz da pasta por versões antigas.
    try {
      const handle = await bankHandle.getFileHandle(song.file);
      const file = await handle.getFile();
      if (file) return file;
    } catch (err) { /* segue para o IndexedDB */ }
  }
  const record = await getOne('files', song.id);
  return record && record.blob ? record.blob : null;
}

async function resolveBlob(song, options) {
  return loadFile(song, options);
}

async function storeFile(song, blob, text) {
  // Importações manuais ficam no IndexedDB; arquivos mapeados não são copiados.
  song.storage = 'internal';
  await saveSongRecord(song, blob, text);
}

async function saveSongRecord(song, blob, text) {
  const meta = metaOf(song);
  if (!db) {
    mem.songs.set(song.id, meta);
    if (blob) mem.files.set(song.id, { id: song.id, blob });
    else mem.files.delete(song.id);
    mem.texts.set(song.id, { id: song.id, text: text || '' });
    return;
  }
  await tx(['songs', 'files', 'texts'], 'readwrite', (stores) => {
    const jobs = [
      req(stores[0].put(meta)),
      req(stores[2].put({ id: song.id, text: text || '' }))
    ];
    // Só guarda o arquivo no IndexedDB quando ele é uma importação (cópia).
    if (blob) jobs.push(req(stores[1].put({ id: song.id, blob })));
    else jobs.push(req(stores[1].delete(song.id)));
    return Promise.all(jobs);
  });
}

async function saveMeta(song) {
  await putOne('songs', metaOf(song));
}

async function deleteSongRecord(id) {
  const affected = lists.filter((list) => list.items.includes(id));
  const updatedLists = affected.map((list) => ({
    ...list,
    items: list.items.filter((item) => item !== id),
    updatedAt: Date.now()
  }));

  if (!db) {
    mem.songs.delete(id);
    mem.files.delete(id);
    mem.texts.delete(id);
    mem.originals.delete(id);
    for (const list of updatedLists) mem.lists.set(list.id, list);
    return updatedLists;
  }

  await tx(['songs', 'files', 'texts', 'originals', 'lists'], 'readwrite', (stores) => {
    const ops = [
      req(stores[0].delete(id)),
      req(stores[1].delete(id)),
      req(stores[2].delete(id)),
      req(stores[3].delete(id))
    ];
    for (const list of updatedLists) ops.push(req(stores[4].put(list)));
    return Promise.all(ops);
  });

  return updatedLists;
}

async function readFolderEntries(folder) {
  const entries = [];
  try {
    const iterator = typeof folder.values === 'function' ? folder.values() : folder.entries();
    if (!iterator || typeof iterator.next !== 'function') return entries;
    while (true) {
      const step = await iterator.next();
      if (step.done) break;
      const value = step.value;
      if (Array.isArray(value)) entries.push(value);
      else if (value) entries.push([value.name, value]);
    }
  } catch (err) { /* pasta inacessível */ }
  return entries;
}

async function collectFolderFiles(folder, prefix, depth, out) {
  if (depth > MAX_FOLDER_DEPTH || out.length >= MAX_FOLDER_FILES) return out;

  const entries = await readFolderEntries(folder);
  for (const entry of entries) {
    const name = Array.isArray(entry) ? entry[0] : entry.name;
    const handle = Array.isArray(entry) ? entry[1] : entry;
    if (!name || name.startsWith('.') || !handle) continue;

    if (handle.kind === 'directory') {
      await collectFolderFiles(handle, prefix ? prefix + '/' + name : name, depth + 1, out);
    } else if (handle.kind === 'file' && isSupportedFile(name)) {
      out.push({ handle, path: prefix ? prefix + '/' + name : name, name });
    }
    if (out.length >= MAX_FOLDER_FILES) break;
  }
  return out;
}

async function scanLibraryFolder(options = {}) {
  if (folderScanning) {
    if (!options.silent) toast('A pasta já está sendo lida.', 'error');
    return null;
  }
  if (!bankHandle) {
    const restored = await restoreDirHandle();
    if (!restored) {
      if (!options.silent) openFolderModal();
      return null;
    }
  }
  const hasPermission = await ensureFolderPermission();
  if (!hasPermission) {
    if (!options.silent) toast('Libere o acesso à pasta para atualizar a lista.', 'error');
    return null;
  }

  // Modelo novo: não restaurar cifras-backup.json automaticamente (índice oficial: .cifras-indice.json).

  folderScanning = true;
  const seenKeys = new Set();
  const hidden = new Set(hiddenPaths().map(comparablePath));
  let added = 0;
  let updated = 0;
  let found = 0;
  let hiddenCount = 0;
  let limitReached = false;
  let usedCache = false;
  let cachedIndex = null;
  const indexEntries = [];

  // Índices para não varrer a biblioteca inteira a cada arquivo da pasta.
  const byPath = new Map();
  const byInternal = new Map();
  const byName = new Map();
  const registerSong = (song) => {
    if (!song) return;
    const pathKey = song.folderPath ? comparablePath(song.folderPath) : '';
    if (pathKey) byPath.set(pathKey, song);
    const nameKey = comparableName(song.file || song.name);
    if (nameKey) {
      if (!byName.has(nameKey)) byName.set(nameKey, []);
      const list = byName.get(nameKey);
      if (!list.includes(song)) list.push(song);
    }
    if (!song.folderPath && song.source !== 'folder') {
      const key = nameKey + '|' + (Number(song.size) || 0);
      if (!byInternal.has(key)) byInternal.set(key, []);
      const list = byInternal.get(key);
      if (!list.includes(song)) list.push(song);
    }
  };
  songs.forEach(registerSong);
  const findInternalSong = (name, size) => {
    const nameKey = comparableName(name);
    const exact = (byInternal.get(nameKey + '|' + (Number(size) || 0)) || [])
      .find((song) => !song.folderPath && song.source !== 'folder');
    if (exact) return exact;
    return (byInternal.get(nameKey + '|0') || [])
      .find((song) => !song.folderPath && song.source !== 'folder') || null;
  };

  try {
    if (options.silent && bankHandle) {
      try {
        cachedIndex = await getFolderIndex();
        if (cachedIndex && cachedIndex.dirName === bankHandle.name && Array.isArray(cachedIndex.entries) && cachedIndex.entries.length) {
          usedCache = true;
          setProgress(0.1, 'Verificando com índice da pasta…');
          for (const entry of cachedIndex.entries) {
            if (!entry || !entry.path) continue;
            const key = comparablePath(entry.path);
            seenKeys.add(key);
            if (hidden.has(key)) hiddenCount++;
          }
        }
      } catch (err) { /* ignora cache */ }
    }

    if (!usedCache) {
      setProgress(0.05, 'Lendo a pasta ' + bankHandle.name + '…');
      const items = await collectFolderFiles(bankHandle, '', 0, []);
      if (items.length >= MAX_FOLDER_FILES) limitReached = true;
      const scannedPaths = new Set(items.map((item) => comparablePath(item.path)));

    for (const item of items) {
      found++;
      if (found > MAX_FOLDER_FILES) break;
      const relativePath = item.path;
      const relativeKey = comparablePath(relativePath);
      seenKeys.add(relativeKey);

      if (hidden.has(relativeKey)) {
        hiddenCount++;
        continue;
      }

      let file;
      try {
        file = await item.handle.getFile();
      } catch (err) {
        continue;
      }
      const type = fileType(file.name);
      if (!type) continue;

      let song = byPath.get(relativeKey) || null;
      const isNew = !song;
      if (!song) {
        // Aproveita uma importação antiga do mesmo arquivo, sem duplicar.
        song = findInternalSong(file.name, file.size);
      }
      if (!song) {
        // Depois de reinstalar o app ou mover a pasta, o caminho do backup pode
        // não bater com o caminho atual. Se o nome e o tamanho forem únicos,
        // reaproveita a mesma cifra (mantendo ID, repertórios, etiquetas etc.).
        const candidates = (byName.get(comparableName(file.name)) || []).filter((candidate) => {
          if (!candidate.folderPath) return false;
          if (scannedPaths.has(comparablePath(candidate.folderPath))) return false;
          if (candidate.size && file.size && Number(candidate.size) !== file.size) return false;
          return true;
        });
        if (candidates.length === 1) song = candidates[0];
      }

      if (!song) {
        song = {
          id: uid(),
          name: baseName(file.name) || file.name,
          file: file.name,
          type,
          artist: '',
          key: '',
          tags: [],
          fav: false,
          added: Date.now(),
          addedAt: Date.now(),
          updatedAt: Date.now(),
          source: 'folder',
          text: ''
        };
        songs.push(song);
      }

      const previousFolderPath = song.folderPath;
      const sizeChanged = !isNew && Number(song.size) !== file.size;
      const changed = isNew ||
        song.file !== file.name ||
        song.type !== type ||
        sizeChanged ||
        song.folderPath !== relativePath ||
        song.missing ||
        song.source !== 'folder';

      song.file = file.name;
      song.type = type;
      song.size = file.size;
      song.folderPath = relativePath;
      song.source = 'folder';
      song.storage = 'folder';
      song.missing = false;
      registerSong(song);
      if (previousFolderPath && comparablePath(previousFolderPath) !== relativeKey) {
        byPath.delete(comparablePath(previousFolderPath));
      }

      // Arquivo alterado/movido fora do app: texto será reindexado em segundo plano.

      if (isNew) {
        added++;
      } else if (changed) {
        updated++;
      }

      if (changed) {
        buildHay(song);
        await saveMeta(song);
      }

      if (!options.silent) {
        try {
          indexEntries.push({ path: relativePath, name: file.name, size: file.size });
        } catch (err) { /* ignore */ }
      }

      if (found % 10 === 0) {
        const fraction = Math.min(0.95, 0.15 + found / MAX_FOLDER_FILES);
        setProgress(fraction, 'Encontrados ' + found + ' arquivo(s)…');
      }
      }

      if (!options.silent && bankHandle) {
        try {
          await saveFolderIndex({ dirName: bankHandle.name, scannedAt: Date.now(), entries: indexEntries });
        } catch (err) { /* ignore */ }
      }
    } else if (usedCache && cachedIndex) {
      const scannedPaths = new Set(cachedIndex.entries.map(e => comparablePath(e.path)));
      for (const entry of cachedIndex.entries) {
        if (!entry || !entry.path) continue;
        if (hidden.has(comparablePath(entry.path))) continue;
        const entryPathKey = comparablePath(entry.path);
        let song = byPath.get(entryPathKey) || null;
        if (!song && entry.name) {
          song = findInternalSong(entry.name, entry.size);
        }
        if (!song && entry.name) {
          const candidates = (byName.get(comparableName(entry.name)) || []).filter(c => {
            if (!c.folderPath) return false;
            if (scannedPaths.has(comparablePath(c.folderPath))) return false;
            if (c.size && entry.size && Number(c.size) !== Number(entry.size)) return false;
            return true;
          });
          if (candidates.length === 1) song = candidates[0];
        }
        if (!song) continue;
        const prev = song.folderPath;
        const sizeChanged = Number(song.size) !== Number(entry.size);
        const changed = song.file !== entry.name || sizeChanged || song.folderPath !== entry.path || song.missing || song.source !== 'folder';
        song.file = entry.name || song.file;
        song.size = entry.size != null ? entry.size : song.size;
        song.folderPath = entry.path;
        song.source = 'folder';
        song.storage = 'folder';
        song.missing = false;
        registerSong(song);
        if (prev && comparablePath(prev) !== entryPathKey) byPath.delete(comparablePath(prev));
        // metadados preservados; reindexação em segundo plano cuida do texto
        if (changed) { updated++; buildHay(song); await saveMeta(song); }
      }
    }

    // Marca (sem apagar) as cifras que sumiram da pasta.
    let missing = 0;
    if (!options.silent || usedCache) {
      for (const song of songs) {
        if (song.source !== 'folder' || !song.folderPath) continue;
        const key = comparablePath(song.folderPath);
        if (!seenKeys.has(key) && !song.missing) {
          song.missing = true;
          await saveMeta(song);
          missing++;
        } else if (seenKeys.has(key) && song.missing) {
          song.missing = false;
          await saveMeta(song);
        }
      }
    } else if (added > 0 || updated > 0) {
      for (const song of songs) {
        if (song.source !== 'folder' || !song.folderPath) continue;
        const key = comparablePath(song.folderPath);
        if (!seenKeys.has(key) && !song.missing) {
          song.missing = true;
          await saveMeta(song);
          missing++;
        } else if (seenKeys.has(key) && song.missing) {
          song.missing = false;
          await saveMeta(song);
        }
      }
    }

    await loadAll();
    render();
    // Garante que a pasta tenha o backup do banco mesmo sem alterações
    // (por exemplo, na primeira vez que a pasta é escolhida).
    const mapped = songs.filter((song) => song.folderPath).length;
    if (!options.silent) {
      const parts = [];
      if (added) parts.push(added + ' nova(s)');
      if (updated) parts.push(updated + ' atualizada(s)');
      if (missing) parts.push(missing + ' ausente(s)');
      if (hiddenCount) parts.push(hiddenCount + ' oculta(s)');
      toast(parts.length ? parts.join(' · ') : 'Tudo em dia: ' + mapped + ' arquivo(s) na pasta.');
      if (limitReached) {
        toast('A pasta é muito grande: listamos os primeiros ' + MAX_FOLDER_FILES + ' arquivos.', 'error');
      }
    }
    return { added, updated, missing, mapped, found };
  } catch (err) {
    console.error('Falha ao ler a pasta', err);
    if (!options.silent) toast('Não foi possível ler a pasta das cifras.', 'error');
    return null;
  } finally {
    folderScanning = false;
    setProgress(null);
  }
}

/* Prepara a busca pelo texto de uma cifra, em segundo plano. */
async function indexSongText(song) {
  if (!song || !song.id || song.text || !['pdf', 'docx'].includes(song.type)) return;
  if (indexingIds.has(song.id)) return;
  indexingIds.add(song.id);
  try {
    const file = await loadFile(song);
    if (!file) return;
    const text = await extractText({ name: song.file || song.name }, await file.arrayBuffer());
    if (!text) return;
    const current = songById(song.id) || song;
    current.text = text;
    buildHay(current);
    await saveMeta(current);
    await putOne('texts', { id: current.id, text });
  } catch (err) {
    console.warn('Não foi possível preparar a busca de ' + song.name, err);
  } finally {
    indexingIds.delete(song.id);
  }
}

async function indexFolderTexts() {
  if (folderIndexing) {
    toast('A preparação da busca já está em andamento.', 'error');
    return;
  }
  if (!bankHandle && !(await restoreDirHandle())) {
    toast('Escolha a pasta das cifras primeiro.', 'error');
    return;
  }
  if (!(await ensureFolderPermission())) {
    toast('Libere o acesso à pasta para preparar a busca.', 'error');
    return;
  }

  const pendingIndex = songs.filter((song) => song.folderPath && !song.missing &&
    (song.type === 'pdf' || song.type === 'docx') && !song.text);
  if (!pendingIndex.length) {
    toast('A busca pelo texto já está pronta.');
    return;
  }

  folderIndexing = true;
  let done = 0;
  let failed = 0;
  try {
    for (const song of pendingIndex) {
      setProgress(0.05 + done / pendingIndex.length * 0.9,
        'Lendo ' + (done + 1) + ' de ' + pendingIndex.length + ': ' + song.name);
      try {
        await indexSongText(song);
      } catch (err) {
        failed++;
      }
      done++;
    }
    await loadAll();
    render();
    toast('Busca preparada em ' + (done - failed) + ' cifra(s).', failed ? 'error' : '');
  } finally {
    folderIndexing = false;
    setProgress(null);
  }
}

/* ---------- tela da pasta ---------- */
const BACKUP_FILENAME = 'cifras-backup.json';

async function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result || '';
      const base64 = String(result).split(',')[1] || '';
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function base64ToBlob(base64, mimeType = 'application/octet-stream') {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType });
}

async function writeFileToFolder(filename, content) {
  if (!bankHandle) return null;
  try {
    const handle = await bankHandle.getFileHandle(filename, { create: true });
    const writable = await handle.createWritable();
    await writable.write(content);
    await writable.close();
    return handle;
  } catch (err) {
    console.error('Falha ao gravar arquivo na pasta', err);
    throw err;
  }
}

async function writeFileByPath(path, content) {
  if (!bankHandle) return null;
  const parts = String(path || '').split('/').filter(Boolean);
  if (!parts.length) return null;
  let folder = bankHandle;
  for (let index = 0; index < parts.length - 1; index++) {
    folder = await folder.getDirectoryHandle(parts[index], { create: true });
  }
  const handle = await folder.getFileHandle(parts[parts.length - 1], { create: true });
  const writable = await handle.createWritable();
  await writable.write(content);
  await writable.close();
  return handle;
}

async function removeFileByPath(path) {
  if (!bankHandle) throw new Error('Pasta não conectada.');
  const parts = String(path || '').split('/').filter(Boolean);
  if (!parts.length) throw new Error('Caminho inválido.');
  let folder = bankHandle;
  for (let index = 0; index < parts.length - 1; index++) {
    folder = await folder.getDirectoryHandle(parts[index]);
  }
  await folder.removeEntry(parts[parts.length - 1]);
}

async function readFileFromFolder(filename) {
  if (!bankHandle) return null;
  try {
    const handle = await bankHandle.getFileHandle(filename);
    return await handle.getFile();
  } catch (err) {
    return null;
  }
}

async function detectFolderBackup() { return null; }

async function exportDbToFolder() { return null; }

async function buildBackupBlob(options = {}) {
  const silent = Boolean(options.silent);
  const [songMetas, listRecords, textRecords, fileRecords, originalRecords] = await Promise.all([
    getAll('songs'),
    getAll('lists'),
    getAll('texts'),
    getAll('files'),
    getAll('originals')
  ]);

  const files = [];
  for (let i = 0; i < fileRecords.length; i++) {
    const rec = fileRecords[i];
    if (!rec || !rec.blob) continue;
    if (!silent) {
      setProgress(0.05 + (i / Math.max(1, fileRecords.length)) * 0.4, 'Salvando arquivos importados...');
    }
    try {
      const base64 = await blobToBase64(rec.blob);
      files.push({ id: rec.id, type: rec.blob.type || 'application/octet-stream', data: base64 });
    } catch (err) {
      console.warn('Não foi possível incluir arquivo no backup', rec.id, err);
    }
  }

  const originals = [];
  for (let i = 0; i < originalRecords.length; i++) {
    const rec = originalRecords[i];
    if (!rec || !rec.blob) continue;
    try {
      const base64 = await blobToBase64(rec.blob);
      originals.push({ id: rec.id, type: rec.blob.type || 'application/pdf', data: base64 });
    } catch (err) {
      console.warn('Não foi possível incluir o original no backup', rec.id, err);
    }
  }

  const backup = {
    app: 'sistema-cifras',
    schema: 2,
    version: DB_VERSION,
    exportedAt: Date.now(),
    songs: songMetas,
    lists: listRecords,
    texts: textRecords,
    hidden: hiddenPaths(),
    files,
    originals
  };
  return new Blob([JSON.stringify(backup)], { type: 'application/json' });
}

async function exportBackupFile() {
  try {
    setProgress(0.05, 'Montando backup...');
    const blob = await buildBackupBlob({});
    const date = new Date().toISOString().slice(0, 10);
    downloadBlob(blob, 'cifras-backup-' + date + '.json');
    setProgress(null);
    toast('Backup baixado (' + formatBytes(blob.size) + ').');
  } catch (err) {
    console.error('Falha ao baixar backup', err);
    setProgress(null);
    toast('Não foi possível montar o backup.', 'error');
  }
}

async function importDbFromFolder() { return null; }

function openFolderModal() {
  const bank = bankHandle || pendingBankHandle;
  const general = generalHandle || pendingGeneralHandle;
  const bankNeedsPermission = !bankHandle && Boolean(pendingBankHandle);
  const generalNeedsPermission = !generalHandle && Boolean(pendingGeneralHandle);
  const mapped = songs.filter((song) => song.folderPath).length;
  const missing = songs.filter((song) => song.missing).length;
  const supported = folderSupported();

  const areaBlock = (area, handle, needsPermission, label, hint) => {
    const name = handle ? handle.name : '';
    return `
      <p class="export-title">${esc(label)}</p>
      ${name
        ? `<p class="export-info">Pasta: <strong>${esc(name)}</strong>
            ${needsPermission ? ' · <strong>acesso precisa ser liberado</strong>' : ''}</p>`
        : `<p class="export-info">${esc(hint)}</p>`}
      <div class="modal-actions">
        <button class="primary grow" data-act="folder-pick-${area}">${name ? 'Trocar pasta' : 'Escolher pasta'}</button>
        ${name ? `<button data-act="folder-permission-${area}">${needsPermission ? 'Liberar acesso' : 'Reconectar'}</button>` : ''}
      </div>
      ${name ? `<div class="modal-actions"><button class="danger" data-act="folder-forget-${area}">Esquecer esta pasta</button></div>` : ''}`;
  };

  $('#modalBody').innerHTML = `
    <h2 id="modalTitle">Pastas das cifras</h2>
    ${mapped
      ? `<p class="export-info">${mapped} arquivo(s) da pasta na biblioteca${missing ? ' · ' + missing + ' ausente(s)' : ''}.</p>`
      : ''}
    ${supported
      ? `
        ${areaBlock('banco', bank, bankNeedsPermission, 'Banco de cifras', 'Pasta onde já estão as cifras (PDF/DOCX/imagens). Usada para busca e importação.')}
        <div class="modal-actions">
          <button data-act="folder-scan" ${bankHandle ? '' : 'disabled'}>Atualizar lista</button>
        </div>
        ${areaBlock('geral', general, generalNeedsPermission, 'Pasta geral (repertórios)', 'Pasta com subpastas; cada subpasta é um repertório. Pode ser escolhida independentemente do banco.')}
      `
      : `<p class="export-info export-warn">
          Este navegador não permite escolher uma pasta. Nesse caso, use
          <strong>Importar arquivos / pasta</strong> e selecione tudo o que está dentro dela
          (isso cria uma cópia no aplicativo).
        </p>`}
    <p class="export-title">Índice de busca do banco</p>
    <p class="export-info">
      O app guarda metadados e o texto das cifras em <strong>${esc(INDEX_FILENAME)}</strong> na raiz do banco.
      Esse arquivo é atualizado em segundo plano quando a pasta é aberta.
    </p>
    <p class="export-info" id="storageEstimate">Calculando espaço usado…</p>
    <p class="export-title">Outros arquivos</p>
    <p class="export-info">Também é possível importar arquivos avulsos ou uma pasta inteira como cópia.</p>
    <div class="modal-actions">
      <button data-act="folder-import">Importar arquivos / pasta</button>
      ${hiddenPaths().length
        ? `<button data-act="folder-unhide">Mostrar ${hiddenPaths().length} oculto(s)</button>`
        : ''}
    </div>
    <div class="modal-actions">
      <button data-act="cancel-export">Fechar</button>
    </div>
  `;
  showModal();
  updateStorageEstimate();
}

async function updateStorageEstimate() {
  const el = $('#storageEstimate');
  if (!el) return;
  if (!navigator.storage || !navigator.storage.estimate) {
    el.textContent = 'Este navegador não informa o espaço usado.';
    return;
  }
  try {
    const estimate = await navigator.storage.estimate();
    const usage = formatBytes(estimate.usage || 0);
    const quota = estimate.quota ? formatBytes(estimate.quota) : '';
    el.textContent = 'Espaço usado pelo app: ' + usage + (quota ? ' de ' + quota + ' disponíveis.' : '.');
  } catch (err) {
    el.textContent = '';
  }
}

async function loadAll() {
  const [songMetas, listRecords, textRecords] = await Promise.all([
    getAll('songs'),
    getAll('lists'),
    getAll('texts')
  ]);

  const textMap = new Map(textRecords.map((item) => [item.id, item.text || '']));
  songs = songMetas.map((meta) => {
    const song = { ...meta, text: textMap.get(meta.id) || '' };
    buildHay(song);
    return song;
  });

  lists = listRecords
    .map((list) => ({ ...list, items: Array.isArray(list.items) ? list.items : [] }))
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || a.name.localeCompare(b.name, 'pt'));

  if (openList && !listById(openList)) openList = null;
  if (editingList && !listById(editingList)) editingList = null;
}

/* ============================================================
   Importação
   ============================================================ */
async function sha256(buffer) {
  try {
    if (!window.crypto || !crypto.subtle) return null;
    if (buffer.byteLength > 80 * 1024 * 1024) return null;
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  } catch (err) {
    return null;
  }
}

async function extractText(file, buffer, onPage) {
  const name = file.name.toLowerCase();
  try {
    if (name.endsWith('.pdf') && window.pdfjsLib) {
      const doc = await pdfjsLib.getDocument({ data: buffer.slice(0), ...PDF_OPTIONS }).promise;
      const parts = [];
      const total = doc.numPages;
      for (let pageNumber = 1; pageNumber <= total; pageNumber++) {
        const page = await doc.getPage(pageNumber);
        const content = await page.getTextContent();
        parts.push(content.items.map((item) => item.str).join(' '));
        try { page.cleanup(); } catch (ignore) { /* ignore */ }
        if (onPage) onPage(pageNumber, total);
        if (pageNumber % 5 === 0) {
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      }
      await doc.destroy();
      return parts.join('\n').trim();
    }

    if (name.endsWith('.docx') && window.mammoth) {
      const result = await mammoth.extractRawText({ arrayBuffer: buffer.slice(0) });
      return String(result.value || '').trim();
    }
  } catch (err) {
    console.warn('Não foi possível extrair o texto de ' + file.name, err);
  }
  return '';
}

async function importFiles(fileList, options = {}) {
  const files = Array.from(fileList || []).filter((file) => isSupportedFile(file.name));
  if (!files.length) {
    toast('Escolha arquivos PDF, DOCX, DOC, PNG ou JPG.', 'error');
    return;
  }
  if (importing) {
    toast('Aguarde a importação atual terminar.', 'error');
    return;
  }

  const copyToFolder = options.copyToFolder !== false;
  importing = true;
  try {
    await requestPersistence();

    let canWriteFolder = false;
    if (copyToFolder && (bankHandle || pendingBankHandle)) {
      canWriteFolder = await ensureFolderPermission();
      if (!canWriteFolder) {
        toast('Sem permissão de escrita na pasta: as cifras serão guardadas só no app.', 'error');
      }
    }

    setProgress(0, 'Preparando importação…');
    toast('Importando ' + files.length + ' arquivo(s)…');

    let imported = 0;
    let updated = 0;
    let failed = 0;
    let withoutText = 0;
    let savedToFolder = 0;
    let keptInApp = 0;

    for (let index = 0; index < files.length; index++) {
      const file = files[index];
      setProgress(index / files.length, 'Lendo ' + (index + 1) + ' de ' + files.length + ': ' + file.name);

      if (file.size > MAX_FILE_BYTES) {
        failed++;
        toast(file.name + ' é grande demais (limite de ' +
          Math.round(MAX_FILE_BYTES / 1024 / 1024) + ' MB).', 'error');
        continue;
      }

      let existing = null;
      let before = null;
      try {
        const buffer = await file.arrayBuffer();
        const hash = await sha256(buffer);
        const text = await extractText(file, buffer, (page, total) => {
          if (!total) return;
          setProgress(
            (index + page / total) / files.length,
            'Lendo ' + file.name + ' — página ' + page + ' de ' + total
          );
        });
        const targetName = canWriteFolder ? file.name : null;
        existing = songs.find((song) =>
          (targetName && song.folderPath === targetName) ||
          (!song.folderPath && String(song.file || '').toLowerCase() === file.name.toLowerCase())
        );
        const type = fileType(file.name) || file.name.split('.').pop().toLowerCase();
        const blob = new Blob([buffer], { type: mimeOf(file.name) });
        const now = Date.now();
        before = existing ? {
          file: existing.file,
          size: existing.size,
          type: existing.type,
          hash: existing.hash,
          updatedAt: existing.updatedAt,
          text: existing.text,
          storage: existing.storage,
          source: existing.source,
          folderPath: existing.folderPath,
          missing: existing.missing
        } : null;

        let song;
        if (existing) {
          existing.file = file.name;
          existing.size = file.size;
          existing.type = type;
          existing.hash = hash;
          existing.updatedAt = now;
          existing.text = text;
          song = existing;
        } else {
          song = {
            id: uid(),
            name: baseName(file.name) || file.name,
            file: file.name,
            size: file.size,
            type,
            artist: '',
            key: '',
            tags: [],
            fav: false,
            added: now,
            updatedAt: now,
            source: 'local',
            hash,
            text
          };
        }

        setProgress((index + 0.9) / files.length, 'Salvando ' + file.name + '…');
        let storedInFolder = false;
        if (targetName) {
          try {
            await writeFileToFolder(targetName, blob);
            storedInFolder = true;
            savedToFolder++;
          } catch (err) {
            console.error('Falha ao gravar ' + file.name + ' na pasta', err);
            if (existing && existing.folderPath) throw err;
            keptInApp++;
          }
        }

        if (storedInFolder) {
          song.storage = 'folder';
          song.source = 'folder';
          song.folderPath = targetName;
          song.missing = false;
          await saveSongRecord(song, null, text);
        } else {
          song.storage = 'internal';
          song.source = 'local';
          song.folderPath = undefined;
          song.missing = false;
          await storeFile(song, blob, text);
        }
        buildHay(song);

        if (existing) {
          await saveMeta(existing);
        }

        if (existing) {
          updated++;
        } else {
          songs.push(song);
          imported++;
        }

        if (!text && type !== 'doc' && type !== 'image') withoutText++;
      } catch (err) {
        console.error('Falha ao importar ' + file.name, err);
        if (existing && before) {
          Object.assign(existing, before);
          buildHay(existing);
        }
        failed++;
      }

      setProgress((index + 1) / files.length, 'Importando ' + (index + 1) + ' de ' + files.length + '…');
    }

    const parts = [];
    if (imported) parts.push(imported + ' importada(s)');
    if (updated) parts.push(updated + ' atualizada(s)');
    if (savedToFolder) parts.push(savedToFolder + ' na pasta');
    if (keptInApp) parts.push(keptInApp + ' só no app');
    if (withoutText) parts.push(withoutText + ' sem texto pesquisável');
    if (failed) parts.push(failed + ' com erro');
    toast(parts.length ? parts.join(' · ') : 'Nenhum arquivo foi importado.', failed ? 'error' : '');
  } catch (err) {
    console.error('Falha na importação', err);
    toast('Não foi possível concluir a importação.', 'error');
  } finally {
    setProgress(null);
    importing = false;
    if (!db && !storageWarningShown) {
      storageWarningShown = true;
      toast('Armazenamento local indisponível: os dados valem só nesta sessão.', 'error');
    }
    render();
  }
}

/* ============================================================
   Lista e busca
   ============================================================ */
function filtered() {
  const terms = norm(q).split(/\s+/).filter(Boolean);

  const visible = songs.filter((song) => {
    const source = indexedEntryFor(song);
    if (tag) {
      if (tag === '★') {
        if (!source.fav) return false;
      } else if (!((source.tags || []).includes(tag))) {
        return false;
      }
    }
    if (!terms.length) return true;
    const hay = source._hay || buildHay(source);
    return terms.every((word) => hay.includes(word));
  });

  const byName = (a, b) => a.name.localeCompare(b.name, 'pt', { sensitivity: 'base' });
  if (sortMode === 'recent') {
    visible.sort((a, b) => (Number(b.addedAt || b.added) || 0) - (Number(a.addedAt || a.added) || 0) || byName(a, b));
  } else if (sortMode === 'artist') {
    visible.sort((a, b) => String(a.artist || '').localeCompare(String(b.artist || ''), 'pt', { sensitivity: 'base' }) || byName(a, b));
  } else if (sortMode === 'type') {
    visible.sort((a, b) => String(a.type || '').localeCompare(String(b.type || '')) || byName(a, b));
  } else {
    visible.sort(byName);
  }
  return visible;
}

function songRow(song, options = {}) {
  const openAct = options.openAct || 'open';
  const starIcon = song.fav
    ? '<svg class="icon-star" viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>'
    : '<svg class="icon-star" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>';
  const dotsIcon = '<svg class="icon" viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><circle cx="12" cy="12" r="2"></circle><circle cx="5" cy="12" r="2"></circle><circle cx="19" cy="12" r="2"></circle></svg>';

  return `<div class="row" data-song="${song.id}">
    <button class="star ${song.fav ? 'on' : ''}" data-act="fav" data-song="${song.id}"
      aria-label="${song.fav ? 'Remover dos favoritos' : 'Marcar como favorita'}" title="Favorita">${starIcon}</button>
    <button class="main" data-act="${esc(openAct)}" data-song="${song.id}" data-path="${esc(song.folderPath || '')}">
      <span class="name">${esc(song.file || song.name)}${song.missing ? ' <span class="file-badge" title="Arquivo não encontrado na pasta">⚠</span>' : ''}</span>
      <span class="sub">${esc(subtitle(song))}</span>
    </button>
    ${song.key ? `<span class="key">${esc(song.key)}</span>` : ''}
    ${options.copy ? `
      <button class="icon-btn" data-act="update-copy" data-song="${song.id}"
        aria-label="Atualizar cópia de ${esc(song.name)}" title="Atualizar cópia">↻</button>
      <button class="icon-btn danger" data-act="remove-copy" data-song="${song.id}"
        aria-label="Remover cópia de ${esc(song.name)}" title="Remover do repertório">✕</button>` : ''}
    <button class="icon-btn" data-act="edit-song" data-song="${song.id}"
      aria-label="Editar ${esc(song.name)}" title="Editar">${dotsIcon}</button>
  </div>`;
}

function render() {
  $('#tabLibrary').classList.toggle('on', true);
  $('#tabLibrary').setAttribute('aria-selected', 'true');
  $('#searchWrap').hidden = false;
  const search = $('#search');
  if (search && search.value !== q) search.value = q;
  $('#count').textContent = songs.length + (songs.length === 1 ? ' cifra' : ' cifras');
  Promise.resolve(renderLibrary()).catch((err) => {
    console.error('Falha ao renderizar biblioteca', err);
    const main = $('#main');
    if (main) main.innerHTML = '<div class="empty">Não foi possível abrir a pasta. Tente escolher a pasta de novo.</div>';
  }).finally(() => { try { exposeState(); } catch (e) {} });
  saveSessionSoon();
}

async function renderLibrary() {
  const renderToken = ++renderLibrary._token;
  if (tag && tag !== '★' && !songs.some((song) => (song.tags || []).includes(tag))) {
    tag = '';
  }
  const tags = Array.from(new Set(songs.flatMap((song) => song.tags || [])))
    .sort((a, b) => a.localeCompare(b, 'pt', { sensitivity: 'base' }));
  const area = activeArea === 'general' ? 'general' : 'bank';
  const activeHandle = rootHandle(area);
  const pending = area === 'general' ? pendingGeneralHandle : pendingBankHandle;
  const folderName = activeHandle ? activeHandle.name : (pending ? pending.name : '');
  const rootLabel = (area === 'general' ? 'Geral' : 'Banco') + (folderName ? ': ' + folderName : '');
  const searching = norm(q).trim().length > 0 || Boolean(tag);
  const visible = filtered();

  const areaSwitch = `
    <div class="chips" style="margin-bottom:8px">
      <button class="chip ${area === 'bank' ? 'on' : ''}" data-act="switch-area" data-area="bank">Banco</button>
      <button class="chip ${area === 'general' ? 'on' : ''}" data-act="switch-area" data-area="general">Geral</button>
    </div>`;

  if (!activeHandle) {
    const pickAct = area === 'general' ? 'open-general-folder' : 'open-folder';
    const pickLabel = area === 'general' ? 'Pasta geral' : 'Pasta das cifras';
    $('#main').innerHTML = `
      ${areaSwitch}
      <div class="bar">
        <button class="primary" data-act="${pickAct}">
          <svg class="icon" viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
          ${pickLabel}
        </button>
        ${area === 'bank' ? `<button data-act="import">
          <svg class="icon" viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
          Importar arquivos
        </button>` : ''}
      </div>
      <p class="hint folder-line">${folderName
        ? `${esc(rootLabel)} · acesso precisa ser liberado`
        : (area === 'general'
          ? 'Escolha a pasta geral onde os repertórios (subpastas) ficam guardados.'
          : 'Escolha a pasta do cartão SD para usar as pastas como repertórios. Sem isso, os arquivos importados ficam nesta biblioteca local.')}</p>
      ${area === 'bank' && songs.length ? `<div class="chips">${['★', ...tags].map((tagName) => `
        <button class="chip ${tag === tagName ? 'on' : ''}" data-tag="${esc(tagName)}">${esc(tagName)}</button>
      `).join('')}</div>` : ''}
      ${area === 'bank' && visible.length
        ? visible.map(songRow).join('')
        : (area === 'bank' ? `<div class="empty">${songs.length
          ? 'Nada encontrado com essa busca ou etiqueta.'
          : '<strong>Sua biblioteca está vazia.</strong><br>Escolha a pasta onde já estão as cifras.<br><br><button class="primary" data-act="open-folder">Escolher a pasta</button>'}</div>` : '<div class="empty">Nenhuma pasta geral escolhida.</div>')}
    `;
    return;
  }

  // Busca global (desligada da navegação; mantém comportamento do banco)
  if (searching) {
    $('#main').innerHTML = `
      ${areaSwitch}
      <div class="bar">
        ${area === 'bank'
          ? '<button data-act="open-folder">Trocar pasta</button><button data-act="import">Importar arquivos</button>'
          : '<button data-act="open-general-folder">Trocar pasta</button>'}
      </div>
      <p class="hint folder-line">${esc(rootLabel)} · busca em toda a pasta</p>
      <div class="chips">${['★', ...tags].map((tagName) => `
        <button class="chip ${tag === tagName ? 'on' : ''}" data-tag="${esc(tagName)}">${esc(tagName)}</button>
      `).join('')}</div>
      ${visible.length
        ? visible.map((song) => songRow(song, { openAct: 'open-search' })).join('')
        : '<div class="empty">Nada encontrado com essa busca ou etiqueta.</div>'}
    `;
    return;
  }

  const entries = await readAreaEntries(area, currentFolderPath);
  if (renderToken !== renderLibrary._token) return;
  const breadcrumbs = [];
  const parts = currentFolderPath ? currentFolderPath.split('/').filter(Boolean) : [];
  let acc = '';
  breadcrumbs.push(`<button class="crumb" data-act="enter-folder" data-path="">${esc(rootLabel || 'Pasta')}</button>`);
  for (const part of parts) {
    acc = acc ? acc + '/' + part : part;
    breadcrumbs.push(`<span class="crumb-sep">/</span><button class="crumb" data-act="enter-folder" data-path="${esc(acc)}">${esc(part)}</button>`);
  }

  const isGeneralRoot = area === 'general' && !currentFolderPath;
  const folderRows = entries.folders.map((folder) => `
    <button class="row folder-row" data-act="enter-folder" data-path="${esc(folder.path)}">
      <span class="folder-icon" aria-hidden="true">
        <svg class="icon" viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
      </span>
      <span class="main"><span class="name">${esc(folder.name)}</span><span class="sub">Pasta</span></span>
    </button>`).join('');

  const repertoireRows = isGeneralRoot
    ? entries.files.filter((item) => item && item.isRepertoire).map((rep) => `
    <button class="row folder-row" data-act="open-repertoire" data-path="${esc(rep.path)}">
      <span class="folder-icon" aria-hidden="true">
        <svg class="icon" viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
      </span>
      <span class="main"><span class="name">${esc(rep.name)}</span><span class="sub">Repertório</span></span>
    </button>`).join('')
    : '';

  const fileRows = isGeneralRoot
    ? ''
    : entries.files.map((song) => songRow(song, { openAct: 'open-song', copy: area === 'general' })).join('');

  let bar = '';
  if (area === 'general') {
    if (!currentFolderPath) {
      bar = `
      <div class="bar">
        <div class="list-add" style="flex:1 1 260px">
          <input id="newRepertoireName" type="text" placeholder="Novo repertório" aria-label="Nome do repertório">
          <button class="primary" data-act="create-repertoire">Criar</button>
        </div>
        <button data-act="open-general-folder">Trocar pasta</button>
      </div>`;
    } else {
      bar = `
      <div class="bar">
        <button data-act="add-song">Adicionar cifra</button>
        <button data-act="export-folder" ${entries.files.length ? '' : 'disabled'}>Exportar</button>
        <button data-act="up-folder" aria-label="Subir uma pasta">↑ Subir</button>
        <button data-act="delete-repertoire" class="danger">Excluir repertório</button>
      </div>`;
    }
  } else {
    bar = `
      <div class="bar">
        ${currentFolderPath ? `<button data-act="up-folder" aria-label="Subir uma pasta">↑ Subir</button>` : ''}
        <button data-act="open-folder">Trocar pasta</button>
        <button data-act="import">Importar arquivos</button>
        <button data-act="export-folder" ${entries.files.length ? '' : 'disabled'}>Exportar</button>
      </div>`;
  }

  $('#main').innerHTML = `
    ${areaSwitch}
    ${bar}
    <p class="hint folder-line breadcrumbs">${breadcrumbs.join('')}</p>
    ${area === 'bank' && !currentFolderPath && songs.length ? `<div class="chips">${['★', ...tags].map((tagName) => `
      <button class="chip ${tag === tagName ? 'on' : ''}" data-tag="${esc(tagName)}">${esc(tagName)}</button>
    `).join('')}</div>` : ''}
    ${folderRows}${repertoireRows}${fileRows}
    ${!folderRows && !repertoireRows && !fileRows ? (isGeneralRoot ? '<div class="empty">Nenhum repertório ainda. Use "Novo repertório" para criar uma pasta.</div>' : '<div class="empty">Esta pasta não tem cifras compatíveis. Use subpastas ou importe arquivos.</div>') : ''}
  `;
}
renderLibrary._token = 0;

function addSongResultsHtml(term = '') {
  const terms = norm(term).split(/\s+/).filter(Boolean);
  const matches = filtered()
    .filter((song) => (song.rootKey || (song.folderPath ? 'bank' : 'local')) !== 'general')
    .filter((song) => {
      const source = indexedEntryFor(song);
      const hay = source._hay || buildHay(source);
      return terms.every((word) => hay.includes(word));
    })
    .slice(0, 40);
  if (!matches.length) {
    return '<div class="hint" style="padding:6px 4px">Nenhuma cifra encontrada.</div>';
  }
  return matches.map((song) => `
    <div class="row" data-song="${song.id}">
      <button class="primary grow" data-act="add-copy" data-song="${song.id}"
        aria-label="Adicionar ${esc(song.name)}">
        <span class="name">${esc(song.name || song.file)}</span>
        <span class="sub">${esc(subtitle(song))}</span>
      </button>
    </div>`).join('');
}

function openAddSongModal() {
  $('#modalBody').innerHTML = `
    <h2 id="modalTitle">Adicionar cifra</h2>
    <p class="hint">A cifra é copiada do banco para este repertório. O original não é alterado.</p>
    <input id="addSongSearch" type="search" placeholder="Buscar no banco…" autocomplete="off"
      aria-label="Buscar cifras do banco">
    <div id="addSongResults">${addSongResultsHtml('')}</div>
    <div class="modal-actions">
      <button data-act="cancel-export">Fechar</button>
    </div>`;
  showModal();
}

function addResultsHtml(list) {
  const terms = norm(addQ[list.id] || '').split(/\s+/).filter(Boolean);
  const matches = songs
    .filter((song) => !list.items.includes(song.id) && terms.every((word) => (song._hay || '').includes(word)))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt', { sensitivity: 'base' }))
    .slice(0, 30);

  if (!matches.length) {
    return '<div class="hint" style="padding:6px 4px">Nenhuma música encontrada.</div>';
  }

  return matches.map((song) => `
    <div class="row" data-song="${song.id}">
      <button class="main" data-act="add-to-list" data-list="${list.id}" data-song="${song.id}">
        <span class="name">${esc(song.name)}</span>
        <span class="sub">${esc(subtitle(song))}</span>
      </button>
      ${song.key ? `<span class="key">${esc(song.key)}</span>` : ''}
      <button class="primary" data-act="add-to-list" data-list="${list.id}" data-song="${song.id}"
        aria-label="Adicionar ${esc(song.name)}">
        <svg class="icon" viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
      </button>
    </div>
  `).join('');
}

function listCard(list) {
  const expanded = openList === list.id;
  const editing = expanded && editingList === list.id;
  const rows = list.items.map((songId, index) => {
    const song = songById(songId);
    if (!song) return '';
    const content = `<span class="name">${esc(song.name)}</span>
        <span class="sub">${esc(song.artist || (song.type ? song.type.toUpperCase() : ''))}</span>`;
    return `<div class="row ${editing ? 'editing' : ''}" data-list="${list.id}" data-song="${song.id}" data-index="${index}">
      ${editing ? `<span class="drag-handle" title="Arraste para reordenar" aria-label="Arraste para reordenar ${esc(song.name)}">
        <svg class="icon" viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><circle cx="9" cy="6" r="1.6"></circle><circle cx="15" cy="6" r="1.6"></circle><circle cx="9" cy="12" r="1.6"></circle><circle cx="15" cy="12" r="1.6"></circle><circle cx="9" cy="18" r="1.6"></circle><circle cx="15" cy="18" r="1.6"></circle></svg>
      </span>` : ''}
      <span class="index">${index + 1}</span>
      ${editing
        ? `<div class="main edit-target" aria-label="Arraste para reordenar ${esc(song.name)}">${content}</div>`
        : `<button class="main" data-act="play-list-song" data-list="${list.id}" data-index="${index}">${content}</button>`}
      ${song.key ? `<span class="key">${esc(song.key)}</span>` : ''}
      ${editing ? `<div class="actions">
        <button class="icon-btn danger" data-act="remove-from-list" data-list="${list.id}" data-index="${index}" aria-label="Remover do repertório" title="Remover do repertório">
          <svg class="icon" viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>` : ''}
    </div>`;
  }).join('');

  return `<div class="list-card">
    <div class="row list-head" data-act="toggle-list" data-list="${list.id}">
      <button class="main" data-act="toggle-list" data-list="${list.id}" aria-expanded="${expanded}">
        <span class="name"><span class="list-caret" aria-hidden="true">${expanded ? '▾' : '▸'}</span> ${esc(list.name)}</span>
        <span class="sub">${list.items.length} música(s)${editing ? ' · editando' : (expanded ? '' : ' · toque para abrir')}</span>
      </button>
      <div class="actions" data-act="noop">
        <button class="primary" data-act="play-list" data-list="${list.id}" aria-label="Tocar repertório">
          <svg class="icon" viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg><span class="label"> Tocar</span>
        </button>
        <button data-act="edit-list" data-list="${list.id}">${editing ? 'Concluir' : 'Editar'}</button>
        <button data-act="export-list" data-list="${list.id}" ${list.items.length ? '' : 'disabled'}
          aria-label="Exportar repertório em zip" title="Exportar repertório">
          <svg class="icon" viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg><span class="label"> Exportar</span>
        </button>
        <button class="danger" data-act="delete-list" data-list="${list.id}" aria-label="Excluir repertório" title="Excluir repertório">
          <svg class="icon" viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
        </button>
      </div>
    </div>
    ${expanded ? (rows
      ? `<div class="list-songs">${rows}</div>
        ${editing ? '<p class="hint drag-hint">Arraste pela alça ⠿ para reordenar. Toque em ✕ para remover.</p>' : ''}`
      : '<div class="empty" style="padding:22px 12px">Repertório vazio. Toque em Editar para adicionar músicas.</div>') : ''}
    ${editing ? `<div class="add-box">
      <input type="search" data-addq="${list.id}" placeholder="Digite para buscar e adicionar…"
        value="${esc(addQ[list.id] || '')}" autocomplete="off" aria-label="Buscar músicas para adicionar">
      <div class="add-results" data-results="${list.id}">${addResultsHtml(list)}</div>
    </div>` : ''}
  </div>`;
}

function renderListsView() {
  $('#main').innerHTML = `
    <div class="bar">
      <input type="text" id="newListName" placeholder="Nome do novo repertório" autocomplete="off">
      <button class="primary" data-act="create-list">Criar</button>
    </div>
    ${lists.length ? lists.map(listCard).join('') : '<div class="empty">Nenhum repertório ainda.<br>Crie um para organizar as músicas de cada culto.</div>'}
  `;
}

/* ============================================================
   Ações da lista de cifras e repertórios
   ============================================================ */
async function toggleFav(song) {
  song.fav = !song.fav;
  song.updatedAt = Date.now();
  try {
    await saveMeta(song);
    render();
  } catch (err) {
    console.error(err);
    toast('Não foi possível salvar a favorita.', 'error');
  }
}

function openFromLibrary(song) {
  const visible = filtered();
  queueSource = 'library';
  queue = visible.map((item) => item.id);
  qi = queue.indexOf(song.id);
  if (qi < 0) {
    queue = [song.id];
    qi = 0;
  }
  openViewer();
}

function playList(list) {
  queue = list.items.filter((id) => songById(id));
  if (!queue.length) {
    toast('Este repertório está vazio.');
    return;
  }
  queueSource = 'list';
  qi = 0;
  openViewer();
}

function playListSong(list, songId) {
  queue = list.items.filter((id) => songById(id));
  qi = queue.indexOf(songId);
  if (qi < 0) {
    queue = [songId];
    qi = 0;
  }
  queueSource = 'list';
  openViewer();
}

function updateStepButtons() {
  const prev = $('#prevSong');
  const next = $('#nextSong');
  if (prev) prev.disabled = qi <= 0;
  if (next) next.disabled = qi >= queue.length - 1;
}

function stepSong(delta) {
  if (!queue.length) return;
  const target = qi + delta;
  if (target < 0 || target >= queue.length) {
    toast(delta > 0 ? 'Esta é a última cifra.' : 'Esta é a primeira cifra.');
    return;
  }
  qi = target;
  showSong();
}

async function createList() {
  const input = $('#newListName');
  if (!input) return;
  const name = input.value.trim();
  if (!name) {
    input.focus();
    return;
  }

  const list = {
    id: uid(),
    name,
    items: [],
    createdAt: Date.now(),
    updatedAt: Date.now()
  };

  try {
    await putOne('lists', list);
    lists.push(list);
    openList = list.id;
    editingList = list.id;
    rememberOpenList();
    addQ[list.id] = '';
    render();
    pushNav('list', { view: 'lists', openList: list.id });
    requestAnimationFrame(() => {
      const field = document.querySelector('[data-addq="' + list.id + '"]');
      if (field) field.focus();
    });
  } catch (err) {
    console.error(err);
    toast('Não foi possível criar o repertório.', 'error');
  }
}

function rememberOpenList() {
  try {
    if (openList) sessionStorage.setItem(OPEN_LIST_KEY, openList);
    else sessionStorage.removeItem(OPEN_LIST_KEY);
  } catch (err) { /* ignore */ }
}

function focusAddField(listId) {
  requestAnimationFrame(() => {
    const field = document.querySelector('[data-addq="' + listId + '"]');
    if (field) field.focus();
  });
}

async function toggleList(list) {
  const opening = openList !== list.id;
  openList = opening ? list.id : null;
  if (!opening && editingList === list.id) editingList = null;
  if (opening && editingList && editingList !== list.id) editingList = null;
  rememberOpenList();
  render();
  if (opening) pushNav('list', { view: 'lists', openList: list.id });
  else backNav('list');
  saveSession();
}

async function toggleEditList(list) {
  if (editingList === list.id) {
    editingList = null;
    render();
    return;
  }
  openList = list.id;
  editingList = list.id;
  rememberOpenList();
  if (!addQ[list.id]) addQ[list.id] = '';
  render();
  focusAddField(list.id);
}

async function addToLibraryList(list, songId) {
  if (list.items.includes(songId)) return;
  list.items.push(songId);
  list.updatedAt = Date.now();
  try {
    await putOne('lists', list);
    addQ[list.id] = '';
    render();
    focusAddField(list.id);
  } catch (err) {
    console.error(err);
    toast('Não foi possível adicionar a música.', 'error');
  }
}

function dragAfterRow(container, y, draggedRow) {
  const rows = Array.from(container.querySelectorAll('.row[data-index]'))
    .filter((row) => row !== draggedRow && !row.classList.contains('dragging'));
  let closest = { offset: -Infinity, row: null };
  for (const row of rows) {
    const box = row.getBoundingClientRect();
    const offset = y - box.top - box.height / 2;
    if (offset < 0 && offset > closest.offset) {
      closest = { offset, row };
    }
  }
  return closest.row;
}

async function reorderList(list, orderedIds) {
  const visible = new Set(orderedIds);
  let next = 0;
  const items = list.items.map((id) => (visible.has(id) ? orderedIds[next++] : id));
  if (items.every((id, index) => id === list.items[index])) {
    render();
    return;
  }
  list.items = items;
  list.updatedAt = Date.now();
  try {
    await putOne('lists', list);
    render();
    toast('Ordem atualizada.');
  } catch (err) {
    console.error(err);
    render();
    toast('Não foi possível salvar a nova ordem.', 'error');
  }
}

async function removeListItem(list, index) {
  const [removedId] = list.items.splice(index, 1);
  list.updatedAt = Date.now();
  try {
    await putOne('lists', list);
    render();
    if (removedId) {
      toastWithAction('Música removida do repertório.', 'Desfazer', async () => {
        const target = listById(list.id);
        if (!target) return;
        target.items.splice(Math.min(index, target.items.length), 0, removedId);
        target.updatedAt = Date.now();
        await putOne('lists', target);
        render();
        toast('Música devolvida ao repertório.');
      });
    }
  } catch (err) {
    console.error(err);
    toast('Não foi possível remover a música.', 'error');
  }
}

async function deleteList(list) {
  if (!confirm('Excluir o repertório "' + list.name + '"? As cifras continuam na biblioteca.')) return;
  try {
    await deleteOne('lists', list.id);
    lists = lists.filter((item) => item.id !== list.id);
    if (openList === list.id) {
      openList = null;
      rememberOpenList();
    }
    if (editingList === list.id) editingList = null;
    render();
    if (historyState().openList === list.id) backNav('list');
    toastWithAction('Repertório excluído.', 'Desfazer', async () => {
      await putOne('lists', list);
      if (!listById(list.id)) lists.push(list);
      render();
      toast('Repertório restaurado.');
    });
  } catch (err) {
    console.error(err);
    toast('Não foi possível excluir o repertório.', 'error');
  }
}

/* ============================================================
   Exportação de repertório (zip)
   ============================================================ */
function openExportModal(list) {
  if (!list.items.length) {
    toast('Este repertório está vazio.');
    return;
  }
  pendingExport = null;

  const found = list.items.map(songById).filter(Boolean);
  const exportableSongs = found.filter((song) => song.type === 'pdf' || song.type === 'image');
  const otherSongs = found.filter((song) => song.type !== 'pdf' && song.type !== 'image');
  const total = found.reduce((sum, song) => sum + (Number(song.size) || 0), 0);
  const missing = list.items.length - found.length;
  const big = total > MAX_ZIP_BYTES;

  $('#modalBody').innerHTML = `
    <h2 id="modalTitle">Exportar repertório</h2>
    <div class="file-name">${esc(list.name)}</div>
    <p class="export-info">
      ${found.length} música(s) · ${formatBytes(total)} no total.
    </p>
    ${big ? `<p class="export-info export-warn">Repertório grande: o tablet pode demorar e precisar de memória. Se falhar, exporte em partes.</p>` : ''}
    ${missing ? `<p class="export-info export-warn">${missing} música(s) não estão mais na biblioteca e ficarão de fora.</p>` : ''}

    <h3 class="export-title">Zip com os arquivos originais</h3>
    <p class="export-info">Reúne PDFs, DOCs e imagens como estão, na ordem do repertório. Nada é alterado.</p>
    <div class="modal-actions">
      <button class="primary grow" data-act="export-zip-download" data-list="${list.id}">⤓ Baixar .zip</button>
      <button data-act="export-zip-share" data-list="${list.id}">Compartilhar</button>
    </div>

    <h3 class="export-title">PDF único (PDFs e imagens)</h3>
    <p class="export-info">
      Junta as cifras em PDF e as imagens PNG/JPEG em um só PDF, na ordem do repertório, bom para ler, imprimir ou enviar pelo celular.
      ${exportableSongs.length ? '' : '<br><strong>Este repertório não tem nenhuma cifra em PDF ou imagem.</strong>'}
    </p>
    ${otherSongs.length ? `<p class="export-info export-warn">Ficarão de fora do PDF único (${otherSongs.length}): ${esc(otherSongs.slice(0, 8).map((song) => song.name).join(', '))}${otherSongs.length > 8 ? '…' : ''}. Use o zip para levá-las.</p>` : ''}
    <div class="modal-actions">
      <button class="primary grow" data-act="export-pdf-download" data-list="${list.id}" ${exportableSongs.length ? '' : 'disabled'}>⤓ Baixar .pdf</button>
      <button data-act="export-pdf-share" data-list="${list.id}" ${exportableSongs.length ? '' : 'disabled'}>Compartilhar</button>
    </div>

    <div class="modal-actions">
      <button data-act="cancel-export">Cancelar</button>
    </div>
  `;
  showModal();
}

async function buildListZip(list, onProgress) {
  if (!window.JSZip) throw new Error('JSZip não carregado');

  const songs = [];
  const missing = [];
  for (let index = 0; index < list.items.length; index++) {
    const song = songById(list.items[index]);
    if (!song) {
      missing.push('(removida da biblioteca)');
      continue;
    }
    const record = await resolveBlob(song, { fresh: true });
    if (!record) {
      missing.push(song.name);
      continue;
    }
    songs.push({ song, blob: record });
    if (onProgress) {
      onProgress(
        (index + 1) / list.items.length * 0.35,
        'Lendo ' + (index + 1) + ' de ' + list.items.length + ': ' + song.name
      );
    }
  }

  if (!songs.length) throw new Error('Nenhum arquivo encontrado neste aparelho.');

  const zip = new JSZip();
  const used = new Set();
  for (let index = 0; index < songs.length; index++) {
    const { song, blob } = songs[index];
    const extension = extensionOf(song);
    const base = sanitizeFileName(
      String(song.name || baseName(song.file) || 'cifra').replace(/\.(pdf|docx?|png|jpe?g|webp)$/i, '')
    );
    const prefix = String(index + 1).padStart(2, '0') + ' - ';
    let name = prefix + base + extension;
    let duplicate = 2;
    while (used.has(name.toLowerCase())) {
      name = prefix + base + ' (' + duplicate++ + ')' + extension;
    }
    used.add(name.toLowerCase());
    zip.file(name, blob, { compression: 'STORE' });
    if (onProgress) {
      onProgress(
        0.35 + (index + 1) / songs.length * 0.25,
        'Adicionando ' + (index + 1) + ' de ' + songs.length + '…'
      );
    }
  }

  const filename = sanitizeFileName(list.name || 'repertorio') + ' - cifras.zip';
  const blob = await zip.generateAsync(
    { type: 'blob', compression: 'STORE' },
    (meta) => {
      if (onProgress) {
        onProgress(0.6 + (meta.percent / 100) * 0.4, 'Montando o zip… ' + Math.round(meta.percent) + '%');
      }
    }
  );

  return { blob, filename, count: songs.length, missing };
}

async function exportListZip(list, action) {
  if (exporting) {
    toast('Aguarde a exportação atual terminar.', 'error');
    return;
  }

  exporting = true;
  try {
    const result = await buildListZip(list, (fraction, message) => setProgress(fraction, message));
    pendingExport = { kind: 'zip', filename: result.filename, blob: result.blob };

    if (action === 'download') {
      downloadBlob(result.blob, result.filename);
      closeModal();
      const note = result.missing.length
        ? ' Ficaram de fora: ' + result.missing.join(', ') + '.'
        : '';
      toast('Zip baixado: ' + result.count + ' arquivo(s), ' + formatBytes(result.blob.size) + '.' + note,
        result.missing.length ? 'error' : '');
    } else {
      openExportReadyModal(result.filename, result.blob, result.count,
        result.missing.length ? 'Ficaram de fora: ' + result.missing.join(', ') : '');
    }
  } catch (err) {
    console.error('Falha ao montar o zip', err);
    toast(err && err.message ? err.message : 'Não foi possível montar o zip.', 'error');
  } finally {
    exporting = false;
    setProgress(null);
  }
}

/* ---------- PDF único ---------- */
async function pdfBytesForSong(song, onProgress) {
  let raw;
  if (currentBlobSongId === song.id && currentBlob) {
    raw = await currentBlob.arrayBuffer();
  } else {
    const record = await resolveBlob(song, { fresh: true });
    if (!record) return null;
    raw = await record.arrayBuffer();
  }

  // Copia os bytes sem abrir o PDF no pdf.js, para preservar cifras escritas à mão.
  const fresh = new Uint8Array(raw);
  try {
    const document = await PDFLib.PDFDocument.load(fresh, { ignoreEncryption: true });
    // Se o PDF tiver páginas rotacionadas, congela a rotação nas páginas para o merge sair correto.
    const rotated = document.getPages().filter((page) => page.getRotation().angle % 360 !== 0).length;
    if (rotated) return await document.save();
  } catch (err) {
    if (onProgress) onProgress(null, song.name + ': não foi possível ler, ficará de fora.');
    return null;
  }
  return raw;
}

async function imageBlobToPng(blob) {
  if (!window.createImageBitmap) throw new Error('Este navegador não consegue converter esta imagem.');
  const bitmap = await createImageBitmap(blob);
  try {
    let width = bitmap.width;
    let height = bitmap.height;
    // Evita estourar a memória ao converter fotos de celular muito grandes.
    if (width * height > MAX_IMAGE_PIXELS) {
      const factor = Math.sqrt(MAX_IMAGE_PIXELS / (width * height));
      width = Math.max(1, Math.round(width * factor));
      height = Math.max(1, Math.round(height * factor));
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Não foi possível preparar a imagem.');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const png = await new Promise((resolve, reject) => {
      canvas.toBlob((result) => {
        if (result) resolve(result);
        else reject(new Error('Não foi possível converter a imagem.'));
      }, 'image/png');
    });
    return { bytes: new Uint8Array(await png.arrayBuffer()), kind: 'png' };
  } finally {
    if (bitmap.close) bitmap.close();
  }
}

async function imageDataForSong(song) {
  const blob = await resolveBlob(song, { fresh: true });
  if (!blob) return null;
  const file = String(song.file || song.name || '').toLowerCase();
  const type = String(blob.type || '').toLowerCase();
  if (type === 'image/png' || file.endsWith('.png')) {
    return { bytes: new Uint8Array(await blob.arrayBuffer()), kind: 'png' };
  }
  if (type === 'image/jpeg' || type === 'image/jpg' || file.endsWith('.jpg') || file.endsWith('.jpeg')) {
    return { bytes: new Uint8Array(await blob.arrayBuffer()), kind: 'jpg' };
  }
  return imageBlobToPng(blob);
}

/* Todas as páginas do PDF único saem no mesmo tamanho A4. A orientação
   (retrato ou paisagem) é definida pela primeira cifra do repertório. */
const PDF_A4_SHORT = 595.28;
const PDF_A4_LONG = 841.89;

function pdfPageInfo(page) {
  let box;
  try { box = page.getCropBox(); } catch (err) { box = page.getMediaBox(); }
  const angle = ((Number(page.getRotation().angle) || 0) % 360 + 360) % 360;
  const swap = angle === 90 || angle === 270;
  return {
    angle,
    width: swap ? box.height : box.width,
    height: swap ? box.width : box.height,
    cropWidth: box.width,
    cropHeight: box.height,
    box
  };
}

function a4SizeFor(width, height) {
  return width > height
    ? { width: PDF_A4_LONG, height: PDF_A4_SHORT }
    : { width: PDF_A4_SHORT, height: PDF_A4_LONG };
}

async function imagePixelSize(imageData) {
  if (!window.createImageBitmap) return null;
  const mime = imageData.kind === 'png' ? 'image/png' : 'image/jpeg';
  const bitmap = await createImageBitmap(new Blob([imageData.bytes], { type: mime }));
  try {
    return { width: bitmap.width, height: bitmap.height };
  } finally {
    if (bitmap.close) bitmap.close();
  }
}

async function targetPageSizeForItems(items, getSourceDoc) {
  for (const item of items) {
    if (item.kind !== 'pdf') continue;
    try {
      const source = await getSourceDoc(item);
      const info = pdfPageInfo(source.getPage(0));
      return a4SizeFor(info.width, info.height);
    } catch (err) {
      /* tenta o próximo item */
    }
  }
  for (const item of items) {
    if (item.kind !== 'image') continue;
    try {
      const size = await imagePixelSize(item.image);
      if (size) return a4SizeFor(size.width, size.height);
    } catch (err) {
      /* usa retrato como padrão */
    }
    break;
  }
  return { width: PDF_A4_SHORT, height: PDF_A4_LONG };
}

/* Desenha cada página da cifra dentro de uma página A4, sem cortar e
   preservando a proporção. A rotação original da página é aplicada aqui. */
async function appendPdfPages(pdf, source, target) {
  for (const sourcePage of source.getPages()) {
    const info = pdfPageInfo(sourcePage);
    const scale = Math.min(target.width / info.width, target.height / info.height);
    const drawWidth = info.cropWidth * scale;
    const drawHeight = info.cropHeight * scale;
    const theta = -info.angle * Math.PI / 180;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    const corners = [
      [0, 0],
      [drawWidth, 0],
      [0, drawHeight],
      [drawWidth, drawHeight]
    ].map(([x, y]) => [x * cos - y * sin, x * sin + y * cos]);
    const minX = Math.min(...corners.map((point) => point[0]));
    const maxX = Math.max(...corners.map((point) => point[0]));
    const minY = Math.min(...corners.map((point) => point[1]));
    const maxY = Math.max(...corners.map((point) => point[1]));

    const embedded = await pdf.embedPage(sourcePage, {
      left: info.box.x,
      bottom: info.box.y,
      right: info.box.x + info.box.width,
      top: info.box.y + info.box.height
    });
    const page = pdf.addPage([target.width, target.height]);
    page.drawPage(embedded, {
      x: (target.width - (maxX - minX)) / 2 - minX,
      y: (target.height - (maxY - minY)) / 2 - minY,
      width: drawWidth,
      height: drawHeight,
      rotate: PDFLib.degrees((360 - info.angle) % 360)
    });
  }
}

async function appendImagePage(pdf, imageData, target) {
  const image = imageData.kind === 'png'
    ? await pdf.embedPng(imageData.bytes)
    : await pdf.embedJpg(imageData.bytes);
  const { width, height } = image.scale(1);
  const scale = Math.min(target.width / width, target.height / height);
  const drawWidth = width * scale;
  const drawHeight = height * scale;
  const page = pdf.addPage([target.width, target.height]);
  page.drawImage(image, {
    x: (target.width - drawWidth) / 2,
    y: (target.height - drawHeight) / 2,
    width: drawWidth,
    height: drawHeight
  });
}

async function buildListPdf(list, onProgress) {
  if (!window.PDFLib) throw new Error('pdf-lib não carregado');

  const items = [];
  const missing = [];
  const skipped = [];

  for (let index = 0; index < list.items.length; index++) {
    const song = songById(list.items[index]);
    if (!song) {
      missing.push('(removida da biblioteca)');
      continue;
    }
    if (song.type === 'pdf') {
      const bytes = await pdfBytesForSong(song, onProgress);
      if (!bytes) {
        skipped.push(song.name);
        continue;
      }
      items.push({ kind: 'pdf', song, bytes });
    } else if (song.type === 'image') {
      try {
        const image = await imageDataForSong(song);
        if (!image) {
          skipped.push(song.name);
          continue;
        }
        items.push({ kind: 'image', song, image });
      } catch (err) {
        console.warn('Não foi possível ler a imagem ' + song.name, err);
        skipped.push(song.name);
        if (onProgress) onProgress(null, song.name + ': imagem não suportada, ficará de fora.');
        continue;
      }
    } else {
      skipped.push(song.name);
      continue;
    }
    if (onProgress) {
      onProgress(
        (index + 1) / list.items.length * 0.35,
        'Lendo ' + (index + 1) + ' de ' + list.items.length + ': ' + song.name
      );
    }
  }

  if (!items.length) throw new Error('Nenhuma cifra em PDF ou imagem pôde ser usada.');

  const sourceDocs = new Map();
  const getSourceDoc = async (item) => {
    if (!sourceDocs.has(item)) {
      sourceDocs.set(item, await PDFLib.PDFDocument.load(item.bytes, { ignoreEncryption: true }));
    }
    return sourceDocs.get(item);
  };
  const target = await targetPageSizeForItems(items, getSourceDoc);

  const merged = await PDFLib.PDFDocument.create();
  let used = 0;
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    try {
      if (item.kind === 'pdf') {
        const source = await getSourceDoc(item);
        try {
          await appendPdfPages(merged, source, target);
        } finally {
          // Libera o PDF de origem assim que ele foi incorporado.
          sourceDocs.delete(item);
        }
      } else {
        await appendImagePage(merged, item.image, target);
      }
      used++;
    } catch (err) {
      console.warn('Não foi possível juntar ' + item.song.name, err);
      skipped.push(item.song.name);
    }
    if (onProgress) {
      onProgress(
        0.35 + (index + 1) / items.length * 0.55,
        'Juntando ' + (index + 1) + ' de ' + items.length + ': ' + item.song.name
      );
    }
  }

  if (!used) throw new Error('Nenhuma cifra em PDF ou imagem pôde ser usada.');

  if (onProgress) onProgress(0.92, 'Gerando o PDF…');
  const bytes = await merged.save({ useObjectStreams: true });
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const filename = sanitizeFileName(list.name || 'repertorio') + ' - cifras.pdf';

  return {
    blob,
    filename,
    count: used,
    missing,
    skipped,
    notes: skipped.length ? 'Ficaram de fora: ' + skipped.join(', ') : ''
  };
}

async function songsForFolderExport() {
  const current = String(currentFolderPath || '').replace(/^\/+|\/+$/g, '');
  const { files } = await readAreaEntries(activeArea, current);
  return files.map((song) => {
    const existing = songs.find((item) => item.folderPath === song.folderPath && (item.rootKey || 'bank') === (song.rootKey || activeArea));
    if (existing) {
      if (!existing.name) existing.name = song.name;
      return existing;
    }
    song.id = song.id || uid();
    songs.push(song);
    mem.songs.set(song.id, song);
    mem.texts.set(song.id, '');
    buildHay(song);
    return song;
  });
}

async function openFolderExportModal() {
  const areaHandle = rootHandle(activeArea);
  if (!areaHandle) { toast(activeArea === 'general' ? 'Escolha a pasta geral primeiro.' : 'Escolha a pasta das cifras primeiro.'); return; }
  const files = await songsForFolderExport();
  const list = { id: '__folder__', name: currentFolderPath ? currentFolderPath.split('/').pop() : (areaHandle.name || 'Pasta'), items: files.map((s) => s.id) };
  window.__folderExportList = list;
  const exportableZip = files.filter((song) => !song.missing);
  const exportablePdf = files.filter((song) => song && (song.type === 'pdf' || song.type === 'image'));
  const otherSongs = files.filter((song) => song && song.type !== 'pdf' && song.type !== 'image');
  $('#modalBody').innerHTML = `
    <h2 id="modalTitle">Exportar pasta</h2>
    <p class="muted" style="margin:0 0 10px">Exporta os arquivos desta pasta (<strong>${esc(list.name)}</strong>).</p>
    <p class="export-info">Arquivos nesta pasta: <strong>${files.length}</strong> · prontos para o ZIP: <strong>${exportableZip.length}</strong>.</p>
    <div class="modal-actions">
      <button class="primary grow" data-act="export-folder-zip-download" ${exportableZip.length ? '' : 'disabled'}>⤓ Baixar ZIP</button>
      <button data-act="export-folder-zip-share" ${exportableZip.length ? '' : 'disabled'}>Compartilhar ZIP</button>
    </div>
    <div class="divider"></div>
    <p class="export-info">PDFs/imagens para juntar num PDF só: <strong>${exportablePdf.length}</strong>.</p>
    ${otherSongs.length ? `<p class="export-info export-warn">Ficarão de fora do PDF único (${otherSongs.length}): ${esc(otherSongs.slice(0, 8).map((song) => song.name).join(', '))}${otherSongs.length > 8 ? '…' : ''}. Use o ZIP para levá-las.</p>` : ''}
    <div class="modal-actions">
      <button class="primary grow" data-act="export-folder-pdf-download" ${exportablePdf.length ? '' : 'disabled'}>⤓ Baixar .pdf</button>
      <button data-act="export-folder-pdf-share" ${exportablePdf.length ? '' : 'disabled'}>Compartilhar PDF</button>
    </div>
    <div class="modal-actions"><button data-act="cancel-export">Cancelar</button></div>
  `;
  showModal();
}

async function exportCurrentFolder(format, action) {
  const list = window.__folderExportList;
  if (!list) { toast('Abra a exportação da pasta novamente.', 'error'); return; }
  if (format === 'zip') return exportListZip(list, action);
  return exportListPdf(list, action);
}

async function exportListPdf(list, action) {
  if (exporting) {
    toast('Aguarde a exportação atual terminar.', 'error');
    return;
  }

  exporting = true;
  try {
    const result = await buildListPdf(list, (fraction, message) => {
      if (fraction == null) {
        toast(message, 'error');
        return;
      }
      setProgress(fraction, message);
    });
    pendingExport = { kind: 'pdf', filename: result.filename, blob: result.blob };

    if (action === 'download') {
      downloadBlob(result.blob, result.filename);
      closeModal();
      toast('PDF baixado: ' + result.count + ' cifra(s), ' + formatBytes(result.blob.size) + '.' +
        (result.notes ? ' ' + result.notes + '.' : ''), result.notes ? 'error' : '');
    } else {
      openExportReadyModal(result.filename, result.blob, result.count, result.notes);
    }
  } catch (err) {
    console.error('Falha ao montar o PDF único', err);
    toast(err && err.message ? err.message : 'Não foi possível montar o PDF único.', 'error');
  } finally {
    exporting = false;
    setProgress(null);
  }
}

function openExportReadyModal(filename, blob, count, note) {
  $('#modalBody').innerHTML = `
    <h2 id="modalTitle">Arquivo pronto</h2>
    <div class="file-name">${esc(filename)}</div>
    <p class="export-info">${count} cifra(s) · ${formatBytes(blob.size)}</p>
    ${note ? `<p class="export-info export-warn">${esc(note)}</p>` : ''}
    <div class="modal-actions">
      <button class="primary grow" data-act="share-export">Compartilhar</button>
      <button data-act="download-export">Baixar</button>
      <button data-act="cancel-export">Fechar</button>
    </div>
  `;
  showModal();
}

async function sharePendingExport() {
  if (!pendingExport) return;
  const { blob, filename, kind } = pendingExport;
  const file = new File([blob], filename, {
    type: kind === 'pdf' ? 'application/pdf' : 'application/zip'
  });

  let canShare = false;
  try {
    canShare = Boolean(navigator.canShare && navigator.canShare({ files: [file] }));
  } catch (err) {
    canShare = false;
  }

  if (canShare) {
    try {
      await navigator.share({ files: [file], title: filename });
      closeModal();
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      console.warn('Compartilhamento do arquivo indisponível, baixando.', err);
    }
  }

  downloadBlob(blob, filename);
  closeModal();
  toast('Compartilhamento indisponível: o arquivo foi baixado.');
}

function showModal() {
  const modal = $('#modal');
  if (!modal.classList.contains('show')) {
    modalReturnFocus = document.activeElement;
    closeViewerMenu({ fromHistory: true, silent: true });
    if (historyState().cifras === 'menu') {
      const current = historyState();
      try { history.replaceState({ cifras: 'modal', depth: Number(current.depth) || 1, view: current.view || view, t: Date.now() }, ''); } catch (err) { pushNav('modal'); }
    } else {
      pushNav('modal');
    }
  }
  modal.classList.add('show');
  modal.setAttribute('aria-hidden', 'false');
  requestAnimationFrame(() => {
    const box = $('#modalBody');
    if (!box) return;
    const first = box.querySelector('input, select, textarea, button');
    if (first) {
      try { first.focus({ preventScroll: true }); } catch (err) { first.focus(); }
    }
  });
}

/* ============================================================
   Edição de metadados
   ============================================================ */
function openEdit(song) {
  editingSongId = song.id;
  const mapped = Boolean(song.folderPath) || song.source === 'folder';
  $('#modalBody').innerHTML = `
    <h2 id="modalTitle">Editar cifra</h2>
    <div class="file-name">${esc(song.file)}</div>
    <label for="editName">Nome</label>
    <input id="editName" type="text" value="${esc(song.name)}">
    <label for="editArtist">Artista</label>
    <input id="editArtist" type="text" value="${esc(song.artist)}">
    <label for="editKey">Tom</label>
    <input id="editKey" type="text" value="${esc(song.key)}" placeholder="G, Am, F#…">
    <label for="editTags">Etiquetas (separadas por vírgula)</label>
    <input id="editTags" type="text" value="${esc((song.tags || []).join(', '))}" placeholder="louvor, adoração, Natal">
    <div class="modal-actions">
      <button class="primary grow" data-act="save-edit">Salvar</button>
      <button data-act="cancel-edit">Cancelar</button>
    </div>
    <div class="modal-actions">
      ${mapped
        ? `<button data-act="delete-song">Ocultar da biblioteca</button>
           <button class="danger" data-act="delete-file">Apagar da pasta</button>`
        : `<button class="danger" data-act="delete-song">Excluir do aparelho</button>`}
    </div>
  `;
  showModal();
  requestAnimationFrame(() => {
    const nameInput = $('#editName');
    if (nameInput) {
      nameInput.focus();
      nameInput.setSelectionRange(nameInput.value.length, nameInput.value.length);
    }
  });
}

function closeModal(options = {}) {
  const modal = $('#modal');
  const wasOpen = modal.classList.contains('show');
  modal.classList.remove('show');
  modal.setAttribute('aria-hidden', 'true');
  editingSongId = null;
  pendingExport = null;
  if (wasOpen && modalReturnFocus && document.contains(modalReturnFocus)) {
    try { modalReturnFocus.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
  }
  modalReturnFocus = null;
  if (wasOpen && !options.fromHistory) backNav('modal');
  saveSession();
}

function trapModalFocus(event) {
  const modal = $('#modal');
  if (!modal.classList.contains('show')) return;
  const focusable = Array.from(modal.querySelectorAll(
    'button:not([disabled]):not([hidden]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  )).filter((el) => el.offsetParent !== null || el === document.activeElement);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

async function saveEdit() {
  const song = songById(editingSongId);
  if (!song) {
    closeModal();
    return;
  }
  const name = $('#editName').value.trim();
  if (!name) {
    $('#editName').focus();
    toast('O nome não pode ficar vazio.', 'error');
    return;
  }
  song.name = name;
  song.artist = $('#editArtist').value.trim();
  song.key = $('#editKey').value.trim();
  song.tags = Array.from(new Set(
    $('#editTags').value.split(',').map((item) => item.trim()).filter(Boolean)
  ));
  song.updatedAt = Date.now();
  buildHay(song);

  try {
    await saveMeta(song);
    closeModal();
    render();
    toast('Cifra atualizada.');
  } catch (err) {
    console.error(err);
    toast('Não foi possível salvar as alterações.', 'error');
  }
}

async function deleteSong(song) {
  const count = lists.filter((list) => list.items.includes(song.id)).length;
  const mapped = Boolean(song.folderPath) || song.source === 'folder';
  const warning = (mapped
    ? 'Ocultar "' + song.name + '" da biblioteca?\n\nO arquivo original continua na pasta do tablet.'
    : 'Excluir "' + song.name + '" do aparelho?') +
    (count ? '\n\nEla também será removida de ' + count + ' repertório(s).' : '');
  if (!confirm(warning)) return;

  const snapshot = JSON.parse(JSON.stringify(song));
  const affectedLists = lists
    .filter((list) => list.items.includes(song.id))
    .map((list) => ({ ...list, items: list.items.slice() }));
  let keptBlob = null;
  if (!mapped) {
    try { keptBlob = await loadFile(song); } catch (err) { /* ignore */ }
  }

  try {
    // Cifras mapeadas não são apagadas do tablet; ficam ocultas para não voltar na próxima leitura.
    if (mapped && song.folderPath) {
      hideFolderPath(song.folderPath);
    }
    const updatedLists = await deleteSongRecord(song.id);
    songs = songs.filter((item) => item.id !== song.id);
    for (const updated of updatedLists) {
      const index = lists.findIndex((list) => list.id === updated.id);
      if (index >= 0) lists[index] = updated;
    }
    closeModal();
    render();
    toastWithAction(
      mapped ? 'Oculta da biblioteca. O arquivo continua na pasta.' : 'Cifra excluída do aparelho.',
      'Desfazer',
      async () => {
        if (mapped && snapshot.folderPath) {
          setHiddenPaths(hiddenPaths().filter((path) => path !== snapshot.folderPath));
        }
        await saveSongRecord(snapshot, keptBlob, snapshot.text || '');
        if (!songById(snapshot.id)) songs.push(snapshot);
        for (const oldList of affectedLists) {
          const target = listById(oldList.id);
          if (target) {
            target.items = oldList.items;
            target.updatedAt = Date.now();
            await putOne('lists', target);
          } else {
            lists.push(oldList);
            await putOne('lists', oldList);
          }
        }
        render();
        toast('Cifra restaurada.');
      }
    );
  } catch (err) {
    console.error(err);
    toast('Não foi possível excluir a cifra.', 'error');
  }
}

async function deleteFolderFile(song) {
  if (!song || !song.folderPath) {
    toast('Este arquivo não está na pasta mapeada.', 'error');
    return;
  }
  if (!bankHandle) {
    const restored = await restoreDirHandle();
    if (!restored) {
      toast('Conecte a pasta das cifras para apagar o arquivo.', 'error');
      return;
    }
  }
  const ok = await ensureFolderPermission();
  if (!ok) {
    toast('Sem permissão para apagar da pasta.', 'error');
    return;
  }
  if (!confirm('Apagar DEFINITIVAMENTE "' + song.file + '" da pasta?\n\n' +
    'O arquivo será removido do tablet e não poderá ser recuperado pelo app.')) return;

  try {
    try {
      await removeFileByPath(song.folderPath);
    } catch (err) {
      if (!err || err.name !== 'NotFoundError') throw err;
    }

    setHiddenPaths(hiddenPaths().filter((path) => path !== song.folderPath));
    const updatedLists = await deleteSongRecord(song.id);
    songs = songs.filter((item) => item.id !== song.id);
    for (const updated of updatedLists) {
      const index = lists.findIndex((list) => list.id === updated.id);
      if (index >= 0) lists[index] = updated;
    }
    closeModal();
    render();
    toast('Arquivo apagado da pasta.');
  } catch (err) {
    console.error('Falha ao apagar arquivo da pasta', err);
    toast('Não foi possível apagar o arquivo da pasta.', 'error');
  }
}

/* ============================================================
   Visualizador (modo palco)
   ============================================================ */
function pageWidth() {
  const width = viewerBodyWidth();
  return Math.min(4000, Math.max(160, (width - 16) * zoom));
}

function viewerBodyWidth() {
  const body = $('#viewerBody');
  return body.clientWidth || 360;
}

function destroyPdfDoc(doc) {
  if (!doc) return;
  try {
    const result = doc.destroy();
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch (err) { /* ignore */ }
}

function resetPdf() {
  if (pageObserver) {
    pageObserver.disconnect();
    pageObserver = null;
  }
  for (const record of renderedPages.values()) {
    if (record.task) {
      try { record.task.cancel(); } catch (err) { /* ignore */ }
    }
  }
  renderedPages.clear();
  renderingPages.clear();
  pageElements = [];
  if (currentDoc) {
    if (!currentDocSongId || preloadedPdfDocs.get(currentDocSongId) !== currentDoc) {
      destroyPdfDoc(currentDoc);
    }
    currentDoc = null;
    currentDocSongId = null;
  }
}

function clearPreloadedQueue() {
  preloadToken++;
  preloadedFiles.clear();
  preloadPromises.clear();
  for (const doc of preloadedPdfDocs.values()) {
    if (doc !== currentDoc) destroyPdfDoc(doc);
  }
  preloadedPdfDocs.clear();
}

function invalidatePreloadedSong(songId, blob) {
  const doc = preloadedPdfDocs.get(songId);
  if (doc) {
    preloadedPdfDocs.delete(songId);
    if (doc !== currentDoc) destroyPdfDoc(doc);
  }
  preloadPromises.delete(songId);
  if (blob) preloadedFiles.set(songId, blob);
  else preloadedFiles.delete(songId);
}

async function preloadSong(song, token) {
  if (!song || song.missing) return;
  if (song.folderPath && !bankHandle) return;
  if (preloadedFiles.has(song.id) &&
    (song.type !== 'pdf' || preloadedPdfDocs.has(song.id) || !window.pdfjsLib)) return;

  const running = preloadPromises.get(song.id);
  if (running) {
    try { await running; } catch (err) { /* ignore */ }
    return;
  }

  const job = (async () => {
    let blob = preloadedFiles.get(song.id);
    if (!blob) {
      try {
        blob = await loadFile(song);
      } catch (err) {
        return;
      }
      if (!blob || token !== preloadToken) return;
      preloadedFiles.set(song.id, blob);
    }

    if (song.type !== 'pdf' || !window.pdfjsLib || preloadedPdfDocs.has(song.id)) return;

    let doc;
    try {
      doc = await pdfjsLib.getDocument({ data: await blob.arrayBuffer(), ...PDF_OPTIONS }).promise;
    } catch (err) {
      console.warn('Não foi possível pré-carregar a cifra ' + song.name, err);
      return;
    }

    if (token !== preloadToken || !viewerOpen || preloadedFiles.get(song.id) !== blob) {
      destroyPdfDoc(doc);
      return;
    }

    const current = preloadedPdfDocs.get(song.id);
    if (current) destroyPdfDoc(doc);
    else preloadedPdfDocs.set(song.id, doc);
  })();

  preloadPromises.set(song.id, job);
  try {
    await job;
  } finally {
    if (preloadPromises.get(song.id) === job) preloadPromises.delete(song.id);
  }
}

function startPreloadQueue() {
  const token = ++preloadToken;
  const ids = [];
  for (let offset = 1; offset <= PRELOAD_RADIUS; offset++) {
    if (qi + offset < queue.length) ids.push(queue[qi + offset]);
    if (qi - offset >= 0) ids.push(queue[qi - offset]);
  }
  (async () => {
    for (const id of ids) {
      if (token !== preloadToken || !viewerOpen) return;
      await preloadSong(songById(id), token);
      if (token !== preloadToken || !viewerOpen) return;
    }
  })();
}

async function openViewer(options = {}) {
  if (!queue.length) return;
  clearPreloadedQueue();
  viewerOpen = true;
  pushNav('viewer');
  const viewer = $('#viewer');
  viewer.classList.add('show');
  viewer.setAttribute('aria-hidden', 'false');
  updateWakeLock();
  await showSong();
  startPreloadQueue();
  if (options.scrollTop || options.scrollLeft) {
    requestAnimationFrame(() => {
      const body = $('#viewerBody');
      if (!body) return;
      body.scrollTop = Math.max(0, Number(options.scrollTop) || 0);
      body.scrollLeft = Math.max(0, Number(options.scrollLeft) || 0);
    });
  }
  saveSession();
  try { exposeState(); } catch (e) {}
}

function closeViewer(options = {}) {
  if (!viewerOpen) return;
  viewerOpen = false;
  pinchState = null;
  swipeState = null;
  renderGeneration++;
  resetPdf();
  clearPreloadedQueue();
  currentBlob = null;
  currentBlobSongId = null;
  if (currentObjectUrl) {
    URL.revokeObjectURL(currentObjectUrl);
    currentObjectUrl = null;
  }
  const viewer = $('#viewer');
  viewer.classList.remove('show');
  viewer.setAttribute('aria-hidden', 'true');
  closeViewerMenu({ fromHistory: true, silent: true });
  $('#viewerBody').innerHTML = '';
  $('#viewerTitle').textContent = '';
  updateWakeLock();
  if (!options.fromHistory) backNav('viewer');
  saveSession();
}

function closeViewerMenu(options = {}) {
  const menu = $('#viewerMenu');
  const moreBtn = $('#viewerMoreBtn');
  if (!menu) return;
  const wasOpen = !menu.hidden;
  menu.hidden = true;
  if (moreBtn) moreBtn.setAttribute('aria-expanded', 'false');
  if (wasOpen && !options.fromHistory && !options.silent) backNav('menu');
}

function openViewerMenu() {
  const menu = $('#viewerMenu');
  const moreBtn = $('#viewerMoreBtn');
  if (!menu || !menu.hidden) return;
  menu.hidden = false;
  if (moreBtn) moreBtn.setAttribute('aria-expanded', 'true');
  pushNav('menu');
}

function openPageJump() {
  if (!currentDoc || !pageElements.length) return;
  const body = $('#viewerBody');
  const bodyRect = body.getBoundingClientRect();
  let current = 1;
  for (const page of pageElements) {
    const rect = page.getBoundingClientRect();
    if (rect.bottom > bodyRect.top + 8) {
      current = Number(page.dataset.page) || 1;
      break;
    }
  }
  const answer = window.prompt('Ir para a página (1–' + pageElements.length + '):', String(current));
  if (answer == null) return;
  const number = Math.max(1, Math.min(pageElements.length, Math.round(Number(answer)) || 1));
  const page = pageElements[number - 1];
  if (page) {
    page.scrollIntoView({ block: 'start', behavior: 'smooth' });
    saveSessionSoon();
  }
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else if (document.documentElement.requestFullscreen) {
      await document.documentElement.requestFullscreen();
    } else {
      toast('Este navegador não permite tela cheia.', 'error');
    }
  } catch (err) {
    toast('Não foi possível entrar em tela cheia.', 'error');
  }
}

async function showSong() {
  const song = currentSong();
  if (!song) {
    closeViewer();
    return;
  }
  const token = ++renderGeneration;
  resetPdf();
  currentBlob = null;
  currentBlobSongId = null;
  if (currentObjectUrl) {
    URL.revokeObjectURL(currentObjectUrl);
    currentObjectUrl = null;
  }
  const body = $('#viewerBody');
  body.scrollTop = 0;
  body.classList.toggle('invert', invert);
  body.innerHTML = '<div class="viewer-msg">Carregando…</div>';
  $('#viewerTitle').textContent =
    (queue.length > 1 ? (qi + 1) + '/' + queue.length + ' · ' : '') +
    song.name + (song.key ? ' · ' + song.key : '');
  updateStepButtons();
  updatePageJumpButton(song);

  if (song.missing) {
    // Mesmo marcada como ausente, tenta abrir: a pasta pode ter sido
    // reconectada ou o arquivo pode ter sido movido para outro caminho.
    body.innerHTML = '<div class="viewer-msg">Procurando o arquivo na pasta…</div>';
  }

  let blob;
  try {
    blob = await loadFile(song);
  } catch (err) {
    console.error(err);
  }

  if (token !== renderGeneration) return;

  if (!blob) {
    const needsReconnect = !bankHandle;
    if (song.folderPath && needsReconnect) {
      body.innerHTML = '<div class="viewer-msg">A pasta das cifras não está conectada.<br>' +
        'Toque em “Pasta das cifras” e depois em “Reconectar” para liberar o acesso.</div>';
    } else if (song.folderPath) {
      body.innerHTML = '<div class="viewer-msg">O arquivo não foi encontrado na pasta.<br>' +
        'Toque em “Pasta das cifras” e depois em “Atualizar lista”.</div>';
    } else {
      body.innerHTML = '<div class="viewer-msg">O arquivo não foi encontrado neste aparelho.<br>Importe novamente.</div>';
    }
    return;
  }

  if (song.missing) {
    song.missing = false;
    await saveMeta(song);
    render();
  }
  currentBlob = blob;
  currentBlobSongId = song.id;
  preloadedFiles.set(song.id, blob);

  try {
    if (song.type === 'pdf') {
      if (!window.pdfjsLib) throw new Error('pdf.js não carregado');
      let doc = preloadedPdfDocs.get(song.id);
      if (!doc) {
        const running = preloadPromises.get(song.id);
        if (running) {
          try { await running; } catch (err) { /* ignore */ }
          if (token !== renderGeneration) return;
          doc = preloadedPdfDocs.get(song.id);
        }
      }
      if (!doc) {
        doc = await pdfjsLib.getDocument({ data: await blob.arrayBuffer(), ...PDF_OPTIONS }).promise;
        if (token !== renderGeneration) {
          destroyPdfDoc(doc);
          return;
        }
        preloadedPdfDocs.set(song.id, doc);
      }
      currentDoc = doc;
      currentDocSongId = song.id;
      await setupPdf(doc, token);
    } else if (song.type === 'docx') {
      if (!window.mammoth) throw new Error('mammoth não carregado');
      const result = await mammoth.convertToHtml({ arrayBuffer: await blob.arrayBuffer() });
      if (token !== renderGeneration) return;
      body.innerHTML = '<div class="doc" style="font-size:' + (16 * zoom) + 'px">' +
        sanitizeHtml(result.value) + '</div>';
    } else if (song.type === 'image') {
      currentObjectUrl = URL.createObjectURL(blob);
      const wrap = document.createElement('div');
      wrap.className = 'image-view';
      const image = document.createElement('img');
      image.src = currentObjectUrl;
      image.alt = song.name;
      wrap.appendChild(image);
      body.innerHTML = '';
      body.appendChild(wrap);
      applyImageZoom();
    } else {
      body.innerHTML = '<div class="viewer-msg">Arquivos .doc antigos não abrem no navegador.<br>' +
        'Use “Mais opções → Baixar cópia” para editar no Word e salvar como .docx ou PDF.</div>';
    }
    prunePreload();

    // Prepara a busca pelo texto aos poucos, sem atrasar a abertura.
    if (song.folderPath && !song.text && (song.type === 'pdf' || song.type === 'docx')) {
      setTimeout(() => { indexSongText(songById(song.id) || song); }, 1200);
    }
  } catch (err) {
    console.error('Falha ao abrir a cifra', err);
    if (token === renderGeneration) {
      body.innerHTML = '<div class="viewer-msg">Não foi possível abrir este arquivo.<br>' +
        'Tente baixá-lo em “Mais opções → Baixar cópia”.</div>';
    }
  }
}

function sanitizeHtml(html) {
  const parsed = new DOMParser().parseFromString(String(html || ''), 'text/html');
  parsed.querySelectorAll('script,style,iframe,object,embed,link,meta,base,form,input,button,textarea,select').forEach((node) => node.remove());
  parsed.querySelectorAll('*').forEach((node) => {
    for (const attr of Array.from(node.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim().toLowerCase();
      if (name.startsWith('on') || ((name === 'href' || name === 'src') && value.startsWith('javascript:'))) {
        node.removeAttribute(attr.name);
      }
    }
    if (node.tagName === 'IMG') node.setAttribute('loading', 'lazy');
  });
  return parsed.body.innerHTML;
}

async function setupPdf(doc, token) {
  const first = await doc.getPage(1);
  if (token !== renderGeneration) return;
  const firstViewport = first.getViewport({ scale: 1 });
  const ratio = firstViewport.width / firstViewport.height;
  try { first.cleanup(); } catch (err) { /* ignore */ }

  const wrapper = document.createElement('div');
  wrapper.className = 'pdf-pages';
  const width = pageWidth();

  for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
    const page = document.createElement('div');
    page.className = 'pdf-page';
    page.dataset.page = String(pageNumber);
    page.style.width = width + 'px';
    page.style.aspectRatio = ratio + '';
    page.setAttribute('aria-label', 'Página ' + pageNumber);
    const number = document.createElement('span');
    number.className = 'page-num';
    number.textContent = 'Página ' + pageNumber;
    page.appendChild(number);
    wrapper.appendChild(page);
    pageElements.push(page);
  }

  const body = $('#viewerBody');
  body.innerHTML = '';
  body.appendChild(wrapper);

  pageObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        renderPage(entry.target, token, false);
      } else {
        releasePage(entry.target);
      }
    }
  }, { root: body, rootMargin: '800px 0px', threshold: 0 });

  pageElements.forEach((page) => pageObserver.observe(page));
}

function addPageNumber(page, pageNumber) {
  if (page.querySelector('.page-num')) return;
  const number = document.createElement('span');
  number.className = 'page-num';
  number.textContent = 'Página ' + pageNumber;
  page.appendChild(number);
}

function isPageNear(page) {
  if (!viewerOpen || !page || !page.isConnected) return false;
  const body = $('#viewerBody');
  if (!body) return false;
  const rect = body.getBoundingClientRect();
  const pageRect = page.getBoundingClientRect();
  return pageRect.bottom > rect.top - 900 && pageRect.top < rect.bottom + 900;
}

async function renderPage(page, token, force) {
  if (token !== renderGeneration || !currentDoc || !viewerOpen) return;
  const pageNumber = Number(page.dataset.page);
  if (!pageNumber) return;
  const renderKey = token + ':' + pageNumber;
  if (renderingPages.has(renderKey)) return;
  renderingPages.add(renderKey);

  try {
    const existing = renderedPages.get(pageNumber);
    if (existing && !force) return;
    if (existing) {
      if (existing.task) {
        try { existing.task.cancel(); } catch (err) { /* ignore */ }
      }
      existing.canvas.remove();
      renderedPages.delete(pageNumber);
      page.classList.remove('rendered');
    }

    let pdfPage;
    try {
      pdfPage = await currentDoc.getPage(pageNumber);
    } catch (err) {
      return;
    }
    if (token !== renderGeneration || !currentDoc || !isPageNear(page)) {
      try { pdfPage.cleanup(); } catch (err) { /* ignore */ }
      addPageNumber(page, pageNumber);
      return;
    }

    const base = pdfPage.getViewport({ scale: 1 });
    const width = pageWidth();
    const cssHeight = width * base.height / base.width;
    page.style.width = width + 'px';
    page.style.aspectRatio = base.width + ' / ' + base.height;

    const deviceScale = Math.min(window.devicePixelRatio || 1, 2);
    let renderScale = deviceScale;
    if (width * cssHeight * deviceScale * deviceScale > MAX_CANVAS_PIXELS) {
      renderScale = Math.max(0.5, Math.sqrt(MAX_CANVAS_PIXELS / (width * cssHeight)));
    }

    const viewport = pdfPage.getViewport({ scale: (width * renderScale) / base.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    canvas.style.width = '100%';
    canvas.style.height = 'auto';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Página ' + pageNumber + ' da cifra');

    const context = canvas.getContext('2d');
    if (!context) {
      try { pdfPage.cleanup(); } catch (err) { /* ignore */ }
      return;
    }
    // O fundo da página é branco; sem isso, áreas transparentes do PDF ficariam escuras.
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);

    const record = { canvas, page: pdfPage, task: null };
    renderedPages.set(pageNumber, record);

    const number = page.querySelector('.page-num');
    if (number) number.remove();
    page.appendChild(canvas);
    page.classList.add('rendered');

    try {
      record.task = pdfPage.render({ canvasContext: context, viewport });
      await record.task.promise;
    } catch (err) {
      if (!err || err.name !== 'RenderingCancelledException') {
        console.warn('Falha ao desenhar a página ' + pageNumber, err);
      }
      if (renderedPages.get(pageNumber) === record) {
        canvas.remove();
        renderedPages.delete(pageNumber);
        page.classList.remove('rendered');
        addPageNumber(page, pageNumber);
      }
      return;
    } finally {
      try { pdfPage.cleanup(); } catch (err) { /* ignore */ }
    }

    if (renderedPages.get(pageNumber) === record) record.task = null;
  } finally {
    renderingPages.delete(renderKey);
  }
}

function releasePage(page) {
  const pageNumber = Number(page.dataset.page);
  const record = renderedPages.get(pageNumber);
  if (!record) return;
  if (record.task) {
    try { record.task.cancel(); } catch (err) { /* ignore */ }
  }
  record.canvas.remove();
  renderedPages.delete(pageNumber);
  page.classList.remove('rendered');
  addPageNumber(page, pageNumber);
}

function applyZoomLayout() {
  if (!viewerOpen) return;
  if (currentDoc) {
    const width = pageWidth();
    for (const page of pageElements) {
      page.style.width = width + 'px';
    }
    return;
  }
  const body = $('#viewerBody');
  const doc = body.querySelector('.doc');
  if (doc) doc.style.fontSize = (16 * zoom) + 'px';
  applyImageZoom();
}

function refreshZoom() {
  if (!viewerOpen) return;
  const body = $('#viewerBody');
  const rect = body.getBoundingClientRect();

  applyZoomLayout();

  if (currentDoc) {
    const token = renderGeneration;
    for (const page of pageElements) {
      const pageRect = page.getBoundingClientRect();
      const near = pageRect.bottom > rect.top - 800 && pageRect.top < rect.bottom + 800;
      const rendered = renderedPages.has(Number(page.dataset.page));
      if (!near) {
        if (rendered) releasePage(page);
      } else {
        renderPage(page, token, rendered);
      }
    }
  }

}

function applyImageZoom() {
  const image = $('#viewerBody .image-view img');
  if (!image) return;
  const width = Math.min(6000, Math.max(160, (viewerBodyWidth() - 16) * zoom));
  image.style.width = width + 'px';
}

function changeZoom(delta) {
  zoom = Math.max(0.5, Math.min(3, Math.round((zoom + delta) * 100) / 100));
  refreshZoom();
}

function touchDistance(touches) {
  const dx = touches[0].clientX - touches[1].clientX;
  const dy = touches[0].clientY - touches[1].clientY;
  return Math.hypot(dx, dy);
}

function touchCenter(touches) {
  return {
    x: (touches[0].clientX + touches[1].clientX) / 2,
    y: (touches[0].clientY + touches[1].clientY) / 2
  };
}

/* Pinsa dentro do visualizador usando o zoom do próprio app, sem deixar o
   navegador ampliar a página inteira (o que empurrava a barra de botões). */
function updatePinchZoom(touches) {
  if (!pinchState || touches.length !== 2) return;
  const distance = touchDistance(touches);
  const wanted = pinchState.startZoom * (distance / pinchState.startDistance);
  const next = Math.max(0.5, Math.min(3, Math.round(wanted * 100) / 100));
  if (next === zoom) return;
  zoom = next;
  applyZoomLayout();

  const body = $('#viewerBody');
  const ratio = next / pinchState.startZoom;
  const left = (pinchState.startScrollLeft + pinchState.midX) * ratio - pinchState.midX;
  const top = (pinchState.startScrollTop + pinchState.midY) * ratio - pinchState.midY;
  body.scrollLeft = Math.max(0, Math.min(body.scrollWidth - body.clientWidth, left));
  body.scrollTop = Math.max(0, Math.min(body.scrollHeight - body.clientHeight, top));
}

function updatePageJumpButton(song) {
  const jump = $('#pageJumpBtn');
  const can = Boolean(song && song.type === 'pdf' && !song.missing);
  if (jump) jump.hidden = !can;
}

function openLocateModal() {
  const song = currentSong();
  if (!song) return;
  const folderName = bankHandle ? bankHandle.name : (pendingBankHandle ? pendingBankHandle.name : '');
  const relative = song.folderPath || '';
  const isFolder = Boolean(relative);

  $('#modalBody').innerHTML = `
    <h2 id="modalTitle">Localizar arquivo</h2>
    ${isFolder
      ? `<p class="export-info">Pasta conectada: <strong>${esc(folderName || '(pasta do tablet)')}</strong></p>
         <p class="export-info">Caminho dentro da pasta: <strong>${esc(relative)}</strong></p>
         <p class="export-info">
           O navegador não consegue abrir o gerenciador de arquivos nem o Samsung Notes
           diretamente nesse caminho. Para editar fora do app:
         </p>
         <ol class="export-info">
           <li>Abra o <strong>Meus Arquivos</strong> do tablet.</li>
           <li>Entre na pasta <strong>${esc(folderName || 'escolhida')}</strong>${relative.includes('/') ? ' e nas subpastas indicadas' : ''}.</li>
           <li>Toque em <strong>${esc(song.file)}</strong> → <strong>Abrir com</strong> → <strong>Samsung Notes</strong>.</li>
         </ol>
         <p class="export-info">Se preferir, use <strong>Copiar caminho</strong> para colar no gerenciador de arquivos.</p>`
      : `<p class="export-info">
           Este arquivo está no armazenamento interno do app. Para editar em outro aplicativo,
           baixe uma cópia e abra pelo Samsung Notes ou pelo gerenciador de arquivos.
         </p>`}
    <div class="modal-actions">
      ${isFolder ? '<button class="primary grow" data-act="copy-path">Copiar caminho</button>' : ''}
      <button data-act="download-current">Baixar</button>
      <button data-act="cancel-export">Fechar</button>
    </div>
  `;
  showModal();
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

async function downloadCurrent() {
  const found = await fileRecordForCurrent();
  if (!found) return;
  downloadBlob(found.blob, found.song.file);
  toast('Cópia baixada para a pasta Downloads do aparelho.');
}

async function shareCurrent() {
  const song = currentSong();
  if (!song) return;

  // Usa o blob já aberto no visualizador para o Safari não perder o gesto do usuário.
  let blob = currentBlobSongId === song.id ? currentBlob : null;
  if (!blob) {
    const found = await fileRecordForCurrent();
    if (!found) return;
    blob = found.blob;
  }

  const type = mimeOf(song.file);
  const file = new File([blob], song.file, { type });

  let canShare = false;
  try {
    canShare = Boolean(navigator.canShare && navigator.canShare({ files: [file] }));
  } catch (err) {
    canShare = false;
  }

  if (canShare) {
    try {
      await navigator.share({ files: [file], title: song.name, text: song.name });
      toast('Se o Samsung Notes não aparecer, use “Mais opções → Localizar arquivo”.');
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      console.warn('Compartilhamento indisponível, baixando arquivo.', err);
    }
  }

  downloadBlob(blob, song.file);
  toast('Compartilhamento indisponível: o arquivo foi baixado. Use “Mais opções → Localizar arquivo”.');
}

/* ============================================================
   Eventos
   ============================================================ */
function bindEvents() {
  const main = $('#main');

  $('#search').addEventListener('input', (event) => {
    q = event.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(render, 120);
  });

  $('#modal').addEventListener('input', (event) => {
    if (event.target.id !== 'addSongSearch') return;
    const box = $('#addSongResults');
    if (box) box.innerHTML = addSongResultsHtml(event.target.value);
  });

  const tabLibrary = $('#tabLibrary');
  if (tabLibrary) tabLibrary.addEventListener('click', () => { setView('lib'); });
  const tabLists = $('#tabLists');
  if (tabLists) tabLists.addEventListener('click', () => { setView('lists'); });

  main.addEventListener('change', (event) => {
    if (event.target.id === 'sortMode') {
      sortMode = event.target.value;
      render();
      saveSession();
    }
  });

  $('#themeBtn').addEventListener('click', () => {
    const current = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    const next = current === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem(THEME_KEY, next); } catch (err) { /* ignore */ }
  });

  $('#installBtn').addEventListener('click', async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    try { await deferredInstall.userChoice; } catch (err) { /* ignore */ }
    deferredInstall = null;
    $('#installBtn').hidden = true;
  });

  $('#fileInput').addEventListener('change', (event) => {
    importFiles(event.target.files);
    event.target.value = '';
  });

  const folderInput = $('#folderInput');
  if (folderInput) {
    folderInput.addEventListener('change', (event) => {
      importFiles(event.target.files, { copyToFolder: false });
      event.target.value = '';
    });
  }

  main.addEventListener('click', async (event) => {
    const tagButton = event.target.closest('[data-tag]');
    if (tagButton) {
      tag = tag === tagButton.dataset.tag ? '' : tagButton.dataset.tag;
      render();
      return;
    }

    const element = event.target.closest('[data-act]');
    if (!element) return;

    const action = element.dataset.act;
    const listEl = element.closest('[data-list]');
    const listId = element.dataset.list || (listEl ? listEl.dataset.list : null);
    const list = listId ? listById(listId) : null;
    const songId = element.dataset.song || (element.closest('[data-song]') ? element.closest('[data-song]').dataset.song : null);
    const song = songId ? songById(songId) : null;
    const indexEl = element.closest('[data-index]');
    const index = indexEl ? Number(indexEl.dataset.index) : -1;

    try {
      switch (action) {
        case 'import':
          $('#fileInput').click();
          break;
        case 'open-folder': {
          const ok = await pickLibraryFolder();
          if (ok) {
            closeModal();
            activeArea = 'bank';
            currentFolderPath = '';
            await loadSearchIndex();
            await renderLibrary();
            refreshSearchIndexInBackground().catch((err) => console.warn('Reindexação falhou', err));
            saveSession();
          } else if (!bankHandle) {
            openFolderModal();
          }
          break;
        }
        case 'open-general-folder': {
          const ok = await pickRootFolder('general');
          if (ok) {
            activeArea = 'general';
            currentFolderPath = '';
            render();
            saveSession();
          } else {
            toast('Não foi possível abrir a pasta geral.', 'error');
          }
          break;
        }
        case 'switch-area': {
          const area = element.dataset.area === 'general' ? 'general' : 'bank';
          await setActiveArea(area);
          break;
        }
        case 'open-repertoire': {
          const path = element.dataset.path || '';
          await openAreaFolder('general', path);
          break;
        }
        case 'create-repertoire': {
          const input = document.getElementById('newRepertoireName');
          const name = input ? input.value : '';
          try {
            await createRepertoire(name);
            toast('Repertório criado.');
          } catch (err) {
            if (err && err.code === 'ALREADY_EXISTS') toast('Já existe um repertório com esse nome.', 'error');
            else if (err && err.code === 'INVALID_NAME') toast('Nome inválido para repertório.', 'error');
            else toast('Não foi possível criar o repertório.', 'error');
          }
          break;
        }
        case 'delete-repertoire': {
          const path = String(currentFolderPath || '').replace(/^\/+|\/+$/g, '');
          if (!path) break;
          // count known copy records in this repertoire
          const count = songs.filter((s) => (s.rootKey || 'bank') === 'general' && typeof s.folderPath === 'string' && s.folderPath.startsWith(path + '/')).length;
          const msg = `Excluir o repertório "${path}"? ${count} arquivo(s) registrado(s) serão removidos. Os originais do banco não serão apagados.`;
          if (!confirm(msg)) break;
          try {
            const res = await deleteRepertoire(path);
            toast(`Repertório excluído (${res.removed} arquivo(s)).`);
          } catch (err) {
            if (err && err.code === 'UNKNOWN_FILES') {
              const files = Array.isArray(err.files) ? err.files.slice(0, 5).join(', ') : '';
              toast(`Exclusão bloqueada: há arquivos não registrados na pasta${files ? ': ' + files : ''}.`, 'error');
            } else {
              toast('Não foi possível excluir o repertório.', 'error');
            }
          }
          break;
        }
        case 'add-song':
          openAddSongModal();
          break;
        case 'remove-copy': {
          if (!song) break;
          const copyId = song.id;
          try {
            const res = await removeSongFromRepertoire(copyId);
            toastWithAction('Cópia removida; o original continua no banco.', 'Desfazer', async () => {
              const undo = await removeSongFromRepertoire(copyId, { undo: true });
              if (!undo.undoAvailable) toast('Não foi possível desfazer: a cópia foi editada fora do app.', 'error');
            });
          } catch (err) {
            toast('Não foi possível remover a cópia.', 'error');
          }
          break;
        }
        case 'update-copy': {
          if (!song) break;
          const ok = await askConfirm({
            title: 'Atualizar cópia?',
            message: 'A cópia será substituída pela versão atual do banco. Suas anotações nessa cópia serão perdidas; os metadados da cifra permanecem.',
            ok: 'Atualizar cópia'
          });
          if (!ok) break;
          try {
            await updateRepertoireCopy(song.id);
            toast('Cópia atualizada com a versão do banco.');
          } catch (err) {
            toast('Não foi possível atualizar a cópia.', 'error');
          }
          break;
        }
        case 'fav':
          if (song) await toggleFav(song);
          break;
        case 'open':
          if (song) openFromLibrary(song);
          break;
        case 'open-song': {
          if (!song) break;
          const files = (folderEntriesCache.path === currentFolderPath && folderEntriesCache.area === activeArea ? folderEntriesCache.files : []).filter(Boolean);
          if (files.length && files.some((item) => item.id === song.id)) {
            if (activeArea === 'general') openFromRepertoire(song, files);
            else openFromFolder(song, files);
          } else {
            openFromLibrary(song);
          }
          break;
        }
        case 'open-search':
          if (song) openFromSearch(song);
          break;
        case 'edit':
        case 'edit-song':
          if (song) openEdit(song);
          break;
        case 'enter-folder':
          await openFolder(element.dataset.path || '');
          break;
        case 'up-folder':
          await openFolder(parentFolderPath(currentFolderPath));
          break;
        case 'export-folder':
          await openFolderExportModal();
          break;
        case 'export-folder-zip-download':
          await exportCurrentFolder('zip', 'download');
          break;
        case 'export-folder-zip-share':
          await exportCurrentFolder('zip', 'share');
          break;
        case 'export-folder-pdf-download':
          await exportCurrentFolder('pdf', 'download');
          break;
        case 'export-folder-pdf-share':
          await exportCurrentFolder('pdf', 'share');
          break;
        case 'create-list':
          await createList();
          break;
        case 'toggle-list':
          if (list) await toggleList(list);
          break;
        case 'edit-list':
          if (list) await toggleEditList(list);
          break;
        case 'play-list':
          if (list) playList(list);
          break;
        case 'play-list-song':
          if (list && song) playListSong(list, song.id);
          break;
        case 'delete-list':
          if (list) await deleteList(list);
          break;
        case 'export-list':
          if (list) openExportModal(list);
          break;
        case 'add-to-list':
          if (list && song) await addToLibraryList(list, song.id);
          break;
        case 'remove-from-list':
          if (list && index >= 0) await removeListItem(list, index);
          break;
        default:
          break;
      }
    } catch (err) {
      console.error('Ação falhou', action, err);
      const msg = String(err && (err.message || err));
      try { window.__lastErr = { action, message: msg, stack: String(err && err.stack || '') }; } catch(e) {}
      toast(msg && msg !== '[object Object]' ? msg : 'Algo deu errado. Tente novamente.', 'error');
    }
  });

  main.addEventListener('input', (event) => {
    const input = event.target.closest('[data-addq]');
    if (!input) return;
    const listId = input.dataset.addq;
    addQ[listId] = input.value;
    const list = listById(listId);
    const box = main.querySelector('[data-results="' + listId + '"]');
    if (list && box) box.innerHTML = addResultsHtml(list);
  });

  /* Arrastar e soltar para reordenar (funciona com toque e mouse).
     Só começa pela alça, para não bloquear a rolagem da lista. */
  main.addEventListener('pointerdown', (event) => {
    if (dragState) return;
    const handle = event.target.closest('.drag-handle');
    if (!handle) return;
    const row = handle.closest('.row[data-index]');
    if (!row) return;
    const container = row.parentElement;
    const listEl = row.closest('[data-list]');
    const list = listEl ? listById(listEl.dataset.list) : null;
    if (!container || !list || editingList !== list.id) return;

    event.preventDefault();
    dragState = {
      row,
      list,
      container,
      pointerId: event.pointerId,
      startY: event.clientY,
      moved: false
    };
    row.classList.add('dragging');
    document.body.classList.add('dragging-row');
    try {
      handle.setPointerCapture(event.pointerId);
    } catch (err) { /* ignore */ }
  });

  window.addEventListener('pointermove', (event) => {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    event.preventDefault();
    if (Math.abs(event.clientY - dragState.startY) > 3) dragState.moved = true;

    const edge = 64;
    if (event.clientY < edge) window.scrollBy(0, -14);
    else if (event.clientY > window.innerHeight - edge) window.scrollBy(0, 14);

    const after = dragAfterRow(dragState.container, event.clientY, dragState.row);
    if (after !== dragState.row.nextElementSibling) {
      dragState.container.insertBefore(dragState.row, after);
    }
  });

  const finishDrag = async (event) => {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    const state = dragState;
    dragState = null;
    state.row.classList.remove('dragging');
    document.body.classList.remove('dragging-row');
    if (!state.moved) return;

    const orderedIds = Array.from(state.container.querySelectorAll('.row[data-index]'))
      .map((row) => row.dataset.song);
    await reorderList(state.list, orderedIds);
  };
  window.addEventListener('pointerup', finishDrag);
  window.addEventListener('pointercancel', finishDrag);

  main.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.id === 'newListName') {
      event.preventDefault();
      createList();
    }
  });

  $('#modal').addEventListener('click', async (event) => {
    if (event.target === $('#modal')) {
      closeModal();
      return;
    }
    const button = event.target.closest('[data-act]');
    if (!button) return;
    const action = button.dataset.act;
    try {
      if (action === 'cancel-edit') closeModal();
      else if (action === 'save-edit') await saveEdit();
      else if (action === 'delete-song') {
        const song = songById(editingSongId);
        if (song) await deleteSong(song);
      } else if (action === 'delete-file') {
        const song = songById(editingSongId);
        if (song) await deleteFolderFile(song);
      } else if (action === 'export-zip-download' || action === 'export-zip-share') {
        const list = listById(button.dataset.list);
        if (list) await exportListZip(list, action === 'export-zip-download' ? 'download' : 'share');
      } else if (action === 'export-pdf-download' || action === 'export-pdf-share') {
        const list = listById(button.dataset.list);
        if (list) await exportListPdf(list, action === 'export-pdf-download' ? 'download' : 'share');
      } else if (action === 'export-folder-zip-download' || action === 'export-folder-zip-share') {
        await exportCurrentFolder('zip', action === 'export-folder-zip-download' ? 'download' : 'share');
      } else if (action === 'export-folder-pdf-download' || action === 'export-folder-pdf-share') {
        await exportCurrentFolder('pdf', action === 'export-folder-pdf-download' ? 'download' : 'share');
      } else if (action === 'share-export') {
        await sharePendingExport();
      } else if (action === 'download-export') {
        if (pendingExport) {
          const { blob, filename } = pendingExport;
          downloadBlob(blob, filename);
          closeModal();
          toast('Arquivo baixado: ' + formatBytes(blob.size) + '.');
        }
      } else if (action === 'copy-path') {
        await copyCurrentPath();
      } else if (action === 'download-current') {
        await downloadCurrent();
        closeModal();
      } else if (action === 'cancel-export') {
        closeModal();
      } else if (action === 'add-copy') {
        try {
          await addSongToRepertoire(button.dataset.song, currentFolderPath);
          closeModal();
          toast('Cifra copiada para o repertório. O original continua no banco.');
        } catch (err) {
          const code = err && err.code;
          toast(code === 'SOURCE_MISSING' ? 'A cifra de origem não está disponível no banco.' : 'Não foi possível copiar a cifra.', 'error');
        }
      } else if (action === 'folder-pick-banco') {
        const ok = await pickRootFolder('bank');
        if (ok) {
          await clearFolderIndex();
          toast('Pasta do banco escolhida. Lendo as cifras…');
          openFolderModal();
          await importFromFolder();
          await refreshSearchIndexInBackground({ force: true });
        }
      } else if (action === 'folder-pick-geral') {
        const ok = await pickRootFolder('general');
        if (ok) {
          toast('Pasta geral escolhida.');
          openFolderModal();
          render();
        }
      } else if (action === 'folder-permission-banco') {
        const ok = await ensureRootPermission('bank');
        if (ok) {
          toast('Acesso à pasta do banco liberado.');
          openFolderModal();
          await importFromFolder();
          await refreshSearchIndexInBackground();
        } else {
          toast('Não foi possível liberar o acesso à pasta.', 'error');
        }
      } else if (action === 'folder-permission-geral') {
        const ok = await ensureRootPermission('general');
        if (ok) {
          toast('Acesso à pasta geral liberado.');
          openFolderModal();
          render();
        } else {
          toast('Não foi possível liberar o acesso à pasta.', 'error');
        }
      } else if (action === 'folder-scan') {
        closeModal();
        await scanLibraryFolder();
      } else if (action === 'folder-index') {
        closeModal();
        await refreshSearchIndexInBackground();
        toast('Índice atualizado.');
      } else if (action === 'folder-forget-banco') {
        const ok = await askConfirm({
          title: 'Esquecer a pasta do banco?',
          message: 'O app deixa de lembrar a pasta do banco. As cifras que vieram dela somem da lista, mas os arquivos continuam no tablet. Nada é apagado.',
          ok: 'Esquecer pasta',
          danger: true
        });
        if (ok) {
          const count = await forgetFolderSongs();
          await forgetRootFolder('bank');
          openFolderModal();
          render();
          toast(count ? count + ' cifra(s) da pasta removida(s) da lista.' : 'Pasta esquecida.');
        }
      } else if (action === 'folder-forget-geral') {
        const ok = await askConfirm({
          title: 'Esquecer a pasta geral?',
          message: 'O app deixa de lembrar a pasta geral. Os arquivos continuam no dispositivo. Nada é apagado.',
          ok: 'Esquecer pasta',
          danger: true
        });
        if (ok) {
          await forgetRootFolder('general');
          openFolderModal();
          render();
          toast('Pasta geral esquecida.');
        }
      } else if (action === 'folder-import') {
        const input = $('#folderInput') || $('#fileInput');
        if (input) input.click();
      } else if (action === 'folder-unhide') {
        const hidden = hiddenPaths().length;
        setHiddenPaths([]);
        closeModal();
        await scanLibraryFolder();
        toast(hidden + ' arquivo(s) oculto(s) voltaram para a biblioteca.');
      }
    } catch (err) {
      console.error('Ação falhou', action, err);
      const msg = String(err && (err.message || err));
      try { window.__lastErr = { action, message: msg, stack: String(err && err.stack || '') }; } catch(e) {}
      toast(msg && msg !== '[object Object]' ? msg : 'Algo deu errado. Tente novamente.', 'error');
    }
  });

  $('#closeViewer').addEventListener('click', closeViewer);
  $('#prevSong').addEventListener('click', () => stepSong(-1));
  $('#nextSong').addEventListener('click', () => stepSong(1));

  const viewerBody = $('#viewerBody');
  viewerBody.addEventListener('touchstart', (event) => {
    if (!viewerOpen) {
      swipeState = null;
      pinchState = null;
      return;
    }
    if (event.touches.length === 2) {
      const rect = viewerBody.getBoundingClientRect();
      const center = touchCenter(event.touches);
      pinchState = {
        startDistance: Math.max(1, touchDistance(event.touches)),
        startZoom: zoom,
        midX: center.x - rect.left,
        midY: center.y - rect.top,
        startScrollLeft: viewerBody.scrollLeft,
        startScrollTop: viewerBody.scrollTop
      };
      swipeState = null;
      return;
    }
    if (event.touches.length !== 1) {
      swipeState = null;
      return;
    }
    const touch = event.touches[0];
    swipeState = { x: touch.clientX, y: touch.clientY, time: Date.now() };
  }, { passive: true });

  // Fallback para navegadores que ignoram touch-action na pinsa: bloqueia o
  // zoom da página inteira enquanto o visualizador está aberto, inclusive se
  // os dois dedos começarem em cima da barra de botões.
  $('#viewer').addEventListener('touchmove', (event) => {
    if (viewerOpen && event.touches.length > 1) event.preventDefault();
  }, { passive: false });

  viewerBody.addEventListener('touchmove', (event) => {
    if (!pinchState || event.touches.length !== 2) return;
    event.preventDefault();
    updatePinchZoom(event.touches);
  }, { passive: false });

  viewerBody.addEventListener('touchend', (event) => {
    if (pinchState) {
      if (event.touches.length < 2) {
        pinchState = null;
        swipeState = null;
        // Só redesenha as páginas no zoom final; durante o gesto o canvas
        // existente é só redimensionado, o que mantém a pinsa fluida.
        refreshZoom();
      }
      return;
    }
    const start = swipeState;
    swipeState = null;
    if (!start || !viewerOpen) return;
    if (!event.changedTouches || event.changedTouches.length !== 1) return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Date.now() - start.time > 900) return;
    if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
    const maxScroll = viewerBody.scrollWidth - viewerBody.clientWidth;
    if (maxScroll > 2) {
      if (dx < 0 && viewerBody.scrollLeft < maxScroll - 2) return;
      if (dx > 0 && viewerBody.scrollLeft > 2) return;
    }
    stepSong(dx < 0 ? 1 : -1);
  }, { passive: true });

  viewerBody.addEventListener('touchcancel', () => {
    swipeState = null;
    if (pinchState) {
      pinchState = null;
      refreshZoom();
    }
  }, { passive: true });

  // Safari pode tratar a pinsa como gesto da página; bloqueia só no visualizador.
  ['gesturestart', 'gesturechange', 'gestureend'].forEach((type) => {
    $('#viewer').addEventListener(type, (event) => event.preventDefault(), { passive: false });
  });
  $('#zoomOut').addEventListener('click', () => changeZoom(-0.15));
  $('#zoomIn').addEventListener('click', () => changeZoom(0.15));
  $('#invertBtn').addEventListener('click', () => {
    invert = !invert;
    $('#viewerBody').classList.toggle('invert', invert);
  });
  $('#downloadBtn').addEventListener('click', downloadCurrent);
  $('#shareBtn').addEventListener('click', shareCurrent);
  const locateBtn = $('#locateBtn');
  if (locateBtn) locateBtn.addEventListener('click', openLocateModal);

  const viewerMoreBtn = $('#viewerMoreBtn');
  const viewerMenu = $('#viewerMenu');
  if (viewerMoreBtn && viewerMenu) {
    viewerMoreBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      if (viewerMenu.hidden) openViewerMenu();
      else closeViewerMenu();
    });
    viewerMenu.addEventListener('click', (event) => {
      if (event.target.closest('button')) closeViewerMenu();
    });
    document.addEventListener('click', (event) => {
      if (!viewerMenu.hidden && !event.target.closest('.viewer-menu-wrap')) {
        closeViewerMenu();
      }
    });
  }

  const pageJumpBtn = $('#pageJumpBtn');
  if (pageJumpBtn) pageJumpBtn.addEventListener('click', openPageJump);
  const fullscreenBtn = $('#fullscreenBtn');
  if (fullscreenBtn) fullscreenBtn.addEventListener('click', toggleFullscreen);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') trapModalFocus(event);

    if (event.key === 'Escape') {
      const vMenu = $('#viewerMenu');
      if (vMenu && !vMenu.hidden) {
        closeViewerMenu();
        return;
      }
      if ($('#modal').classList.contains('show')) {
        closeModal();
        return;
      }
      if (viewerOpen) {
        closeViewer();
        return;
      }
    }

    if (!viewerOpen) return;
    const tag = event.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (event.key === 'ArrowRight') {
      event.preventDefault();
      stepSong(1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      stepSong(-1);
    } else if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      changeZoom(0.15);
    } else if (event.key === '-') {
      event.preventDefault();
      changeZoom(-0.15);
    }
  });

  window.addEventListener('resize', () => {
    if (!viewerOpen) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(refreshZoom, 200);
  });

  viewerBody.addEventListener('scroll', saveSessionSoon, { passive: true });
  window.addEventListener('popstate', handlePopState);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      saveSession();
      if (viewerOpen) clearPreloadedQueue();
      updateWakeLock();
      return;
    }
    updateWakeLock();
    if (viewerOpen) {
      refreshZoom();
      if (queueSource === 'list') startPreloadQueue();
    }
  });

  window.addEventListener('pagehide', saveSession);
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    updateWakeLock();
    if (viewerOpen) refreshZoom();
  });


  window.addEventListener('dragover', (event) => event.preventDefault());
  window.addEventListener('drop', (event) => {
    event.preventDefault();
    if (event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files.length) {
      importFiles(event.dataTransfer.files);
    }
  });

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstall = event;
    $('#installBtn').hidden = false;
  });

  window.addEventListener('appinstalled', () => {
    deferredInstall = null;
    $('#installBtn').hidden = true;
    toast('App instalado.');
  });

  const folderBtn = $('#folderBtn');
  if (folderBtn) {
    folderBtn.addEventListener('click', () => openFolderModal());
  }
}

/* ============================================================
   Inicialização
   ============================================================ */
function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.register('./sw.js').catch((err) => {
    console.warn('Service worker não registrado.', err);
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) {
      toastWithAction('Nova versão disponível.', 'Atualizar', () => location.reload(), 15000);
    }
  });
}

async function init() {
  bindEvents();

  try {
    openList = sessionStorage.getItem(OPEN_LIST_KEY) || null;
  } catch (err) {
    openList = null;
  }

  const opened = await openDB();
  if (!opened) {
    storageWarningShown = true;
    toast('Armazenamento local indisponível: os dados valem só nesta sessão.', 'error');
  } else {
    await requestPersistence();
  }

  try {
    await loadAll();
  } catch (err) {
    console.error('Falha ao carregar os dados', err);
    try { db.close(); } catch (closeErr) { /* ignore */ }
    db = null;
    toast('Não foi possível ler os dados salvos. O app continua, mas sem os dados antigos.', 'error');
  }

  const session = readSession();
  applySessionUi(session);
  render();
  sessionReady = true;
  initHistory();
  registerServiceWorker();

  // Revincula a pasta escolhida e relê os arquivos que estiverem nela.
  try {
    await restoreDirHandle();
    if (bankHandle) {
      await loadSearchIndex();
      render();
      refreshSearchIndexInBackground().catch((err) => console.warn('Reindexação falhou', err));
    } else if (pendingBankHandle) {
      toast('Toque em Pasta das cifras para liberar o acesso.');
    }
  } catch (err) {
    console.warn('Pasta das cifras não revinculada.', err);
  }

  // Restaura a pasta atual da sessão.
  const savedFolder = session && (session.folderPath || session.currentFolderPath);
  if (savedFolder && typeof savedFolder === 'string') {
    currentFolderPath = savedFolder;
  }

  // Reabre a cifra e a posição em que o usuário estava antes de minimizar.
  if (session && session.viewer) {
    try {
      await restoreViewerSession(session);
    } catch (err) {
      console.warn('Não foi possível retomar a cifra anterior.', err);
    }
  } else if (savedFolder) {
    render();
  }

  if (location.protocol === 'file:') {
    toast('Para instalar como app e funcionar offline, abra por um endereço http(s).', 'error');
  }
}

init();
