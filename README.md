# CCTransfert

Transférer une session **Claude Code** d'une machine à une autre (Linux ↔ Linux,
Linux ↔ Windows), ou d'un dossier à un autre sur la même machine.

```
PC 1                                     PC 2
CCTransfert export   ──►  fichier .CCTransfert  ──►  CCTransfert import --to <dossier>
                          (clé USB, scp, cloud…)      cd <dossier> && claude -r
```

Après l'import, la session apparaît dans le picker `claude -r` du dossier choisi. Elle
se reprend comme si on n'avait pas changé de machine : chemins réécrits, sous-agents,
résultats d'outils, rewind (file-history) et plans compris.

- Python 3.9+, **bibliothèque standard uniquement**, aucune dépendance à installer.
- L'outil ne gère pas le transport du fichier : clé USB, `scp`, Nextcloud…, au choix.
- Le **code** du projet n'est pas transféré : synchronisez-le avec git.

Les détails du format de stockage de Claude Code sont dans [docs/FORMAT.md](docs/FORMAT.md).

---

## Installation

### Version autonome (recommandée sous Windows)

Rien à installer, pas besoin de Python. Sur la page des
[releases](https://github.com/Kronys256/CCTransfert/releases), téléchargez le fichier
qui correspond à votre système :

| Système | Fichier | Utilisation |
|---|---|---|
| Windows | `CCTransfert-<version>-windows-x64.exe` | double-clic : l'interface s'ouvre |
| Windows (ligne de commande) | `cctransfert-cli-<version>-windows-x64.exe` | `cctransfert-cli-….exe list`, `export`… |
| Linux | `CCTransfert-<version>-linux-x86_64` | `chmod +x` puis double-clic ou `./CCTransfert-… gui` ; avec des arguments, c'est la ligne de commande |

Au premier lancement, CCTransfert propose d'ajouter une icône sur le bureau, un raccourci
dans le menu Démarrer (ou le menu des applications sous Linux) et d'ouvrir les fichiers
`.CCTransfert` d'un double-clic. Tout se change ensuite dans l'onglet **Réglages**.
L'exécutable est alors
copié dans `%LOCALAPPDATA%\Programs\CCTransfert` (ou `~/.local/share/cctransfert`), ce qui
permet de supprimer le fichier téléchargé.

> Au premier lancement, Windows SmartScreen peut afficher « Windows a protégé votre
> ordinateur », car l'exe n'est pas signé. Cliquez sur **Informations complémentaires**,
> puis **Exécuter quand même**.

### Avec Python : Linux (et WSL)

Au choix :

```sh
# 1. Installation isolée (recommandée)
pipx install /chemin/vers/CCTransfert          # ou : uv tool install /chemin/vers/CCTransfert

# 2. Sans installation : lien vers le lanceur du dépôt
ln -s /chemin/vers/CCTransfert/bin/CCTransfert ~/.local/bin/CCTransfert
```

### Avec Python : Windows

Installez Python 3.9+ depuis python.org (cochez « Add to PATH », le lanceur `py` est
inclus), puis au choix :

```powershell
# 1. Installation isolée
py -m pip install --user pipx
py -m pipx install C:\chemin\vers\CCTransfert

# 2. Sans installation : ajoutez C:\chemin\vers\CCTransfert\bin au PATH, puis
CCTransfert.cmd doctor          # cmd.exe
.\bin\CCTransfert.ps1 doctor    # PowerShell
```

> **WSL** : CCTransfert doit tourner **dans le même environnement que Claude Code**.
> Si Claude Code est installé dans WSL, lancez CCTransfert dans WSL. S'il est installé
> sous Windows, lancez CCTransfert sous Windows. `CCTransfert doctor` détecte les cas
> douteux.

Vérification : `CCTransfert doctor`.

---

## Utilisation

### Interface graphique

**Le plus simple : le lanceur inclus dans le projet, `CCTransfert.pyw`** (à la racine du
dépôt, aucune installation nécessaire).

| Système | Comment l'ouvrir |
|---|---|
| Windows | **Double-clic** sur `CCTransfert.pyw` (pas de fenêtre de console). Glisser un fichier `.CCTransfert` dessus l'ouvre directement dans l'onglet Importer. Il faut Python de python.org, qui associe les `.pyw` à Python. |
| Linux | **Clic droit → « Exécuter comme un programme »**, ou `./CCTransfert.pyw` dans un terminal. GNOME n'exécute rien par double-clic dans un dossier (choix de sécurité de GNOME) ; pour une icône en un clic, voir `--install-shortcut` ci-dessous. Les gestionnaires de fichiers KDE, Cinnamon et Xfce proposent de l'exécuter au double-clic. |

Le lanceur démarre l'interface en arrière-plan puis rend la main. S'il y a un problème
(mauvaise version de Python, dossier incomplet…), une boîte de dialogue l'explique.
Journal : `~/.CCTransfert/gui.log`.

En ligne de commande :

```sh
CCTransfert gui                          # ouvre la fenêtre
CCTransfert gui fichier.CCTransfert      # ouvre directement ce fichier dans « Importer »
CCTransfert gui --install-shortcut       # crée l'icône à cliquer (menu + bureau)
CCTransfert gui --remove-shortcut        # retire ces icônes
```

**Icône à cliquer.** Dans l'onglet **Réglages**, cochez les raccourcis voulus, ou lancez
une fois `CCTransfert gui --install-shortcut`. Cela crée :
- sous Linux : une entrée « CCTransfert » dans le menu des applications et une icône sur
  le bureau, déjà marquée « de confiance » pour le bureau GNOME. Pour l'avoir dans le
  dock : clic droit sur l'application ouverte, puis « Épingler au dock » ;
- sous Windows : un raccourci dans le menu Démarrer et un sur le Bureau, qui ouvrent
  l'interface **sans fenêtre de console**.

`--no-desktop` crée seulement l'entrée de menu.

Cliquer une deuxième fois ne lance pas un deuxième serveur : une nouvelle fenêtre s'ouvre
sur l'instance déjà lancée.

L'interface s'ouvre dans une fenêtre dédiée, via Chrome, Edge ou Brave en mode
application, ou à défaut dans un onglet du navigateur par défaut. Elle propose cinq
onglets :

- **Exporter** : les sessions de la machine, regroupées par projet, avec une recherche.
  On choisit une session, ce qu'on inclut (rewind, mémoire, historique) et le dossier
  de destination, puis on clique sur **Exporter**. Ces choix sont mémorisés pour la
  fois suivante. **« Protéger par une phrase de passe »** chiffre le fichier : la
  phrase sera demandée à l'import. La même session peut aussi être :
  - **dupliquée** sur cette machine : une copie indépendante avec un nouvel ID, dans le
    même dossier ou un autre, sous un nouvel intitulé. Pratique pour explorer une
    autre piste sans toucher à l'original ;
  - **déplacée** vers un autre dossier de la machine ;
  - **reprise dans Claude Code** : un terminal s'ouvre dans le dossier du projet avec
    `claude --resume <id>`.

  **Plusieurs sessions à la fois** : chaque ligne a une case à cocher. Dès qu'une session
  est cochée, on peut exporter toutes les sessions cochées d'un coup (un fichier chacune) ou
  les dupliquer. « Tout cocher » et « Tout décocher » sont en bas de la liste.
- **Importer** : on dépose le fichier `.CCTransfert`, ou on le choisit. L'interface
  propose ensuite :
  - le dossier cible : celui mémorisé pour ce projet, ou un projet du même nom sur la
    machine ;
  - les options ;
  - un **aperçu** de tout ce qui sera écrit, avec des exemples de réécriture avant/après.

  En cas de conflit d'ID, elle propose de remplacer la session ou d'importer une copie.
  À la fin, elle affiche les commandes `claude -r` à copier, et un bouton **Ouvrir dans
  Claude Code**. Un fichier protégé demande sa phrase de passe. On peut déposer ou
  choisir plusieurs fichiers : ils s'importent l'un après l'autre.
- **Historique** : les imports réalisés ; on peut annuler le dernier.
- **Diagnostic** : l'équivalent de `CCTransfert doctor`, avec la copie du JSON.
- **Réglages** :
  - le thème : système, clair ou sombre ;
  - les raccourcis (bureau, menu Démarrer ou menu des applications) et l'ouverture des
    fichiers `.CCTransfert` par double-clic, qu'on coche ou décoche. Au premier
    lancement, l'interface propose une fois de les créer, sauf si l'un existe déjà ;
  - l'historique et les sauvegardes des imports : la place occupée, le nombre
    d'imports à garder (les plus anciens sont supprimés) et un bouton pour tout vider ;
  - les mises à jour (version installée, vérification automatique, versions de test,
    « Vérifier maintenant »).

Les boutons **Parcourir…** ouvrent un sélecteur de dossiers intégré. Son bouton **Ouvrir
l'Explorateur Windows…** (ou « le sélecteur du système » : zenity ou kdialog sous Linux, le
Finder sous macOS) ouvre à la place la fenêtre habituelle du système.

