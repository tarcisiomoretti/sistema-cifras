import unittest
import zipfile
import io

from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

from tests.browser_harness import BrowserApp

PDF_A = b"""%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj
4 0 obj << /Length 44 >> stream
BT /F1 24 Tf 72 150 Td (AAA) Tj ET
endstream endobj
5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
xref
0 6
0000000000 65535 f 
0000000010 00000 n 
0000000062 00000 n 
0000000119 00000 n 
0000000244 00000 n 
0000000339 00000 n 
trailer << /Root 1 0 R /Size 6 >>
startxref
418
%%EOF
"""
PDF_B = PDF_A.replace(b"AAA", b"BBB")


class FolderExportTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = BrowserApp()
        cls.app.start()

    @classmethod
    def tearDownClass(cls):
        cls.app.stop()

    def test_export_zip_usa_arquivo_atual_da_pasta(self):
        self.app.mock_folder([
            ("Domingo/01 - A.pdf", PDF_A, "application/pdf"),
            ("Domingo/02 - B.pdf", PDF_A, "application/pdf"),
        ], ["Domingo"])
        self.app.open("/index_mock.html")
        # capture downloads in-browser
        self.app.page.execute_script("""
          window.__downloads = [];
          const orig = URL.createObjectURL.bind(URL);
          URL.createObjectURL = (blob) => { const url = orig(blob); (async()=>{ try { const buf = await blob.arrayBuffer(); window.__downloads.push({name: window.__lastDownloadName||'', size: buf.byteLength, bytes: Array.from(new Uint8Array(buf))}); } catch(e){} })(); return url; };
          const origClick = HTMLAnchorElement.prototype.click;
          HTMLAnchorElement.prototype.click = function(){ if (this.download) window.__lastDownloadName = this.download; return origClick.apply(this, arguments); };
        """)
        wait = WebDriverWait(self.app.page, 8)
        wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="open-folder"]'))
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="open-folder"]').click()
        wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="enter-folder"][data-path="Domingo"]'))
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="enter-folder"][data-path="Domingo"]').click()
        wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="export-folder"]'))

        # simula anotacao fora do app: substitui arquivo no "cartao" (mock fs)
        self.app.page.execute_script(
            "const e=window.__testFiles.get('Domingo/01 - A.pdf'); e.bytes=new Uint8Array(arguments[0]); e.mtime=Date.now();",
            list(PDF_B),
        )

        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="export-folder"]').click()
        wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="export-folder-zip-download"]'))
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="export-folder-zip-download"]').click()
        WebDriverWait(self.app.page, 10).until(
            lambda d: d.execute_script("return (window.__downloads||[]).length > 0")
        )
        dl = self.app.page.execute_script("return window.__downloads[window.__downloads.length-1]")
        name = dl["name"]
        data = bytes(dl["bytes"])
        self.assertTrue(name.endswith('.zip'))
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            names = z.namelist()
            self.assertIn('01 - 01 - A.pdf', names)
            content = z.read('01 - 01 - A.pdf')
        # deve conter o conteudo atualizado (PDF_B), nao o original
        self.assertEqual(content, PDF_B)


if __name__ == "__main__":
    unittest.main()
