# SPDX-License-Identifier: AGPL-3.0-or-later
"""Optional pre-deploy check for the public release links and latest redirects."""

import json
from urllib.request import Request, urlopen

from test_content import release_versions


def latest(app):
    request = Request(f"https://api.github.com/repos/airencracken/{app}/releases/latest",
                      headers={"Accept": "application/vnd.github+json", "User-Agent": "comfyware-site-check"})
    with urlopen(request, timeout=10) as response:
        return json.load(response)


def release_problems(versions, fetch=latest):
    for app, version in versions.items():
        tag = f"v{version}"
        expected = f"https://github.com/airencracken/{app}/releases/tag/{tag}"
        try:
            release = fetch(app)
        except (OSError, ValueError) as error:
            yield f"{app} {tag} could not be checked ({error})"
            continue
        if (not isinstance(release, dict) or release.get("draft") is not False
                or release.get("prerelease") is not False or not release.get("published_at")
                or release.get("tag_name") != tag or release.get("html_url") != expected):
            yield f"{app} needs {expected} as its latest public release"


if __name__ == "__main__":
    versions = release_versions()
    problems = list(release_problems(versions))
    if problems:
        raise SystemExit("\n".join(problems))
    print(f"All {len(versions)} versions match the public GitHub releases.")