L'interface est une page locale servie par CCTransfert :
- elle écoute uniquement sur `127.0.0.1` et est protégée par un jeton aléatoire ;
- elle s'ouvre dans un profil de navigateur dédié (`~/.CCTransfert/browser-profile`) :
  vos extensions n'y ont pas accès ;
- la page ne charge aucune ressource externe. Le seul appel réseau est la vérification
  des mises à jour auprès de GitHub (voir plus bas), que l'on peut désactiver ;
- elle s'arrête toute seule quand on ferme la fenêtre (ou avec le bouton **Quitter**).

Aucune dépendance n'est à installer, et `tkinter` n'est pas nécessaire. Toutes les
commandes restent disponibles en ligne de commande.

### Workflow type (ligne de commande)

Sur le PC source, depuis le dossier du projet :

```sh
cd /home/alice/Projets/MonProjet
CCTransfert list                      # sessions de ce dossier
CCTransfert export                    # choix interactif dans la liste
# ou : CCTransfert export 2           # N° de la liste
# ou : CCTransfert export 1a2b3c4d    # début d'ID
# ou : CCTransfert export --latest -o ~/Transferts/
```

Transférez le fichier `.CCTransfert` produit, par exemple
`MonProjet_Ma-session_2026-10-16_1a2b3c4d.CCTransfert`.

