"""Point d'entrée de la version autonome (exe Windows, binaire Linux construits avec PyInstaller).

* Sans argument (double-clic) ou avec un seul fichier `.CCTransfert` (glissé sur l'exe) :
  ouvre l'interface graphique.
* Avec des arguments : ligne de commande normale (`CCTransfert list`, `export`…).

L'exe Windows n'a pas de console : la sortie va dans ~/.CCTransfert/gui.log et une erreur
au démarrage est affichée dans une boîte de dialogue.
"""

import os
import shutil
import subprocess
import sys
import traceback

TITLE = "CCTransfert"
BUNDLE_EXT = (".cctransfert", ".cctransfert.age", ".cctransfert.gpg")


def _log_path():
    from .importer import tool_home

    home = tool_home()
    os.makedirs(home, exist_ok=True)
    return os.path.join(home, "gui.log")


def show_error(msg):
    if os.name == "nt":
        import ctypes

        ctypes.windll.user32.MessageBoxW(None, msg, TITLE, 0x10)  # MB_ICONERROR
        return
    for cmd in (["zenity", "--error", "--no-wrap", "--title=" + TITLE, "--text=" + msg],
                ["kdialog", "--title", TITLE, "--error", msg],
                ["notify-send", "-u", "critical", TITLE, msg]):
        if shutil.which(cmd[0]):
            subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return


def independent_children(environ=None, frozen=None, platform=None):
    """Version autonome : les programmes lancés depuis l'exe doivent en être indépendants.

    Depuis PyInstaller 6.9, un processus lancé avec le même exe (le redémarrage après une
    mise à jour) hérite des variables internes de PyInstaller et réutilise le dossier
    temporaire `_MEI…` de l'instance en cours, que celle-ci supprime en se fermant :
    `base_library.zip` disparaît et le premier import échoue (« No such file or directory:
    …\\_MEI…\\base_library.zip »). PYINSTALLER_RESET_ENVIRONMENT=1 force une nouvelle
    extraction. Sous Linux, LD_LIBRARY_PATH pointe vers ce dossier : on rend aux programmes
    externes (navigateur, terminal, xdg-open) la valeur d'origine. Le processus en cours
    n'en dépend plus : le chargeur lit LD_LIBRARY_PATH au démarrage seulement."""
    env = os.environ if environ is None else environ
    if not (getattr(sys, "frozen", False) if frozen is None else frozen):
        return env
    env["PYINSTALLER_RESET_ENVIRONMENT"] = "1"
    if (sys.platform if platform is None else platform).startswith("linux"):
        orig = env.pop("LD_LIBRARY_PATH_ORIG", None)
        if orig is not None:
            env["LD_LIBRARY_PATH"] = orig
        else:
            env.pop("LD_LIBRARY_PATH", None)
    return env


def relaunch_if_shared(environ=None, frozen=None, popen=None):
    """Redémarrage lancé par une version ≤ 1.3.2 (sans PYINSTALLER_RESET_ENVIRONMENT) : cette
    instance tourne dans le dossier _MEI de l'ancienne, qui va être supprimé. On se relance
    aussitôt en instance indépendante, avant tout import paresseux. Renvoie True si c'est fait."""
    env = os.environ if environ is None else environ
    if not (getattr(sys, "frozen", False) if frozen is None else frozen):
        return False
    if not env.get("CCT_WAIT_PID") or env.get("CCT_INDEPENDENT") == "1":
        return False
    child = dict(env, PYINSTALLER_RESET_ENVIRONMENT="1", CCT_INDEPENDENT="1")
    kw = {"stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL, "env": child}
    if os.name == "nt":
        kw["creationflags"] = 0x00000008 | 0x00000200 | 0x08000000  # détaché, sans console
    else:
        kw["start_new_session"] = True
    (popen or subprocess.Popen)([sys.executable] + sys.argv[1:], **kw)
    return True


def main(argv=None):
    if argv is None and relaunch_if_shared():
        return 0
    from . import update

    independent_children()
    update.cleanup_old_binary()
    argv = list(sys.argv[1:] if argv is None else argv)
    if not argv or (len(argv) == 1 and argv[0].lower().endswith(BUNDLE_EXT) and os.path.isfile(argv[0])):
        argv = ["gui"] + argv  # double-clic, ou fichier glissé sur l'exe
    windowed = sys.stdout is None  # exe sans console
    log = None
    if windowed:
        log = open(_log_path(), "a", encoding="utf-8")
        sys.stdout = sys.stderr = log
    from .cli import main as cli_main

    try:
        code = cli_main(argv)
    except SystemExit as e:
        code = e.code if isinstance(e.code, int) else (0 if e.code is None else 1)
    except Exception:  # noqa: BLE001 - tout doit finir dans le journal
        traceback.print_exc()
        code = 1
    if code and windowed:
        log.flush()
        reason = ""
        try:
            with open(_log_path(), encoding="utf-8", errors="replace") as f:
                lines = [ln.strip() for ln in f if ln.strip()]
            reason = lines[-1] if lines else ""
        except OSError:
            pass
        show_error("CCTransfert n'a pas pu démarrer.\n\n{}\n\nJournal : {}".format(reason, _log_path()))
    return code or 0
