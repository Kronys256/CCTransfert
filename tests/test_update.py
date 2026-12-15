"""Mise à jour automatique, contre un faux GitHub local (aucun accès réseau)."""

import hashlib
import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from cctransfert import update as up

NEW = b"nouvelle version de l'executable\n"


@pytest.fixture
def fake_github(monkeypatch):
    state = {"version": "9.9.0", "bad_sum": False, "calls": 0}
    exe_name = "CCTransfert-9.9.0-windows-x64.exe" if os.name == "nt" else "CCTransfert-9.9.0-linux-x86_64"

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            base = "http://127.0.0.1:{}".format(self.server.server_address[1])
            if self.path == "/repos/moi/cct/releases/latest":
                state["calls"] += 1
                names = [exe_name, "cctransfert-9.9.0-py3-none-any.whl", up.SUMS_NAME]
                body = json.dumps({"tag_name": "v" + state["version"], "html_url": base + "/rel",
                                   "body": "- nouveauté A\n- nouveauté B",
                                   "assets": [{"name": n, "browser_download_url": base + "/dl/" + n, "size": 1} for n in names]}).encode()
            elif self.path.startswith("/dl/"):
                name = self.path[4:]
                if name == up.SUMS_NAME:
                    digest = "0" * 64 if state["bad_sum"] else hashlib.sha256(NEW).hexdigest()
                    body = "{}  {}\n{}  cctransfert-9.9.0-py3-none-any.whl\n".format(digest, exe_name, "1" * 64).encode()
                else:
                    body = NEW
            else:
                self.send_response(404)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    monkeypatch.setattr(up, "API", "http://127.0.0.1:{}".format(httpd.server_address[1]))
    monkeypatch.setattr(up, "REPO", "moi/cct")
    yield state
    httpd.shutdown()


def test_detecte_une_nouvelle_version_et_respecte_le_cache(fake_github, monkeypatch):
    monkeypatch.setattr(up, "install_kind", lambda: "git")
    r = up.check(force=True)
    assert r["available"] and r["latest"]["version"] == "9.9.0" and not r["can_auto"]
    assert r["instructions"].startswith("git -C")
    calls = fake_github["calls"]
    up.check()  # vérification automatique : le cache d'un jour évite un nouvel appel
    assert fake_github["calls"] == calls
    up.save_state(skipped="9.9.0")
    assert up.check()["skipped"] is True
    up.save_state(auto_check=False)
    assert up.check()["latest"] is None  # désactivée : aucune vérification automatique
    fake_github["version"] = "0.0.1"
    assert up.check(force=True)["available"] is False


def test_installe_et_remplace_l_executable(fake_github, monkeypatch, tmp_path):
    exe = tmp_path / ("CCTransfert.exe" if os.name == "nt" else "CCTransfert")
    exe.write_bytes(b"ancienne version\n")
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable", str(exe))
    assert up.install_kind() in ("exe", "binary")
    res = up.apply()
    assert res["version"] == "9.9.0" and res["restart"] == [str(exe), "gui"]
    assert exe.read_bytes() == NEW
    if os.name != "nt":
        assert os.access(str(exe), os.X_OK)


def test_refuse_un_fichier_dont_l_empreinte_ne_correspond_pas(fake_github, monkeypatch, tmp_path):
    exe = tmp_path / ("CCTransfert.exe" if os.name == "nt" else "CCTransfert")
    exe.write_bytes(b"ancienne version\n")
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable", str(exe))
    fake_github["bad_sum"] = True
    with pytest.raises(up.UpdateError, match="sha256"):
        up.apply()
    assert exe.read_bytes() == b"ancienne version\n"  # rien n'a été remplacé


def test_comparaison_de_versions():
    assert up.is_newer("v1.10.0", "1.9.9") and not up.is_newer("1.0.0", "1.0.0")
    assert up.parse_version("v2.3.4-beta") == (2, 3, 4) and up.parse_version("n/a") is None