Sur le PC cible :

```sh
CCTransfert inspect MonProjet_…_1a2b3c4d.CCTransfert                    # optionnel : voir le contenu
CCTransfert import MonProjet_…_1a2b3c4d.CCTransfert --dry-run --to /home/bob/Travail/Projets/App/MonProjet
CCTransfert import MonProjet_…_1a2b3c4d.CCTransfert --to /home/bob/Travail/Projets/App/MonProjet
cd /home/bob/Travail/Projets/App/MonProjet && claude -r
```

Sous Windows :

```powershell
CCTransfert import MonProjet_…_1a2b3c4d.CCTransfert --to "C:\Users\alice\Documents de travail\Projets\MonProjet"
cd "C:\Users\alice\Documents de travail\Projets\MonProjet"; claude -r
```

Sans `--to`, l'import propose trois choix :
- le dossier mémorisé lors d'un import précédent du même projet ;
- le dossier courant ;
- un chemin à saisir.

Si le dossier n'existe pas, il propose de le créer.

**Avant d'exporter, faites `/exit` dans la session** : l'outil prévient si elle est encore
en cours.

### Commandes

| Commande | Rôle |
|---|---|
| `gui [BUNDLE] [--browser] [--no-open] [--install-shortcut [--no-desktop]] [--remove-shortcut]` | Interface graphique (voir ci-dessus). |
| `doctor [--json]` | Diagnostic : OS, WSL, dossier de config, version de Claude Code, dossier temp, slug du dossier courant, vérification de l'algorithme sur les dossiers existants, convention de lettre de lecteur. |
| `list [--here \| --dir PATH \| --all]` | Sessions (N°, ID court, dernière activité, taille, titre, dossier). `●` = en cours, `[-p]` = créée par `claude -p` (absente du picker de Claude Code). |
| `export [ID\|NOM\|N°] [--dir PATH\|--all] [--latest] [-o FICHIER\|DOSSIER] [--with-memory] [--with-history] [--no-file-history] [--encrypt]` | Crée le bundle. Sans argument : choix interactif dans les sessions du dossier courant (`t` = toutes). |
| `import BUNDLE [--to DIR] [--map ANCIEN=NOUVEAU …] [--new-id] [--replace] [--title T] [--dry-run] [--keep-mtime] [--calibrate] [-y]` | Importe et réécrit les chemins. `--title` donne un nouvel intitulé à la session. |
| `duplicate SESSION [--to DIR] [--title T] [--dry-run]` | Copie indépendante d'une session sur cette machine (nouvel ID), dans le même dossier (par défaut) ou dans `DIR`. Intitulé par défaut : « <titre> (copie) ». |
| `inspect BUNDLE [--files]` | Résumé du bundle et vérification des sha256. |
| `undo [-y]` | Annule le dernier import (sauvegardes dans `~/.CCTransfert/backups/`). |
| `relocate SESSION --to DIR` | Déplace une session vers un autre dossier de la même machine. |
| `update [--check] [-y]` | Vérifie s'il existe une nouvelle version et l'installe. |

