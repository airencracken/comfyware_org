# SPDX-License-Identifier: AGPL-3.0-or-later

import io
import json
import unittest
from unittest.mock import patch

from check_releases import latest, release_problems
from test_content import release_versions


def published(app):
    tag = "v" + release_versions()[app]
    return {"tag_name": tag, "draft": False, "prerelease": False,
            "published_at": "2026-12-01T00:00:00Z",
            "html_url": f"https://github.com/airencracken/{app}/releases/tag/{tag}"}


class ReleaseChecks(unittest.TestCase):
    def test_anonymous_queries_match_every_manifest_entry(self):
        versions = release_versions()
        with patch("check_releases.urlopen") as request:
            for app in versions:
                request.return_value = io.BytesIO(json.dumps(published(app)).encode())
                self.assertEqual(latest(app), published(app))
                req = request.call_args.args[0]
                self.assertEqual(req.full_url, f"https://api.github.com/repos/airencracken/{app}/releases/latest")
                self.assertFalse(req.has_header("Authorization"))
        self.assertEqual(list(release_problems(versions, published)), [])

    def test_missing_draft_malformed_and_stale_releases_block_success(self):
        for app, version in release_versions().items():
            for mutation in ([], {}, None, {"tag_name": "v0.0.1"}, {"prerelease": True}, {"draft": True},
                             {"draft": 0}, {"html_url": "https://example.org/"}, {"published_at": None}):
                with self.subTest(app=app, mutation=mutation):
                    release = published(app) | mutation if mutation else mutation
                    self.assertTrue(list(release_problems({app: version}, lambda _: release)))

    def test_one_failed_request_does_not_hide_other_problems(self):
        def lookup(app):
            if app == "tidings":
                raise TimeoutError("timeout")
            if app == "imvault":
                raise ValueError("invalid JSON")
            return published(app)

        failures = list(release_problems(release_versions(), lookup))
        self.assertEqual({line.split()[0] for line in failures}, {"imvault", "tidings"})


if __name__ == "__main__":
    unittest.main(verbosity=2)
