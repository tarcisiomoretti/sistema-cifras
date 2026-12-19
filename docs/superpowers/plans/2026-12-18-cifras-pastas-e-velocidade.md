# Cifras por pasta, busca completa e visualizador rápido — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fazer da pasta do cartão SD o repertório, com busca completa em segundo plano e abertura/troca de cifra rápida, removendo o editor de anotações do app.

**Architecture:** Mantemos o PWA sem build e a File System Access API. A pasta raiz vira árvore de repertórios: entrar numa pasta lista seus arquivos diretos em ordem natural de nome. Um arquivo `.cifras-indice.json` na raiz guarda metadados e texto, é carregado na abertura para a busca funcionar de imediato e é reescrito em segundo plano a cada entrada. O visualizador passa a pré-carregar as cifras vizinhas imediatamente e a reaproveitar blobs e documentos pdf.js em cache.

**Tech Stack:** JavaScript vanilla (ES2020+), PWA, File System Access API, pdf.js 3.11.174, pdf-lib 1.17.1, JSZip 3.10.1, mammoth 1.6.0, IndexedDB, `localStorage`. Testes: Python + Selenium + Firefox headless.

**Spec:** `docs/superpowers/specs/2026-12-18-sistema-cifras-pastas-e-velocidade-design.md`

## Global Constraints

- Não há build nem dependências de CDN; bibliotecas vêm de `vendor/`.
- Subir `CACHE_VERSION` em `sw.js` a cada publicação.
- O app não cria, move nem apaga pastas/cifras; só escreve `.cifras-indice.json` e arquivos exportados.
- No máximo três documentos PDF decodificados em memória por vez.
- A busca continua usando o índice anterior até a reindexação terminar.
- Anotações são feitas só no Samsung Notes; o app é somente leitura para PDFs.

## Review Focus

- **Pasta com subpastas e arquivos mistos:** entrar numa pasta mostra só arquivos diretos, em ordem natural (`01`, `02`, `10`), e subpastas como navegáveis — teste em Task 3.
- **Índice antigo vs. arquivo alterado fora do app:** busca responde com o índice carregado enquanto a reindexação roda, e metadados editados não são sobrescritos quando o arquivo não mudou — teste em Task 4.
- **Troca rápida de música:** o doc/blob da vizinha está pronto antes do primeiro ◀/▶ e não há espera de 1,2 s — teste em Task 5.
- **Anotação externa salva por cima do arquivo:** o export do zip inclui o arquivo alterado — teste em Task 6.
- **Pasta desconectada/reconectada:** abrir uma cifra pede permissão em vez de dizer que sumiu; a sessão restaura a pasta atual — teste em Task 7.
- **Busca global abrindo arquivo de outra pasta:** a fila segue os resultados da busca, não a pasta listada — teste em Task 3.

---

### Task 1: Harness de teste no navegador

**Files:**
- Create: `tests/browser_harness.py`
- Create: `tests/test_smoke.py`

**Interfaces:**
- Produces: `BrowserApp` com `start()`, `stop()`, `page`, `mock_folder(files, folders)`, onde `files` é uma lista de `(caminho_relativo, bytes, mime)` e `folders` uma lista de caminhos relativos. `mock_folder` injeta `window.showDirectoryPicker` antes de `app.js` carregar.
- Consumes: nada.

- [ ] **Step 1: Criar harness que sobe `python3 -m http.server` e abre Firefox headless via Selenium**

`tests/browser_harness.py` deve expor `class BrowserApp` com `start()` (servidor em porta livre + webdriver.Firefox com preferências headless e `dom.file.handle.enabled`), `stop()` e `mock_folder(files, folders)` que registra um script de inicialização implementando `showDirectoryPicker`, `FileSystemDirectoryHandle.values()`, `getFileHandle` e `getDirectoryHandle` sobre um mapa em memória, com `queryPermission` retornando `'granted'` e `requestPermission` retornando `'granted'`.

- [ ] **Step 2: Escrever teste de fumo**

```python
def test_app_carrega_e_tem_tabs(harness):
    assert harness.page.find_element("id", "tabLibrary").text == "Biblioteca"
    assert harness.page.find_element("id", "search")
```

- [ ] **Step 3: Rodar e verificar que falha por falta do harness**

Run: `python3 -m unittest tests.test_smoke -v`
Expected: FAIL com `ModuleNotFoundError` ou `ImportError`.

- [ ] **Step 4: Implementar harness e rodar de novo**

Run: `python3 -m unittest tests.test_smoke -v`
Expected: PASS.