Options utiles :

- **`--with-memory`** (export) : inclut la mémoire du projet (`memory/`). À l'import,
  elle est fusionnée sans rien écraser. Un fichier existant au contenu différent est
  écrit à côté (`MEMORY.importe-<pc>.md`).
- **`--with-history`** (export) : inclut les prompts de la session dans
  `history.jsonl`, pour que la flèche ↑ les retrouve.
- **`--new-id`** (import) : crée une copie indépendante avec un nouvel identifiant.
  Indispensable pour importer une session sur la machine où elle existe déjà.
- **`--replace`** (import) : si le même ID existe déjà, l'ancienne version est
  sauvegardée puis remplacée, ou déplacée si elle est dans un autre dossier projet.
  C'est le cas de l'aller-retour A → B → A.
- **`--map ANCIEN=NOUVEAU`** : correspondance supplémentaire, par exemple un dépôt
  voisin cité dans la session :
  `--map /home/alice/Projets/MonProjet2=/home/bob/Travail/MonProjet2`.
- **`--keep-mtime`** : garde les dates d'origine. Par défaut, les transcripts reçoivent
  la date du jour, pour échapper au nettoyage automatique des sessions de plus de
  30 jours (`cleanupPeriodDays`).
- **`--dry-run`** : affiche tout ce qui serait écrit, avec des exemples de réécriture
  avant/après, sans rien toucher.
- **`--calibrate`** : lance `claude -p "ok"` dans le dossier cible pour relever le nom
  de dossier projet réellement utilisé, puis supprime cette session de test. Utile
  seulement pour les chemins de plus de 200 caractères. Cela coûte une petite
  requête API.
- **`--encrypt`** (export) : protège le bundle par une phrase de passe, demandée deux
  fois (ou lue dans la variable `CCTRANSFERT_PASSPHRASE`). `inspect` et `import` la
  demandent à leur tour. Le chiffrement est intégré, sans `age` ni `gpg` : dérivation
  scrypt, chiffrement BLAKE2b en mode compteur, authentification HMAC-SHA256 vérifiée
  avant tout déchiffrement. Les fichiers chiffrés par `age` ou `gpg` avec les anciennes
  versions restent lisibles.

---

## Mises à jour

Au démarrage de l'interface, au plus une fois par jour, CCTransfert interroge l'API
publique des releases GitHub. C'est un appel anonyme : seul l'en-tête
`User-Agent: CCTransfert/<version>` est envoyé. Si une version plus récente existe, un
bandeau propose de la **télécharger et l'installer**. On peut aussi répondre « Plus
tard » ou « Ignorer cette version » : le bandeau se referme, mais un bouton « Mise à
jour X disponible » reste à côté du numéro de version, en haut de la fenêtre. Un clic
dessus rouvre le bandeau pour accepter quand on veut. Une version ignorée n'affiche
plus le bandeau au démarrage, seulement ce bouton. Après la mise à jour, CCTransfert
redémarre et rouvre le fichier `.CCTransfert` en cours ; un import ou un export en
cours se termine d'abord. On désactive cette vérification dans **Réglages** ; `CCTransfert update`
fait la même chose en ligne de commande.

« Recevoir les versions de test » (Réglages) inclut les pré-versions (tags du type
`v1.4.0-beta.1`, publiées comme pré-versions GitHub). Une pré-version est toujours plus
ancienne que la version finale du même numéro.

| Installation | Mise à jour |
|---|---|
| exe Windows, binaire Linux | automatique : téléchargement, vérification sha256, remplacement, redémarrage |
| `pipx`, `uv tool` | automatique, via `pipx install --force` ou `uv tool install --force` |
| copie du dépôt git | l'interface affiche la commande `git pull` à lancer |

Un fichier téléchargé est refusé si son empreinte ne correspond pas à celle publiée dans
le `SHA256SUMS.txt` de la release. Les sessions, réglages et sauvegardes ne sont jamais
touchés par une mise à jour.

---

## Ce qui est transféré

