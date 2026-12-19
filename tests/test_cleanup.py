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


class CleanupTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = BrowserApp()
        cls.app.start()

    @classmethod
    def tearDownClass(cls):
        cls.app.stop()

    def test_sessao_restaura_pasta(self):
        self.app.mock_folder([
            ("Domingo/Ensaio/01 - A.pdf", PDF_BYTES, "application/pdf"),
        ], ["Domingo", "Domingo/Ensaio"])
        self.app.open("/index_mock.html")
        wait = WebDriverWait(self.app.page, 8)
        wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="open-folder"]'))
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="open-folder"]').click()
        wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="enter-folder"][data-path="Domingo"]'))
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="enter-folder"][data-path="Domingo"]').click()
        wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="enter-folder"][data-path="Domingo/Ensaio"]'))
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="enter-folder"][data-path="Domingo/Ensaio"]').click()
        wait.until(lambda d: d.execute_script("return window.__state && window.__state.currentFolderPath") == "Domingo/Ensaio")
        self.app.page.refresh()
        WebDriverWait(self.app.page, 8).until(lambda d: d.execute_script("return window.__state"))
        # após restore automático
        WebDriverWait(self.app.page, 8).until(
            lambda d: d.execute_script("return window.__state && window.__state.currentFolderPath") == "Domingo/Ensaio"
        )
        self.assertEqual(self.app.page.execute_script("return window.__state.currentFolderPath"), "Domingo/Ensaio")

    def test_backup_antigo_nao_apaga(self):
        self.app.mock_folder([("cifras-backup.json", b'{}', "application/json")], [])
        self.app.open("/index_mock.html")
        WebDriverWait(self.app.page, 8).until(lambda d: d.execute_script("return window.__state"))
        data = self.app.read_mock_file("cifras-backup.json")
        self.assertIsNotNone(data)


if __name__ == "__main__":
    unittest.main()