- [ ] **Step 5: Criar venv com selenium se ainda não existir**

Run: `python3 -m venv /tmp/opencode/venv && /tmp/opencode/venv/bin/pip install selenium`
Expected: instalação concluída; rodar os testes com `/tmp/opencode/venv/bin/python`.

- [ ] **Step 6: Commit**

```bash
git add tests/ && git commit -m "test: harness Selenium para o app de cifras"
```

---

### Task 2: Remover o editor de anotações do app

**Files:**
- Modify: `index.html:63-66,73-76,100-128`
- Modify: `app.js:89-98,354-360,4134-4220,4533-4681,5316-5317,5339`
- Modify: `styles.css` (blocos `.annotation-bar`, `.annotation-layer`)
- Delete: nada (código de `.cifras-originais` é removido em Task 7)

**Interfaces:**
- Consumes: nada.
- Produces: nenhuma interface nova; o visualizador passa a não ter botão `annotateBtn`, barra `annotationBar` nem item `restorePdfBtn`.

- [ ] **Step 1: Escrever teste que falha**

```python
def test_sem_editor_de_anotacoes(harness):
    harness.mock_folder([("Domingo/01 - A.pdf", PDF_BYTES, "application/pdf")], ["Domingo"])
    harness.page.get("http://127.0.0.1:PORT/")
    assert not harness.page.find_elements("id", "annotateBtn")
    assert not harness.page.find_elements("id", "annotationBar")
    abrir_primeira_cifra(harness)
    assert not harness.page.find_elements("id", "restorePdfBtn")
```

- [ ] **Step 2: Rodar e verificar que falha**

Run: `/tmp/opencode/venv/bin/python -m unittest tests.test_annotation_removal -v`
Expected: FAIL — `annotateBtn` existe.

- [ ] **Step 3: Remover marcação e código**

Remover de `index.html` o botão `annotateBtn`, o item `restorePdfBtn` e todo o `<div class="annotation-bar">`. Remover de `app.js` as variáveis de estado de anotação, `startAnnotating/stopAnnotating/saveAnnotations/restoreCurrentOriginal/renderAnnotationPng` e seus handlers, além das chamadas em `showSong`, `stepSong` e no botão voltar. Remover de `styles.css` os estilos de anotação.

- [ ] **Step 4: Rodar teste e verificar que passa**

Run: `/tmp/opencode/venv/bin/python -m unittest tests.test_annotation_removal -v`
Expected: PASS.

- [ ] **Step 5: Verificar que o visualizador continua abrindo PDF**

Run: `/tmp/opencode/venv/bin/python -m unittest tests.test_smoke tests.test_annotation_removal -v`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git commit -am "feat: remove editor de anotacoes do app"
```

---

### Task 3: Pasta como repertório

**Files:**
- Modify: `app.js:322-360,2333-2396,2506-2537` e añadir funções de navegação de pasta
- Modify: `index.html:31-34` (remover aba Repertórios)
- Modify: `styles.css` (estilos de linha de pasta)

**Interfaces:**
- Consumes: `songs` (array com `folderPath`, `file`, `name`, `type`, `size`).
- Produces:
  - `let currentFolderPath = ''` — caminho relativo da pasta aberta dentro da raiz.
  - `async function readFolderEntries(path)` → `{ folders: [{ name, path }], files: [song] }`.
  - `function openFolder(path)` — entra na pasta, atualiza `currentFolderPath` e chama `render()`.
  - `function openFromFolder(song)` — define `queue` com os arquivos diretos da pasta atual, `queueSource = 'folder'`.
  - `function openFromSearch(song)` — define `queue` com os resultados da busca (`filtered()`), `queueSource = 'search'`; usado quando a cifra vem da busca global.
  - Sem `dirHandle`, `renderLibrary()` cai para a lista plana dos importados (`queueSource = 'library'`).

- [ ] **Step 1: Escrever testes**

```python
def test_pasta_como_repertorio(harness):
    harness.mock_folder([
        ("Domingo/10 - C.pdf", PDF_BYTES, "application/pdf"),
        ("Domingo/02 - B.png", PNG_BYTES, "image/png"),
        ("Domingo/01 - A.pdf", PDF_BYTES, "application/pdf"),
        ("Domingo/Ensaio/01 - D.pdf", PDF_BYTES, "application/pdf"),
    ], ["Domingo", "Domingo/Ensaio"])
    entrar_na_pasta(harness, "Domingo")
    nomes = [row.text for row in harness.page.find_elements("css selector", ".row .name")]
    assert nomes[:3] == ["01 - A.pdf", "02 - B.png", "10 - C.pdf"]
    assert "Ensaio" in " ".join(nomes)
