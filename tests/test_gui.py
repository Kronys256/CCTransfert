"""API de l'interface graphique : sécurité (jeton, Host) et parcours export -> import -> undo."""

import json
import os
import sys
import threading
import urllib.error
import urllib.request

import pytest

from conftest import SID, build_session
from cctransfert.gui.server import make_server
from cctransfert.profile import Profile, host_os
from cctransfert.store import find_session_files


@pytest.fixture
def gui(tmp_path, monkeypatch):
    tmp_path = type(tmp_path)(os.path.realpath(str(tmp_path)))  # Windows : pas de noms courts RUNNER~1
    home = tmp_path / "home"
    cfg = home / ".claude"
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(cfg))
    monkeypatch.delenv("CLAUDE_CODE_PROJECT_DIR_NAME", raising=False)
    prof = Profile(host_os(), str(home), str(cfg), "/tmp/claude-test", hostname="h", user="u")
    root = str(home / "Projets" / "MonProjet")
    os.makedirs(root)
    slug = build_session(prof, root)
    monkeypatch.chdir(root)
    httpd, app, url = make_server()
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    base = "/".join(url.split("/")[:3])  # http://127.0.0.1:<port>
    assert url.startswith(base + "/cctransfert/#t=")
    token = url.split("#t=")[1]

    def call(path, body=None, method=None, token_=token, host=None, raw=None, headers=None):
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        req = urllib.request.Request(base + path, data=data, method=method or ("POST" if data is not None else "GET"))
        if token_:
            req.add_header("X-CCT-Token", token_)
        if body is not None:
            req.add_header("Content-Type", "application/json")
        if host:
            req.add_header("Host", host)
        for k, v in (headers or {}).items():
            req.add_header(k, v)
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.status, json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"{}")

    yield {"call": call, "prof": prof, "home": home, "root": root, "slug": slug, "base": base}
    httpd.shutdown()
    httpd.server_close()
    app.cleanup()


def test_securite_jeton_et_host(gui):
    call = gui["call"]
    assert call("/api/sessions", token_=None)[0] == 403
    assert call("/api/sessions", token_="mauvais")[0] == 403
    assert call("/api/sessions", host="evil.example:80")[0] == 403
    assert call("/api/sessions")[0] == 200
    # la page elle-même est servie sans jeton (sous /cctransfert/), avec une CSP stricte
    with urllib.request.urlopen(gui["base"] + "/cctransfert/") as r:
        assert r.status == 200 and "script-src 'self'" in r.headers["Content-Security-Policy"]
    with urllib.request.urlopen(gui["base"] + "/cctransfert/app.js") as r:
        assert b"api(" in r.read()
    with urllib.request.urlopen(gui["base"] + "/cctransfert/icon-256.png") as r:
        assert r.headers["Content-Type"] == "image/png"


def test_parcours_export_import_undo(gui, tmp_path):
    call = gui["call"]
    st, sessions = call("/api/sessions")
    (s,) = sessions["sessions"]
    assert s["title"] == "Mon titre é" and s["root"] == gui["root"]
    st, det = call("/api/session?id=" + SID)
    assert st == 200 and det["messages"] > 0 and det["kinds"]["file-history"]["count"] == 1 and det["history"] == 1

    out_dir = str(tmp_path / "exports")
    st, ex = call("/api/export", {"id": SID, "out_dir": out_dir, "with_memory": True, "with_history": True})
    assert st == 200 and os.path.isfile(ex["path"]) and ex["name"].endswith(".CCTransfert")

    st, b = call("/api/bundle", {"path": ex["path"]})
    assert st == 200 and b["verified"] and b["manifest"]["session"]["id"] == SID
    # envoi du fichier par glisser-déposer (nom non ASCII encodé)
    with open(ex["path"], "rb") as f:
        st, up = call("/api/upload", raw=f.read(), headers={"X-Filename": "projet%20%C3%A9t%C3%A9.CCTransfert"})
    assert st == 200 and up["name"] == "projet été.CCTransfert"

    target = str(gui["home"] / "Autre" / "MonProjet")
    # même ID ailleurs sur la machine : conflit structuré
    st, err = call("/api/preview", {"path": ex["path"], "target": target})
    assert st == 409 and err["code"] == "conflict_other"
    st, pre = call("/api/preview", {"path": ex["path"], "target": target, "new_id": True})
    assert st == 200 and pre["dry_run"] and not os.path.exists(target) and pre["report"]["counts"]
    st, res = call("/api/import", {"path": ex["path"], "target": target, "new_id": True, "new_sid": pre["new_id"]})
    assert st == 200 and os.path.isdir(target) and res["new_id"] == pre["new_id"] != SID
    assert res["commands"]["resume"].endswith("claude -r")
    assert find_session_files(gui["prof"], res["new_id"])

    st, j = call("/api/journals")
    assert j["journals"][0]["undone"] is False
    st, u = call("/api/undo", {})
    assert st == 200 and u["errors"] == []
    assert not find_session_files(gui["prof"], res["new_id"])
    assert call("/api/undo", {})[0] == 404


