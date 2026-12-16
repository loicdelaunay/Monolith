# Serveur Monolith

Le serveur Monolith est un exécutable autonome (Windows ou Linux, sans Node.js à installer) qui réunit les postes Monolith d'une organisation :

- **comptes et espaces** : l'administrateur crée les comptes et les range dans des espaces ;
- **configuration imposée ou proposée** aux postes de chaque espace et de chaque utilisateur : skills, autorisations des outils, modèles disponibles, clés partagées ou personnelles ;
- **fournisseurs partagés** : les clés d'API restent sur le serveur, les postes passent par son relais ;
- **base de connaissance** commune et par espace, lue par l'IA des postes ;
- **mémoire partagée** par espace, alimentée par les postes avec l'accord de l'utilisateur ;
- **conversations à plusieurs** en direct ;
- **tableau de bord** : consommation, activité, versions des postes ;
- **mises à jour** depuis GitHub, ou par un fichier déposé à côté de l'exécutable pour un serveur sans accès à Internet.

L'IA ne tourne pas sur le serveur : elle tourne sur les postes, avec leurs fichiers, leurs outils et leurs autorisations. Le serveur relaie les requêtes vers les fournisseurs partagés et conserve les messages des conversations à plusieurs ; il ne reçoit jamais le contenu des conversations personnelles.

## Installation

1. Téléchargez l'exécutable de la release `server-v<version>` : `MonolithHarness-Server-v<version>-win-x64.exe` ou `MonolithHarness-Server-v<version>-linux-x64` (vérifiez son empreinte dans `SHA256SUMS.txt`).
2. Placez-le dans un dossier dédié (ex. `C:\MonolithServer` ou `/opt/monolith-server`) et lancez-le. Sous Linux : `chmod +x` puis `./MonolithHarness-Server-…`.
3. Au premier démarrage, le serveur crée le dossier `data/` à côté de l'exécutable et affiche l'adresse de l'interface d'administration (port **5800** par défaut).
4. Ouvrez cette adresse dans un navigateur et créez le compte administrateur. Depuis un autre poste que le serveur, le code d'initialisation est demandé : il est affiché dans la console et écrit dans `data/setup-token.txt`.