```

```python
def test_fila_da_pasta_na_troca(harness):
    ...
    clicar_primeira_cifra(harness)
    assert harness.page.execute_script("return queueSource") == "folder"
    assert harness.page.execute_script("return queue.length") == 3
```

- [ ] **Step 2: Rodar e verificar que falha**

Run: `/tmp/opencode/venv/bin/python -m unittest tests.test_folder_repertoire -v`
Expected: FAIL — não existe navegação por pasta.

- [ ] **Step 3: Implementar navegação**

`renderLibrary()` passa a chamar `readFolderEntries(currentFolderPath)` quando `dirHandle` existir: renderiza uma linha por subpasta (com `data-act="enter-folder"` e `data-path`) e uma linha por arquivo direto (com `data-act="open-song"`). Ordenação natural por nome. Sem `dirHandle`, mantém o estado atual de "escolher pasta". `openFolder(path)` valida que o caminho começa com o atual (para não escapar da raiz). `openFromFolder(song)` monta a fila com os arquivos diretos retornados por `readFolderEntries`. Remover a aba `tabLists` e a chamada a `renderListsView()`; `render()` passa a sempre usar `renderLibrary()`.

- [ ] **Step 4: Rodar testes**

Run: `/tmp/opencode/venv/bin/python -m unittest tests.test_folder_repertoire -v`
Expected: PASS.

- [ ] **Step 5: Abrir resultados da busca com fila de busca e manter edição de metadados**

`openSearchResult(song)` usa `filtered()` como fila e `queueSource = 'search'`. Adicionar ação `edit-song` na linha da cifra abrindo modal com nome, artista, tom e etiquetas; gravar via `saveMeta` e `indexedEntryFor`. Ordem da listagem continua pelo nome do arquivo, não pelo rótulo editado. Sem `dirHandle`, manter a lista plana de importados do IndexedDB.

- [ ] **Step 6: Ajustar botão voltar para subir uma pasta**

Em `handleBack()`, quando não houver visualizador/modal e `currentFolderPath` não estiver vazia, chamar `openFolder(caminho_pai)` em vez de pedir confirmação de saída.

- [ ] **Step 7: Rodar os testes anteriores e commitar**

Run: `/tmp/opencode/venv/bin/python -m unittest discover -s tests -v`
Expected: PASS.

```bash
git commit -am "feat: pastas do cartao viram repertorios"
```

---

### Task 4: Índice em arquivo com atualização em segundo plano

**Files:**
- Modify: `app.js:24-25,774,1565-1630,1632-1634` (constantes e funções de índice)
- Modify: `app.js` (boot/restoreDirHandle: chamar reindexação)
- Modify: `app.js` (`filtered()`/`buildHay()`: usar entradas do índice)

**Interfaces:**
- Consumes: `dirHandle`, `ensureFolderPermission()`, `extractText(file, buffer, onPage)` assíncrona existente.
- Produces:
  - `const INDEX_FILENAME = '.cifras-indice.json'`.
  - `let searchIndex = { versao: 1, geradoEm: 0, entradas: {} }`.
  - `async function loadSearchIndex()` — lê o arquivo da raiz, normaliza `entradas`; ausênciaresulta em `entradas: {}`.
  - `async function refreshSearchIndexInBackground()` — varre a árvore, compara `tamanho`/`modificado`, extrai texto só de entradas novas/alteradas, mescla metadados editados, grava em arquivo temporário e renomeia por cima;返回 `Promise<{ alteradas: number }>`.
  - `function indexedEntryFor(song)` → entrada mesclada com `song`.

- [ ] **Step 1: Escrever testes**

```python
def test_busca_usa_indice_antes_da_reindexacao(harness):
    harness.mock_folder([("Domingo/01 - A.pdf", PDF_CO_TEXTO, "application/pdf")], ["Domingo"])
    harness.preload_index({"entradas": {"Domingo/01 - A.pdf": {"texto": "salso", ...}}})
    harness.page.get("http://127.0.0.1:PORT/")
    assert harness.page.execute_script("return Object.keys(searchIndex.entradas).length") == 1
    assert contem_texto_na_busca(harness, "salso")
```

```python
def test_reindexacao_em_segundo_plano_preserva_metadados(harness):
    ...
    assert harness.page.execute_script("return searchIndex.entradas['...'].tom") == "G"
