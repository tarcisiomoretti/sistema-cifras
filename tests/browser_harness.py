import json
import os
import shutil
import tempfile
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from selenium import webdriver
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service


ROOT = Path(__file__).resolve().parents[1]
COPY_NAMES = ["index.html", "app.js", "styles.css", "sw.js", "manifest.webmanifest", "theme-init.js", "icons", "vendor"]


class BrowserApp:
    def __init__(self):
        self.page = None
        self._driver = None
        self._server = None
        self._thread = None
        self._tmp = None
        self.port = None
        self.root = ROOT

    def start(self):
        self._tmp = Path(tempfile.mkdtemp(prefix="cifras-test-"))
        self.download_dir = str(self._tmp / "downloads")
        Path(self.download_dir).mkdir(parents=True, exist_ok=True)
        self._sync_files()
        handler = partial(SimpleHTTPRequestHandler, directory=str(self._tmp))
        self._server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.port = self._server.server_port
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

        options = Options()
        options.add_argument("-headless")
        options.set_preference("dom.dialog_element.enabled", True)
        options.set_preference("dom.webnotifications.enabled", False)
        options.set_preference("dom.serviceWorkers.enabled", False)
        options.set_preference("browser.cache.disk.enable", False)
        options.set_preference("browser.cache.memory.enable", False)
        options.set_preference("browser.download.folderList", 2)
        options.set_preference("browser.download.dir", self.download_dir)
        options.set_preference("browser.helperApps.neverAsk.saveToDisk", "application/zip,application/pdf,application/octet-stream")
        options.set_preference("pdfjs.disabled", True)
        service = Service(executable_path="/snap/bin/geckodriver")
        self._driver = webdriver.Firefox(options=options, service=service)
        self._driver.set_window_size(1280, 900)
        self.page = self._driver
        self.open()

    def _sync_files(self):
        for name in COPY_NAMES:
            src = ROOT / name
            dst = self._tmp / name
            if dst.exists():
                if dst.is_dir():
                    shutil.rmtree(dst)
                else:
                    dst.unlink()
            if not src.exists():
                continue
            if src.is_dir():
                shutil.copytree(src, dst)
            else:
                shutil.copy2(src, dst)

    @property
    def origin(self):
        return f"http://127.0.0.1:{self.port}"

    def open(self, path="/index.html", sync=True):
        if sync:
            self._sync_files()
        self.page.get(self.origin + path)
        self.page.execute_script("return document.readyState")

    def stop(self):
        try:
            if self._driver:
                self._driver.quit()
        finally:
            if self._server:
                self._server.shutdown()
                self._server.server_close()
            if self._tmp and self._tmp.exists():
                shutil.rmtree(self._tmp, ignore_errors=True)

    def mock_folders(self, bank_files=(), bank_folders=(), general_files=(), general_folders=()):
        # files: list of (path, bytes_content, mime), por raiz
        self._sync_files()

        def manifest(files):
            result = []
            for path, content, mime in files:
                data = list(content if isinstance(content, (bytes, bytearray)) else content.encode("utf-8"))
                result.append({"path": path, "bytes": data, "mime": mime})
            return result

        payload = {
            "roots": {
                "bank": {"files": manifest(bank_files), "folders": list(bank_folders)},
                "general": {"files": manifest(general_files), "folders": list(general_folders)},
            }
        }
        html = (self._tmp / "index.html").read_text()
        mock = """
<script>
(() => {
  const payload = %s;
  function normPath(p){ return String(p||'').replace(/\\\\/g,'/').replace(/^\\/+|\\/+$/g,''); }
  function rootName(root){ return root === 'general' ? 'Geral' : 'Banco'; }
  const filesByRoot = { bank: new Map(), general: new Map() };
  const dirsByRoot = { bank: new Set(['']), general: new Set(['']) };
  for (const root of ['bank', 'general']) {
    const spec = payload.roots[root] || {};
    const files = filesByRoot[root];
    const dirs = dirsByRoot[root];
    for (const f of spec.folders || []) dirs.add(normPath(f));
    for (const f of spec.files || []) {
      const path = normPath(f.path);
      files.set(path, { bytes: new Uint8Array(f.bytes), mime: f.mime || 'application/octet-stream', mtime: Date.now() });
      const parts = path.split('/');
      let cur = '';
      for (let i=0;i<parts.length-1;i++){ cur = cur ? cur + '/' + parts[i] : parts[i]; dirs.add(cur); }
    }
  }
  function makeFileHandle(path, root){
    root = root || 'bank';
    const files = filesByRoot[root];
    const entry = () => files.get(normPath(path));
    return {
      kind: 'file', name: normPath(path).split('/').pop(),
      async getFile(){
        const e = entry(); if(!e) throw Object.assign(new Error('NotFound'), {name:'NotFoundError'});
        return new File([e.bytes], this.name, { type: e.mime, lastModified: e.mtime || Date.now() });
      },
      async createWritable(){
        return {
          async write(data){
            let bytes;
            if (data instanceof Blob) bytes = new Uint8Array(await data.arrayBuffer());
            else if (data instanceof Uint8Array) bytes = data;
            else if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
            else if (typeof data === 'string') bytes = new TextEncoder().encode(data);
            else if (data && data.type === 'write' && data.data != null) {
              const d=data.data;
              bytes = d instanceof Blob ? new Uint8Array(await d.arrayBuffer()) : (d instanceof Uint8Array ? d : new Uint8Array(await new Response(d).arrayBuffer()));
            } else bytes = new Uint8Array(await new Response(data).arrayBuffer());
            const e = entry() || { mime: 'application/octet-stream', mtime: Date.now() };
            files.set(normPath(path), { bytes, mime: e.mime, mtime: Date.now() });
          },
          async close(){}
        };
      },
      async queryPermission(){ return 'granted'; },
      async requestPermission(){ return 'granted'; },
      async isSameEntry(other){ return other && other.__root === root && other.__path === normPath(path); },
      __path: normPath(path), __root: root
    };
  }
  function makeDirHandle(path='', root){
    root = root || 'bank';
    path = normPath(path);
    const files = filesByRoot[root];
    const dirs = dirsByRoot[root];
    return {
      kind: 'directory', name: path ? path.split('/').pop() : rootName(root),
      async *values(){
        const prefix = path ? path + '/' : '';
        const seen = new Set();
        for (const dir of dirs) {
          if (dir === path) continue;
          if (!dir.startsWith(prefix)) continue;
          const rest = dir.slice(prefix.length);
          if (!rest || rest.includes('/')) continue;
          if (seen.has('d:'+rest)) continue; seen.add('d:'+rest);
          yield makeDirHandle(dir, root);
        }
        for (const f of files.keys()) {
          if (!f.startsWith(prefix)) continue;
          const rest = f.slice(prefix.length);
          if (!rest || rest.includes('/')) continue;
          if (seen.has('f:'+rest)) continue; seen.add('f:'+rest);
          yield makeFileHandle(f, root);
        }
      },
      async getDirectoryHandle(name, opts){
        const child = normPath(path ? path + '/' + name : name);
        if (!dirs.has(child)) {
          if (opts && opts.create) dirs.add(child); else throw Object.assign(new Error('NotFound'), {name:'NotFoundError'});
        }
        return makeDirHandle(child, root);
      },
      async getFileHandle(name, opts){
        const child = normPath(path ? path + '/' + name : name);
        if (!files.has(child)) {
          if (opts && opts.create) files.set(child, { bytes: new Uint8Array(), mime: 'application/octet-stream', mtime: Date.now() });
          else throw Object.assign(new Error('NotFound'), {name:'NotFoundError'});
        }
        return makeFileHandle(child, root);
      },
      async removeEntry(name){ files.delete(normPath(path ? path + '/' + name : name)); dirs.delete(normPath(path ? path + '/' + name : name)); },
      async queryPermission(){ return 'granted'; },
      async requestPermission(){ return 'granted'; },
      async isSameEntry(other){ return other && other.__root === root && other.__path === path; },
      __path: path, __root: root
    };
  }
  window.__testFilesByRoot = filesByRoot;
  window.__testDirsByRoot = dirsByRoot;
  window.__testFiles = filesByRoot.bank;
  window.showDirectoryPicker = async (options) => {
    const id = options && options.id;
    const root = id === 'cifras-geral' ? 'general' : 'bank';
    return makeDirHandle('', root);
  };
})();
</script>
""" % (json.dumps(payload),)
        html = html.replace('<script src="./app.js"></script>', mock + '<script src="./app.js"></script>', 1)
        (self._tmp / "index_mock.html").write_text(html)
        self.open("/index_mock.html", sync=False)
        return self

    def mock_folder(self, files=(), folders=()):
        # wrapper legado: tudo no banco
        return self.mock_folders(files, folders)

    def inject_index(self, index_obj):
        data = json.dumps(index_obj, ensure_ascii=False).encode('utf-8')
        # write into mock fs by updating the in-memory map after page load
        script = r"""
        (function(payload){
          const bytes = new Uint8Array(payload);
          window.__testFiles.set('.cifras-indice.json', { bytes, mime: 'application/json', mtime: Date.now() });
        })(arguments[0]);
        """
        # page must already be opened with mock
        self.page.execute_script(script, list(data))

    def write_mock_file(self, path, content, root='bank'):
        data = list(content if isinstance(content, (bytes, bytearray)) else content.encode("utf-8"))
        self.page.execute_script(r"""
          (function(payload){
            const root = payload.root || 'bank';
            const store = window.__testFilesByRoot && window.__testFilesByRoot[root];
            if (!store) throw new Error('RootNotFound: ' + root);
            const p = String(payload.path||'').replace(/\\/g,'/').replace(/^\/+|\/+$/g,'');
            const e = store.get(p) || { mime: 'application/octet-stream' };
            store.set(p, { bytes: new Uint8Array(payload.bytes), mime: e.mime, mtime: Date.now() });
            const parts = p.split('/');
            let cur = '';
            for (let i=0;i<parts.length-1;i++){
              cur = cur ? cur + '/' + parts[i] : parts[i];
              window.__testDirsByRoot[root].add(cur);
            }
          })(arguments[0]);
        """, {"path": path, "root": root, "bytes": data})

    def read_mock_file(self, path, root='bank'):
        # read from mock fs via browser
        b = self.page.execute_script(r"""
          const p = String(arguments[0]||'').replace(/^\/+|\/+$/g,'');
          const root = arguments[1] || 'bank';
          const store = window.__testFilesByRoot && window.__testFilesByRoot[root];
          const e = store ? store.get(p) : null;
          if (!e) return null;
          return Array.from(e.bytes);
        """, path, root)
        if b is None:
            return None
        return bytes(b)