def test_relocate_fs_doctor(gui, tmp_path):
    call = gui["call"]
    target = str(gui["home"] / "Ailleurs" / "MonProjet")
    st, pre = call("/api/relocate", {"id": SID, "target": target, "dry_run": True})
    assert st == 200 and pre["dry_run"] and find_session_files(gui["prof"], SID) == [gui["slug"]]
    st, res = call("/api/relocate", {"id": SID, "target": target})
    assert st == 200 and find_session_files(gui["prof"], SID) == [res["slug"]]
    st, fs = call("/api/fs?path=" + str(gui["home"]))
    assert st == 200 and any(e["name"] == "Projets" for e in fs["entries"])
    st, d = call("/api/doctor")
    assert st == 200 and d["sessions"] == 1
    st, s = call("/api/state")
    assert s["cwd"] == gui["root"]


def test_cycle_de_vie_plusieurs_fenetres(monkeypatch):
    from cctransfert.gui import server as srv

    app = srv.App("t")
    now = [1000.0]
    monkeypatch.setattr(srv.time, "time", lambda: now[0])
    app.started = now[0]
    assert not app.should_stop(True)  # on attend la fenêtre
    app.api_ping({}, {"page": "A"})
    app.api_ping({}, {"page": "B"})
    app.api_bye({"page": "A"}, {})
    now[0] += 10
    assert not app.should_stop(True)  # la fenêtre B est encore ouverte
    app.api_bye({"page": "B"}, {})
    now[0] += 2
    assert not app.should_stop(True)  # délai de grâce (rechargement)
    now[0] += 5
    assert app.should_stop(True)
    app2 = srv.App("t")
    app2.started = now[0]
    now[0] += srv.FIRST_PING_TIMEOUT + 1
    assert app2.should_stop(True) and not app2.should_stop(False)  # --no-open : on attend
    app2.api_quit({}, {})
    assert app2.should_stop(False)


def test_raccourcis_proposes_une_seule_fois(gui, tmp_path, monkeypatch):
    from cctransfert.gui import shortcuts

    paths = {"desktop": str(tmp_path / "Bureau" / "CCTransfert.lnk"), "menu": str(tmp_path / "Menu" / "CCTransfert.lnk")}
    monkeypatch.setattr(shortcuts, "_paths", lambda: paths)
    monkeypatch.setattr(shortcuts, "_win_create", lambda p: open(p, "w").close())
    monkeypatch.setattr(shortcuts, "_linux_create", lambda p, trusted: open(p, "w").close())
    monkeypatch.setattr(shortcuts, "assoc_status", lambda: False)  # ne pas lire le vrai registre / xdg-mime
    os.makedirs(os.path.dirname(paths["desktop"]))
    os.makedirs(os.path.dirname(paths["menu"]))
    call = gui["call"]
    assert call("/api/shortcuts")[1]["first_run_offer"] is True
    assert call("/api/shortcuts/offered", {})[0] == 200  # « Non merci »
    assert call("/api/shortcuts")[1]["first_run_offer"] is False

    os.remove(shortcuts._state_path())  # nouveau premier lancement, réponse « Ajouter »
    code, st = call("/api/shortcuts", {"desktop": True, "menu": True})
    assert code == 200 and st["desktop"] and st["menu"]
    os.remove(shortcuts._state_path())
    assert call("/api/shortcuts")[1]["first_run_offer"] is False  # déjà des raccourcis : rien à proposer


def test_export_multiple_protege_et_options_memorisees(gui, tmp_path):
    call = gui["call"]
    out_dir = str(tmp_path / "exports")
    st, err = call("/api/export", {"ids": [SID], "out_dir": out_dir, "passphrase": "court"})
    assert st == 400  # phrase trop courte
    st, ex = call("/api/export", {"ids": [SID], "out_dir": out_dir, "passphrase": "phrase solide",
                                  "with_memory": True, "file_history": False})
    assert st == 200 and ex["dir"] == os.path.abspath(out_dir) and len(ex["files"]) == 1 and ex["files"][0]["encrypted"]
    path = ex["files"][0]["path"]
    st, s = call("/api/state")
    assert s["export_opts"] == {"file_history": False, "with_memory": True, "with_history": False, "encrypt": True}

    st, err = call("/api/bundle", {"path": path})
    assert st == 422 and err["code"] == "passphrase" and err["path"] == path
    st, err = call("/api/bundle", {"path": path, "passphrase": "mauvaise phrase"})
    assert st == 422 and err["code"] == "bad_passphrase"
    st, b = call("/api/bundle", {"path": path, "passphrase": "phrase solide"})
    assert st == 200 and b["encrypted"] and b["name"] == os.path.basename(path) and b["path"] != path
    target = str(gui["home"] / "Autre" / "MonProjet")
    st, pre = call("/api/preview", {"path": b["path"], "target": target, "new_id": True})
    assert st == 200 and pre["dry_run"]


