import unittest

from selenium.webdriver.common.by import By

from tests.browser_harness import BrowserApp

# Minimal valid one-page PDF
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


class AnnotationRemovalTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = BrowserApp()
        cls.app.start()

    @classmethod
    def tearDownClass(cls):
        cls.app.stop()

    def test_sem_editor_de_anotacoes(self):
        self.app.mock_folder([("Domingo/01 - A.pdf", PDF_BYTES, "application/pdf")], ["Domingo"])
        self.app.open("/index_mock.html")
        self.assertEqual(self.app.page.find_elements(By.ID, "annotateBtn"), [])
        self.assertEqual(self.app.page.find_elements(By.ID, "annotationBar"), [])
        self.assertEqual(self.app.page.find_elements(By.ID, "restorePdfBtn"), [])


if __name__ == "__main__":
    unittest.main()
