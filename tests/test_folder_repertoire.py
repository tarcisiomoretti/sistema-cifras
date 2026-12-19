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
PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"0" * 64


class FolderRepertoireTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = BrowserApp()
        cls.app.start()

    @classmethod
    def tearDownClass(cls):
        cls.app.stop()

    def open_folder_root(self):
        self.app.mock_folder([
            ("Domingo/10 - C.pdf", PDF_BYTES, "application/pdf"),
            ("Domingo/02 - B.png", PNG_BYTES, "image/png"),
            ("Domingo/01 - A.pdf", PDF_BYTES, "application/pdf"),
            ("Domingo/Ensaio/01 - D.pdf", PDF_BYTES, "application/pdf"),
        ], ["Domingo", "Domingo/Ensaio"])
        self.app.open("/index_mock.html")
        wait = WebDriverWait(self.app.page, 8)
        wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="open-folder"]'))
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="open-folder"]').click()
        # mock showDirectoryPicker resolves immediately; app should render root folders
        wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="enter-folder"]'))

    def test_pasta_como_repertorio(self):
        self.open_folder_root()
        folders = [el.get_attribute('data-path') for el in self.app.page.find_elements(By.CSS_SELECTOR, '[data-act="enter-folder"]')]
        self.assertIn('Domingo', folders)
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="enter-folder"][data-path="Domingo"]').click()
        WebDriverWait(self.app.page, 8).until(
            lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="open-song"]')
        )
        rows = self.app.page.find_elements(By.CSS_SELECTOR, '[data-act="open-song"] .name')
        nomes = [r.text for r in rows]
        self.assertEqual(nomes[:3], ["01 - A.pdf", "02 - B.png", "10 - C.pdf"])
        folder_rows = [el.get_attribute('data-path') for el in self.app.page.find_elements(By.CSS_SELECTOR, '[data-act="enter-folder"]')]
        self.assertIn('Domingo/Ensaio', folder_rows)

    def test_fila_da_pasta_na_troca(self):
        self.open_folder_root()
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="enter-folder"][data-path="Domingo"]').click()
        WebDriverWait(self.app.page, 8).until(
            lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="open-song"]')
        )
        self.app.page.find_elements(By.CSS_SELECTOR, '[data-act="open-song"]')[0].click()
        WebDriverWait(self.app.page, 8).until(
            lambda d: d.execute_script("return window.viewerOpen === true")
        )
        self.assertEqual(self.app.page.execute_script("return queueSource"), "folder")
        self.assertEqual(self.app.page.execute_script("return queue.length"), 3)


if __name__ == "__main__":
    unittest.main()