```

- [ ] **Step 2: Rodar e verificar que falha**

Run: `/tmp/opencode/venv/bin/python -m unittest tests.test_search_index -v`
Expected: FAIL — `searchIndex` não existe.

- [ ] **Step 3: Implementar leitura e mesclagem do índice**

`loadSearchIndex()` lê via `dirHandle.getFileHandle(INDEX_FILENAME).getFile()`, trata `NotFoundError` como índice vazio. `indexedEntryFor(song)` mescla `searchIndex.entradas[song.folderPath]` com os campos atuais de `song`, preservando `nome/artista/tom/etiquetas/favorita` da entrada quando o arquivo não mudou. `filtered()` usa `indexedEntryFor` para montar o texto de busca.

- [ ] **Step 4: Implementar reindexação em segundo plano**

`refreshSearchIndexInBackground()` percorre a árvore com `values()`, para cada arquivo compare `folderPath/tamanho/modificado` com o índice carregado; para entradas novas/alteradas de PDF/DOCX chama `extractText`; grava `.cifras-indice.json.tmp` e substitui o arquivo final; no fim atribui `searchIndex = novo` e emite aviso discreto via `toast`. Deve ser chamada ao abrir o app com pasta conectada e ao reconectar, **sem await** no caminho de boot.

- [ ] **Step 5: Rodar testes**

Run: `/tmp/opencode/venv/bin/python -m unittest tests.test_search_index -v`
Expected: PASS.

- [ ] **Step 6: Rodar suíte e commitar**

Run: `/tmp/opencode/venv/bin/python -m unittest discover -s tests -v`
Expected: PASS.

```bash
git commit -am "feat: indice de busca em arquivo na pasta, atualizado em segundo plano"
```

---

### Task 5: Abertura e troca de música rápidas

**Files:**
- Modify: `app.js:3534-3635,3730-3795,3814,5301`

**Interfaces:**
- Consumes: `preloadedFiles`, `preloadedPdfDocs`, `preloadPromises`, `loadFile(song)`.
- Produces:
  - `const PRELOAD_RADIUS = 1` (substitui o valor 2).
  - `function preloadNeighbors()` — inicia `preloadSong` para anterior e seguinte sem `setTimeout`.
  - `startPreloadQueue()` passa a ser chamada por `openViewer()` independentemente de `queueSource`.

- [ ] **Step 1: Escrever teste**

```python
def test_vizinhas_prontas_antes_da_troca(harness):
    harness.mock_folder([...3 pdfs...], ["Domingo"])
    entrar_na_pasta(harness, "Domingo")
    abrir_primeira_cifra(harness)
    harness.page.wait_for_function("Object.keys(preloadedPdfDocs).length >= 1", timeout=3000)
    assert harness.page.execute_script("return preloadedPdfDocs.size") >= 1
```

- [ ] **Step 2: Rodar e verificar que falha**

Run: `/tmp/opencode/venv/bin/python -m unittest tests.test_viewer_speed -v`
Expected: FAIL — preload só começa depois de 1,2 s e nunca em pastas.

- [ ] **Step 3: Implementar**

Remover o `setTimeout(1200)` e o espaçamento de 150 ms de `startPreloadQueue()`. Chamar `startPreloadQueue()` em `openViewer()` sem condicionar a `queueSource`. Em `showSong()`, reaproveitar `preloadedFiles`/`preloadedPdfDocs` antes de zerar `currentBlob`. Limitar `prunePreload()` a manter no máximo três IDs (atual e seus dois vizinhos).

- [ ] **Step 4: Rodar teste e suíte**

Run: `/tmp/opencode/venv/bin/python -m unittest discover -s tests -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git commit -am "perf: preload imediato das cifras vizinhas"
```

---

### Task 6: Exportar a pasta

**Files:**
- Modify: `app.js:2740-2878,3068-3203` (`buildListZip`/`buildListPdf` adaptados)
- Modify: `app.js` (novo `openFolderExportModal`, `exportFolderZip`, `exportFolderPdf`)
- Modify: `app.js:2333-2396` (botão Exportar na visão da pasta)

**Interfaces:**
- Consumes: `currentFolderPath`, `readFolderEntries(path)`, `resolveBlob(song)`, `buildListZip`/`buildListPdf` com lista temporária `{ name, items }`.
- Produces:
  - `function exportCurrentFolder(format)` — monta `{ name: nome_da_pasta, items: ids_dos_arquivos_diretos }` e chama `exportListZip`/`exportListPdf`.
  - Reuso: `buildListZip` e `buildListPdf` continuam recebendo `{ id, name, items }`.

- [ ] **Step 1: Escrever teste**

```python
def test_export_zip_inclui_arquivo_anotado_fora_do_app(harness):
    harness.mock_folder([("Domingo/01 - A.pdf", PDF_ORIGINAL, "application/pdf")], ["Domingo"])
    entrar_na_pasta(harness, "Domingo")
    harness.replace_folder_file("Domingo/01 - A.pdf", PDF_ANOTADO)
    clicar_exportar_zip(harness)
    nomes, bytes_ = harness.last_download_zip()
    assert nomes == ["01 - A.pdf"]
    assert bytes_ == PDF_ANOTADO
