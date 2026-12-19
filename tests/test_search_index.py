import json
import unittest
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

from tests.browser_harness import BrowserApp

PDF_BYTES = b"""%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj
4 0 obj << /Length 44 >> stream
BT /F1 24 Tf 72 150 Td (Santo) Tj ET
endstream endobj
5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
xref
0 6
0000000000 65535 f 
0000000010 00000 n 
0000000062 00000 n 
0000000119 00000 n 
0000000244 00000 n 
0000000341 00000 n 
trailer << /Root 1 0 R /Size 6 >>
startxref
420
%%EOF
"""


class SearchIndexTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = BrowserApp()
        cls.app.start()

    @classmethod
    def tearDownClass(cls):
        cls.app.stop()

    def open_root(self, extra_files=None, index=None):
        files = [("Domingo/01 - Santo.pdf", PDF_BYTES, "application/pdf")]
        if extra_files:
            files.extend(extra_files)
        self.app.mock_folder(files, ["Domingo"])
        self.app.open("/index_mock.html")
        if index is not None:
            self.app.inject_index(index)
        wait = WebDriverWait(self.app.page, 8)
        wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="open-folder"]'))
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="open-folder"]').click()
        wait.until(lambda d: d.execute_script("return !!window.__state && window.__actions"))
        # wait for loadSearchIndex+render triggered by handler
        WebDriverWait(self.app.page, 8).until(
            lambda d: d.execute_script("return window.__state && window.__state.currentFolderPath === ''")
        )

    def test_busca_usa_indice_carregado(self):
        # index file present before opening folder; inject after page load but before click
        files = [("Domingo/01 - Santo.pdf", PDF_BYTES, "application/pdf")]
        self.app.mock_folder(files, ["Domingo"])
        self.app.open("/index_mock.html")
        self.app.inject_index({
            "versao": 1,
            "geradoEm": 1,
            "entradas": {
                "Domingo/01 - Santo.pdf": {
                    "nome": "01 - Santo", "artista": "X", "tom": "G", "etiquetas": ["missa"], "favorita": False,
                    # tamanho/modificado iguais ao arquivo real para o refresh preservar o texto do indice
                    "texto": "aleluia palavra secreta", "tamanho": len(PDF_BYTES), "modificado": 1
                }
            }
        })
        wait = WebDriverWait(self.app.page, 8)
        wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="open-folder"]'))
        # fixa mtime do mock para casar com o indice
        self.app.page.execute_script("""
          const e = window.__testFiles.get('Domingo/01 - Santo.pdf');
          if (e) e.mtime = 1;
        """)
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="open-folder"]').click()
        WebDriverWait(self.app.page, 8).until(lambda d: d.execute_script("return window.__state && window.__state.currentFolderPath === ''"))
        search = self.app.page.find_element(By.ID, "search")
        search.clear()
        search.send_keys("secreta")
        WebDriverWait(self.app.page, 5).until(
            lambda d: "01 - Santo" in d.find_element(By.ID, "main").text
        )
        self.assertIn("01 - Santo", self.app.page.find_element(By.ID, "main").text)

    def test_refresh_preserva_metadados_editados(self):
        files = [("Domingo/01 - Santo.pdf", PDF_BYTES, "application/pdf")]
        self.app.mock_folder(files, ["Domingo"])
        self.app.open("/index_mock.html")
        self.app.inject_index({
            "versao": 1,
            "geradoEm": 1,
            "entradas": {
                "Domingo/01 - Santo.pdf": {
                    "nome": "01 - Santo", "artista": "Maria", "tom": "G", "etiquetas": ["domingo"], "favorita": True,
                    "texto": "", "tamanho": 0, "modificado": 0
                }
            }
        })
        wait = WebDriverWait(self.app.page, 8)
        wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="open-folder"]'))
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="open-folder"]').click()
        WebDriverWait(self.app.page, 8).until(lambda d: d.execute_script("return window.__state && window.__state.currentFolderPath === ''"))
        # aguarda refresh em background disparado pelo handler terminar
        WebDriverWait(self.app.page, 10).until(
            lambda d: d.execute_script("return !window.indexRefreshRunning")
        )
        # garante que indice foi gravado; se handler não gravou por algum motivo, força refresh
        data = self.app.read_mock_file(".cifras-indice.json")
        if data is None:
            self.app.page.execute_async_script("""
              const cb = arguments[arguments.length-1];
              window.__actions.refreshSearchIndexInBackground().then(r=>cb({ok:true,r})).catch(e=>cb({ok:false,err:String(e)}));
            """)
            data = self.app.read_mock_file(".cifras-indice.json")
        self.assertIsNotNone(data)
        idx = json.loads(data.decode("utf-8"))
        entry = idx["entradas"]["Domingo/01 - Santo.pdf"]
        self.assertEqual(entry["tom"], "G")
        self.assertEqual(entry["artista"], "Maria")
        self.assertEqual(entry["etiquetas"], ["domingo"])
        self.assertEqual(entry["favorita"], True)


if __name__ == "__main__":
    unittest.main()
