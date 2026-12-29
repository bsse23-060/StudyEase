"""Regression coverage for the isolated local LMS entry point."""
import os
from pathlib import Path, PureWindowsPath
import unittest
from unittest.mock import patch

import dj_database_url

from scripts import run_local_demo


class DemoEnvironmentTests(unittest.TestCase):
    def test_checkout_path_survives_sqlite_url_encoding(self):
        for data in (Path("/tmp/Study Ease #1?x%/data/local-demo"),
                     PureWindowsPath("C:/Study Ease #1/data/local-demo")):
            with self.subTest(data=data):
                env = run_local_demo.demo_environment(data, 8099)
                db = dj_database_url.parse(env["DATABASE_URL"])
                self.assertEqual(db["ENGINE"], "django.db.backends.sqlite3")
                self.assertEqual(db["NAME"], (data / "demo.sqlite3").as_posix())
                self.assertEqual(env["DJANGO_API_BASE_URL"], "http://127.0.0.1:8099/api/v1")

    def test_exported_production_defaults_are_not_used(self):
        inherited = {
            "DJANGO_SETTINGS_MODULE": "config.settings.production",
            "DJANGO_ENV": "production",
            "CELERY_BROKER_URL": "redis://example.invalid/0",
            "CELERY_RESULT_BACKEND": "redis://example.invalid/1",
            "DATABASE_URL": "postgres://example.invalid/db",
            "CACHE_URL": "redis://example.invalid/2",
            "RAG_EMBEDDING_PROVIDER": "openai",
            "RAG_LANGUAGE_MODEL_PROVIDER": "openai",
            "OPENAI_API_KEY": "synthetic-test-placeholder",
        }
        with patch.dict(os.environ, inherited, clear=True):
            env = run_local_demo.demo_environment(Path("/tmp/demo"), 8000)
            self.assertEqual(dict(os.environ), inherited)
        self.assertEqual(env["DJANGO_SETTINGS_MODULE"], "config.settings.development")
        self.assertEqual(env["DJANGO_ENV"], "development")
        self.assertEqual(env["CELERY_BROKER_URL"], "memory://")
        self.assertEqual(env["CELERY_RESULT_BACKEND"], "cache+memory://")
        self.assertEqual(env["CELERY_TASK_ALWAYS_EAGER"], "true")
        self.assertEqual(env["CACHE_URL"], "")
        self.assertEqual(env["RAG_EMBEDDING_PROVIDER"], "fake")
        self.assertEqual(env["RAG_LANGUAGE_MODEL_PROVIDER"], "fake")
        self.assertEqual(env["OPENAI_API_KEY"], "")
        self.assertEqual(dj_database_url.parse(env["DATABASE_URL"])["NAME"], "/tmp/demo/demo.sqlite3")