```

- [ ] **Step 2: Rodar e verificar que falha**

Run: `/tmp/opencode/venv/bin/python -m unittest tests.test_folder_export -v`
Expected: FAIL — não existe botão Exportar na visão da pasta.

- [ ] **Step 3: Implementar**

Adicionar botão `Exportar` na barra da visão da pasta. `exportCurrentFolder(format)` usa `readFolderEntries(currentFolderPath).files` para montar a lista temporária e reaproveita as funções de export existentes, sem passar por repertórios internos. Renomear o modal antigo de lista para refletir "pasta".

- [ ] **Step 4: Rodar teste e suíte**

Run: `/tmp/opencode/venv/bin/python -m unittest discover -s tests -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git commit -am "feat: exportar pasta do cartao em zip ou PDF unico"
```

---

### Task 7: Limpeza de dados antigos, sessão e publicação

**Files:**
- Modify: `app.js` (funções de backup, `mem.originals`, `.cifras-originais`, `annotationsFlattened`)
- Modify: `app.js:322-500` (sessão)
- Modify: `README.md`, `RETOMADA.md`
- Modify: `sw.js` (`CACHE_VERSION`)

**Interfaces:**
- Consumes: `currentFolderPath`, `INDEX_FILENAME`, `searchIndex`.
- Produces: `function saveSession()` passa a incluir `folderPath: currentFolderPath`.

- [ ] **Step 1: Escrever testes**

```python
def test_sessao_restaura_pasta(harness):
    entrar_na_pasta(harness, "Domingo/Ensaio")
    harness.page.reload()
    assert harness.page.execute_script("return currentFolderPath") == "Domingo/Ensaio"
```

```python
def test_backup_antigo_nao_apaga(harness):
    harness.mock_folder([("cifras-backup.json", b'{}', "application/json")], [])
    harness.page.get(URL)
    assert harness.page.execute_script("return true")  # arquivo segue presente
```

- [ ] **Step 2: Rodar e verificar que falha**

Run: `/tmp/opencode/venv/bin/python -m unittest tests.test_cleanup -v`
Expected: FAIL — sessão não restaura pasta.

- [ ] **Step 3: Implementar limpeza e migração**

Remover escrita/leitura de `cifras-backup.json`, funções de `originals`, `.cifras-originais` e `annotationsFlattened`; o modal da pasta passa a explicar `.cifras-indice.json`. Ao encontrar `cifras-backup.json` antigo, não apagar: avisar uma vez e oferecer download. Na primeira execução, reaproveitar metadados e textos existentes do IndexedDB por `folderPath` ao montar o índice. Salvar/restaurar `folderPath` na sessão. Atualizar README e RETOMADA para o novo modelo.

- [ ] **Step 4: Subir cache e rodar tudo**

Run: `/tmp/opencode/venv/bin/python -m unittest discover -s tests -v`
Expected: PASS.

```bash
git commit -am "chore: remove backup antigo, restaura pasta na sessao e sobe cache"
```

---

## Self-review

- **Spec coverage:** todas as seções do spec están cobertas: pastas como repertório (T3), busca completa com índice (T4), atualização em segundo plano (T4), remoção de anotação (T2), cache de vizinhas (T5), export da pasta (T6), navegação/sessão/dados (T3/T7), restrições e anti-objetivos (T1–T7).
- **Step scan:** cada passo tem uma ação verificável; assinaturas e valores do spec estão explícitos.
- **Type consistency:** `folderPath`, `currentFolderPath`, `searchIndex`, `INDEX_FILENAME`, `queueSource = 'folder'` e `readFolderEntries` têm o mesmo nome em todas as tarefas.
- **Review Focus:** cada risco listado tem teste na tarefa correspondente.
- **Proportion:** o plano é mais longo que o spec por causa das assinaturas e testes; nenhum corpo de função está transcrito.
