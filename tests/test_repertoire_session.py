import unittest

from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

from tests.browser_harness import BrowserApp


PDF_A = b"%PDF-a"
PDF_B = b"%PDF-b"
PDF_COPY = b"%PDF-copia"


class RepertoireSessionTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = BrowserApp()
        cls.app.start()

    @classmethod
    def tearDownClass(cls):
        cls.app.stop()

    def wait(self):
        return WebDriverWait(self.app.page, 8)

    def preparar(self, bank_files=(), general_folders=("Domingo",)):
        self.app.mock_folders(list(bank_files), [], [], list(general_folders))
        wait = self.wait()
        wait.until(lambda d: d.execute_script("return !!window.__actions"))
        result = self.app.page.execute_async_script("""
            const done = arguments[0];
            (async () => {
              await window.__actions.pickRootFolder('bank');
              await window.__actions.openAreaFolder('bank', '');
              await window.__actions.pickRootFolder('general');
              await window.__actions.setActiveArea('general');
              await window.__actions.openAreaFolder('general', 'Domingo');
              done(true);
            })().catch(e => done(String(e)));
        """)
        self.assertEqual(result, True)
        wait.until(lambda d: d.execute_script("return window.__state.activeArea === 'general'"))
        wait.until(lambda d: d.execute_script("return window.__state.currentFolderPath === 'Domingo'"))

    def test_fila_e_leitura_da_copia(self):
        self.preparar([
            ("01 - A.pdf", PDF_A, "application/pdf"),
            ("02 - B.pdf", PDF_B, "application/pdf"),
        ])
        result = self.app.page.execute_async_script("""
            const done = arguments[0];
            (async () => {
              const bank = window.__actions.songsSnapshot()
                .filter(s => s.rootKey === 'bank')
                .sort((a, b) => a.folderPath.localeCompare(b.folderPath));
              for (const s of bank) await window.__actions.addSongToRepertoire(s.id, 'Domingo');
              done(bank.length);
            })().catch(e => done(String(e)));
        """)
        self.assertEqual(result, 2)

        # A cópia editada diverge do original: prova que a leitura usa a raiz geral.
        self.app.write_mock_file("Domingo/01 - A.pdf", PDF_COPY, "general")
        self.wait().until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '[data-act="open-song"]')) == 2)
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="open-song"]').click()
        self.wait().until(lambda d: d.execute_script("return window.viewerOpen === true"))
        self.assertEqual(self.app.page.execute_script("return window.__state.queueSource"), "repertoire")
        self.assertEqual(self.app.page.execute_script("return window.__state.queue.length"), 2)

        content = self.app.page.execute_async_script("""
            const done = arguments[arguments.length - 1];
            const s = window.__actions.songsSnapshot()
              .find(x => x.rootKey === 'general' && x.folderPath === 'Domingo/01 - A.pdf');
            window.__actions.loadFile(s).then(async f => {
              done(f ? await f.text() : null);
            }, e => done(String(e)));
        """)
        self.assertEqual(content.encode("latin-1"), PDF_COPY)

    def test_sessao_restaura_area_e_pasta(self):
        self.preparar()
        self.app.open("/index_mock.html")
        self.wait().until(lambda d: d.execute_script("return !!window.__state"))
        self.wait().until(lambda d: d.execute_script("return window.__state.activeArea === 'general'"))
        self.assertEqual(self.app.page.execute_script("return window.__state.currentFolderPath"), "Domingo")


if __name__ == "__main__":
    unittest.main()
