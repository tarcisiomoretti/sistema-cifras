import unittest
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

from tests.browser_harness import BrowserApp

PDF_BYTES = b"""%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj
4 0 obj << /Length 44 >> stream
BT /F1 24 Tf 72 150 Td (Ola) Tj ET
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


class ViewerSpeedTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = BrowserApp()
        cls.app.start()

    @classmethod
    def tearDownClass(cls):
        cls.app.stop()

    def test_vizinhas_prontas_antes_da_troca(self):
        self.app.mock_folder([
            ("Domingo/01 - A.pdf", PDF_BYTES, "application/pdf"),
            ("Domingo/02 - B.pdf", PDF_BYTES, "application/pdf"),
            ("Domingo/03 - C.pdf", PDF_BYTES, "application/pdf"),
        ], ["Domingo"])
        self.app.open("/index_mock.html")
        wait = WebDriverWait(self.app.page, 8)
        wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="open-folder"]'))
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="open-folder"]').click()
        wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="enter-folder"][data-path="Domingo"]'))
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="enter-folder"][data-path="Domingo"]').click()
        wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="open-song"]'))
        self.app.page.find_elements(By.CSS_SELECTOR, '[data-act="open-song"]')[0].click()
        wait.until(lambda d: d.execute_script("return window.viewerOpen === true"))
        # vizinha deve ser pre-carregada logo (sem atraso de 1.2s)
        WebDriverWait(self.app.page, 3).until(
            lambda d: d.execute_script(
                "return !!(window.__preload && (window.__preload.pdfCount() >= 1 || window.__preload.filesCount() >= 2))"
            )
        )
        counts = self.app.page.execute_script(
            "return {pdf: window.__preload.pdfCount(), files: window.__preload.filesCount()}"
        )
        self.assertGreaterEqual(max(counts["pdf"], counts["files"] - 1), 1)


if __name__ == "__main__":
    unittest.main()
