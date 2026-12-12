"""Chiffrement intégré par phrase de passe (crypto.py) et son usage en ligne de commande."""

import os

import pytest

from conftest import build_session
from cctransfert import crypto
from cctransfert.cli import main
from cctransfert.profile import Profile, host_os


def test_aller_retour_et_refus(tmp_path):
    src = tmp_path / "a.bin"
    data = os.urandom(200000) + b"fin"  # plusieurs blocs, dernier bloc partiel
    src.write_bytes(data)
    enc, dec = str(tmp_path / "a.enc"), str(tmp_path / "a.dec")
    crypto.encrypt_file(str(src), enc, "phrase de passe é")
    assert crypto.is_encrypted(enc) and not crypto.is_encrypted(str(src))
    assert data[:1000] not in open(enc, "rb").read()
    crypto.decrypt_file(enc, dec, "phrase de passe é")  # même phrase, autre forme Unicode (NFD)
    assert open(dec, "rb").read() == data

    with pytest.raises(crypto.BadPassphrase):
        crypto.decrypt_file(enc, str(tmp_path / "x"), "mauvaise phrase")
    assert not os.path.exists(str(tmp_path / "x"))  # rien d'écrit
    b = bytearray(open(enc, "rb").read())
    b[len(b) // 2] ^= 1
    (tmp_path / "mod.enc").write_bytes(bytes(b))
    with pytest.raises(crypto.BadPassphrase):  # fichier modifié : refusé avant tout déchiffrement
        crypto.decrypt_file(str(tmp_path / "mod.enc"), str(tmp_path / "y"), "phrase de passe é")
    (tmp_path / "court.enc").write_bytes(crypto.MAGIC + b"x")
    with pytest.raises(crypto.CryptoError):
        crypto.decrypt_file(str(tmp_path / "court.enc"), str(tmp_path / "z"), "p")


def test_cli_export_protege_puis_import(tmp_path, monkeypatch, capsys):
    tmp_path = type(tmp_path)(os.path.realpath(str(tmp_path)))
    home = tmp_path / "home"
    cfg = home / ".claude"
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(cfg))
    monkeypatch.delenv("CLAUDE_CODE_PROJECT_DIR_NAME", raising=False)
    prof = Profile(host_os(), str(home), str(cfg), "/tmp/claude-test", hostname="h", user="u")
    root = str(home / "Projets" / "MonProjet")
    os.makedirs(root)
    build_session(prof, root)
    monkeypatch.chdir(root)
    monkeypatch.setenv("CCTRANSFERT_PASSPHRASE", "une phrase solide")
    bundle = str(tmp_path / "b.CCTransfert")
    assert main(["export", "--latest", "-o", bundle, "-y", "--encrypt"]) == 0
    assert "protégé par phrase de passe" in capsys.readouterr().out
    assert crypto.is_encrypted(bundle)
    assert main(["inspect", bundle]) == 0
    assert "sha256 vérifiés" in capsys.readouterr().out
    target = str(home / "Autre" / "MonProjet")
    assert main(["import", bundle, "--to", target, "--new-id", "-y"]) == 0
    assert "Session importée" in capsys.readouterr().out
    monkeypatch.setenv("CCTRANSFERT_PASSPHRASE", "pas la bonne")
    assert main(["inspect", bundle]) != 0
    assert "phrase de passe incorrecte" in capsys.readouterr().err