def test_api_relance_avec_le_fichier_ouvert(fake_github, monkeypatch, tmp_path):
    import time
    import urllib.request

    from cctransfert.gui.server import make_server

    exe = tmp_path / ("CCTransfert.exe" if os.name == "nt" else "CCTransfert")
    exe.write_bytes(b"ancienne version\n")
    bundle = tmp_path / "s.CCTransfert"
    bundle.write_bytes(b"x")
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable", str(exe))
    restarts = []
    monkeypatch.setattr(up, "spawn_restart", restarts.append)
    httpd, app, url = make_server()
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base, token = "/".join(url.split("/")[:3]), url.split("#t=")[1]
    try:
        req = urllib.request.Request(base + "/api/update/apply", data=json.dumps({"open": str(bundle)}).encode(),
                                     headers={"X-CCT-Token": token, "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=30) as r:
            assert json.load(r) == {"version": "9.9.0", "restarting": True}
        for _ in range(50):
            if app.quit:
                break
            time.sleep(0.1)
        assert app.quit and restarts == [[str(exe), "gui", str(bundle)]]
        assert exe.read_bytes() == NEW
    finally:
        httpd.shutdown()
        httpd.server_close()
        app.cleanup()


def test_canal_beta_et_preversions(monkeypatch):
    releases = [{"tag_name": "v9.9.0", "prerelease": False, "assets": []},
                {"tag_name": "v10.0.0-beta.2", "prerelease": True, "assets": []},
                {"tag_name": "v10.0.0-beta.1", "prerelease": True, "assets": []},
                {"tag_name": "v11.0.0", "draft": True, "assets": []}]

    class R:
        def __init__(self, data):
            self.data = data

        def __enter__(self):
            return self

        def __exit__(self, *a):
            pass

        def read(self, *a):
            return json.dumps(self.data).encode()

    def fake_urlopen(req, timeout=None):
        url = req.full_url
        return R(releases if url.endswith("/releases?per_page=30") else releases[0])

    monkeypatch.setattr(up.urllib.request, "urlopen", fake_urlopen)
    assert up.latest_release(channel="stable")["version"] == "9.9.0"
    beta = up.latest_release(channel="beta")
    assert beta["version"] == "10.0.0-beta.2" and beta["prerelease"]  # brouillon ignoré
    assert up.check(force=True)["latest"]["version"] == "9.9.0"
    up.save_state(channel="beta")
    r = up.check()  # changement de canal : le cache du canal stable n'est pas réutilisé
    assert r["channel"] == "beta" and r["latest"]["version"] == "10.0.0-beta.2" and r["available"]
    assert up.is_newer("1.3.0", "1.3.0-rc.1") and not up.is_newer("1.3.0-beta.1", "1.3.0")


def test_relance_independante_de_l_exe(monkeypatch):
    """La nouvelle instance ne doit pas réutiliser le dossier _MEI de l'ancienne (PyInstaller ≥ 6.9)."""
    from cctransfert import launch

    seen = {}
    monkeypatch.setattr(up.subprocess, "Popen", lambda cmd, **kw: seen.update(cmd=cmd, **kw))
    up.spawn_restart(["CCTransfert.exe", "gui"])
    assert seen["env"]["PYINSTALLER_RESET_ENVIRONMENT"] == "1" and seen["env"]["CCT_WAIT_PID"] == str(os.getpid())
    assert seen["env"]["CCT_INDEPENDENT"] == "1"  # la nouvelle instance ne se relancera pas une seconde fois

    # Relancée par une version ≤ 1.3.2 : on se relance aussitôt en instance indépendante.
    calls = []
    popen = lambda cmd, **kw: calls.append(kw["env"])  # noqa: E731
    assert not launch.relaunch_if_shared({"CCT_WAIT_PID": "12"}, frozen=False, popen=popen)
    assert not launch.relaunch_if_shared({}, frozen=True, popen=popen)  # lancement normal
    assert not launch.relaunch_if_shared({"CCT_WAIT_PID": "12", "CCT_INDEPENDENT": "1"}, frozen=True, popen=popen)
    assert launch.relaunch_if_shared({"CCT_WAIT_PID": "12"}, frozen=True, popen=popen)
    assert calls == [{"CCT_WAIT_PID": "12", "PYINSTALLER_RESET_ENVIRONMENT": "1", "CCT_INDEPENDENT": "1"}]

    env = {"PATH": "p", "LD_LIBRARY_PATH": "/tmp/_MEIabc", "LD_LIBRARY_PATH_ORIG": "/opt/lib"}
    assert launch.independent_children(dict(env), frozen=False) == env  # lancé depuis Python : rien ne change
    out = launch.independent_children(dict(env), frozen=True, platform="linux")
    assert out == {"PATH": "p", "LD_LIBRARY_PATH": "/opt/lib", "PYINSTALLER_RESET_ENVIRONMENT": "1"}
    out = launch.independent_children({"LD_LIBRARY_PATH": "/tmp/_MEIabc"}, frozen=True, platform="linux")
    assert out == {"PYINSTALLER_RESET_ENVIRONMENT": "1"}
    out = launch.independent_children({"PATH": "p"}, frozen=True, platform="win32")
    assert out == {"PATH": "p", "PYINSTALLER_RESET_ENVIRONMENT": "1"}