def test_sauvegardes_theme_et_reprise(gui, tmp_path, monkeypatch):
    from cctransfert.gui import server as srv

    call = gui["call"]
    st, ex = call("/api/export", {"id": SID, "out_dir": str(tmp_path / "e")})
    for i in range(3):
        target = str(gui["home"] / "Copie{}".format(i) / "MonProjet")
        assert call("/api/import", {"path": ex["path"], "target": target, "new_id": True})[0] == 200
    st, bk = call("/api/backups")
    assert bk["count"] == 3 and bk["keep"] is None
    st, bk = call("/api/backups", {"keep": 2})
    assert bk["count"] == 2 and bk["removed"] == 1 and bk["keep"] == 2
    assert call("/api/backups", {"keep": 0})[0] == 400
    st, bk = call("/api/backups/clear", {})
    assert bk["count"] == 0 and call("/api/journals")[1]["journals"] == []

    assert call("/api/prefs", {"theme": "rose"})[0] == 400
    assert call("/api/prefs", {"theme": "dark"})[1] == {"theme": "dark"}
    with urllib.request.urlopen(gui["base"] + "/cctransfert/", timeout=10) as r:
        assert b'<html lang="fr" data-theme="dark">' in r.read()
    assert call("/api/state")[1]["theme"] == "dark"

    launched = []
    monkeypatch.setattr(srv, "find_claude", lambda: ("/bin/claude", "PATH"))
    monkeypatch.setattr(srv, "open_in_terminal", lambda cwd, argv: launched.append((cwd, argv)) or "xterm")
    assert call("/api/resume", {"id": "pas-un-id", "path": gui["root"]})[0] == 400
    st, r = call("/api/resume", {"id": SID, "path": gui["root"]})
    assert st == 200 and launched == [(gui["root"], ["/bin/claude", "--resume", SID])]
    monkeypatch.setattr(srv, "find_claude", lambda: (None, None))
    assert call("/api/resume", {"id": SID, "path": gui["root"]})[1]["code"] == "no_claude"


def test_association_proposee_au_premier_lancement(gui, monkeypatch):
    from cctransfert.gui import shortcuts

    state = {"assoc": False}
    monkeypatch.setattr(shortcuts, "assoc_status", lambda: state["assoc"])
    monkeypatch.setattr(shortcuts, "set_association", lambda on: state.update(assoc=on))
    monkeypatch.setattr(shortcuts, "_paths", lambda: {"desktop": None, "menu": os.path.join(str(gui["home"]), "nope.lnk")})
    call = gui["call"]
    assert call("/api/shortcuts")[1]["first_run_offer"] is True
    st, r = call("/api/shortcuts", {"assoc": True})
    assert st == 200 and r["assoc"] is True and state["assoc"] is True
    os.remove(shortcuts._state_path())
    assert call("/api/shortcuts")[1]["first_run_offer"] is False  # déjà associé : rien à proposer


def test_dupliquer_plusieurs_sessions(gui):
    call = gui["call"]
    assert call("/api/duplicate", {"items": []})[0] == 400
    assert call("/api/duplicate", {"items": [{"id": SID}, {"id": "inconnu"}]})[0] == 404  # rien n'est copié
    assert len(call("/api/sessions")[1]["sessions"]) == 1
    target = str(gui["home"] / "Copies")
    st, r = call("/api/duplicate", {"items": [{"id": SID, "title": "A (copie)"}, {"id": SID, "title": "B (copie)"}],
                                    "target": target})
    assert st == 200 and len(r["results"]) == 2
    ids = {x["new_id"] for x in r["results"]}
    assert len(ids) == 2 and SID not in ids and all(x["target_root"] == os.path.realpath(target) for x in r["results"])
    titles = {s["title"] for s in call("/api/sessions")[1]["sessions"]}
    assert {"A (copie)", "B (copie)", "Mon titre é"} <= titles