| Transféré | Pas transféré |
|---|---|
| Transcript `projects/<slug>/<id>.jsonl` | `.credentials.json`, `~/.claude.json` (identifiants, confiance, MCP) |
| Dossier de session : sous-agents, résultats d'outils, titre | `settings.json`, serveurs MCP, hooks, skills |
| `file-history/<id>/` (rewind) | `sessions/`, `shell-snapshots/`, `session-env/`, caches |
| Plans (`plans/<nom>.md`) référencés | Scratchpad temporaire (`/tmp/claude-…`) |
| Listes de tâches (`tasks/<id>/`), anciens `todos/` | **Le code du projet** (utilisez git) |
| Optionnel : mémoire du projet, historique des prompts | |

Le bundle stocke les fichiers **tels quels**. Toute la réécriture se fait à l'import :
un même bundle peut donc aller vers n'importe quelle machine. À l'import, les sha256
sont vérifiés et les chemins dangereux du zip sont refusés (zip-slip).

> ⚠ Un transcript contient tout ce qui est passé dans la session : sorties de
> commandes, fichiers lus, et peut-être des secrets en clair. Transférez-le par un
> canal de confiance, ou utilisez `--encrypt`.

---

## Réécriture des chemins

L'import construit une table de correspondances, appliquée du préfixe le plus long au
plus court :

1. dossier du projet source → dossier cible ;
2. `~/.claude/projects/<ancien slug>` → `~/.claude/projects/<nouveau slug>` ;
3. dossier temp de Claude Code (`/tmp/claude-<uid>/<slug>`, ou sous Windows
   `%TEMP%\claude-0\<slug>`) ;
4. dossier de config, dossier temp, home ;
5. vos `--map`.

Exemple Linux → Windows :

| Avant | Après |
|---|---|
| `cwd` `/home/alice/Projets/MonProjet` | `C:\Users\alice\Documents de travail\Projets\MonProjet` |
| `file_path` `/home/alice/Projets/MonProjet/src/a.ts` | `C:\Users\alice\Documents de travail\Projets\MonProjet\src\a.ts` |
| commande `cd /home/alice/Projets/MonProjet && ls` | `cd C:/Users/alice/Documents de travail/Projets/MonProjet && ls` |
| `/home/alice/Projets/MonProjet2/x` (autre dépôt) | `C:\Users\alice\Projets\MonProjet2\x` (règle home) |

- Le JSON est parsé et réécrit **valeurs et clés de dictionnaire**. Les lignes non
  concernées restent identiques à l'octet près. Une ligne illisible est recopiée telle
  quelle, avec un avertissement.
- Une source Windows est reconnue sous toutes ses formes : `C:\…`, `C:/…`, `c:\…`,
  `C:\\…` et `/c/…` (Git Bash), sans tenir compte de la casse.
- Une frontière est exigée après chaque préfixe : `…/MonProjet` ne touche pas `…/MonProjet2`.
- **Jamais modifiés** :
  - les blocs `thinking` et les `signature`, qui sont signés : y toucher ferait échouer la reprise ;
  - les images base64 ;
  - les identifiants (`uuid`, `parentUuid`…) ;
  - le contenu des sauvegardes de rewind ;
  - les copies de requêtes API (`api-request*`), qui sont adressées par un hash.
- Avec `--new-id`, l'identifiant est remplacé partout : lignes, noms de fichiers et de
  dossiers, file-history, sous-agents, tâches.
- Le rapport final donne :
  - le nombre de remplacements par règle ;
  - des exemples avant/après ;
  - les chemins absolus restés tels quels (pour information).

---

## Placement sur la machine cible

Le nom du dossier projet (slug) est déterminé ainsi :
1. `CLAUDE_CODE_PROJECT_DIR_NAME`, s'il est défini avec `CLAUDE_CONFIG_DIR` ;
2. un dossier existant dont les transcripts ont ce `cwd` ;
3. le calcul de Claude Code, reproduit à l'identique, y compris le hash au-delà de
   200 caractères, avec la convention de lettre de lecteur (`C--` ou `c--`) observée
   sur la machine.

Gestion des conflits d'ID (une machine ne doit jamais avoir deux copies du même ID,
sinon `claude --resume <id>` répond « introuvable ») :

- **même dossier** (aller-retour) : remplacement, après confirmation ou avec `--replace` ;
- **autre dossier** : déplacement (avec `--replace` ou après confirmation) ou `--new-id` ;
- **session en cours** sur la machine cible : refus.

Tout ce qui est remplacé ou déplacé est sauvegardé dans `~/.CCTransfert/backups/`.
`CCTransfert undo` restaure. Si la session a été reprise depuis l'import, il prévient
que ces nouveaux échanges seront perdus.

---

