import unittest

from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

from tests.browser_harness import BrowserApp


PDF_A = b"%PDF-a"


class RepertoireCopiesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = BrowserApp()
        cls.app.start()

    @classmethod
    def tearDownClass(cls):
        cls.app.stop()

    def wait(self):
        return WebDriverWait(self.app.page, 8)

    def preparar(self, bank_files=(), general_files=(), general_folders=("Domingo",)):
        self.app.mock_folders(list(bank_files), [], list(general_files), list(general_folders))
        wait = self.wait()
        wait.until(lambda d: d.execute_script("return !!window.__actions"))
        self.app.page.execute_async_script("""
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
        wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="add-song"]'))
        wait.until(lambda d: d.execute_script("return window.__state.currentFolderPath === 'Domingo'"))

    def copiar_por_js(self):
        return self.app.page.execute_async_script("""
            const done = arguments[0];
            const s = window.__actions.songsSnapshot().find(x => x.rootKey === 'bank');
            window.__actions.addSongToRepertoire(s.id, 'Domingo').then(() => done('ok'), e => done(e.code));
        """)

    def id_da_copia(self, folder_path="Domingo/01 - A.pdf"):
        return self.app.page.execute_script("""
            const path = arguments[0];
            const found = window.__actions.songsSnapshot().filter(
                s => s.rootKey === 'general' && s.folderPath === path);
            return found.length ? found[found.length - 1].id : null;
        """, folder_path)

    def test_adicionar_copia_sem_tocar_no_banco(self):
        self.preparar([("01 - A.pdf", PDF_A, "application/pdf")])
        self.app.page.find_element(By.CSS_SELECTOR, '[data-act="add-song"]').click()
        self.wait().until(lambda d: d.find_element(By.ID, "addSongSearch"))
        results = self.wait().until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="add-copy"]'))
        self.assertEqual(len(results), 1)
        results[0].click()
        self.wait().until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="remove-copy"]'))
        self.assertEqual(self.app.read_mock_file("Domingo/01 - A.pdf", "general"), PDF_A)
        self.assertEqual(self.app.read_mock_file("01 - A.pdf", "bank"), PDF_A)
        snap = self.app.page.execute_script("return window.__actions.songsSnapshot().filter(s => s.rootKey === 'general')")
        self.assertEqual(len(snap), 1)
        self.assertIsNotNone(snap[0]["originId"])

    def test_colisao_de_nome_ganha_sufixo(self):
        self.preparar([("01 - A.pdf", PDF_A, "application/pdf")],
                      [("Domingo/01 - A.pdf", b"%PDF-velha", "application/pdf")])
        self.assertEqual(self.copiar_por_js(), "ok")
        self.assertTrue(self.app.page.execute_script(
            "return Array.from(window.__testFilesByRoot.general.keys()).includes('Domingo/01 - A (2).pdf')"))
        self.assertEqual(self.app.read_mock_file("Domingo/01 - A.pdf", "general"), b"%PDF-velha")
        self.assertEqual(self.app.read_mock_file("Domingo/01 - A (2).pdf", "general"), PDF_A)

    def test_origem_sumida_bloqueia_copia(self):
        self.preparar([("01 - A.pdf", PDF_A, "application/pdf")])
        self.app.page.execute_script("window.__testFilesByRoot.bank.delete('01 - A.pdf')")
        self.assertEqual(self.copiar_por_js(), "SOURCE_MISSING")
        self.assertIsNone(self.app.read_mock_file("Domingo/01 - A.pdf", "general"))

    def test_remover_preserva_banco_e_bloqueia_desfazer_de_copia_editada(self):
        self.preparar([("01 - A.pdf", PDF_A, "application/pdf")])
        self.assertEqual(self.copiar_por_js(), "ok")
        self.app.write_mock_file("Domingo/01 - A.pdf", b"%PDF-editada", "general")
        result = self.app.page.execute_async_script("""
            const done = arguments[arguments.length - 1];
            window.__actions.removeSongFromRepertoire(arguments[0], {undo: true})
              .then(r => done(r.undoAvailable), e => done(e.code));
        """, self.id_da_copia())
        self.assertFalse(result)
        self.assertIsNone(self.app.read_mock_file("Domingo/01 - A.pdf", "general"))
        self.assertEqual(self.app.read_mock_file("01 - A.pdf", "bank"), PDF_A)

    def test_atualizar_copia_usa_versao_do_banco(self):
        self.preparar([("01 - A.pdf", PDF_A, "application/pdf")])
        self.assertEqual(self.copiar_por_js(), "ok")
        self.app.write_mock_file("Domingo/01 - A.pdf", b"%PDF-editada", "general")
        result = self.app.page.execute_async_script("""
            const done = arguments[arguments.length - 1];
            window.__actions.updateRepertoireCopy(arguments[0]).then(() => done('ok'), e => done(e.code));
        """, self.id_da_copia())
        self.assertEqual(result, "ok")
        self.assertEqual(self.app.read_mock_file("Domingo/01 - A.pdf", "general"), PDF_A)


if __name__ == "__main__":
    unittest.main()