@pytest.mark.skipif(os.name == "nt" or sys.platform == "darwin", reason="raccourcis .desktop : Linux seulement")
def test_raccourcis_linux(tmp_path, monkeypatch):
    from cctransfert.gui import shortcuts

    home = tmp_path / "home"
    (home / "Bureau").mkdir(parents=True)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.delenv("XDG_DATA_HOME", raising=False)
    monkeypatch.setattr(shortcuts.subprocess, "run", lambda *a, **k: None)  # gio, update-*-database, xdg-mime
    st = shortcuts.status()
    assert st["supported"] and st["menu_label"] == "menu des applications" and shortcuts.first_run_offer(st)
    created, _ = shortcuts.set_shortcuts(desktop=True, menu=True)
    shortcuts.set_association(True)
    menu = home / ".local" / "share" / "applications" / "cctransfert.desktop"
    desk = home / "Bureau" / "cctransfert.desktop"
    assert sorted(created) == sorted([str(menu), str(desk)])
    for f in (menu, desk):
        text = f.read_text(encoding="utf-8")
        assert os.access(str(f), os.X_OK) and "Exec=" in text and "gui %f" in text and "Terminal=false" in text
    opener = (home / ".local" / "share" / "applications" / "cctransfert-open.desktop").read_text(encoding="utf-8")
    assert "MimeType=application/x-cctransfert;" in opener and "NoDisplay=true" in opener
    assert "*.CCTransfert" in (home / ".local" / "share" / "mime" / "packages" / "cctransfert.xml").read_text(encoding="utf-8")
    st = shortcuts.status()
    assert st["desktop"] and st["menu"] and st["assoc"] and not shortcuts.first_run_offer(st)
    icon = home / ".local" / "share" / "icons" / "hicolor" / "scalable" / "apps" / "cctransfert.svg"
    shortcuts.set_shortcuts(desktop=False, menu=False)
    assert icon.is_file()  # encore utile à l'association
    shortcuts.set_association(False)
    assert not icon.is_file() and not shortcuts.status()["assoc"]


def test_selecteur_du_systeme(gui, monkeypatch, tmp_path):
    from cctransfert.gui import native_dialog as nd

    call = gui["call"]
    calls = []
    monkeypatch.setattr(nd, "available", lambda: "Explorateur Windows")
    monkeypatch.setattr(nd, "pick", lambda mode, start, title: calls.append((mode, start, title)) or str(tmp_path))
    assert call("/api/state")[1]["native_picker"] == "Explorateur Windows"
    st, r = call("/api/native-pick", {"mode": "dir", "start": str(tmp_path), "title": "Dossier du projet"})
    assert st == 200 and r == {"path": str(tmp_path)} and calls == [("dir", str(tmp_path), "Dossier du projet")]
    assert call("/api/native-pick", {"mode": "autre"})[0] == 400
    monkeypatch.setattr(nd, "pick", lambda *a: None)  # annulé
    assert call("/api/native-pick", {"mode": "file"})[1] == {"path": None}
    monkeypatch.setattr(nd, "available", lambda: None)
    assert call("/api/native-pick", {"mode": "dir"})[0] == 501


def test_selecteur_linux_commandes(tmp_path, monkeypatch):
    from cctransfert.gui import native_dialog as nd

    z = nd.linux_command("zenity", "dir", "/home/a/Projets", "Dossier")
    assert z[:3] == ["zenity", "--file-selection", "--title=Dossier"] and "--directory" in z
    assert z[-1] == "--filename=" + os.path.join("/home/a/Projets", "")
    z = nd.linux_command("zenity", "file", "", "Fichier")
    assert "--directory" not in z and any(a.startswith("--file-filter=Fichiers CCTransfert | *.CCTransfert") for a in z)
    assert nd.linux_command("kdialog", "dir", "/x", "T") == ["kdialog", "--title", "T", "--getexistingdirectory", "/x"]
    assert nd.linux_command("kdialog", "file", "/x", "T")[3] == "--getopenfilename"

    class R:
        def __init__(self, code, out="", err=""):
            self.returncode, self.stdout, self.stderr = code, out, err

    monkeypatch.setattr(nd.subprocess, "run", lambda *a, **k: R(0, "/home/a/Projets/\n"))
    assert nd._run_dialog(["zenity"]) == "/home/a/Projets"
    monkeypatch.setattr(nd.subprocess, "run", lambda *a, **k: R(1))
    assert nd._run_dialog(["zenity"]) is None  # annulé
    monkeypatch.setattr(nd.subprocess, "run", lambda *a, **k: R(5, err="Gtk-WARNING: cannot open display"))
    with pytest.raises(nd.NativeDialogError):
        nd._run_dialog(["zenity"])

    monkeypatch.setattr(nd.os, "name", "posix")
    monkeypatch.setattr(nd.sys, "platform", "linux")
    monkeypatch.delenv("DISPLAY", raising=False)
    monkeypatch.delenv("WAYLAND_DISPLAY", raising=False)
    assert nd.available() is None  # pas d'affichage : pas de bouton
    monkeypatch.setenv("DISPLAY", ":0")
    monkeypatch.setattr(nd.shutil, "which", lambda name: "/usr/bin/kdialog" if name == "kdialog" else None)
    assert nd.available() == "sélecteur KDE"