Par défaut, le serveur n'écoute que sur ce poste (`127.0.0.1`). Pour l'ouvrir au réseau : `--host 0.0.0.0`, ou `"host": "0.0.0.0"` dans `data/server.json` (aussi modifiable dans l'administration, page Serveur).

### Service : démarrage automatique et relance

Dans l'administration, page **Service** (comme dans FastBoard) : un clic sur « Installer et démarrer » installe le serveur comme service, puis le serveur lancé à la main s'arrête et le service prend sa place (même port, mêmes données, la page se reconnecte seule). Deux modes :

- **Au démarrage de la machine** (recommandé, droits administrateur ou root) : tâche planifiée sous le compte SYSTEM avec un déclencheur au démarrage (Windows), ou unité systemd système (Linux) ;
- **À l'ouverture de ma session** : tâche planifiée à l'ouverture de session, lancée sans fenêtre (Windows), ou unité systemd utilisateur avec `loginctl enable-linger` (Linux).

Le serveur se relance s'il s'arrête : sous Windows, la tâche lance un superviseur (`--supervise`) qui relance le serveur après un arrêt (attente croissante jusqu'à une minute) et tout de suite après un redémarrage demandé (mise à jour, bouton Redémarrer) ; la tâche elle-même est relancée par Windows si elle échoue. Sous Linux, systemd relance le serveur (`Restart=always`). Les réglages d'écoute en vigueur sont enregistrés dans `data/server.json` à l'installation. Journal du superviseur : `data/logs/service.log` (Windows) ; `journalctl -u monolith-server` (Linux).

La page affiche l'état (installé, mode, état rapporté par le système, serveur lancé ou non par le service), et propose Basculer sur le service, Arrêter et Retirer. Sans les droits nécessaires, elle donne les fichiers et les commandes à lancer à la main.

En ligne de commande : `install-service [--scope system|user]` (installe et démarre), `uninstall-service`, `service-status`.

### Mot de passe oublié

Sur le serveur : `MonolithHarness-Server reset-password <e-mail>` (saisie du nouveau mot de passe, ou `--password`). Les sessions du compte sont fermées. `create-admin <e-mail>` crée un autre administrateur.

## Configuration

Priorité : valeurs par défaut, puis `data/server.json`, puis les variables `MONOLITH_SERVER_*`, puis la ligne de commande.

| Réglage | Ligne de commande | server.json / variable | Défaut |
| --- | --- | --- | --- |
| Dossier des données | `--data <dossier>` | — | `data` à côté de l'exécutable |
| Adresse d'écoute | `--host` | `host` / `MONOLITH_SERVER_HOST` | `127.0.0.1` |
| Port de l'interface web et de l'API | `--port` | `port` / `MONOLITH_SERVER_PORT` | `5800` |
| HTTPS (PEM) | `--cert <fichier> --key <fichier>` | `tlsCert`, `tlsKey` | — |
| HTTPS (PFX/P12) | `--pfx <fichier> --cert-password <mdp>` | `tlsPfx`, `tlsPassphrase` | — |
| Derrière un proxy inverse HTTPS | `--behind-proxy` | `behindProxy` | non |
| Mises à jour | `--update off\|notify\|auto`, `--no-update-check` | `updateMode` | `notify` |
| Nom affiché aux postes | `--name` | `name` | `Monolith Server` |

Les changements d'adresse, de port ou de certificat s'appliquent au redémarrage (bouton dans l'administration). Sans HTTPS, les mots de passe circulent en clair : hors du poste lui-même, configurez un certificat ou un proxy inverse.

Pour un serveur qui doit passer par un proxy d'entreprise pour joindre les fournisseurs d'IA, lancez-le avec la variable `NODE_USE_ENV_PROXY=1` et `HTTPS_PROXY`.

## Administration

L'interface d'administration est servie sur le même port que l'API. Deux rôles :

- **administrateur** : tout (comptes, espaces, fournisseurs partagés, base commune, maintenance, journal) ;
- **responsable d'espace** (nommé par un administrateur) : membres, configuration, base de connaissance et mémoire de ses espaces.

### Configuration des postes

Chaque espace a sa configuration ; un utilisateur peut avoir la sienne, qui s'applique par-dessus celle de son **espace actif** (choisi sur le poste, dans Réglages › Serveur).

- **Skills**, chacun dans l'un des états : libre, *activé par défaut*, *désactivé par défaut*, *imposé activé*, *imposé désactivé*. « Par défaut » est appliqué une fois sur le poste, puis l'utilisateur garde la main ; « imposé » verrouille le réglage (cadenas sur le poste).
- **Politique d'autorisation des outils** : libre, proposée ou imposée, avec sa valeur (Refuser tout, Demander, Selon les règles, Automatique, Autoriser tout).
- **Règles d'autorisation imposées** (outil, famille, ressource, décision) : évaluées avant les règles du poste ; un refus l'emporte.
- **Clés** : partagées du serveur seulement, personnelles seulement, ou les deux.
- **Modèles partagés proposés** : tous, ou une sélection par fournisseur.

Une valeur imposée n'est jamais enregistrée sur le poste : à la déconnexion, le poste retrouve ses propres réglages.

### Fournisseurs partagés

Types partageables : compatible OpenAI (OpenAI, OpenRouter, Mistral, Groq, Ollama et autres), DeepSeek, Claude API (Anthropic) et Gemini natif. La clé est chiffrée (AES-256-GCM) avec la clé `data/secret.key` et n'est jamais renvoyée. Sur le poste, le fournisseur apparaît avec le badge « Serveur » ; ses requêtes partent au relais du serveur avec le jeton de session du poste, et le relais :

- vérifie que le modèle demandé est proposé à cet utilisateur ;
- remplace le jeton par la clé du serveur ;
- retransmet le flux tel quel et relève les compteurs de jetons (OpenAI, Claude, Gemini).

Le fichier `data/secret.key` doit être sauvegardé avec la base : sans lui, les clés partagées sont à ressaisir.

### Base de connaissance

Une base commune (administrateurs) et une base par espace (responsables), dans `data/knowledge/global` et `data/knowledge/spaces/<id>`. Les fichiers s'ajoutent depuis l'administration ou directement dans ces dossiers. Sur les postes connectés, l'IA dispose des outils `team_kb_search`, `team_kb_list` et `team_kb_read`, y compris en mode Chat. Elle lit les fichiers texte (Markdown, code, CSV, JSON, HTML…) ; les PDF et documents Office sont listés mais leur contenu n'est pas lu.

### Mémoire partagée

Quand l'IA enregistre une mémoire utile à l'équipe (`memory_save` avec `team_useful`), le poste propose à l'utilisateur de la partager avec son espace actif. Après accord, elle est publiée tout de suite pour les membres ; leur IA en voit les titres et la consulte avec `team_memory_search`. L'auteur, les responsables et les administrateurs peuvent la modifier ou la supprimer.

### Conversations à plusieurs

Depuis le menu d'une conversation, « Partager avec l'équipe… » invite des membres de l'espace actif. L'IA tourne sur le poste du propriétaire, avec ses outils et ses autorisations ; le serveur relaie les messages et les réponses en direct et les conserve. Chaque message humain porte le nom et la couleur de son auteur ; l'IA reçoit les messages préfixés par `[Nom]`. Mode « @IA » : l'IA ne répond qu'aux messages qui la mentionnent. Si le propriétaire est hors ligne, les messages des participants l'attendent sur le serveur. Les pièces jointes restent sur le poste du propriétaire.

### Tableau de bord et journal

Le tableau de bord présente la consommation par jour, modèle, utilisateur et espace (relais du serveur et compteurs déclarés par les postes, jamais le contenu), l'activité, et la liste des postes connectés avec leur application, leur version et leur compatibilité. Le journal enregistre connexions, échecs de connexion, comptes, droits, configuration, clés partagées, base de connaissance et maintenance ; aucun secret n'y figure.

## Postes

Dans Monolith : Réglages › Serveur, adresse du serveur, e-mail et mot de passe. Le jeton de session est chiffré sur le poste. Le poste :

- applique la configuration de son espace actif, y compris hors ligne (dernière configuration reçue) ;
- ajoute les fournisseurs partagés et, s'il n'en a pas, choisit le premier modèle partagé par défaut ;
- envoie ses compteurs de consommation toutes les 2 minutes (pas ceux qui passent par le relais, déjà comptés) ;
- se reconnecte seul après une coupure ou un redémarrage du serveur.

**Compatibilité** : client et serveur ont un numéro de protocole (`SERVER_PROTOCOL`). Un poste refuse un serveur trop ancien et signale s'il est lui-même trop ancien ; le serveur affiche la compatibilité de chaque poste. Le poste indique aussi quand une version plus récente du serveur existe.

## Mises à jour

- **En ligne** : le serveur consulte les releases `server-v*` du dépôt GitHub. Mode `notify` (défaut) : la version disponible s'affiche dans l'administration, page Serveur, et s'installe d'un clic. Mode `auto` : installation et redémarrage automatiques. Mode `off` : aucune vérification automatique.
- **Sans Internet** : copiez le nouvel exécutable à côté de l'actuel en ajoutant `.update` à son nom (ex. `MonolithHarness-Server.exe.update`). L'administration le détecte et propose de l'installer ; il n'est jamais installé sans action de l'administrateur.

Dans les deux cas, le nouvel exécutable est d'abord lancé avec `--version` : il doit démarrer et annoncer la version attendue (plus récente pour un fichier `.update`). L'exécutable actuel est gardé à côté en `.previous` (retour arrière : le renommer), puis le serveur redémarre : par le service s'il est installé (superviseur ou systemd), sinon dans un nouveau processus.

### Publication

La release GitHub de l'application compare l'empreinte du serveur construit (bundle et interface web, sans le numéro de version) à celle de la dernière release `server-v*`. Si elle diffère, les exécutables Windows et Linux sont construits, testés (`--version`) et publiés dans une release `server-v<version>`, qui n'est jamais marquée « Latest ». Sinon, aucune release serveur n'est créée.

## Sauvegarde

Arrêtez le serveur et copiez le dossier `data/` entier (base `server.sqlite`, `secret.key`, `server.json`, `knowledge/`).

## Limites connues

- Pas d'exécution de l'IA sur le serveur (tâches planifiées sans poste, exécution « cloud ») : voir `server-todo.md`.
- Base de connaissance : contenu des PDF et documents Office non lu.
- CLI : connexion avec `monolith --server-login <adresse> --email <e-mail>` (mot de passe saisi masqué ou `MONOLITH_SERVER_PASSWORD`), état avec `--server-status`, déconnexion avec `--server-logout` ; l'interface du CLI n'affiche pas encore le nom des auteurs dans une conversation à plusieurs.
- Administration en français seulement.