## Limitations connues

- **Texte libre** (commandes, sorties, messages) : la conversion des séparateurs
  s'arrête au premier espace. Les noms de dossiers avec espaces déjà connus, comme
  `Documents de travail`, sont gérés. Un chemin Windows hors projet avec un espace
  inconnu peut garder des `\` après l'espace. C'est sans conséquence : ce n'est que
  de l'historique.
- Les chemins **relatifs** affichés (`displayPath`, `../../x`) ne sont pas réécrits.
- Les sessions créées par **`claude -p`** ou le SDK n'apparaissent pas dans le picker
  `claude -r` : c'est un choix de Claude Code. Reprenez-les avec
  `claude --resume <id>`.
- Au premier lancement dans le dossier cible, Claude Code demande de **faire confiance
  au dossier**. Les **serveurs MCP et settings** ne suivent pas.
- Le format des transcripts est interne et non documenté. L'outil parse de façon
  défensive et préserve les champs inconnus, mais une future version de Claude Code
  peut nécessiter une adaptation. Testé avec Claude Code 2.1.258 à 2.1.301.
- **Windows** : l'implémentation est testée par simulation depuis Linux. La validation
  sur un vrai PC Windows suit [docs/TEST-WINDOWS.md](docs/TEST-WINDOWS.md). Points
  encore à confirmer : le dossier temp (`claude-0` ou `claude`) et la casse de la
  lettre de lecteur.

---

## Développement

```sh
uv venv --python 3.9 .venv && uv pip install --python .venv/bin/python pytest
.venv/bin/python -m pytest
```

Les tests simulent des machines Linux et Windows dans des dossiers temporaires :
- transferts Linux ↔ Windows ;
- espaces, accents et points ;
- `MonProjet` / `MonProjet2` ;
- forme Git Bash ;
- clés de dictionnaire ;
- thinking intact octet par octet ;
- champs inconnus et lignes corrompues ;
- `--new-id`, conflits, aller-retour A → B → A identique à l'octet ;
- dry-run, undo, zip-slip, sha256 ;
- parcours complet de la CLI ;
- API de l'interface graphique : jeton, en-tête `Host`, export, import, conflits, undo ;
- duplication, mise à jour (contre un faux GitHub local), lanceur.

**Version autonome.** `packaging/build.py` construit l'exécutable avec PyInstaller
(`pip install pyinstaller`, puis `python packaging/build.py`), et
`packaging/smoke_test.py <exe>` le vérifie. Un exe Windows ne se construit que sous
Windows.

**CI** (`.github/workflows/build.yml`) :
- à chaque push : tests sous Linux et Windows (Python 3.9 et 3.12), construction de
  l'exe Windows et du binaire Linux, vérification des deux ;
- à chaque tag `v*` : publication de la release avec l'exe, le binaire, la wheel, les
  sources et `SHA256SUMS.txt`. Les notes sont lues dans `docs/releases/<tag>.md`.

Pour publier une version : mettre à jour `__version__` dans `cctransfert/__init__.py`,
écrire `docs/releases/vX.Y.Z.md`, commiter, puis `git tag vX.Y.Z && git push --tags`.

Organisation du code (`cctransfert/`) :

| Module | Rôle |
|---|---|
| `slug.py` | nom du dossier projet (algorithme de Claude Code) |
| `paths.py` | chemins posix/windows indépendamment de l'OS hôte |
| `profile.py` | profil d'une machine (home, config, temp, WSL) |
| `jsonio.py` | JSON fidèle (`JSON.stringify`), écritures atomiques |
| `rewrite.py` | moteur de réécriture |
| `store.py` | lecture des sessions |
| `bundle.py` | format `.CCTransfert` |
| `crypto.py` | chiffrement par phrase de passe (bibliothèque standard) |
| `exporter.py`, `importer.py` | export, import, sauvegardes et undo |
| `doctor.py`, `cli.py`, `ui.py` | diagnostic et ligne de commande |
| `gui/server.py`, `gui/static/` | interface graphique : API JSON locale et page HTML/CSS/JS |
| `gui/native_dialog.py` | sélecteur de dossier ou de fichier du système (Windows, Linux, macOS) |
| `gui/shortcuts.py` | raccourcis bureau et menu, ouverture des `.CCTransfert` (Windows, Linux) |
| `update.py` | vérification et installation des mises à jour |
| `launch.py`, `packaging/` | version autonome (PyInstaller) : point d'entrée, construction, vérification |
