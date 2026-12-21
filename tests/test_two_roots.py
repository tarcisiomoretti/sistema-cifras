import unittest

from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

from tests.browser_harness import BrowserApp


class TwoRootsHarnessTest(unittest.TestCase):
    def test_pickers_distintos(self):
        app = BrowserApp(); app.start()
        try:
            app.mock_folders([("01 - A.pdf", b"%PDF-banco", "application/pdf")], [], [], [])
            names = app.page.execute_async_script("""
                const done = arguments[0];
                Promise.all([
                  showDirectoryPicker({id:'cifras-banco'}).then(h => h.name),
                  showDirectoryPicker({id:'cifras-geral'}).then(h => h.name)
                ]).then(done);
            """)
            self.assertEqual(names, ["Banco", "Geral"])
            self.assertIsNotNone(app.read_mock_file("01 - A.pdf", "bank"))
            self.assertIsNone(app.read_mock_file("01 - A.pdf", "general"))
        finally:
            app.stop()

    def test_maps_por_root_e_alias(self):
        app = BrowserApp(); app.start()
        try:
            app.mock_folders(
                [("01 - A.pdf", b"%PDF-banco", "application/pdf")],
                ["Ensaio"],
                [("R1/01 - A.pdf", b"%PDF-geral", "application/pdf")],
                ["R1"],
            )
            info = app.page.execute_script("""
              const kind = (v) => Object.prototype.toString.call(v);
              return {
                filesBank: kind(window.__testFilesByRoot.bank) === '[object Map]',
                filesGeneral: kind(window.__testFilesByRoot.general) === '[object Map]',
                dirsBank: kind(window.__testDirsByRoot.bank) === '[object Set]',
                dirsGeneral: kind(window.__testDirsByRoot.general) === '[object Set]',
                alias: window.__testFiles === window.__testFilesByRoot.bank,
                bankFiles: Array.from(window.__testFilesByRoot.bank.keys()),
                generalFiles: Array.from(window.__testFilesByRoot.general.keys()),
                bankDirs: Array.from(window.__testDirsByRoot.bank),
                generalDirs: Array.from(window.__testDirsByRoot.general)
              };
            """)
            self.assertTrue(info["filesBank"] and info["filesGeneral"])
            self.assertTrue(info["dirsBank"] and info["dirsGeneral"])
            self.assertTrue(info["alias"])
            self.assertEqual(info["bankFiles"], ["01 - A.pdf"])
            self.assertEqual(info["generalFiles"], ["R1/01 - A.pdf"])
            self.assertIn("Ensaio", info["bankDirs"])
            self.assertIn("R1", info["generalDirs"])
        finally:
            app.stop()

    def test_write_mock_file_por_root(self):
        app = BrowserApp(); app.start()
        try:
            app.mock_folders([], [], [], [])
            app.write_mock_file("Geral/01 - A.pdf", b"%PDF-geral", "general")
            self.assertEqual(app.read_mock_file("Geral/01 - A.pdf", "general"), b"%PDF-geral")
            self.assertIsNone(app.read_mock_file("Geral/01 - A.pdf", "bank"))
            app.write_mock_file("Banco/01 - A.pdf", "conteudo texto")
            self.assertEqual(app.read_mock_file("Banco/01 - A.pdf"), b"conteudo texto")
        finally:
            app.stop()

    def test_mock_folder_wrapper_compat(self):
        app = BrowserApp(); app.start()
        try:
            app.mock_folder([("01 - A.pdf", b"%PDF-banco", "application/pdf")], ["Ensaio"])
            self.assertEqual(app.read_mock_file("01 - A.pdf"), b"%PDF-banco")
            info = app.page.execute_script("""
              return {
                alias: window.__testFiles === window.__testFilesByRoot.bank,
                bankFiles: Array.from(window.__testFilesByRoot.bank.keys()),
                bankDirs: Array.from(window.__testDirsByRoot.bank)
              };
            """)
            self.assertTrue(info["alias"])
            self.assertEqual(info["bankFiles"], ["01 - A.pdf"])
            self.assertIn("Ensaio", info["bankDirs"])
            name = app.page.execute_async_script("""
              const done = arguments[0];
              showDirectoryPicker().then(h => done(h.name));
            """)
            self.assertEqual(name, "Banco")
        finally:
            app.stop()

    def test_handles_listam_a_raiz_correta(self):
        app = BrowserApp(); app.start()
        try:
            app.mock_folders(
                [("01 - A.pdf", b"%PDF-banco", "application/pdf")], [],
                [("R1/01 - A.pdf", b"%PDF-geral", "application/pdf")], ["R1"],
            )
            listed = app.page.execute_async_script("""
              const done = arguments[0];
              (async () => {
                const bank = await showDirectoryPicker();
                const general = await showDirectoryPicker({id:'cifras-geral'});
                const entries = async (h) => {
                  const out = [];
                  for await (const e of h.values()) out.push(e.kind + ':' + e.name);
                  return out;
                };
                done({ bank: await entries(bank), general: await entries(general) });
              })();
            """)
            self.assertIn("file:01 - A.pdf", listed["bank"])
            self.assertNotIn("directory:R1", listed["bank"])
            self.assertIn("directory:R1", listed["general"])
            self.assertNotIn("file:01 - A.pdf", listed["general"])
        finally:
            app.stop()

    def test_modal_tem_duas_pastas(self):
        app = BrowserApp(); app.start()
        try:
            app.mock_folders([], [], [], [])
            app.page.find_element(By.ID, 'folderBtn').click()
            modal = WebDriverWait(app.page, 8).until(
                lambda d: d.find_element(By.ID, "modalBody")
            )
            self.assertIsNotNone(modal.find_element(By.CSS_SELECTOR, '[data-act="folder-pick-banco"]'))
            self.assertIsNotNone(modal.find_element(By.CSS_SELECTOR, '[data-act="folder-pick-geral"]'))
            # Escolher uma pasta reabre o modal; a outra continua disponível.
            app.page.find_element(By.CSS_SELECTOR, '[data-act="folder-pick-banco"]').click()
            WebDriverWait(app.page, 8).until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="folder-pick-geral"]'))
            app.page.find_element(By.CSS_SELECTOR, '[data-act="folder-pick-geral"]').click()
            WebDriverWait(app.page, 8).until(lambda d: d.execute_script(
                "return !!window.__actions.rootHandle('bank') && !!window.__actions.rootHandle('general')"))
            self.assertEqual(app.page.execute_script("return window.__actions.rootHandle('bank').name"), "Banco")
            self.assertEqual(app.page.execute_script("return window.__actions.rootHandle('general').name"), "Geral")
        finally:
            app.stop()

    def test_navegacao_por_area(self):
        app = BrowserApp(); app.start()
        try:
            app.mock_folders([("Domingo/01 - A.pdf", b"%PDF-a", "application/pdf")], ["Domingo"],
                             [("Ensaio/01 - B.pdf", b"%PDF-b", "application/pdf")], ["Ensaio"])
            app.open("/index_mock.html")
            # Real control is #folderBtn (data-act="open-folder" is not present in the initial UI).
            app.page.find_element(By.ID, 'folderBtn').click()
            app.page.find_element(By.CSS_SELECTOR, '[data-act="folder-pick-banco"]').click()
            WebDriverWait(app.page, 8).until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="folder-pick-geral"]'))
            app.page.find_element(By.CSS_SELECTOR, '[data-act="folder-pick-geral"]').click()
            app.page.find_element(By.CSS_SELECTOR, '[data-act="cancel-export"]').click()
            WebDriverWait(app.page, 8).until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="switch-area"][data-area="general"]'))
            app.page.find_element(By.CSS_SELECTOR, '[data-act="switch-area"][data-area="general"]').click()
            WebDriverWait(app.page, 8).until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="open-repertoire"][data-path="Ensaio"]'))
            self.assertEqual(app.page.execute_script("return window.__state.activeArea"), "general")
            app.page.find_element(By.CSS_SELECTOR, '[data-act="open-repertoire"][data-path="Ensaio"]').click()
            WebDriverWait(app.page, 8).until(lambda d: d.find_elements(By.CSS_SELECTOR, '[data-act="add-song"]'))
            self.assertEqual(app.page.execute_script("return window.__state.currentFolderPath"), "Ensaio")
        finally:
            app.stop()


if __name__ == "__main__":
    unittest.main()
