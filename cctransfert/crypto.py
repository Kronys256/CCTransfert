"""Chiffrement d'un bundle par phrase de passe, avec la seule bibliothèque standard.

Pourquoi pas age ou gpg : ils demandent la phrase de passe dans un terminal (impossible
depuis l'interface) et sont rarement installés sous Windows. Les fichiers chiffrés par
age ou gpg avec les anciennes versions restent lisibles (voir `bundle.py`).

Construction (chiffrer puis authentifier) :
* clé : scrypt (N = 2^15, r = 8, p = 1) sur la phrase de passe (NFC, UTF-8) et un sel
  aléatoire de 16 octets ; à défaut de scrypt, PBKDF2-HMAC-SHA256 (600 000 tours).
  64 octets dérivés : 32 pour le chiffrement, 32 pour l'authentification ;
* chiffrement : flot de clé BLAKE2b-512 à clé, en mode compteur
  (bloc i = BLAKE2b(clé, nonce || i)), combiné par XOR ;
* authentification : HMAC-SHA256 sur l'en-tête et tout le chiffré, vérifiée AVANT
  de déchiffrer quoi que ce soit.

Format : MAGIC (16) | kdf (1) | paramètres (7) | sel (16) | nonce (16) | chiffré | tag (32).
"""

import hashlib
import hmac
import os
import struct
import tempfile
import unicodedata

MAGIC = b"CCTRANSFERT-ENC\x01"
KDF_SCRYPT, KDF_PBKDF2 = 1, 2
SCRYPT_LOG2N, SCRYPT_R, SCRYPT_P = 15, 8, 1
PBKDF2_ITER = 600000
HEADER_LEN = len(MAGIC) + 1 + 7 + 16 + 16
TAG_LEN = 32
_BLOCK = 64
_CHUNK = _BLOCK * 1024  # 64 Kio


class CryptoError(Exception):
    pass


class BadPassphrase(CryptoError):
    pass


def is_encrypted(path):
    try:
        with open(path, "rb") as f:
            return f.read(len(MAGIC)) == MAGIC
    except OSError:
        return False


def _norm(passphrase):
    if not passphrase:
        raise CryptoError("phrase de passe vide")
    return unicodedata.normalize("NFC", passphrase).encode("utf-8")


def _derive(passphrase, kdf, params, salt):
    pw = _norm(passphrase)
    if kdf == KDF_SCRYPT:
        log2n, r, p = params[0], params[1], params[2]
        if not (10 <= log2n <= 22 and 1 <= r <= 32 and 1 <= p <= 16):
            raise CryptoError("paramètres de chiffrement invalides")
        return hashlib.scrypt(pw, salt=salt, n=1 << log2n, r=r, p=p, maxmem=256 * 1024 * 1024 + 1, dklen=64)
    if kdf == KDF_PBKDF2:
        (iters,) = struct.unpack(">I", params[:4])
        if not 100000 <= iters <= 10000000:
            raise CryptoError("paramètres de chiffrement invalides")
        return hashlib.pbkdf2_hmac("sha256", pw, salt, iters, dklen=64)
    raise CryptoError("méthode de chiffrement inconnue ({}) : mettez CCTransfert à jour".format(kdf))


def _keystream_xor(key, nonce, counter, data):
    n = (len(data) + _BLOCK - 1) // _BLOCK
    ks = b"".join(hashlib.blake2b(nonce + struct.pack("<Q", counter + i), key=key, digest_size=_BLOCK).digest()
                  for i in range(n))
    x = int.from_bytes(data, "little") ^ int.from_bytes(ks[:len(data)], "little")
    return x.to_bytes(len(data), "little")


def encrypt_file(src, dest, passphrase):
    """Chiffre `src` vers `dest` (écrit à côté puis renommé)."""
    salt, nonce = os.urandom(16), os.urandom(16)
    if hasattr(hashlib, "scrypt"):
        kdf, params = KDF_SCRYPT, bytes([SCRYPT_LOG2N, SCRYPT_R, SCRYPT_P]) + b"\0" * 4
    else:  # Python compilé sans OpenSSL récent
        kdf, params = KDF_PBKDF2, struct.pack(">I", PBKDF2_ITER) + b"\0" * 3
    keys = _derive(passphrase, kdf, params, salt)
    header = MAGIC + bytes([kdf]) + params + salt + nonce
    mac = hmac.new(keys[32:], header, hashlib.sha256)
    tmp = dest + ".partiel"
    try:
        with open(src, "rb") as fi, open(tmp, "wb") as fo:
            fo.write(header)
            counter = 0
            for chunk in iter(lambda: fi.read(_CHUNK), b""):
                c = _keystream_xor(keys[:32], nonce, counter, chunk)
                counter += _CHUNK // _BLOCK
                mac.update(c)
                fo.write(c)
            fo.write(mac.digest())
        os.replace(tmp, dest)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    return dest


def decrypt_file(src, dest, passphrase):
    """Déchiffre `src` vers `dest`. Lève BadPassphrase si la phrase est fausse (ou le
    fichier modifié) : dans ce cas rien n'est écrit."""
    size = os.path.getsize(src)
    if size < HEADER_LEN + TAG_LEN:
        raise CryptoError("fichier chiffré tronqué")
    with open(src, "rb") as f:
        header = f.read(HEADER_LEN)
        if not header.startswith(MAGIC):
            raise CryptoError("ce fichier n'est pas chiffré par CCTransfert")
        kdf, params = header[len(MAGIC)], header[len(MAGIC) + 1:len(MAGIC) + 8]
        salt, nonce = header[len(MAGIC) + 8:len(MAGIC) + 24], header[len(MAGIC) + 24:]
        keys = _derive(passphrase, kdf, params, salt)
        body_len = size - HEADER_LEN - TAG_LEN
        # 1. Authentification de tout le fichier avant d'en déchiffrer un octet.
        mac = hmac.new(keys[32:], header, hashlib.sha256)
        left = body_len
        while left:
            b = f.read(min(_CHUNK, left))
            if not b:
                raise CryptoError("fichier chiffré tronqué")
            mac.update(b)
            left -= len(b)
        if not hmac.compare_digest(mac.digest(), f.read(TAG_LEN)):
            raise BadPassphrase("phrase de passe incorrecte (ou fichier modifié depuis l'export)")
        # 2. Déchiffrement.
        f.seek(HEADER_LEN)
        tmp = dest + ".partiel"
        try:
            with open(tmp, "wb") as fo:
                counter, left = 0, body_len
                while left:
                    b = f.read(min(_CHUNK, left))
                    fo.write(_keystream_xor(keys[:32], nonce, counter, b))
                    counter += _CHUNK // _BLOCK
                    left -= len(b)
            os.replace(tmp, dest)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise
    return dest


def decrypt_to_temp(src, passphrase, directory=None):
    """Déchiffre dans un fichier temporaire (à supprimer par l'appelant). Renvoie son chemin."""
    fd, tmp = tempfile.mkstemp(prefix="cct-dec-", suffix=".CCTransfert", dir=directory)
    os.close(fd)
    try:
        return decrypt_file(src, tmp, passphrase)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
