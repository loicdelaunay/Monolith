# Changelog

Toutes les modifications visibles sont listées ici, de la plus récente à la plus ancienne. Versions alignées pour l'interface desktop, le CLI et le serveur.

## 3.0.0-alpha.53 — 2026-12-21

- **Un moteur en panne ne laisse plus l'application muette.** Trois cas sont maintenant affichés, avec un bouton pour relancer :
  - moteur bloqué : il tourne mais ne répond plus depuis une quinzaine de secondes (le message disparaît s'il répond de nouveau) ;
  - relance impossible après un arrêt : la cause est indiquée ;
  - arrêts répétés, comme avant.
- **Base de données illisible** : Monolith propose de restaurer la dernière sauvegarde qui s'ouvre réellement, au démarrage comme en cours d'utilisation. Le fichier abîmé est conservé.
- **Sauvegarde quotidienne de la base** : trois conservées par défaut (Réglages › Avancé, 0 pour désactiver). La copie se fait par petits lots, sans interrompre l'application ; les sauvegardes manuelles aussi.
- **Longues réponses d'agent beaucoup plus légères** : chaque outil n'enregistre que lui-même, au lieu de réécrire toute la réponse trois fois. Mesuré sur 6 agents de 60 outils : 0,1 s d'enregistrement au lieu de 6,6 s, pire blocage du moteur 50 ms au lieu de 271 ms. Un agent relisait aussi toute la conversation à chaque outil pour retrouver les pièces jointes : corrigé.
- **Recherche dans les fichiers** (`grep_files`, `glob_files`, `list_files`, recherche du panneau Fichiers, inventaire du RAG) : exécutée dans un thread séparé. Une expression régulière explosive est arrêtée après 30 secondes au lieu de bloquer toute l'application. L'indexation du RAG laisse aussi le moteur répondre.
- Correction : un message envoyé pendant la relance du moteur était perdu et le texte tapé effacé. Il part maintenant dès que le moteur est revenu ; un envoi interrompu garde son texte.
- Correction : `list_files` sans récursivité listait quand même les fichiers de tous les sous-dossiers.
- La base passe au schéma 17 : une version plus ancienne de Monolith l'ouvrira en lecture seule (sauvegarde automatique avant la conversion).

## 3.0.0-alpha.52 — 2026-12-18

- **Mises à jour annoncées au démarrage** : Monolith vérifie s'il existe une version plus récente 3 secondes après son lancement (au lieu de 15), puis selon l'intervalle réglé. Une notification en haut à droite l'annonce, une fois par version, avec « Mettre à jour » (ou « Ouvrir la page » quand la version ne s'installe pas d'elle-même) et « Plus tard ».
- **Transcription en temps réel** (dictée et conversation vocale) : chaque phrase s'écrit dans la saisie dès la pause qui la suit ; avec Whisper sur le poste, la phrase en cours s'affiche aussi pendant qu'on parle. À l'arrêt, Whisper local retranscrit l'enregistrement entier d'un coup (45 secondes au plus), plus juste que phrase par phrase. Le modèle se charge dès l'appui sur le micro, et la langue détectée au premier segment est gardée pour la suite.
- **Synthèse vocale** (nouvelle carte dans Réglages › Fonctions IA) : les réponses sont lues à voix haute par la voix du système, par **Kyutai Pocket TTS** sur le poste, ou par l'API `/audio/speech` d'une connexion compatible OpenAI (Mistral voxtral-mini-tts-2603, OpenAI gpt-4o-mini-tts…).
  - Pocket TTS (Kyutai, 100 M de paramètres, poids de décembre 2026) : français et anglais sur le CPU, environ 1,6 fois plus rapide que la lecture sur 2 cœurs. Six voix au choix pour chaque langue (licences CC0 ou CC BY 4.0, voix à usage non commercial écartées) ; la langue de chaque réponse est détectée. Téléchargement d'environ 650 Mo après accord (modèles vérifiés par SHA-256, PyTorch pour le CPU dans un environnement séparé).
  - Lecture passage par passage : le suivant se prépare pendant que le précédent est joué. Vitesse réglable sans changer la hauteur de la voix. Si le moteur échoue, la voix du système prend le relais.
  - Bouton **« Écouter »** sous chaque réponse (un second clic arrête la lecture) ; la conversation vocale lit ses réponses avec le moteur choisi.
- **Modèle de décision par Ollama** : la source « Serveur local » accepte Ollama (0.35 et suivants, même format que Baseten), avec un champ Modèle et trois suggestions (tev1:0.8b, tev1:4b, nemotron-3.5-decision) et la commande `ollama pull` à lancer.
- Correction : la conversation vocale n'envoyait pas le message après le silence. Le bruit de fond était mesuré pendant la première seconde et demie, donc souvent sur la voix elle-même, et la parole n'était jamais détectée. Il est maintenant suivi en continu (niveau le plus bas des 3 dernières secondes), ce qui gère aussi un micro dont le gain monte.
- Correction : le compteur « Dictée… 0 s » restait à 0 ; le contexte audio pouvait démarrer suspendu. Un avertissement s'affiche si le micro n'envoie aucun son (micro coupé, autorisation Windows), et « Aucune parole entendue » quand rien n'a été détecté.

## 3.0.0-alpha.51 — 2026-12-18

- **Réglages › Fonctions IA** (nouvel onglet) : une carte par fonction confiée à un modèle d'appoint — modèle de décision, reconnaissance vocale, Contrôle rapide, validateur du mode Automatique, nommage automatique, vision de secours. Les anciens emplacements (Chat, Skills, Autorisations) renvoient vers l'onglet.
- **Modèle de décision** : répond à des questions fermées (choix, oui/non, score) par des probabilités, en une passe. Sources : Baseten Elephant 9B par l'API Baseten (clé chiffrée sur le poste), serveur Elephant local (script Python fourni pour une machine Linux ou WSL avec carte NVIDIA, le runtime officiel n'existant que sous cette forme), ou n'importe quelle connexion de chat. Bouton « Tester », détection de la carte NVIDIA. Il sert à :
  - **Auto intelligent** : niveau de réflexion choisi par Elephant, avec sa probabilité ;
  - **validateur du mode Automatique** : nouvelle option « modèle de décision », avec un seuil de risque réglable ;
  - **Contrôle rapide**.
- **Reconnaissance vocale** : bouton micro dans la zone de saisie.
  - Dictée : le texte reconnu s'insère au curseur, vous relisez puis envoyez.
  - Conversation vocale : envoi après un silence, réponse lue à voix haute (voix et vitesse réglables), puis nouvelle écoute.
  - Moteur : Whisper sur le poste (tiny 75 Mo par défaut, base, small ; téléchargé après accord, exécuté sur le CPU) ou API de transcription d'une connexion compatible OpenAI (OpenAI, Groq…).
  - Le micro (audio seul) n'est autorisé que pour les fenêtres de Monolith.
- **Contrôle rapide** (Windows, façon OpenAI Skydive) : bouton sous « Nouvelle conversation » quand le modèle de décision est prêt. Une barre flottante reçoit la demande (dictée ou écrite) ; Monolith réduit sa fenêtre et pilote l'application au premier plan : le modèle de décision choisit chaque action parmi les éléments de l'écran (UI Automation), un modèle de raisonnement facultatif écrit le texte à saisir et reprend la main quand la décision hésite (sinon une question vous est posée). Pause annulable avant une action risquée (envoyer, supprimer, payer, publier), consignes en cours de route, Échap deux fois pour arrêter.
- **Agents** : par défaut, aucune limite de tours ni de délai, et chaque sous-agent reprend le modèle, la réflexion, le contexte, les skills imposés, les serveurs MCP et les autorisations de son parent ; le modèle parent peut lui fixer un budget, un autre modèle ou un niveau de réflexion. L'interrupteur « Personnaliser les réglages » (désactivé par défaut) rétablit les limites réglées, qui plafonnent alors les budgets du parent.
- **Barre latérale** : « Nouvelle conversation » et une loupe sur une même ligne ; la loupe (ou Ctrl+K) ouvre la recherche sur toute la largeur.

## 3.0.0-alpha.50 — 2026-12-16

