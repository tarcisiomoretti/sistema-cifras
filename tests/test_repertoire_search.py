import unittest

from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

from tests.browser_harness import BrowserApp


PDF_A = b"%PDF-a"


class RepertoireSearchTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = BrowserApp()
        cls.app.start()

    @classmethod
    def tearDownClass(cls):
        cls.app.stop()

    def test_busca_nao_duplica_copia(self):
        app = self.app
        app.mock_folders([("01 - A.pdf", PDF_A, "application/pdf")], [], [], ["Domingo"])
        wait = WebDriverWait(app.page, 8)
        wait.until(lambda d: d.execute_script("return !!window.__actions"))
        app.page.execute_async_script("""
            const done = arguments[0];
            (async () => {
              await window.__actions.pickRootFolder('bank');
              await window.__actions.openAreaFolder('bank', '');
              await window.__actions.pickRootFolder('general');
              await window.__actions.setActiveArea('general');
              await window.__actions.openAreaFolder('general', 'Domingo');
              const s = window.__actions.songsSnapshot().find(x => x.rootKey === 'bank');
              await window.__actions.addSongToRepertoire(s.id, 'Domingo');
              done(true);
            })().catch(e => done(String(e)));
        """)
        app.page.find_element(By.ID, "search").send_keys("A")
        # Seletor real da busca global é open-search, não open-song (ruling no ledger).
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '[data-act="open-search"]')) == 1)
        snap = app.page.execute_script("return window.__actions.songsSnapshot()")
        self.assertEqual(len([s for s in snap if s["rootKey"] == "bank"]), 1)
        self.assertEqual(len([s for s in snap if s["rootKey"] == "general"]), 1)

    def test_fluxo_antigo_de_listas_sai_da_interface(self):
        app = self.app
        app.mock_folders([], [], [], [])
        WebDriverWait(app.page, 8).until(lambda d: d.execute_script("return !!window.__actions"))
        self.assertEqual(app.page.execute_script("return typeof window.renderListsView"), "undefined")
        self.assertEqual(app.page.execute_script("return typeof window.createList"), "undefined")


if __name__ == "__main__":
    unittest.main()
