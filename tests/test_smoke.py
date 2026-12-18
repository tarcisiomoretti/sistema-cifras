import unittest

from tests.browser_harness import BrowserApp


class SmokeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = BrowserApp()
        cls.app.start()

    @classmethod
    def tearDownClass(cls):
        cls.app.stop()

    def test_app_carrega_e_tem_tabs(self):
        self.assertEqual(self.app.page.find_element("id", "tabLibrary").text, "Biblioteca")
        self.assertTrue(self.app.page.find_element("id", "search"))


if __name__ == "__main__":
    unittest.main()
