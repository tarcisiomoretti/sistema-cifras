import unittest

from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

from tests.browser_harness import BrowserApp


class RepertoireFoldersTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = BrowserApp()
        cls.app.start()

    @classmethod
    def tearDownClass(cls):
        cls.app.stop()

    def preparar_duas_raizes(self, bank_files=(), bank_folders=(), general_files=(), general_folders=()):
        self.app.mock_folders(list(bank_files), list(bank_folders), list(general_files), list(general_folders))
        self.app.open("/index_mock.html")
        wait = WebDriverWait(self.app.page, 8)
        # Selector deviation (carried ruling): real control is #folderBtn, not [data-act="open-folder"].
        wait.until(lambda d: d.find_element(By.ID, "folderBtn")).click()
        wait.until(lambda d: d.find_element(By.CSS_SELECTOR, '[data-act="folder-pick-banco"]')).click()
        wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="folder-pick-geral"]'))
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="folder-pick-geral"]').click()
        wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="cancel-export"]'))
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="cancel-export"]').click()
        wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="switch-area"][data-area="general"]'))
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="switch-area"][data-area="general"]').click()
        wait.until(lambda d: d.execute_script("return window.__state && window.__state.activeArea === 'general'"))

    def test_criar_repertorio_cria_diretorio_real(self):
        self.preparar_duas_raizes([], [], [], [])
        # preparar duas raizes, abrir modal, escolher banco e geral, alternar para geral
        self.app.page.find_element(By.ID, "newRepertoireName").send_keys("Domingo")
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="create-repertoire"]').click()
        WebDriverWait(self.app.page, 8).until(lambda d: d.execute_script(
            "return Array.from(window.__testDirsByRoot.general).includes('Domingo')"))
        self.assertEqual(self.app.page.execute_script("return window.__state.currentFolderPath"), "Domingo")

    def test_criar_repertorio_valida_nome_e_duplicata(self):
        self.preparar_duas_raizes([], [], [], ["Domingo"])
        invalido = self.app.page.execute_async_script("""
            const done = arguments[0];
            window.__actions.createRepertoire('  ').then(() => done('ok'), e => done(e.code));
        """)
        self.assertEqual(invalido, "INVALID_NAME")
        duplicata = self.app.page.execute_async_script("""
            const done = arguments[0];
            window.__actions.createRepertoire(' Domingo ').then(() => done('ok'), e => done(e.code));
        """)
        self.assertEqual(duplicata, "ALREADY_EXISTS")

    def test_excluir_repertorio_com_arquivo_desconhecido_aborta(self):
        self.preparar_duas_raizes([], [], [("Domingo/alheio.pdf", b"%PDF-x", "application/pdf")], ["Domingo"])
        # escolher banco e geral, alternar para geral, entrar em Domingo
        WebDriverWait(self.app.page, 8).until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="open-repertoire"][data-path="Domingo"]'))
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="open-repertoire"][data-path="Domingo"]').click()
        WebDriverWait(self.app.page, 8).until(lambda d: d.execute_script("return window.__state.currentFolderPath === 'Domingo'"))
        result = self.app.page.execute_async_script("""
            const done = arguments[0];
            window.__actions.deleteRepertoire('Domingo').then(() => done('removed'), e => done(e.code));
        """)
        self.assertEqual(result, "UNKNOWN_FILES")
        self.assertIsNotNone(self.app.read_mock_file("Domingo/alheio.pdf", "general"))

    def test_excluir_repertorio_com_arquivo_oculto_aborta(self):
        self.preparar_duas_raizes([], [], [("Domingo/.notas", b"x", "text/plain")], ["Domingo"])
        WebDriverWait(self.app.page, 8).until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="open-repertoire"][data-path="Domingo"]'))
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="open-repertoire"][data-path="Domingo"]').click()
        WebDriverWait(self.app.page, 8).until(lambda d: d.execute_script("return window.__state.currentFolderPath === 'Domingo'"))
        result = self.app.page.execute_async_script("""
            const done = arguments[0];
            window.__actions.deleteRepertoire('Domingo').then(() => done('removed'), e => done(e.code));
        """)
        self.assertEqual(result, "UNKNOWN_FILES")
        self.assertIsNotNone(self.app.read_mock_file("Domingo/.notas", "general"))


if __name__ == "__main__":
    unittest.main()
