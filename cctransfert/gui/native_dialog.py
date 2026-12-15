"""Sélecteur de dossier ou de fichier du système (Explorateur Windows, zenity/kdialog, Finder).

L'interface est une page web : elle ne voit pas les chemins locaux. Le serveur ouvre donc
lui-même la fenêtre du système et renvoie le chemin choisi.

* Windows : IFileOpenDialog (la fenêtre « Ouvrir » de l'Explorateur), appelée par ctypes,
  sans PowerShell ni dépendance.
* Linux : zenity (GNOME, Xfce…) ou kdialog (KDE), s'il y a un affichage.
* macOS : « choose folder / choose file » d'AppleScript.
"""

import os
import shutil
import subprocess
import sys
import threading

FILE_PATTERNS = ("*.CCTransfert", "*.cctransfert", "*.CCTransfert.age", "*.CCTransfert.gpg")


class NativeDialogError(Exception):
    pass


_lock = threading.Lock()  # une seule fenêtre à la fois


def _linux_tool():
    if not (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
        return None
    for name in ("zenity", "kdialog"):
        if shutil.which(name):
            return name
    return None


def available():
    """Nom du sélecteur du système, ou None s'il n'y en a pas."""
    if os.name == "nt":
        return "Explorateur Windows"
    if sys.platform == "darwin":
        return "Finder" if shutil.which("osascript") else None
    tool = _linux_tool()
    return {"zenity": "sélecteur GNOME", "kdialog": "sélecteur KDE"}.get(tool) if tool else None


def pick(mode="dir", start="", title=""):
    """Ouvre la fenêtre du système. Renvoie le chemin choisi, ou None si on annule."""
    if mode not in ("dir", "file"):
        raise ValueError(mode)
    if not _lock.acquire(blocking=False):
        raise NativeDialogError("une fenêtre de choix est déjà ouverte")
    try:
        start = os.path.abspath(os.path.expanduser(start)) if start else ""  # Windows refuse les « / » ici
        if start and not os.path.isdir(start):
            start = os.path.dirname(start)  # un fichier, ou un dossier pas encore créé : son parent
        if start and not os.path.isdir(start):
            start = ""
        if os.name == "nt":
            return _pick_windows(mode, start, title)
        if sys.platform == "darwin":
            return _pick_macos(mode, start, title)
        return _pick_linux(mode, start, title)
    finally:
        _lock.release()


# -- Linux ----------------------------------------------------------------------------
def linux_command(tool, mode, start, title):
    if tool == "zenity":
        cmd = ["zenity", "--file-selection", "--title=" + title]
        if mode == "dir":
            cmd.append("--directory")
        else:
            cmd.append("--file-filter=Fichiers CCTransfert | " + " ".join(FILE_PATTERNS))
            cmd.append("--file-filter=Tous les fichiers | *")
        if start:
            cmd.append("--filename=" + os.path.join(start, ""))
        return cmd
    if mode == "dir":
        return ["kdialog", "--title", title, "--getexistingdirectory", start or os.path.expanduser("~")]
    return ["kdialog", "--title", title, "--getopenfilename", start or os.path.expanduser("~"),
            " ".join(FILE_PATTERNS) + "|Fichiers CCTransfert"]


def _run_dialog(cmd):
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, stdin=subprocess.DEVNULL)
    except OSError as e:
        raise NativeDialogError("impossible d'ouvrir le sélecteur : {}".format(e))
    if r.returncode != 0:  # 1 : annulé (zenity, kdialog, osascript)
        if r.returncode == 1 or "-128" in (r.stderr or ""):
            return None
        raise NativeDialogError((r.stderr or "").strip()[-300:] or "le sélecteur a échoué")
    path = (r.stdout or "").strip().splitlines()
    return (path[0].rstrip("/") or "/") if path else None


def _pick_linux(mode, start, title):
    tool = _linux_tool()
    if not tool:
        raise NativeDialogError("aucun sélecteur du système (installez zenity ou kdialog)")
    return _run_dialog(linux_command(tool, mode, start, title))


# -- macOS ----------------------------------------------------------------------------
def _pick_macos(mode, start, title):
    def q(s):
        return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'

    what = "choose folder" if mode == "dir" else "choose file"
    script = "POSIX path of ({} with prompt {}{})".format(
        what, q(title), " default location POSIX file " + q(start) if start else "")
    return _run_dialog(["osascript", "-e", script])


# -- Windows --------------------------------------------------------------------------
def _pick_windows(mode, start, title):
    box = {}

    def run():  # fil dédié : COM en mode STA, exigé par les fenêtres du shell
        try:
            box["path"] = _ifiledialog(mode, start, title)
        except BaseException as e:  # noqa: BLE001 - renvoyé au fil appelant
            box["error"] = e

    t = threading.Thread(target=run, name="native-dialog", daemon=True)
    t.start()
    t.join()
    if "error" in box:
        raise NativeDialogError(str(box["error"]))
    return box.get("path")