- **Discussion latérale** (panneau de travail, onglet Discussion) : une conversation annexe, à côté de la conversation ouverte, qui répond même pendant que la principale génère. Le modèle connaît l'état de la conversation principale (échanges récents, outils résumés, relus à chaque message) ; rien n'est ajouté à la principale. Plusieurs discussions par conversation ; elles n'apparaissent pas dans la barre latérale et sont supprimées avec leur conversation. Chaque message renvoie l'état de la principale au modèle (jusqu'à environ 15 000 jetons).
- **Mention « @conversation »** : taper « @ » dans la saisie propose les conversations ; celle choisie est jointe au message (fichier texte : objectif, dernier résumé, échanges récents, outils résumés), et le modèle répond en s'appuyant dessus.
- **« Auto intelligent » affiche le niveau choisi** : dès la décision, une pastille « Auto intelligent : réflexion Élevée » ouvre la réponse ; le niveau reste indiqué sous la réponse (avec, au survol, qui l'a choisi et pourquoi) et à côté du sélecteur de modèle (« Auto intelligent · Élevée »).
- **Nouveaux thèmes** : Cyberpunk (néon rose et cyan, halos), Geek (terminal vert, interface en monospace) et Minimaliste (noir et blanc, sans ombre, clair et sombre). « Personnaliser » en fait une copie modifiable, polices et CSS compris.
- Accessibilité : le nom du sélecteur de modèle commence par le texte affiché ; les initiales des logos et le compteur de notifications ne perturbent plus les lecteurs d'écran ; texte des notifications plus contrasté en thème clair.
- **Thèmes personnalisés** (Réglages › Apparence).
  - « Personnaliser » ou « Créer un thème » copie le thème affiché ; le thème copié se règle dans l'éditeur : nom, 17 couleurs par variante (fonds, barre latérale, surfaces, survol, bordures, texte, accent, bulles, code, erreur, avertissement, succès), variante claire, sombre ou les deux, arrondi des angles, taille du texte de l'interface, durée des transitions et CSS libre pour tout autre détail.
  - Aperçu en direct dans l'application, et aperçu intégré de la variante modifiée quand l'application affiche l'autre. Une couleur saisie à la main n'est appliquée que si elle est valide.
  - Export et import en JSON (`.monolith-theme.json`), duplication, suppression. Les thèmes sont validés par le moteur : couleurs sans possibilité d'injecter du CSS, valeurs bornées, 30 thèmes au plus.
  - Polices : en plus des choix proposés, le nom de n'importe quelle police installée sur le poste.
- **Carte « À reprendre »** (Réglages › Chat, désactivée par défaut) : en haut de la barre latérale, les conversations terminées pendant que vous regardiez ailleurs et celles qui attendent votre réponse (autorisation, question, boucle détectée, propositions, y compris d'un sous-agent). Elles reprennent leur place une fois ouvertes (terminées) ou traitées (en attente) ; « Marquer comme vue » les retire sans les ouvrir.
- **Correction : titres de conversation en italique.** Depuis la 3.0.0-alpha.48, tous les titres de la barre latérale étaient en italique ; seules les conversations archivées le sont de nouveau.
- **Serveur : réglages HTTPS vérifiés.** Un chemin de certificat introuvable ou un certificat refusé n'est plus enregistré dans `server.json` : l'administration affiche la raison. Avant, le serveur ne redémarrait plus après un tel réglage, avec une erreur système brute (`ENOENT`).
  - Cause constatée : le gestionnaire de mots de passe du navigateur remplissait la page Serveur avec l'e-mail (dans « fichier PFX ») et le mot de passe du compte (dans « Mot de passe du certificat »). Ces champs, comme ceux des clés d'API des fournisseurs partagés, ne sont plus remplis automatiquement, et seuls les réglages modifiés sont envoyés.
  - Au démarrage, un réglage HTTPS inutilisable donne un message clair, aussi écrit dans `data/logs/server.log` (utile quand le serveur est relancé en arrière-plan).

## 3.0.0-alpha.49 — 2026-12-16

- **Serveur : installation en service depuis l'administration** (page Service, comme FastBoard).
  - « Installer et démarrer » : le serveur démarre ensuite tout seul, avec la machine (tâche planifiée sous SYSTEM sous Windows, unité systemd sous Linux, droits administrateur) ou à l'ouverture de la session, et se relance s'il s'arrête.
  - Le serveur lancé à la main s'arrête et le service prend sa place, avec le même port et les mêmes données ; la page se reconnecte seule.
  - Sous Windows, un superviseur relance le serveur après un arrêt (attente croissante jusqu'à une minute) et tout de suite après une mise à jour ou un redémarrage demandé. Sous Linux, systemd s'en charge.
  - État affiché (installé, mode, état rapporté par le système, serveur lancé par le service ou non), boutons Basculer sur le service, Arrêter et Retirer, et pour une installation sans les droits, les fichiers et les commandes à lancer à la main.
  - Ligne de commande : `install-service [--scope system|user]`, `uninstall-service`, `service-status`.

## 3.0.0-alpha.48 — 2026-12-16

- **Serveur Monolith** (nouveau, exécutable autonome Windows et Linux, sans Node.js à installer ; documentation : `docs/SERVER.md`).
  - Port de l'interface web et de l'API au choix (5800 par défaut), adresse d'écoute, HTTPS (PEM ou PFX) ou proxy inverse : `data/server.json`, variables `MONOLITH_SERVER_*` ou ligne de commande. Données dans `data/` à côté de l'exécutable. Service systemd sous Linux, tâche au démarrage sous Windows (`install-service`).
  - Administration web : création du premier administrateur, comptes, espaces et membres, responsables d'espace (gèrent les membres, la configuration, la base de connaissance et la mémoire de leurs espaces), journal d'audit, message aux utilisateurs.
  - Configuration des postes par espace et par utilisateur (celle de l'utilisateur par-dessus celle de son espace actif) : chaque skill libre, activé ou désactivé par défaut (appliqué une fois), imposé activé ou imposé désactivé ; politique d'autorisation proposée ou imposée ; règles d'autorisation imposées, évaluées avant celles du poste ; clés partagées du serveur, personnelles ou les deux ; modèles partagés proposés.
  - Fournisseurs partagés (compatible OpenAI, DeepSeek, Claude API, Gemini) : clés chiffrées sur le serveur et jamais transmises ; les postes passent par le relais du serveur, qui vérifie le modèle, ajoute la clé et relève les compteurs de jetons.
  - Base de connaissance commune et par espace (dossiers et fichiers, gérés depuis l'administration ou directement sur le disque), lue par l'IA des postes.
  - Tableau de bord : consommation par jour, modèle, utilisateur et espace (relais et compteurs déclarés par les postes, jamais le contenu), utilisateurs actifs, postes connectés avec leur version et leur compatibilité.
  - Mises à jour : releases `server-v*` signalées dans l'administration (installation d'un clic) ou installées automatiquement ; sans Internet, un exécutable déposé à côté du serveur avec l'extension `.update`, installé sur action de l'administrateur. L'exécutable est vérifié avant d'être installé (il doit démarrer et annoncer sa version) et l'ancien est gardé en `.previous`.
  - Publication : la release de l'application construit et publie les exécutables du serveur (release `server-v<version>`, jamais « Latest ») seulement si une modification touche le serveur.
- **Monolith connecté à un serveur** (Réglages › Serveur : adresse, e-mail, mot de passe ; CLI : `--server-login`, `--server-status`, `--server-logout`).
  - La configuration de l'espace actif s'applique au poste, y compris hors ligne ; les réglages imposés sont verrouillés (cadenas) et ne sont jamais enregistrés sur le poste : à la déconnexion, il retrouve les siens.
  - Les fournisseurs partagés apparaissent avec le badge « Serveur » ; un fournisseur personnel non permis par la configuration est signalé « Inutilisable » et retiré du sélecteur.
  - L'état du serveur s'affiche : en ligne ou hors ligne, compatibilité (numéro de protocole), version plus récente du serveur disponible, message de l'administrateur. Le serveur connaît l'application et la version de chaque poste.
  - Les compteurs de consommation sont envoyés au serveur (sans contenu ; ceux du relais ne sont pas comptés deux fois).
  - Base de connaissance : outils `team_kb_search`, `team_kb_list` et `team_kb_read`, aussi en mode Chat, et consultation dans Réglages › Serveur.
  - Mémoire partagée : quand l'IA enregistre une information utile à l'équipe, un encart propose de la partager avec l'espace ; rien n'est partagé sans accord. L'IA consulte la mémoire de l'espace avec `team_memory_search`.
  - Conversations à plusieurs : « Partager avec l'équipe… » dans le menu d'une conversation. Les participants la voient en direct et y écrivent ; chaque message porte le nom et la couleur de son auteur ; l'IA tourne sur le poste du propriétaire, avec ses outils et ses autorisations, et reçoit les messages préfixés par le nom de leur auteur. Mode « @IA » pour ne la faire répondre que lorsqu'on la mentionne. Si le propriétaire est hors ligne, les messages l'attendent.
- Mises à jour de l'application : les releases du serveur sont ignorées.

## 3.0.0-alpha.47 — 2026-12-16

- **Orientation immédiate** (Réglages › Chat › Pendant la génération, désactivée par défaut) : un message transmis pendant la génération (Alt+Entrée ou « Orienter » dans la file) interrompt tout de suite l'étape en cours au lieu d'attendre sa fin.
  - Le texte en cours d'écriture s'arrête : ce qui a déjà été reçu est gardé, avec la mention « Interrompu pour prendre en compte votre orientation ».
  - Un outil en cours s'arrête aussi : une commande est tuée, une attente d'autorisation ou de réponse est annulée, et les appels suivants du même tour ne sont pas lancés. Le résultat de l'outil indique au modèle qu'il a été interrompu.
  - Le modèle répond ensuite à votre message. La délégation à des sous-agents n'est pas interrompue, pour ne pas perdre leur travail.
- **Réflexion « Auto intelligent »** : nouveau niveau dans le sélecteur de modèle, proposé quand le modèle déclare au moins deux niveaux de réflexion.
  - À chaque message, un modèle de décision choisit le niveau parmi ceux du modèle : bas pour une question simple, élevé pour une tâche difficile (débogage, conception, analyse, code important).
  - Le modèle de décision se règle dans Réglages › Chat : n'importe quelle connexion, modèles locaux compris, ou par défaut le modèle de la conversation. Sa requête est courte, faite avec sa réflexion la plus légère, et comptée à part (« Choix de la réflexion »).
  - Sans réponse exploitable dans les 20 secondes, des règles simples décident : longueur, code, pièces jointes, mots de tâches exigeantes, mode Agent.
  - Le niveau retenu s'affiche sous la réponse, et l'infobulle indique qui l'a choisi et pourquoi.
  - Changer de niveau fait relire la conversation hors cache chez certains fournisseurs (Claude) : le modèle de décision en est informé, et les règles gardent le niveau précédent s'il n'y a qu'un cran d'écart.

## 3.0.0-alpha.46 — 2026-12-15

- **Skill « Lire les images et vidéos »** (activé par défaut, mode Agent, interface de bureau) : les modèles avec vision regardent directement un fichier image ou vidéo des ressources, ou une image de la conversation, sans ouvrir un navigateur pour faire une capture.
  - `view_image` : PNG, JPEG, GIF, WebP, AVIF, BMP, ICO et SVG (rendu net en 1024 px). Une grille graduée en pixels de l'image d'origine permet de repérer une zone, puis `region` et `zoom` (jusqu'à ×16) l'affichent agrandie, avec ou sans lissage (`pixelated`, pour le pixel art ou un détail d'interface). Une zone sans zoom est agrandie jusqu'à 1024 px pour rester lisible sans multiplier les jetons d'image ; une image entière est réduite à 1568 px au plus. `attachment` : 1 pour l'image la plus récente de la conversation (pièce jointe ou capture), 2 pour la précédente…
  - `view_video` : MP4 (H.264), WebM, MOV et Ogg. Planche de 2 à 25 images régulièrement espacées, numérotées et horodatées (9 par défaut, entre `start` et `end`), ou image à un instant précis (`time`), avec zone, zoom et grille. Image seulement, sans le son.
  - Le décodage se fait dans une fenêtre cachée de l'application, sans réseau ni accès au reste de l'interface. Les formats que Chromium ne lit pas (HEIC, TIFF, RAW, PSD, AVI…) sont refusés avec un message qui propose de convertir le fichier. L'outil n'est pas proposé aux modèles déclarés sans vision.

## 3.0.0-alpha.45 — 2026-12-14

- **Mettre à jour les modèles** : nouveau bouton à côté d'« Importer le catalogue » (Réglages › Fournisseurs › Modèles).
  - Il ajoute les modèles du catalogue qui manquent, désactivés et signalés « Nouveau » en haut de la liste, et retire ceux du catalogue qui n'y figurent plus.
  - Il ne touche pas aux autres modèles : activation, limites, capacités et alias sont conservés, ainsi que les modèles ajoutés à la main.
  - Si le fournisseur renvoie un catalogue vide, rien n'est retiré.
- **Alias de modèle** : dans la configuration d'un modèle, un alias remplace le libellé du catalogue dans le sélecteur du chat et dans tous les choix de modèle (réglages, raccourcis, sous-agents, tâches planifiées, Atelier, vue des sous-agents).
- **Niveaux de réflexion triés** : du moins élevé au plus élevé partout (sélecteur, commandes `/`, raccourci de changement de niveau, configuration du modèle), y compris pour les niveaux déjà enregistrés.
- **Préréglages de réflexion connus** : dans la configuration d'un modèle, un choix de familles remplit les niveaux documentés par le fournisseur (DeepSeek V4, Claude, GPT-5, o-series, Gemini, modèles activables sans intensité). Les niveaux restent modifiables.
- **DeepSeek V4** :
  - Les modèles `deepseek-flash` et `deepseek-v4-*` proposent les niveaux Sans réflexion, Faible, Élevée et Maximale, envoyés en `reasoning_effort`.
  - En mode réflexion avec des outils, DeepSeek exige qu'on lui renvoie la réflexion de chaque réponse précédente (`reasoning_content`), sinon il répond par une erreur 400. Elle est maintenant renvoyée, et seulement à DeepSeek.

## 3.0.0-alpha.44 — 2026-12-14

- **Moteur arrêté, application bloquée** : une erreur non rattrapée dans le moteur (promesse rejetée sans gestionnaire, exception dans un rappel) l'arrêtait. Il était relancé au plus 3 fois par minute ; au-delà, plus rien ne répondait et rien ne le disait : les conversations ne s'ouvraient plus.
  - Ces erreurs sont maintenant journalisées et signalées, sans arrêter le moteur.
  - S'il s'arrête quand même plusieurs fois de suite (manque de mémoire par exemple), un écran l'indique avec le code de sortie et un bouton « Relancer le moteur ». Toutes les fenêtres se reconnectent.
- **Suppression d'une conversation pendant le travail de ses sous-agents** : les sous-agents continuaient de tourner sur une conversation supprimée, et l'interface les gardait en mémoire. Maintenant, la conversation et tous ses sous-agents sont arrêtés avant la suppression, et chaque sous-agent supprimé disparaît de l'interface. Même chose pour les sous-agents des conversations d'un projet supprimé.
- **Vue des sous-agents en dialogue détachable** : elle s'ouvre dans un dialogue, agrandissable à toute la fenêtre, avec un bouton pour la détacher dans sa propre fenêtre. Dans la fenêtre à part, « Ouvrir dans la fenêtre principale » y affiche la conversation de l'agent choisi ; la fenêtre se ferme si la conversation est supprimée.

## 3.0.0-alpha.43 — 2026-12-14

- **Sous-agents en direct, en graphe** : une puce « Voir » sur la ligne « x sous-agents » de la barre latérale ouvre une vue plein écran, mise à jour en temps réel.
  - L'orchestrateur est au centre, ses sous-agents autour, et leurs propres sous-agents plus loin. Chaque agent a une petite illustration selon son rôle (explorateur, implémenteur, relecteur, testeur, rédacteur, général).
  - Chaque nœud montre son rôle, sa tâche, le modèle qui travaille (logo du fournisseur et nom du modèle) et ce qu'il fait en ce moment : outil en cours, texte en cours d'écriture, réflexion, attente de votre réponse.
  - Les liens montrent les échanges réels : la tâche confiée par le parent (flux animé tant qu'elle est en cours), puis le rapport rendu, et une attente de votre réponse en orange. Les sous-agents ne se parlent pas entre eux, la vue l'indique.
  - Un clic sur un agent affiche son détail (consigne reçue, rapport, modèle, mode, durée, outils, jetons) ; un double-clic ouvre sa conversation. En bas, le fil des échanges et des actions de tous les agents, horodaté.
- **Message envoyé à un sous-agent par erreur**
  - Barre latérale : la liste des sous-agents ne se déplie plus d'elle-même quand ils se mettent à travailler. Les lignes insérées décalaient les conversations du dessous au moment du clic, qui ouvrait alors un sous-agent, et le message suivant lui était envoyé. L'activité reste signalée sur la ligne repliée, et la liste s'ouvre toujours quand la conversation affichée en fait partie.
  - Dans la conversation d'un sous-agent, un bandeau au-dessus de la saisie rappelle que le message n'est envoyé qu'à ce sous-agent, avec un lien vers la conversation principale.
  - CLI : une question posée par un sous-agent ou par une autre conversation prenait le prochain message tapé comme réponse, quelle que soit la conversation ouverte. Elle n'est plus affichée que dans sa conversation (et dans celle de son parent, avec le nom du sous-agent) ; ailleurs, une note indique où elle attend. Les demandes d'autorisation indiquent aussi la conversation qui les fait.
  - CLI : `/open N` ouvre la conversation numéro N de la dernière liste affichée par `/list` (les archives décalaient la numérotation), et les sous-agents n'apparaissent plus dans la liste des conversations.

## 3.0.0-alpha.42 — 2026-12-11

- **Moins de requêtes relues hors cache** : le début de chaque requête reste identique d'un tour à l'autre, pour que les fournisseurs (Claude, OpenAI, Gemini, DeepSeek, modèles locaux) le relisent depuis leur cache au lieu de le refacturer au tarif plein.
  - Les outils des serveurs MCP et de Chrome gardent un ordre fixe, quel que soit l'ordre de connexion des serveurs.
  - Avec la lecture forcée des mémoires, la liste affichée dans les instructions est figée pour la conversation : une mémoire ajoutée en cours de route ne modifie plus le début de toutes les requêtes. Elle est reprise après un compactage, ou si une mémoire affichée est modifiée ou supprimée.
  - Avec Claude, Gemini et OpenAI, les anciennes images (captures d'outils comprises) sont retirées par lots de 8 au lieu d'une à la fois. Au moins 8 images récentes restent envoyées, comme avant.
- **Claude API : cache et réflexion**
  - La réflexion des tours précédents est renvoyée telle quelle. Auparavant, elle était retirée à chaque nouveau message, ce qui faisait relire tout le tour d'outils précédent hors cache. Seule la réflexion dont le contexte n'a pas changé est renvoyée (après un compactage par exemple, elle ne l'est plus).
  - Les outils, les instructions et la conversation jusqu'à l'avant-dernière réponse restent en cache une heure : après une pause de plus de 5 minutes, ils sont relus au lieu d'être réécrits. La fin de la conversation garde le cache de 5 minutes.
  - Le réglage de réflexion envoyé ne change plus entre la première requête d'un tour et les suivantes, ce qui invalidait le cache de l'historique.
- **Compactage depuis le cache de la conversation** : le résumé est demandé à la suite de la conversation elle-même (mêmes modèle, outils, instructions, réflexion et historique), au lieu d'une transcription envoyée à part au prix plein. Le fournisseur relit la conversation depuis son cache, et le modèle voit aussi les résultats d'outils (contenus de fichiers, sorties de commandes), ce qui donne un résumé plus fidèle.
  - Seulement quand le cache est encore valable : la dernière requête de la conversation a été relue en cache pour au moins la moitié, avec les mêmes instructions et outils, il y a moins d'une heure avec Claude et moins de 5 minutes ailleurs. Sinon, le résumé de la transcription est fait comme avant, moins cher dans ce cas.
  - Avec Claude, cette requête relit les points de cache déjà écrits sans en créer de nouveaux : le résumé change les instructions, tout ce qu'elle écrirait serait perdu.
  - Si le modèle appelle un outil au lieu de résumer, ou si la requête échoue, le résumé de la transcription est fait à la place.
- **Requêtes annexes moins coûteuses** : le titre automatique, l'extraction des mémoires et le suivi du plan utilisent le niveau de réflexion le plus bas proposé par le modèle (sans réflexion quand c'est possible). La réponse elle-même et la vérification de sécurité des actions ne changent pas. Si le fournisseur refuse ce niveau, la requête est refaite en Auto. Avec Claude, ces requêtes ponctuelles ne sont plus écrites en cache : rien ne les relit, et l'écriture coûte 25 % de plus que l'entrée normale.
- **Sélecteur de modèle** : le bouton du chat affiche le logo du fournisseur et le nom du modèle seulement (par exemple « Claude Opus 5.5 ») ; le nom de la connexion reste dans l'infobulle.

## 3.0.0-alpha.41 — 2026-12-11

- **Fournisseur Claude API (Anthropic)** : nouvelle connexion « Claude API (Anthropic) » pour utiliser une clé créée dans la Claude Console (platform.claude.com › API keys), passée par le SDK officiel `@anthropic-ai/sdk`.
  - Le catalogue de modèles est importé depuis l'API, avec fenêtre de contexte, sortie maximale, vision et niveaux de réflexion propres à chaque modèle. Les modèles retirés sont ignorés.
  - La réflexion est adaptative, son résumé s'affiche pendant la génération, et les niveaux (Faible à Maximale) règlent l'effort. « Désactivée » n'est proposé que pour les modèles qui l'acceptent.
  - Les outils, les images (y compris celles renvoyées par un outil) et la boucle d'agent sont pris en charge. Les blocs de réflexion sont renvoyés pendant une boucle d'outils, avec la protection de l'API contre un historique modifié.
  - Le cache de prompt est automatique. Les jetons lus en cache et les jetons de réflexion sont comptés.
  - La température n'est pas envoyée : la version actuelle de l'API la refuse. Le champ est masqué pour cette connexion.
  - Un refus du modèle est signalé dans la réponse avec sa catégorie. Une surcharge de l'API (529) est réessayée.
- **Moteur arrêté par le trousseau Linux** : quand `secret-tool` se terminait sans lire son entrée, l'erreur d'écriture n'était pas interceptée et arrêtait tout le moteur, par exemple à l'enregistrement d'une clé API. Même correction pour les appels à git et à l'assistant UI Automation de Windows.

- **Release publiée par la CI** : le workflow manuel `Release` publie directement la release GitHub comme version normale (« Latest »), y compris pour une version alpha, au lieu d'un brouillon à publier à la main. Une case permet encore de la marquer pre-release. Les mises à jour intégrées la voient dès la fin du workflow. Le brouillon reste disponible au choix, et une version déjà publiée n'est jamais remplacée.

## 3.0.0-alpha.40 — 2026-12-07

- **Bouton d'envoi grisé** : une infobulle explique désormais pourquoi le bouton est inactif (message vide, envoi en cours de préparation). Pendant la préparation, le bouton affiche un indicateur et, au-delà d'une seconde, une ligne précise ce qui est attendu (« Connexion du serveur MCP … »).
- **Envoi bloqué jusqu'à une minute en mode Agent** : avant chaque envoi, Monolith attendait la connexion de tous les serveurs MCP actifs, jusqu'à 60 secondes pour un serveur qui ne répond pas, et réessayait un serveur en échec à chaque message. L'attente est maintenant limitée à 15 secondes (le serveur finit de se connecter en arrière-plan et ses outils arrivent au message suivant), et un serveur qui vient d'échouer n'est réessayé automatiquement qu'après 2 minutes (le bouton Connecter de Réglages › MCP reste immédiat). Même chose pour Chrome DevTools MCP quand Chrome est choisi comme navigateur.
- **Bouton bloqué dans toutes les conversations** : un envoi en préparation grisait le bouton de toutes les conversations, pas seulement la sienne. Et si le moteur redémarrait pendant l'envoi, le bouton restait grisé jusqu'au redémarrage de l'application : l'envoi échoue maintenant avec un message.
- **Texte saisi pendant une composition** (méthodes de saisie, dictée, suggestions de texte de Windows) : il est pris en compte immédiatement, le bouton n'attend plus la fin de la composition pour s'activer.
- **Brouillon préservé** : un envoi terminé pendant que vous écriviez dans une autre conversation effaçait le texte de celle-ci. Un envoi qui échoue après avoir changé de conversation garde son message comme brouillon.

## 3.0.0-alpha.39 — 2026-12-05

- **Longues conversations fluides** : l'interface ne se fige plus quand une conversation d'agent devient très longue ou que plusieurs conversations génèrent en même temps. Sur une conversation de 60 échanges et 2 550 appels d'outils, avec 400 conversations dans la barre latérale et 6 générations simultanées : ouverture en 0,2 s au lieu de 1,5 s, changement de conversation en 0,15 s au lieu de 0,75 s, plus aucun blocage pendant la génération, mémoire de l'interface divisée par quatre.
- **Chargement par blocs** : le chat affiche les 30 derniers messages et charge les précédents par blocs de 15 en remontant ; revenu en bas, les blocs chargés sont libérés. Les cartes d'outils d'un bloc « réflexion et outils » ne sont créées qu'à son ouverture, les plus récentes d'abord, avec **Afficher les étapes précédentes** pour remonter.
- **Coloration du code hors du thread d'interface** : elle est calculée dans un fil d'exécution séparé (Web Worker). Le code s'affiche tout de suite, les couleurs suivent. Un long bloc de code en cours d'écriture ne bloque plus l'affichage (60 images par seconde au lieu de 8 sur un bloc de plusieurs centaines de lignes) : seules ses nouvelles lignes sont insérées.
- **Lecture stable en remontant** : le texte lu ne saute plus quand un message plus ancien s'affiche au-dessus.
- **Suivi de la réponse** : le chat ne cesse plus de suivre la réponse en cours quand d'anciens messages sortent de l'affichage après un envoi.
- **Barre latérale** : l'état des conversations n'est plus recalculé pour chaque ligne à chaque événement du moteur.

## 3.0.0-alpha.38 — 2026-11-26

- **Erreur 500 au-delà de quelques images** (serveurs locaux, passerelles) : quand le serveur échoue sans explication alors que plusieurs images partent, Monolith refait un dernier essai avec la moitié des images, les plus récentes. Si la réponse arrive, la limite est retenue pour ce modèle ; sinon l'erreur s'affiche en précisant que le nombre d'images n'y changeait rien. Un refus qui annonce sa limite (« At most 5 images ») est aussi reconnu quand il arrive en erreur 500.
- **Images max par requête** : visible et modifiable pour chaque modèle dans Réglages › Fournisseurs › Capacités du modèle. Elle n'est plus oubliée quand les modèles sont réévalués.

## 3.0.0-alpha.37 — 2026-11-05

- **Code visible pendant son écriture** : la carte « Bloc interactif en cours d'écriture » se déplie d'un clic pour suivre le code en direct, avec son titre et son nombre de lignes. Une carte du même genre montre les fichiers que le modèle écrit avec `write_file`, `edit_file` et `apply_patch`. La vue suit la fin du code, sauf si vous remontez le lire, et le choix est gardé jusqu'à la fermeture de l'application. Pour les fichiers, l'aperçu dépend du fournisseur : il fonctionne avec les connexions compatibles OpenAI, Gemini livrant les appels d'outils d'un seul bloc.

## 3.0.0-alpha.36 — 2026-11-05

- **Blocs interactifs dans le chat** : l'IA peut écrire dans sa réponse un bloc HTML, CSS et JavaScript utilisable directement, dans tous les modes (Chat, Plan, Proposition, Exécution), avec Tailwind CSS et Chart.js déjà inclus. Le bloc tourne dans un cadre isolé : aucun réseau, aucun accès aux fichiers ni à l'application. Il démarre dès qu'il est terminé, même si la réponse continue, et peut être relancé ou affiché en code. Option **Blocs HTML interactifs dans les réponses** dans Réglages › Chat, activée par défaut.
- **Commande `/canvas`** : impose à l'IA de répondre par une application HTML utilisable dans le chat, dans cette conversation, tant que le mode est actif. `/canvas` seul l'active ou le coupe, `/canvas ma demande` l'active et envoie la demande. Une puce Canvas le rappelle dans l'en-tête et le retire d'un clic.
- **RAG sans Hugging Face** : l'installation du modèle d'embeddings accepte un modèle déjà présent sur le PC, avec **Utiliser un modèle de ce PC…**. Sélectionnez le fichier `.onnx` et son `tokenizer.json` : les fichiers prévus sont vérifiés par leur empreinte, un autre modèle ONNX est testé avant d'être adopté. La liste des fichiers à récupérer et leurs liens sont affichés, et s'ouvrent seuls si le téléchargement échoue. Une erreur réseau nomme désormais le site inaccessible. La première installation télécharge toujours Python depuis GitHub et ses composants depuis PyPI.
- **Barre latérale** : quand une action attend l'utilisateur alors que le modèle continue (propositions à traiter, sous-agent bloqué pendant que d'autres travaillent), le cercle de progression et l'exclamation orange s'affichent ensemble. Si le modèle est réellement arrêté par une question ou une autorisation, l'exclamation reste seule.

## 3.0.0-alpha.35 — 2026-11-04

- **Action en attente signalée en orange** : quand une conversation attend une réponse (question, autorisation, décision après une boucle, propositions à traiter), un point d'exclamation orange remplace l'indicateur de progression dans la barre latérale, y compris sur la conversation parente d'un sous-agent. La raison s'affiche au survol.
- **L'IA peut modifier ses propositions** : en mode Proposition, une nouvelle écriture sur un fichier met à jour la proposition en attente au lieu d'en créer une seconde. `read_file` montre le contenu proposé et le nouvel outil `list_proposals` liste celles en attente. Une proposition revenue à l'état d'origine du fichier est retirée ; si le fichier a changé sur le disque, elle repart de sa version actuelle.
- **Propositions** : bouton **Tout refuser** à gauche de Tout appliquer (avec confirmation s'il y en a plusieurs), et liste repliable.
- **Plan, file d'attente et propositions alignés** : même présentation, repliable, en un seul ensemble posé sur la zone de saisie.
- **Plan qui restait inachevé en fin de réponse** : le modèle est rappelé de marquer chaque étape terminée. S'il l'oublie, une courte requête compare le plan au compte rendu de la réponse et ne coche que ce qui a réellement été fait. L'étape en cours ne tourne plus quand rien ne génère (icône pause).
- **Skill Vision renommé « Vision de secours »** : il n'a jamais activé la vision native (une image est envoyée directement à tout modèle qui l'accepte). Il fournit l'outil `describe_image`, qui passe par le modèle de vision de secours. La description automatique et le choix de ce modèle passent d'Outils › Images dans Réglages › Skills.
- **Détail des erreurs** : un clic sur « Détails de l'erreur » affiche le code, le statut HTTP, le modèle, l'adresse, les tentatives, la date et la réponse brute du fournisseur (secrets masqués), à copier.

## 3.0.0-alpha.34 — 2026-11-03

- **Anciens paquets de mise à jour supprimés** : chaque version téléchargée laissait son zip (environ 160 Mo) dans `data/updates`. Au démarrage, Monolith supprime les paquets des versions déjà installées ou dépassées, les téléchargements interrompus et une extraction abandonnée ; un nouveau téléchargement remplace le paquet précédent. Seule la version précédente (dossier `previous`, pour revenir en arrière) est conservée.

## 3.0.0-alpha.33 — 2026-11-03

- **Bouton de mise à jour** (comme Discord) : quand une nouvelle version est disponible, un petit bouton vert avec une flèche apparaît en haut à droite. Un clic télécharge la mise à jour (anneau de progression, empreinte vérifiée) puis redémarre Monolith pour l'installer ; confirmation seulement si une génération est en cours. Version installée par l'installateur : le bouton ouvre la page de téléchargement.
- **Vérification des mises à jour toutes les 2 h**, réglable (1 à 168 h) dans Réglages › À propos ; l'intervalle suit l'heure réelle (mise en veille comprise) et un changement de réglage s'applique sans redémarrer.

## 3.0.0-alpha.32 — 2026-11-03

- **Mode Proposition : tous les outils** (commandes, Chrome MCP, navigateur, serveurs MCP, contrôle du bureau), comme le mode Exécution et avec les mêmes autorisations. Seule différence : les modifications de fichiers faites avec les outils d'écriture sont enregistrées comme propositions à valider au lieu d'être appliquées ; le modèle est invité à ne pas modifier les fichiers du projet par des commandes. Le mode Plan reste en lecture seule.

## 3.0.0-alpha.31 — 2026-11-02

- **« At most 8 images may be provided in one prompt »** : chaque requête renvoyait toutes les images de la conversation (pièces jointes et captures des outils). Seules les 8 plus récentes sont désormais renvoyées ; les plus anciennes sont remplacées par une mention (pour une pièce jointe) ou retirées (pour une capture, dont le résultat texte reste). Les images du message en cours sont toujours envoyées. Si le fournisseur annonce une limite plus basse (vLLM, Groq…), elle est retenue pour ce modèle et la requête est renvoyée aussitôt avec les images les plus récentes.

## 3.0.0-alpha.30 — 2026-11-02

- **Compactage automatique trop précoce** : le seuil porte désormais sur la fenêtre de contexte affichée par l'indicateur (80 % = 80 % de l'anneau). La place gardée pour la réponse est plafonnée à 20 % de la fenêtre : un modèle annonçant une sortie maximale égale à sa fenêtre (fréquent chez OpenRouter) faisait compacter la conversation à chaque envoi. La réflexion, jamais renvoyée au modèle, n'est plus comptée dans le contexte.
- **Données copiées sur un autre PC** : enregistrer une clé d'API n'échoue plus avec « La clé maître ne peut pas être déchiffrée ». La clé maître de l'ancien poste (illisible ici) est remplacée à la première clé ressaisie ; les autres clés, indéchiffrables sur ce poste, apparaissent sans clé et sont à ressaisir. L'ancienne clé maître est conservée dans `data/keys/` ; rien n'est modifié si l'échec n'était que passager.

## 3.0.0-alpha.28 — 2026-10-29

- **Puces de la conversation** : dans l'en-tête, une puce pour chaque réglage propre à la conversation — skill imposé (/skill-…), orchestration forcée (/orchestration), serveur MCP activé ou désactivé ici autrement que dans les réglages. Un clic sur la croix retire le réglage (ou revient au réglage global pour MCP).

## 3.0.0-alpha.27 — 2026-10-29

- **/skill-<nom> pour tous les skills** : les skills intégrés (Terminal, Navigateur, Web, Git, Mémoire…) apparaissent dans l'autocomplétion, en plus des skills personnalisés. Un skill imposé est activé pour la conversation même s'il est désactivé dans les réglages ; le modèle reçoit ses outils et la consigne de les utiliser, et, si le mode bloque certains outils (Terminal en Plan ou Proposition), il le signale et propose de passer en Exécution.

## 3.0.0-alpha.26 — 2026-10-29

- **Vitesse (tokens/s)** : mesurée sur le seul temps de génération, tour par tour — l'exécution des outils et l'attente de vos autorisations ne la font plus chuter ; une réflexion non transmise par le fournisseur est comptée avec son temps. En direct, la vitesse suit la réflexion, le texte et les arguments d'outils sur les dernières secondes (plus de pic au démarrage).
- **Contexte lu chez le fournisseur** : après une réponse à plusieurs tours d'outils, seule la dernière requête compte (les tours ne s'additionnent plus), ce qui évitait aussi des compactages automatiques trop précoces. La fenêtre d'un modèle du catalogue est mise à jour au rafraîchissement ; la fenêtre annoncée par Mistral est lue.
- **Zone de saisie** : revient à sa taille normale après l'envoi d'un long message (éditeur agrandi compris).
- **Lignes citées** : `fichier.ts:10-20` ou `fichier.ts#L10-L20` ouvrent l'aperçu sur ces lignes, surlignées, en mode code.
- **/skill-<nom>** : impose un skill personnalisé dans la conversation (ses instructions accompagnent chaque requête) ; la même commande le retire.
- **Mémoire** : nombre maximum de mémoires (500 par défaut, 0 = illimité ; les plus anciennes de l'agent sont retirées, jamais les vôtres) et date d'expiration par mémoire (l'agent peut aussi en fixer une).
- **Compactage en cours** : indicateur clair dans la conversation pendant tout le compactage, automatique (à la place de « Raisonnement… ») ou demandé (/compact) ; « Rien à compacter » est une information, plus une erreur.

## 3.0.0-alpha.25 — 2026-10-28

- **Sous-agents dans la barre latérale** : les conversations des agents délégués s'affichent sous leur conversation parente (« 3 sous-agents », repliable, avec le rôle de chaque agent et un indicateur d'activité) ; le groupe s'ouvre de lui-même quand un sous-agent travaille ou est affiché.

## 3.0.0-alpha.24 — 2026-10-28

- **File d'attente : bouton « Orienter »** sur chaque message en attente : il est pris en compte dans la réflexion en cours, à sa prochaine étape, sans attendre la fin de la génération ; si rien ne génère, il part tout de suite, avant le reste de la file. Un message orienté peut être remis en file. Une orientation arrivée juste après la dernière étape est envoyée en tête de file plutôt que perdue.

## 3.0.0-alpha.23 — 2026-10-28

- **Nouvelles commandes /** : /chat, /plan, /proposal, /execute changent le mode de la conversation ; /effort-auto, /effort-low… /effort-max règlent la réflexion (niveaux du modèle quand ils sont connus) ; /orchestration force la délégation à des sous-agents dans cette conversation (même si les sous-agents sont désactivés dans les réglages), et la désactive à la commande suivante.
- **AI Info** (panneau de travail, ouvert d'un clic sur l'anneau de contexte ou la vitesse) : modèle et réflexion, contexte de la prochaine requête détaillé par poste (instructions, outils, messages, pièces jointes, résultats d'outils, images…), vitesses minimum / moyenne / maximum / dernière, premier token et tokens consommés de la conversation. L'estimation du contexte compte désormais les définitions d'outils. Panneau étroit : onglets en icônes, sauf l'onglet actif.
- **Lecture de fichiers et de données** : en entier ou des lignes X à Y (start_line, end_line), pour read_file, les réponses web enregistrées, le texte des pages du navigateur et les ressources de skills. Plus de limite cachée de 2000 lignes ; un résultat trop long est coupé en fin de ligne avec la plage exacte à relire.
- **Zoom sur les diagrammes Mermaid** : bouton loupe ou double-clic pour ouvrir le diagramme en plein écran ; zoom à la molette (centré sur le curseur) ou avec + / −, déplacement en glissant, 0 ou double-clic pour ajuster à la fenêtre, Échap pour fermer.
- **Bloc réflexion et outils** : hauteur limitée, l'en-tête reste à portée ; le défilement interne suit les nouvelles étapes comme le chat (suspendu dès que vous remontez, repris en revenant en bas). L'en-tête peut afficher la dernière étape (outil et sa cible, ou dernier titre de la réflexion) à la place du seul « Réflexion » : réglage dans Réglages › Chat, activé par défaut.

## 3.0.0-alpha.22 — 2026-10-28

- **Diagrammes Mermaid** : de nouveau affichés comme diagrammes dans le chat (Mermaid 12 utilisait par défaut une disposition non incluse ; la disposition standard est imposée).
- **Réflexion et outils regroupés** : la réflexion et les appels d'outils qui se suivent forment un seul bloc repliable (« Réflexion · 3 outils »), avec l'outil en cours affiché pendant la génération. Restent visibles : autorisations en attente, propositions à valider, questions et suggestions.
- **Navigateur en mode Proposition** : le navigateur (intégré ou Chrome du poste) et le web sont disponibles en Agent · Proposition, avec autorisations ; auparavant réservés au mode Exécution, ils étaient invisibles pour le modèle dans le mode par défaut. Les commandes et le contrôle du bureau restent réservés à l'Exécution, et le modèle l'indique au lieu d'inventer une configuration manquante. Chrome DevTools MCP ne démarre plus deux fois lors de générations simultanées.
- **Nouvelle conversation** : reprend le dernier fournisseur, modèle et niveau de réflexion utilisés (réglable dans Réglages › Chat ; le modèle par défaut sert s'il n'est plus disponible).

## 3.0.0-alpha.21 — 2026-10-28

- **Pièces jointes : dossiers et fichiers jusqu’à 100 Mo**, dans le chat (« + › Joindre un dossier », glisser-déposer) et dans les projets. Un dossier est copié dans Monolith, sans dépendances, .git ni caches. Tous les types de fichiers sont acceptés : les images (jusqu’à 10 Mo) et le texte sont transmis au modèle (début du texte au-delà de 1 Mo ; arborescence et fichiers courts pour un dossier) ; le contenu complet est lisible par les outils en mode Agent, sans pouvoir être modifié.
- **Mode des nouvelles conversations** : Agent · Proposition par défaut, réglable dans Réglages › Chat ; une icône à droite des réglages rapides rappelle le mode de la conversation.

## 3.0.0-alpha.20 — 2026-10-28

- **Navigateur : Chrome du poste** (comme la v1) : Réglages › Skills › Navigateur permet de choisir entre le navigateur intégré et Chrome via Chrome DevTools MCP. Chrome démarre avec un profil dédié à Monolith, conservé dans le dossier de données ; un chemin vers Chrome peut être indiqué. Node.js et Google Chrome sont requis ; fonctionne aussi dans le CLI.
- **Adresses locales** (localhost, 127.0.0.1, réseau local) : le navigateur et le client HTTP ne les refusent plus d'office ; votre accord est demandé, une fois ou toujours pour l'hôte et le port. En mode Autoriser tout, elles passent sans question.
- **Pièces jointes de projet** : la fenêtre Nouveau projet / Modifier le projet accepte des fichiers (texte et images, 20 au plus, glisser-déposer ou bouton) à côté des instructions. Ils sont transmis au modèle au début de chaque conversation du projet.
- **Plan terminé** : il disparaît du haut de la zone de saisie et reste dans la conversation sous forme de carte « Plan exécuté » (repliée, étapes visibles au clic).

## 3.0.0-alpha.19 — 2026-10-28

- **Mise à jour intégrée (Windows)** : l'installation ne démarrait jamais. PowerShell lancé détaché quittait sans exécuter le script, et lancé directement il était arrêté avec l'application. L'installateur passe désormais par `cmd /c start` et s'exécute après la fermeture de Monolith. Vérifié de bout en bout depuis GitHub : recherche, téléchargement, contrôle SHA-256, installation (ancienne version conservée dans `previous`) et redémarrage dans la nouvelle version. Les versions alpha.17 et alpha.18 doivent être mises à jour une fois à la main.

## 3.0.0-alpha.18 — 2026-10-28

- **Certificats HTTPS des fournisseurs** (erreur `UNABLE_TO_VERIFY_LEAF_SIGNATURE`, par exemple avec une connexion OpenAI personnalisée) :
  - les autorités du magasin de certificats du système (autorités d'entreprise, antivirus qui inspectent HTTPS, certificats installés sur le poste) sont reconnues, comme dans la v1 ;
  - un serveur qui n'envoie pas son certificat intermédiaire est accepté comme dans un navigateur : l'intermédiaire indiqué par le certificat est téléchargé et vérifié, et il n'est retenu que s'il mène à une autorité reconnue ;
  - la vérification des certificats n'est jamais désactivée ; si le certificat reste refusé, le message explique la cause et la correction (chaîne complète côté serveur, ou autorité à installer sur le poste).

## 3.0.0-alpha.17 — 2026-10-28

- Release Windows uniquement (archive portable, installateur) et CLI : les paquets Linux ne sont pas publiés pour le moment.
- Paquet desktop : page d'accueil et dépôt renseignés (requis pour les paquets Linux, désormais construits sans erreur en CI).

## 3.0.0-alpha.16 — 2026-10-28

Première version publiée de la v3 (réécriture complète en TypeScript) ; l'ensemble des nouveautés depuis 3.0.0-alpha.1 est décrit dans les sections suivantes du [CHANGELOG](https://github.com/loicdelaunay/Monolith/blob/main/CHANGELOG.md).

- **Objectif de la discussion** : la fenêtre d'édition ne se referme plus aussitôt après son ouverture (menu « … », puce de l'objectif, commande /goal).
- **Mise à jour intégrée** : vérification de l'empreinte et extraction du paquet par .NET, indépendamment des modules PowerShell installés.
- Raccourcis affichés dans la langue de l'interface (Ctrl+Shift+M / Ctrl+Maj+M).
- **Sélection multiple des conversations** : Ctrl+clic pour ajouter ou retirer, Maj+clic pour une plage ; clic droit (ou barre de sélection) pour archiver ou supprimer toutes les conversations choisies ; Échap annule.
- **Fichiers dans le chat** : icône colorée selon le type de fichier ; clic droit sur un fichier cité ou sur le fichier d'une carte d'outil pour l'aperçu, l'ouverture avec l'application par défaut (jamais un exécutable), l'affichage dans le dossier ou la copie du chemin.
- **Barre latérale repliable** : bouton ☰ dans la barre de titre et raccourci Ctrl+B.
- **Outils dédiés dans leur propre fenêtre** : traducteur, images, assets, benchmark, détection IA et tableau de bord s'ouvrent chacun dans une fenêtre séparée (ramenée au premier plan si elle est déjà ouverte, fermée avec la fenêtre principale).
- **Vertex AI / Gemini 3 et suivants (dont Gemini 4)** : correction de l'erreur « Requests ending with a model turn are not supported » après une capture d'écran par un outil. Les images rendues par un outil sont désormais placées dans la réponse de fonction, comme l'exige Google ; chaque tour d'outils est rejoué séparément avec sa signature de réflexion ; les niveaux de réflexion de Gemini 4 sont reconnus.
- **Plan épinglé** : le plan de l'agent s'affiche au-dessus de la zone de saisie (dernière version, progression, repliable) au lieu de cartes répétées dans la conversation.
- **Sélecteur de modèle** : il reste ouvert après le choix d'un modèle (pour régler la réflexion juste après) et se ferme par un clic à l'extérieur.

## 3.0.0-alpha.15 — 2026-10-28

- **Première utilisation, comme la v1** : en choisissant le mode Automatique sans validateur, ou en activant le RAG sans embeddings, une fenêtre propose de **télécharger et utiliser le modèle local**, d'**utiliser un modèle spécifique** d'une connexion, ou d'**annuler** (rien ne change).
- **LANCET Nano (local)** valide les commandes du mode Automatique sur ce poste : une commande non signalée passe, une commande à vérifier ou risquée vous est soumise ; les autres actions suivent vos règles.
- **MiniLM multilingue (local)** calcule les embeddings du RAG sur ce poste, en français comme en anglais.
- Les modèles et leur environnement Python sont téléchargés uniquement après votre accord, chaque fichier vérifié par son empreinte ; progression et annulation dans la fenêtre et dans les réglages (Autorisations, Skills).
- **OpenAI Subscription** (comme la v1) : nouvelle connexion « OpenAI Subscription · ChatGPT Plus / Pro (Codex) » pour utiliser votre abonnement ChatGPT sans clé d'API. Cliquez sur « Connecter mon compte ChatGPT » et terminez la connexion OpenAI dans le navigateur ; les identifiants restent gérés par Codex et aucune clé d'API du poste n'est transmise. Node.js est requis.
- **Logos des fournisseurs** dans la liste des connexions et le sélecteur de modèle (OpenAI, DeepSeek, Gemini, Vertex AI, Mistral, Groq, NVIDIA, Z.ai, OpenRouter, Ollama, LM Studio, OpenCode, Gemini CLI, Claude Code).
- **Vertex AI · clé API Google Cloud de projet** (comme la v1) : nouvelle authentification « Clé API Google Cloud · projet » ; indiquez l'ID du projet (ex. `project-…`) et la région, puis collez la clé complète (points compris) dans le champ Clé. Elle est chiffrée et envoyée dans l'en-tête `x-goog-api-key`, jamais dans l'URL. Les identifiants de modèle `google/gemini-…` sont acceptés.

## 3.0.0-alpha.14 — 2026-10-28

Autorisations : modes Automatique et Autoriser tout (comme la v1).

- **Automatique** : chaque action qui n'est pas une simple lecture est analysée par un modèle validateur choisi dans Réglages › Autorisations. Un risque faible est accepté ; un risque moyen ou élevé, une réponse invalide, un délai dépassé ou l'absence de validateur demandent votre accord. Les accords enregistrés ne dispensent pas de l'analyse ; la consommation du validateur apparaît dans les statistiques.
- **⚠ Autoriser tout** : les actions sont acceptées sans analyse ; ce choix est signalé en orange sur l'icône des réglages rapides.
- Dans les deux modes, les règles Refuser et Demander s'appliquent toujours.
- Les cinq politiques sont proposées dans Réglages › Autorisations et dans les réglages rapides de la zone de saisie.

## 3.0.0-alpha.13 — 2026-10-27

Barre de saisie allégée.

- **Utilisation du contexte** : une jauge circulaire remplace le texte ; le détail (utilisé, fenêtre du modèle, restant, sortie maximale, compactages, source des compteurs) s'ouvre au survol ou au focus clavier.
- **Réglages rapides** : une icône à droite du « + » ouvre le choix du mode (Chat, Agent Plan / Proposition / Exécution), la politique d'autorisation et l'activation des skills.
- **Réflexion** : le niveau se choisit dans le sélecteur de modèle (affiché à côté du modèle quand il n'est pas sur Auto).
- Éléments de la barre légèrement abaissés ; le bouton d'envoi ne bouge pas.

## 3.0.0-alpha.12 — 2026-10-27

Tranche T14 : distribution et validation.

- **Mises à jour vérifiées** (Réglages › À propos) : vérification des versions publiées sur GitHub (désactivée, signaler — par défaut — ou télécharger et installer à la fermeture), téléchargement vérifié par l'empreinte SHA-256 publiée, sauvegarde de la base avant l'installation, ancienne version conservée et restaurée en cas d'échec. Installation automatique pour la version portable Windows ; signalement seulement pour l'installateur et Linux.
- **Paquets Windows** : archive portable (zip) et installateur, avec SHA256SUMS ; contrôle qu'aucune donnée utilisateur n'est incluse.
- **Accessibilité** : contraste des boutons corrigé (texte lisible sur les boutons principaux et secondaires), noms accessibles du numéro de version, des projets, du bouton Ressources et des listes déroulantes. Audit automatique WCAG 2.1 AA sans violation sur les vues contrôlées.
- **Contrôle qualité reproductible** : `npm run quality` (audit d'accessibilité et mesures de performance sur la fenêtre réelle).
- Workflow de release : chemins des paquets corrigés (toujours manuel, brouillon seulement sur demande).

## 3.0.0-alpha.11 — 2026-10-27

Tranche T11 : contrôle du bureau Windows.

- **Contrôle du clavier** et **contrôle de la souris** (Réglages › Skills, désactivés par défaut) : l'IA liste les fenêtres, inspecte l'arbre des contrôles (identifiants opaques valables 10 minutes) puis agit par **UI Automation**, sans déplacer le curseur ni simuler de touches : saisir ou remplacer une valeur, invoquer, cocher, sélectionner, dérouler, faire défiler.
- **Modes séparés** pour le clavier et la souris : Automatique (UI Automation d'abord), UI Automation seule, ou Legacy (saisie physique : raccourcis, double clic, clic droit, coordonnées). « Autoriser l'IA à choisir le mode » est actif par défaut ; un mode fixe n'est jamais contourné.
- **Repli Legacy** désactivé par défaut ; activé, il n'intervient que si UI Automation n'expose pas l'action, avant toute modification, et demande une autorisation distincte. Aucune relance après un échec ou un délai dépassé.
- Chaque résultat indique le **mode réellement utilisé** et la **raison d'un repli**. Les accords permanents distinguent UI Automation et Legacy. Les fenêtres de Monolith ne peuvent pas être contrôlées par l'IA.
- Capacités par système mises à jour (Réglages › À propos) : macOS et Linux déclarés non pris en charge pour le contrôle du clavier et de la souris.

## 3.0.0-alpha.10 — 2026-10-27

Tranche T10 : modèles locaux.

- **Modèles locaux** (Réglages › Modèles locaux) : matériel détecté (mémoire, processeur, VRAM des GPU NVIDIA), catalogue Hugging Face des modèles GGUF avec quantification et estimation de la mémoire nécessaire (poids, contexte, couches sur le GPU), téléchargements reprenables vérifiés par empreinte SHA-256, jeton chiffré pour les modèles protégés, import de fichiers .gguf.
- **Moteur llama.cpp** : chemin d'un `llama-server` existant (vérifié) ou installation de la version officielle (CPU, CUDA, Vulkan) vérifiée par son empreinte publiée ; le serveur démarre à la demande sur 127.0.0.1 avec le contexte et les couches GPU choisis (ou estimés), puis s'arrête après inactivité.
- Fournisseur **« Modèles locaux »** : les modèles installés apparaissent dans le sélecteur du chat.
- **CLI** : développement reporté (voir `cli-todo.md`) ; le CLI existant reste disponible.

## 3.0.0-alpha.9 — 2026-10-27

Tranche T9 : suivi, maintenance et confort. Client HTTP intégré.

- **Client HTTP intégré (comme la v1)** pour la recherche web : requêtes sans navigateur, mode Smart (réponse enregistrée, plan et aperçu, puis recherche et lecture ciblées), mode Legacy, cookies, user-agent, proxy, redirections et délai réglables (Réglages › Skills › Web, et par conversation par l'agent). La recherche DuckDuckGo passe par ce client ; un réglage « aucun moteur » réserve le web au client HTTP.
- **Tableau de bord** (menu Outils) : consommation par jour, modèle et usage, filtres, export CSV.
- **Tâches planifiées** (Réglages) : CRON avec fuseau horaire, aperçu des prochaines échéances, exécution immédiate, historique, notification ; exécutées tant que l'application est ouverte.
- **Notifications** : cloche (non lues, ouverture de la conversation), notifications système et son, au choix ; fin de réponse en arrière-plan, tâches planifiées, erreurs.
- **Avancé** : accélération matérielle, moteur de rendu, synchronisation verticale (au prochain démarrage) et valeurs réellement utilisées ; diagnostics (processus, mémoire, CPU, stockage, journaux) et export expurgé ; sauvegardes et restauration ; maintenance automatique (archivage, suppression, pièces jointes orphelines).
- **Apparence** : nom et logos personnalisés (clair/sombre), animations de fond facultatives.
- **Serveur** : développement reporté (voir `server-todo.md`).

## 3.0.0-alpha.8 — 2026-10-27

Tranche T8 : outils dédiés.

- **Menu Outils** (bas de la barre latérale) ouvrant l'atelier :
  - **Traducteur et correcteur** : traduire, corriger (avec diff des corrections) ou réécrire, ton et consignes, modèle au choix.
  - **Images et vision** : génération d'images (connexions compatibles OpenAI ou Gemini) ; **vision de secours** : quand le modèle de la conversation n'accepte pas les images, elles sont décrites une fois par un modèle de vision puis transmises en texte.
  - **Assets** : SVG (animations comprises) et pixel art animé, import SVG, export SVG et PNG à l'échelle ; aussi dans l'onglet Assets du panneau de travail.
  - **Benchmark** : plusieurs modèles comparés en parallèle (premier token, durée, tokens/s, réponse attendue), répétitions, annulation.
  - **Détection de contenu IA** : indicateurs stylistiques et avis facultatif d'un modèle, présentés comme indicatifs avec un avertissement explicite.
- Outils de l'agent : generate_image, describe_image, asset_create / list / read / export.

## 3.0.0-alpha.7 — 2026-10-27

Tranche T7 : orchestration.

- **Sous-agents** : l'agent confie des sous-tâches indépendantes à des sous-agents exécutés en parallèle, chacun dans sa propre conversation (consultable depuis la bulle), avec un rôle (Explorateur, Implémenteur, Relecteur ou les vôtres), un budget (tours, tokens, délai) et un mode jamais plus permissif que celui de la conversation. Suivi en direct, rapports, annulation propagée. Réglages › Agents : délégation automatique, encouragée ou désactivée, profondeur, parallélisme, budgets, rôles.
- **Worktrees Git** : un sous-agent peut travailler sur une branche et un worktree dédiés ; suppression du worktree depuis la bulle (branche conservée).
- **Sandbox** (menu de la conversation) : les ressources sont remplacées par des copies privées ; diff par fichier, application sélective aux originaux avec détection des conflits, abandon qui rétablit les ressources.
- **Build de test** : un seul dossier `artifacts/GUI` avec `Monolith.exe`, remplacé à chaque build ; vos données de test (`data/`) sont conservées.
- CLI : `/subagents`, `/sandbox`.

## 3.0.0-alpha.6 — 2026-10-27

Tranche T6 : mémoire, index, RAG, skills, MCP et web. Nouvelle zone de saisie.

- **Zone de saisie** repensée : bouton « + » (pièces jointes, modèles de messages), mode en un clic, sélecteur unique Fournisseur / Modèle à deux colonnes avec recherche, réflexion, bouton d'envoi rond ; utilisation du contexte (avec pourcentage) et vitesse (en direct pendant la génération, mesurée ensuite) affichées par défaut.
- **Mémoire** : portées conversation, projet, générale et utilisateur, versions et provenance ; outils de l'agent (chercher, lire, enregistrer, supprimer) ; Réglages › Mémoire (recherche, filtre, tri, pagination, édition, versions) ; lecture initiale forcée et écriture forcée, désactivées par défaut.
- **Index de fichiers `index.ohm`** : inventaire portable avec résumés et explications, rapproché à chaque lecture ; une explication dont le fichier a changé est marquée à revoir.
- **RAG** : indexation des ressources de la conversation (incrémentale, annulable), recherche lexicale et, si une connexion d'embeddings est choisie, vectorielle ; fichiers modifiés depuis l'indexation signalés (bouton Ressources).
- **Web** : recherche (DuckDuckGo ou votre instance SearXNG), lecture de pages et requêtes d'API ; adresses privées refusées à chaque redirection.
- **Skills personnalisés `SKILL.md`** : globaux ou de projet, listés dans les instructions, chargés à la demande, créables par l'agent.
- **MCP** : serveurs stdio et HTTP, import JSON prévisualisé (secrets chiffrés), connexion, découverte des outils, activation par conversation (bouton Ressources), `/mcp` dans le CLI.
- **Python** : exécution de scripts avec le Python 3 du poste.

## 3.0.0-alpha.5 — 2026-10-27

Tranche T5 : fournisseurs étendus.

- **Gemini natif** (Google AI Studio) : flux natif, instructions système, outils, images, réflexion adaptée à la génération du modèle (budget pour 2.5, niveau pour 3) avec pensées affichées, signatures de réflexion conservées et renvoyées lors des appels d'outils, catalogue de modèles.
- **Vertex AI** : clé en mode Express, identifiants par défaut de gcloud (ADC) ou compte de service (JSON chiffré comme une clé, jeton signé localement), projet et région configurables.
- **Agents externes ACP** : OpenCode, Gemini CLI, Claude Code ou tout agent compatible, lancé sur ce poste dans le dossier de la conversation. Réflexion, plan et actions de l'agent affichés dans la réponse ; ses demandes d'autorisation passent par vos règles et par le mode de la conversation ; il ne lit et n'écrit des fichiers que dans les ressources de la conversation.
- **Modèles composés** : un orchestrateur consulte des spécialistes (autres connexions et modèles) ; chaque consultation est affichée et comptée dans la consommation.
- **Raccourcis** : Ctrl+Maj+M (mode suivant), Ctrl+Maj+R (niveau de réflexion suivant) et raccourcis personnalisés appliquant fournisseur, modèle, mode et réflexion (Réglages › Raccourcis) ; CLI : `/shortcut` et Alt+chiffre.

## 3.0.0-alpha.4 — 2026-10-27

Tranche T4 : panneaux de travail, Git, navigateur intégré et rendu enrichi.

- **Panneau de travail** (Ctrl+J ou bouton de l'en-tête) : onglets Fichiers, Terminal, Git, Navigateur et Aperçu ; redimensionnable, agrandissable, fermable ; onglet, largeur et état conservés.
- **Fichiers** : arborescence limitée aux ressources de la conversation, recherche par nom ou dans le contenu, copie du chemin, affichage dans l'explorateur ; **Aperçu** rendu ou source (Markdown, HTML isolé, SVG, images, code coloré).
- **Terminal** : commandes de la conversation (agent et vous), sortie en direct, arrêt, nouvelle commande dans le dossier de la conversation.
- **Git** : statut, diff par fichier, indexer, désindexer, annuler (avec confirmation), commit, changement de branche, historique, fetch, pull, push (avec confirmation). Outils Git pour l'agent : lecture automatique, écritures et accès réseau soumis aux autorisations.
- **Navigateur intégré** : onglets, adresse ou recherche, navigation, vue mobile, outils de développement, ouverture dans le navigateur système, effacement des données. Partition isolée, aucune permission web, téléchargements bloqués. L'agent peut ouvrir une page publique, lire son texte, inspecter le DOM, cliquer et saisir (jamais dans un champ mot de passe) ; les adresses privées et locales lui sont refusées.
- **Captures** (skill désactivé par défaut) : page du navigateur, écran ou fenêtre, jointes à la conversation et transmises aux modèles avec vision.
- **Rendu enrichi** (Réglages › Chat) : formules LaTeX (KaTeX), diagrammes Mermaid, aperçus isolés des blocs HTML et SVG (scripts désactivés), badges pour les fichiers cités vérifiés sur le disque (clic = aperçu).

## 3.0.0-alpha.3 — 2026-10-27

Tranche T3 : outils, modes Agent et autorisations.

- **Modes** : Chat (conversation, sans accès aux fichiers) et Agent en trois modes appliqués par le moteur, pas seulement par les instructions : **Plan** (lecture seule), **Proposition** (changements de fichiers enregistrés, appliqués ou rejetés par vous, avec détection de conflit si le fichier a changé), **Exécution**.
- **Outils** : lister, lire (plages de lignes), glob, grep, écrire, modifier, patch multi-fichiers atomique (tout ou rien), commandes asynchrones avec délai et code de retour, informations (date, système, conversation, réglables), questions interactives, propositions d'actions, plan de travail. Chaque skill est activable individuellement (Réglages › Skills) ; l'activer n'accorde aucune autorisation.
- **Autorisations** : politiques Refuser tout / Demander / Selon les règles, règles par outil, famille, ressource (motifs glob) et portée (globale, projet, conversation), refus explicite toujours prioritaire, historique des décisions. La demande présente l'action, la cible, la raison, les paramètres et le diff des changements attendus. Une annulation ne vaut jamais approbation. Import prévisualisé d'un `permission.json` par projet.
- **Bouclier** dans chaque bulle d'outil : origine de la décision (règle, réponse, politique, mode, lecture automatique), portée et motif. Paramètres en vue **Formatée** (diff ligne par ligne et par bloc : ajouts verts, suppressions rouges, remplacements orange avec avant/après et numéros de ligne, calcul hors du thread d'interface pour les gros fichiers) ou **Brute** (JSON original).
- **Ressources** : héritées du projet ou propres à la conversation (dossiers et fichiers isolés), retour aux ressources du projet ; un fichier joint n'ouvre jamais son dossier ; une conversation sans dossier dispose d'un espace privé persistant. Les chemins sont canonisés : `..`, liens symboliques et jonctions ne permettent pas de sortir de la portée ; la base, les clés et les journaux de l'application restent inaccessibles.
- **Fichiers d'instructions** (`AGENTS.md`, `CLAUDE.md`, `.monolith/instructions.md`) des dossiers et sous-dossiers, transmis avec leur portée explicite.
- **Questions interactives** : tuiles adaptées au thème, choix unique par défaut, choix multiple seulement sur demande, texte libre ou réponse personnalisée, accordéon récapitulatif et navigation précédente/suivante.
- **Propositions d'actions** (continuer ici, agent dans une nouvelle discussion, nouvelle discussion, file d'attente) : consigne consultable, rien ne démarre avant le clic, une seule utilisation, aucune permission supplémentaire.
- **Détection de boucle** : seuil, fenêtre et comparaison (exacte ou équivalente) réglables ; arrêter ou poursuivre une fois, sans toucher aux autres conversations.
- **Fiabilité** : un outil déjà exécuté n'est jamais rejoué ; un appel en cours lors d'une fermeture est marqué « interrompu » (effet incertain) ; le résultat renvoyé au modèle est toujours fidèle (refus, erreur, annulation).
- **CLI** : demandes d'autorisation, questions et boucles au clavier, `/mode`, `/resources`, `/rules`, `/allow`, `/deny`, `/unrule`, `/proposals`, `/apply`, `/reject` ; en mode non interactif (`-p`), toute demande d'autorisation est refusée explicitement.

## 3.0.0-alpha.2 — 2026-10-27

Tranche T2 : conversation avancée.

- **File d'attente** : pendant une génération, Entrée met le message en file ; il part automatiquement à la fin, avec la configuration du moment. La file est visible au-dessus de l'éditeur : modification, suppression et réordonnancement. Après une annulation ou une erreur, elle se met en pause et reprend avec « Envoyer le suivant ».
- **Instructions pendant la génération** (Alt+Entrée, bouton éclair, `/steer` en CLI) : ajoutées à l'historique à la fin du tour en cours, puis le modèle reprend avec la même configuration. Les messages indiquent leur origine.
- **Reprendre ici** : replace le texte et les pièces jointes d'un de vos messages dans l'éditeur ; l'historique complet est d'abord sauvegardé dans une conversation archivée.
- **Bifurcation et duplication** depuis n'importe quel message ou depuis le menu de la conversation, avec un lien vers la conversation d'origine.
- **Export Markdown** (avec ou sans la réflexion) vers un fichier choisi ; le CLI n'écrase jamais un fichier existant.
- **Pièces jointes** : images PNG, JPEG, WebP, GIF (≤ 10 Mo) et fichiers texte UTF-8 (≤ 1 Mo), par bouton, glisser-déposer ou collage, vérifiées d'après leur contenu réel. Les images ne sont envoyées qu'aux modèles qui les acceptent ; sinon elles sont retirées avec un avertissement. PDF et documents bureautiques : pas encore pris en charge (refus expliqué).
- **Modèles de messages** réutilisables, objectif persistant par discussion, commandes « / » dans l'éditeur (`/compact`, `/export`, `/fork`, `/goal`, `/template`).
- **Nommage automatique** après la première réponse, par une requête dédiée (connexion et modèle configurables), comptabilisée séparément ; un titre choisi par vous n'est jamais remplacé.
- **Réflexion** : seuls les niveaux documentés (table de modèles connus, catalogue OpenRouter) ou déclarés par vous sont proposés, Auto seul sinon. Chaque réponse indique le niveau demandé, le niveau envoyé, le paramètre utilisé et l'éventuel repli. Un niveau refusé par le fournisseur est retiré jusqu'à « Actualiser les capacités ». « Sans réflexion » n'est jamais remplacé en silence : l'incompatibilité est signalée.
- **Contexte** : fenêtre de contexte et limite de sortie modifiables par modèle, utilisation du contexte affichable dans l'éditeur, compactage manuel et automatique avant envoi (seuil et nombre d'échanges conservés réglables). L'historique affiché reste complet, avec un repère « contexte compacté ici ».
- **Longues conversations** : rendu différé des messages hors écran et chargement des anciens messages à la demande, sans perte de position.
- **CLI** : `/queue`, `/unqueue`, `/next`, `/steer`, `/history`, `/resume`, `/fork`, `/export`, `/goal`, `/compact`, `/context`, `/templates`, `/template`, `/attach`, `/detach`, `/reasoning`.

## 3.0.0-alpha.1 — 2026-10-27

Première tranche de la réécriture complète (Electron + Vue 3 + PrimeVue, moteur TypeScript partagé, SQLite intégré).

- **Projets** : création, modification (nom, icône, couleur, instructions), plusieurs dossiers sources, réorganisation par glisser-déposer, suppression avec choix de conserver ou supprimer les conversations. Les dossiers sur disque ne sont jamais modifiés.
- **Conversations** : espace personnel et projets, création, renommage en ligne, favoris, épinglage, archivage, déplacement entre projets, réorganisation, suppression avec confirmation, recherche dans les titres et les messages, brouillon conservé par conversation.
- **Chat** : réponses en streaming robuste (fragments, coupures UTF-8, CRLF), arrêt de la génération, plusieurs conversations en parallèle, instantané de configuration figé par génération, Markdown avec tableaux et code coloré (copie, numéros de ligne), réflexion affichée selon le réglage Aucun / Réduit / Détaillé, compteurs de tokens fournis par l'API ou estimation signalée, débit optionnel.
- **Fiabilité** : nouvelles tentatives configurables uniquement pour les erreurs transitoires et pour le cas ciblé « HTTP 400 JSON tronqué par une passerelle » ; une génération coupée par une fermeture est marquée « Interrompu » au redémarrage, contenu partiel conservé.
- **Fournisseurs** : connexions compatibles OpenAI (OpenAI, DeepSeek, OpenRouter, Google AI Studio, Groq, Mistral, NVIDIA, Z.ai, Ollama, LM Studio, llama.cpp, personnalisé), écran liste/détail, clé chiffrée et masquée avec remplacement explicite, test de connexion affiché sous le bouton, import du catalogue, recherche, sélection et pagination des modèles, ajout manuel. Les types non encore disponibles (Gemini natif, Vertex AI, OpenCode, ACP, modèles composés, GGUF intégré) sont affichés comme tels avec leur échéance.
- **Réglages** : navigation recherchable, Général, Chat, Apparence, Fournisseurs, Réinitialisation et À propos ; les sections prévues indiquent leur tranche. Annuler restaure l'état initial, y compris l'aperçu d'apparence.
- **Apparence** : modes clair / sombre / système, thèmes Monolith, Fluent sombre V2 (accent #1D6FC8) et Graphite, accent, polices, taille de lecture, densité, zoom, couleurs des messages, barre de titre intégrée ou cadre système.
- **Données** : dossier portable à côté de l'exécutable lorsqu'il est inscriptible, emplacement alternatif configurable, migrations vérifiées avec sauvegarde automatique, clés protégées par DPAPI (Windows) ou Secret Service (Linux).
- **CLI** : conversations en streaming dans le terminal avec le même moteur.