def _ifiledialog(mode, start, title):
    import ctypes
    from ctypes import POINTER, Structure, byref, c_long, c_uint, c_ulong, c_ushort, c_ubyte, c_void_p, c_wchar_p
    from ctypes import wintypes

    class GUID(Structure):
        _fields_ = [("a", c_ulong), ("b", c_ushort), ("c", c_ushort), ("d", c_ubyte * 8)]

    class FILTERSPEC(Structure):
        _fields_ = [("name", c_wchar_p), ("spec", c_wchar_p)]

    ole32, shell32, user32 = ctypes.windll.ole32, ctypes.windll.shell32, ctypes.windll.user32
    ole32.CLSIDFromString.argtypes = [c_wchar_p, POINTER(GUID)]
    ole32.CoCreateInstance.argtypes = [POINTER(GUID), c_void_p, c_ulong, POINTER(GUID), POINTER(c_void_p)]
    ole32.CoCreateInstance.restype = c_long
    ole32.CoTaskMemFree.argtypes = [c_void_p]
    shell32.SHCreateItemFromParsingName.argtypes = [c_wchar_p, c_void_p, POINTER(GUID), POINTER(c_void_p)]
    shell32.SHCreateItemFromParsingName.restype = c_long
    user32.GetForegroundWindow.restype = wintypes.HWND

    def guid(s):
        g = GUID()
        ole32.CLSIDFromString(s, byref(g))
        return g

    def call(obj, index, argtypes=(), *args):
        """Méthode n° `index` de la table virtuelle de l'objet COM `obj`."""
        vtbl = ctypes.cast(obj, POINTER(POINTER(c_void_p)))[0]
        return ctypes.WINFUNCTYPE(c_long, c_void_p, *argtypes)(vtbl[index])(obj, *args)

    def check(hr, what):
        if hr < 0:
            raise OSError("{} : erreur 0x{:08X}".format(what, hr & 0xFFFFFFFF))

    # Index dans la table virtuelle : IUnknown (0-2), IModalWindow.Show (3), puis IFileDialog.
    SHOW, SET_FILE_TYPES, SET_OPTIONS, GET_OPTIONS, SET_FOLDER = 3, 4, 9, 10, 12
    SET_TITLE, SET_OK_LABEL, GET_RESULT, RELEASE, GET_DISPLAY_NAME = 17, 18, 20, 2, 5
    FOS_PICKFOLDERS, FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST, FOS_FILEMUSTEXIST = 0x20, 0x40, 0x800, 0x1000
    SIGDN_FILESYSPATH = 0x80058000
    CANCELLED = 0x800704C7  # HRESULT_FROM_WIN32(ERROR_CANCELLED)

    owner = user32.GetForegroundWindow()  # la fenêtre de CCTransfert, d'où vient le clic
    ole32.CoInitializeEx(None, 0x2)  # COINIT_APARTMENTTHREADED
    dlg = c_void_p()
    try:
        check(ole32.CoCreateInstance(byref(guid("{DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7}")), None, 1,
                                     byref(guid("{D57C7288-D4AD-4768-BE02-9D969532D960}")), byref(dlg)),
              "création de la fenêtre")
        opts = c_ulong()
        check(call(dlg, GET_OPTIONS, (POINTER(c_ulong),), byref(opts)), "options")
        flags = opts.value | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST
        flags |= FOS_PICKFOLDERS if mode == "dir" else FOS_FILEMUSTEXIST
        check(call(dlg, SET_OPTIONS, (c_ulong,), flags), "options")
        if title:
            call(dlg, SET_TITLE, (c_wchar_p,), title)
        if mode == "dir":
            call(dlg, SET_OK_LABEL, (c_wchar_p,), "Choisir ce dossier")
        else:
            specs = (FILTERSPEC * 2)(FILTERSPEC("Fichiers CCTransfert", ";".join(FILE_PATTERNS)),
                                     FILTERSPEC("Tous les fichiers", "*.*"))
            call(dlg, SET_FILE_TYPES, (c_uint, POINTER(FILTERSPEC)), 2, specs)
        if start:
            item = c_void_p()
            if shell32.SHCreateItemFromParsingName(
                    start, None, byref(guid("{43826D1E-E718-42EE-BC55-A1E261C37BFE}")), byref(item)) >= 0:
                call(dlg, SET_FOLDER, (c_void_p,), item)
                call(item, RELEASE)
        hr = call(dlg, SHOW, (wintypes.HWND,), owner)
        if hr & 0xFFFFFFFF == CANCELLED:
            return None
        check(hr, "affichage")
        res = c_void_p()
        check(call(dlg, GET_RESULT, (POINTER(c_void_p),), byref(res)), "résultat")
        try:
            name = c_void_p()
            check(call(res, GET_DISPLAY_NAME, (c_uint, POINTER(c_void_p)), SIGDN_FILESYSPATH, byref(name)), "chemin")
            try:
                return ctypes.wstring_at(name.value)
            finally:
                ole32.CoTaskMemFree(name)
        finally:
            call(res, RELEASE)
    finally:
        if dlg.value:
            call(dlg, RELEASE)
        ole32.CoUninitialize()
