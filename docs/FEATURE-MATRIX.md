# Matrice des fonctionnalités et suivi

Légende : ✅ réalisé et vérifié · 🟡 partiel (détail en note) · ⬜ restant · ⛔ bloqué (raison) · ➖ non applicable à cette plateforme (raison).
Colonnes : **D** desktop (Windows/Linux), **C** CLI, **S** serveur. **T** = tranche prévue ([ROADMAP](ROADMAP.md)). macOS : voir §16.

**Reports demandés par l'utilisateur** : la suite du développement du **CLI** (colonne C non ✅) est décrite dans [`cli-todo.md`](../cli-todo.md). Le **serveur** est documenté dans [`docs/SERVER.md`](SERVER.md) ; ce qui reste à faire est dans [`server-todo.md`](../server-todo.md).

Un ✅ signifie que l'action est réellement exécutée par le moteur et couverte par un test ou une vérification manuelle documentée ; jamais une interface sans traitement.

**Dernière mise à jour : 2026-10-27, fin de la tranche T14 (3.0.0-alpha.12).**

## 1. Fondations

| ID | Fonctionnalité | D | C | S | T | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| F-01 | Monorepo TypeScript, moteur partagé | ✅ | ✅ | ⬜ | T0 | Moteur partagé testé ; serveur en T13. |
| F-02 | Données portables à côté de l'exécutable si inscriptible | ✅ | ✅ | ⬜ | T0 | Vérifié sur le build Windows empaqueté (dossier `data/` créé à côté de l’exe). Installation NSIS → dossier utilisateur. |
| F-03 | Emplacement de données alternatif configurable | ✅ | 🟡 | ⬜ | T0 | Desktop : Réglages › Général (effet au redémarrage, rien n’est déplacé). CLI : `--data-dir` seulement. |
| F-04 | SQLite versionnée, migrations vérifiées (SHA-256), sauvegarde avant migration | ✅ | ✅ | ⬜ | T0 | Sommes SHA-256 vérifiées, `VACUUM INTO` avant migration, base plus récente en lecture seule (tests). |
| F-05 | Sauvegarde / restauration, manuelles et quotidiennes | ✅ | 🟡 | ⬜ | T9 | Copie cohérente par petits lots (moteur disponible), une par jour (3 conservées, réglable), liste, base illisible signalée avec restauration proposée (tests, `check:app`), CLI : sauvegarde quotidienne seulement, restauration appliquée au démarrage suivant avec copie de sécurité de la base remplacée (test). Pièces jointes non incluses. |
| F-06 | Secrets chiffrés (clé maître protégée DPAPI / Trousseau / libsecret) | ✅ | ✅ | ⬜ | T0 | DPAPI vérifié réellement (aller-retour) ; libsecret implémenté, non testé sur Linux ; Trousseau macOS non vérifié. |
| F-07 | Logs expurgés des secrets, niveaux, rétention | 🟡 | 🟡 | ⬜ | T0 | Journal JSONL expurgé, rétention 14 j ; réglage du niveau et de la durée : T9. |
| F-08 | Journal des appels réseau identifiables | 🟡 | 🟡 | ⬜ | T1 | Chaque appel journalisé (hôte, chemin, statut, durée) ; consultation dans Diagnostics : T9. |
| F-09 | i18n FR / EN | 🟡 | 🟡 | ⬜ | T0 | Interface FR/EN complète (test de couverture des clés) ; détails d’erreur du moteur encore en français. |
| F-10 | Aucune télémétrie, aucun compte requis en local | ✅ | ✅ | ➖ | T0 | Le serveur gère ses propres comptes. |

## 2. Projets et ressources

| ID | Fonctionnalité | D | C | S | T | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| P-01 | Créer, renommer, supprimer, réordonner | ✅ | 🟡 | ⬜ | T1 | CLI : création et sélection ; renommage/suppression de projet en T12. |
| P-02 | Espace personnel (conversations sans projet) | ✅ | ✅ | ⬜ | T1 | |
| P-03 | Icône et couleur | ✅ | ➖ | ⬜ | T1 | CLI : couleur affichée si le terminal la supporte. |
| P-04 | Plusieurs dossiers sources par projet | ✅ | 🟡 | ⬜ | T1 | Ajout/retrait, disponibilité vérifiée ; accès des outils aux dossiers en T3. CLI : affichage. |
| P-05 | Ressources propres à une conversation (fichiers, dossiers, héritage) + retour aux valeurs du projet | ✅ | ✅ | ⬜ | T3 | Ressources héritées ou propres (dossiers, fichiers), retour au projet ; CLI `/resources`. |
| P-06 | Fichier attaché = accès à ce seul fichier | ✅ | ✅ | ⬜ | T3 | Test : fichier joint accessible, dossier parent refusé. |
| P-07 | Espace privé persistant pour conversation sans dossier | ✅ | ✅ | ⬜ | T3 | `workspace/conversations/<id>` créé à la demande (test). |
| P-08 | Instructions de projet (menu contextuel + fenêtre) | ✅ | ⬜ | ⬜ | T1 | Menu contextuel et fenêtre ; appliquées aux prochains envois (testé côté moteur). |
| P-09 | Pièces jointes de projet (dès la création) | ✅ | ⬜ | ⬜ | — | Fichiers et dossiers (mêmes limites que les messages, 20 par projet) : glisser-déposer ou bouton dans la fenêtre du projet, rattachées à la création puis ajout/retrait immédiats ; transmises au début de chaque conversation du projet (images selon la vision du modèle), conservées par le nettoyage des pièces jointes. Testé côté moteur et parcours visuel. |
| P-09 | Import + prévisualisation `permission.json` | ✅ | ⬜ | ⬜ | T3 | Fenêtre du projet : aperçu des règles puis import ; formats `rules` et `allow/deny/ask` (test). |
| P-10 | Fichiers d'instructions du projet et sous-dossiers avec portée explicite | ✅ | ✅ | ⬜ | T3 | AGENTS.md, CLAUDE.md, .monolith/instructions.md jusqu’à 3 niveaux, chacun avec sa portée (test). |

## 3. Conversations

| ID | Fonctionnalité | D | C | S | T | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| C-01 | Plusieurs conversations et générations simultanées | ✅ | ✅ | ⬜ | T1 | Test : deux générations parallèles. |
| C-02 | Créer, renommer, rechercher, favoris, épingler, archiver, supprimer | ✅ | ✅ | ⬜ | T1 | Recherche FTS5 titres + messages. |
| C-03 | Réorganisation dans la barre latérale | ✅ | 🟡 | ➖ | T1 | Desktop : glisser-déposer (ordre et déplacement entre projets). CLI : `/move` entre projets. |
| C-04 | Brouillons par conversation | ✅ | ✅ | ➖ | T1 | |
| C-05 | Nommage automatique (fournisseur/modèle dédiés) | ✅ | ✅ | ⬜ | T2 | Requête dédiée (connexion/modèle configurables), consommation « naming » à part, titre utilisateur jamais remplacé (test). |
| C-06 | Objectif persistant | ✅ | ✅ | ⬜ | T2 | En-tête et `/goal` ; transmis au modèle à chaque envoi. |
| C-07 | Modèles de messages | ✅ | 🟡 | ⬜ | T2 | Desktop : insertion, création depuis le brouillon, gestion. CLI : liste et insertion (`/templates`, `/template`). |
| C-08 | Export Markdown | ✅ | ✅ | ⬜ | T2 | Avec ou sans réflexion ; dialogue natif « Enregistrer sous » ; le CLI refuse d’écraser un fichier. |
| C-09 | Duplication / bifurcation depuis un message | ✅ | ✅ | ⬜ | T2 | Depuis un message ou le menu ; provenance conservée (test). |
| C-10 | « Reprendre ici » (texte + pièces jointes dans l'éditeur), historique précédent préservé | ✅ | ✅ | ⬜ | T2 | Texte et pièces jointes replacés dans l’éditeur ; historique complet sauvegardé dans une conversation archivée (tests). |
| C-11 | File d'attente : édition, suppression, réordonnancement | ✅ | 🟡 | ⬜ | T2 | Desktop : panneau (modification, suppression, ordre, pause/reprise). CLI : `/queue`, `/unqueue`, `/next`. |
| C-12 | Instruction pendant génération, traitée à une frontière contrôlée | ✅ | ✅ | ⬜ | T2 | Alt+Entrée / `/steer` ; frontière = fin du tour en cours (frontières entre outils en T3). Test : même instantané. Option « Orientation immédiate » (Réglages › Chat) : le texte en cours et l'outil en cours (commande arrêtée, attente d'autorisation ou de réponse annulée) s'interrompent tout de suite, appels suivants non lancés, délégation non interrompue (tests). |
| C-13 | Annulation d'une génération et de ses travaux enfants | 🟡 | 🟡 | ⬜ | T1 | Annulation de la génération testée (contenu partiel conservé, aucune nouvelle tentative) ; travaux enfants : T7. |
| C-14 | Instantané de configuration par génération | ✅ | ✅ | ⬜ | T1 | Test : changement de modèle pendant la génération sans effet. |
| C-15 | Discussion latérale (panneau de travail, onglet Discussion) | ✅ | ➖ | ➖ | T15 | Conversation annexe d'une conversation, en parallèle de sa génération ; le moteur lui donne l'état de la principale à chaque message (transcription des échanges récents, outils résumés, ≈ 60 000 caractères au plus) sans rien ajouter à la principale ; plusieurs par conversation, hors barre latérale, suivent la principale d'un projet à l'autre et sont supprimées avec elle (tests ; vérifié dans l'application, audit axe sans violation). |
| C-16 | Mention « @conversation » dans la saisie | ✅ | ⬜ | ➖ | T15 | « @ » propose les conversations (recherche sans accents) ; la conversation choisie est jointe comme fichier texte : objectif, dernier résumé de compactage, échanges récents, outils résumés, ≈ 120 000 caractères au plus, plus anciens retirés en premier (tests ; vérifié dans l'application). |

## 4. Interface desktop

| ID | Fonctionnalité | D | C | S | T | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| U-01 | Barre latérale projets/conversations/recherche/notifications | 🟡 | ➖ | ➖ | T1 | Projets, conversations, recherche ; notifications en T9. |
| U-02 | Panneau d'outils redimensionnable (navigateur, terminaux, Git, fichiers, assets, aperçu) | ✅ | ➖ | ➖ | T4–T8 | Fichiers, Terminal, Git, Navigateur, Aperçu, Assets : redimensionnable, agrandir, fermer, Ctrl+J, état conservé (parcours visuels). |
| U-03 | Barre supérieure : identité unique, contrôles natifs uniques, repli système, drag jusqu'au bord | 🟡 | ➖ | ➖ | T1 | Identité unique, contrôles natifs superposés (un seul jeu), repli « cadre système », zone de déplacement jusqu’au bord. À vérifier manuellement : déplacement depuis une fenêtre maximisée. |
| U-04 | Bouton version → changelog intégré | ✅ | ✅ | ⬜ | T1 | CLI : `/changelog`. |
| U-12 | Recherche en loupe à côté de « Nouvelle conversation » (Ctrl+K) | ✅ | ➖ | ➖ | T16 | La loupe ouvre la recherche sur toute la largeur ; Échap ou un champ vide la referme. |
| U-11 | Carte « À reprendre » en haut de la barre latérale (réglage Chat, désactivé par défaut) | ✅ | ➖ | ➖ | T9 | Conversations terminées pendant qu'on regardait ailleurs (jusqu'à leur ouverture, gardées d'un lancement à l'autre) et conversations en attente (autorisation, question, boucle, propositions, y compris d'un sous-agent) ; elles quittent leur place puis la reprennent. Vérifié dans l'application ; audit axe : aucune violation. |
| U-05 | Menu outils dédiés en bas de la barre latérale, à côté de Réglages | ✅ | ➖ | ➖ | T8 | Menu Outils : traducteur/correcteur, images, assets, benchmark, détection IA (parcours visuel). |
| U-06 | Saisie multiligne, Entrée/Maj+Entrée, collage, glisser-déposer | ✅ | 🟡 | ➖ | T1 | Pièces jointes par bouton, glisser-déposer et collage (vérifié dans la fenêtre réelle). CLI : `/attach`. |
| U-07 | Autocomplétion commandes et skills | 🟡 | 🟡 | ➖ | T2 | Commandes « / » dans l’éditeur desktop et autocomplétion CLI ; skills en T6. |
| U-08 | Agrandissement de la saisie au-delà de 10 lignes, retour sans perte | ✅ | ➖ | ➖ | T1 | |
| U-09 | Débit et utilisation du contexte (optionnels) | ✅ | 🟡 | ➖ | T2 | Débit et utilisation du contexte (réglages) : jauge circulaire dans la zone de saisie, détail au survol ou au focus (utilisé, fenêtre, restant, sortie maximale, compactages, source des compteurs). Barre de saisie : réglages rapides (mode, politique d'autorisation, skills) à droite du « + », niveau de réflexion dans le sélecteur de modèle. CLI : `/context`. |
| U-10 | Accessibilité : clavier, focus visible, libellés, texte agrandi, petites fenêtres | ✅ | ➖ | ⬜ | T1→T14 | Navigation clavier, focus visible, libellés ARIA, mise en page étroite. Audit axe-core WCAG 2.1 A/AA reproductible (`npm run quality`) : aucune violation sur l'accueil, une conversation de 300 messages, Réglages › Général, Skills et À propos (thème sombre par défaut). Corrigé en T14 : contraste des boutons PrimeVue (2,6:1 → ≥ 4,5:1), noms accessibles (version, projets, ressources, listes déroulantes). Lecteur d'écran réel non testé ; autres vues et thème clair non audités automatiquement. |

## 5. Chat, rendu et historique

| ID | Fonctionnalité | D | C | S | T | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| R-01 | Markdown, tableaux, listes, citations, liens | ✅ | 🟡 | ⬜ | T1 | CLI : rendu texte simplifié. |
| R-02 | Code coloré, copie, numéros de ligne | ✅ | 🟡 | ⬜ | T1 | Shiki chargé à la demande, copie, numéros de ligne (réglage). CLI : blocs colorés sans coloration syntaxique. |
| R-03 | Images, documents et dossiers (limites explicites) | 🟡 | 🟡 | ⬜ | T2 | Fichiers et dossiers jusqu’à 100 Mo (copiés ; dossiers : 10 000 fichiers, dépendances, .git et caches exclus), passés par leur chemin depuis le sélecteur ou le glisser-déposer. Images ≤ 10 Mo envoyées aux modèles avec vision ; texte UTF-8 transmis jusqu’à 1 Mo, au-delà début du texte ; dossier : arborescence et fichiers texte courts (256 Ko) ; le reste et les autres fichiers (PDF, archives…) lisibles en entier par les outils en mode Agent, en lecture seule. Extraction du texte des PDF et documents bureautiques : non disponible. |
| R-04 | Mermaid | ✅ | ⬜ | ⬜ | T4 | Rendu local à la demande (sécurité stricte), différé pendant le streaming, bascule code/diagramme ; bloc invalide affiché comme code. CLI : source affichée. |
| R-05 | LaTeX en ligne et en bloc | ✅ | ⬜ | ⬜ | T4 | KaTeX à la demande : `$…$`, `\(…\)`, `$$…$$`, `\[…\]` ; montants « 5 $ » ignorés ; erreurs affichées sans casser le message. |
| R-06 | Cartes web et aperçus interactifs isolés | 🟡 | ➖ | ⬜ | T4 | Aperçus HTML (iframe `sandbox` vide : ni script, ni formulaire, ni accès à l'application) et SVG. Blocs `widget` écrits par l'IA, exécutés dans le chat dans tous les modes (cadre isolé sans réseau, Tailwind et Chart.js inclus, hauteur automatique, relance, réglage dans Chat), `/canvas` pour les imposer dans une conversation. CLI : source affichée. Cartes de liens web : T6 avec la recherche web. |
| R-07 | Réglages indépendants par type de rendu | ⬜ | ⬜ | ➖ | T4 | |
| R-08 | Styles de réponse (défaut, court, pragmatique, détaillé, ludique) | ✅ | 🟡 | ⬜ | T1 | Appliqué par le moteur ; CLI : réglage partagé, pas de commande dédiée. |
| R-09 | Badges de fichiers vérifiés (existence, ligne, type) | ✅ | ⬜ | ⬜ | T4 | Chemins cités vérifiés sur le disque dans la portée de la conversation (`chemin:ligne`, `#L12`) ; clic = aperçu dans le panneau (test + parcours visuel). |
| R-10 | Réflexion : affichage Aucun / Réduit / Détaillé | ✅ | ✅ | ⬜ | T2 | Réglage distinct du niveau demandé. |
| R-12 | Réflexion « Auto intelligent » | ✅ | ✅ | ⬜ | T15 | Niveau `smart` : un modèle de décision (connexion au choix, modèle local compris, sinon celui de la conversation) choisit à chaque message un niveau déclaré du modèle ; règles simples en repli (longueur, code, pièces jointes, mots-clés, mode Agent, hystérésis d'un cran) ; niveau, auteur et raison enregistrés avec la réponse et affichés dès la décision (pastille « Auto intelligent : réflexion Élevée » au début de la réponse, puis sous la réponse ; dernier niveau choisi à côté du sélecteur de modèle) ; requête comptée « Choix de la réflexion » (tests, vérifié dans l'application avec un modèle simulé). CLI : `/reasoning smart`. |
| R-11 | Chronologie réflexion/outils/réponses | ✅ | ✅ | ⬜ | T2 | Réflexion, texte, appels d’outils et réponses aux questions dans l’ordre d’arrivée ; les tours successifs restent dans une même réponse. |
| R-12 | Défilement : suivi auto, suspension, position conservée | 🟡 | ➖ | ➖ | T1 | Suivi, suspension (molette/clavier), reprise en bas, sans polling ni mesure forcée ; ancrage du navigateur actif pendant la lecture plus haut ; test automatisé à ajouter. |
| R-13 | Virtualisation des longues conversations | 🟡 | ➖ | ➖ | T2 | `content-visibility` + fenêtre de 30 messages, blocs précédents de 15 chargés en remontant et libérés au retour en bas ; cartes d’outils créées à l’ouverture du bloc et par blocs de 40 ; position conservée. Mesuré sur une conversation de 2 550 appels d’outils (`npm run perf`, voir PERFORMANCE.md). |

## 6. Fournisseurs et modèles

| ID | Fonctionnalité | D | C | S | T | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| M-01 | OpenAI-compatible | ✅ | ✅ | ⬜ | T1 | Logos des fournisseurs (Lobe Icons, MIT, intégrés au bundle, adaptés au thème) dans la liste des connexions et le sélecteur de modèle, comme la v1 ; initiales pour les connexions sans logo. |
| M-02 | DeepSeek | ✅ | ✅ | ⬜ | T1 | `reasoning_content` et `prompt_cache_hit_tokens` pris en charge ; DeepSeek V4 (`deepseek-flash`, `deepseek-v4-*`) : niveaux none/low/high/max en `reasoning_effort`, réflexion renvoyée en `reasoning_content` quand la requête a des outils (exigé en mode réflexion) (tests contre serveur simulé, non vérifié contre l'API réelle). |
| M-03 | Google AI Studio / Gemini | ✅ | 🟡 | ⬜ | T5 | Adaptateur natif : `streamGenerateContent` SSE, `systemInstruction`, outils (`parametersJsonSchema`), images, réflexion (`thinkingBudget` 2.5 / `thinkingLevel` 3, pensées affichées), signatures de réflexion conservées et renvoyées, catalogue paginé (tests contre serveur simulé). Non vérifié contre l'API réelle sur ce poste (pas de clé). CLI : utilisable, configuration dans l'interface desktop. |
| M-04 | Vertex AI (ADC/OAuth, clé, Express) | 🟡 | 🟡 | ⬜ | T5 | Clé API Google Cloud de projet (comme la v1 : ID du projet + région, API native du projet, clé dans l'en-tête x-goog-api-key, jamais dans l'URL ; test avec clé factice et serveur simulé, non vérifié contre Google), clé Express, ADC (connexion gcloud ou compte de service via GOOGLE_APPLICATION_CREDENTIALS) et JSON de compte de service chiffré (JWT RS256 signé localement, test avec serveur de jetons simulé). Flux OAuth interactif dans l'application : non fait (utiliser `gcloud auth application-default login`). Liste de modèles documentée (le catalogue Vertex n'expose pas les limites). Non vérifié contre Google Cloud réel. |
| M-05 | OpenRouter, Z.ai, Groq, Mistral, NVIDIA | 🟡 | 🟡 | ⬜ | T5 | Préréglages compatibles OpenAI avec transports de réflexion dédiés (OpenRouter `reasoning`, Z.ai `thinking`) ; non vérifiés contre les services réels (pas de clés). |
| M-06 | OpenCode | 🟡 | 🟡 | ⬜ | T5 | Via ACP (`opencode acp`), préréglage prêt. OpenCode n'est pas installé sur ce poste : non vérifié avec le vrai binaire. |
| M-07 | Agents externes ACP | ✅ | 🟡 | ⬜ | T5 | Client ACP (JSON-RPC stdio) : session par conversation, réflexion, plan, actions affichées, demandes d'autorisation soumises aux règles et au mode, lecture/écriture de fichiers limitées à la portée, annulation, arrêt de l'arbre de processus. Préréglages OpenCode, Gemini CLI, Claude Code. Vérifié avec un agent ACP de test ; agents réels non installés ici. **OpenAI Subscription** (comme la v1 : ChatGPT Plus / Pro via l'adaptateur officiel `@agentclientprotocol/codex-acp@2.1.1`) : bouton « Connecter mon compte ChatGPT » (méthode ACP `chat-gpt`, connexion dans le navigateur, identifiants gérés par Codex), OPENAI_API_KEY et CODEX_API_KEY jamais transmis (test avec agent simulé ; abonnement réel non testé). |
| M-08 | Modèles locaux (GGUF, HF, llama.cpp) | 🟡 | ⬜ | ⛔ | T10 | Réglages › Modèles locaux : matériel (RAM, CPU, VRAM via nvidia-smi), catalogue Hugging Face (fichiers GGUF, quantification, estimation RAM/VRAM et couches GPU), téléchargement reprenable vérifié SHA-256 (jeton chiffré pour les modèles protégés), import .gguf, lecture des métadonnées GGUF, moteur llama.cpp (chemin vérifié ou installation officielle vérifiée par empreinte), serveur démarré à la demande et arrêté après inactivité. Vérifié avec un faux moteur et un faux catalogue (tests) ; llama.cpp réel et Hugging Face réel non testés sur ce poste. CLI : voir cli-todo.md. |
| M-09 | Modèles composés (orchestrateur + spécialistes) | ✅ | 🟡 | ⬜ | T5 | Outil `consult_specialist`, consultations parallèles affichées, consommation cumulée, imbrication refusée, limite de consultations (test). CLI : utilisable, configuration dans l'interface desktop. |
| M-10 | Connexions multiples indépendantes du même fournisseur | ✅ | ✅ | ⬜ | T1 | Duplication avec clé recopiée. |
| M-11 | Écran liste/détail, logos locaux, onglets Connexion/Modèles/Avancé | ✅ | ➖ | ⬜ | T1 | CLI : `/providers` (lecture seule). |
| M-12 | Clé masquée, remplacement explicite, validation non restrictive | ✅ | ✅ | ⬜ | T1 | Aucune règle de préfixe ; seuls espaces, contrôles et non-ASCII refusés. |
| M-13 | Test de connexion (résultat sous le bouton) | ✅ | ⬜ | ⬜ | T1 | Résultat sous le bouton ; test par génération seulement si autorisé. |
| M-14 | Import catalogue, recherche, sélection, pagination, ajout manuel | ✅ | ⬜ | ⬜ | T1 | Mise à jour depuis le catalogue (ajoute les modèles manquants désactivés, retire ceux du catalogue qui n'y sont plus, garde le reste et les modèles ajoutés à la main ; refusée si le catalogue est vide), alias affiché dans tous les sélecteurs, préréglages de réflexion connus, niveaux toujours triés du moins élevé au plus élevé (tests). |
| M-15 | Sélecteur fournisseur puis modèle dans le chat | ✅ | 🟡 | ➖ | T1 | CLI : `/model [connexion/]modèle`. |
| M-16 | Raccourcis fournisseur/modèle/mode/réflexion | ✅ | 🟡 | ➖ | T5 | Desktop : Ctrl+Maj+M (mode), Ctrl+Maj+R (réflexion), raccourcis personnalisés enregistrables (Réglages › Raccourcis). CLI : `/shortcut` et Alt+chiffre (les terminaux ne transmettent pas Ctrl+Maj). |
| M-17 | Génération d'images (locale ou distante) | 🟡 | 🟡 | ⬜ | T8 | Distante : compatible OpenAI `/images/generations` et Gemini (réponse image), outil generate_image et atelier (test avec serveur simulé). Locale (diffusion) : non disponible (dépend des modèles locaux, T10). |
| M-18 | Claude API (Anthropic) | ✅ | 🟡 | ⬜ | T5 | Adaptateur natif via le SDK officiel `@anthropic-ai/sdk` : clé de la Claude Console, catalogue `/v1/models` (capacités de réflexion et d'effort par modèle, modèles retirés ignorés), réflexion adaptative résumée et `output_config.effort`, budget de réflexion pour les anciens modèles, outils avec `eager_input_streaming`, images (y compris dans les résultats d'outils), blocs de réflexion renvoyés pendant une boucle d'outils (`block_binding` en `drop_block`), cache automatique (5 min en fin de requête) et cache d'une heure sur les outils, le système et la fin des deux dernières réponses, réflexion des tours précédents renvoyée telle quelle tant que son préfixe est inchangé (empreinte enregistrée avec chaque bloc), refus signalés. Pas de température (refusée par la version d'API `2026-10-21`). Bascule automatique vers un autre modèle en cas de refus (`fallbacks`) : non activée. Vérifié avec un serveur simulé, dans l'application et en tests ; non vérifié contre l'API réelle sur ce poste (pas de clé). CLI : utilisable, configuration dans l'interface desktop. |

## 7. Réflexion, contexte, fiabilité

| ID | Fonctionnalité | D | C | S | T | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Q-01 | Niveaux de réflexion déclarés uniquement, Auto si inconnu, interrupteur simple | ✅ | ✅ | ⬜ | T2 | Table documentée + catalogue OpenRouter + déclaration utilisateur ; interrupteur simple pour Z.ai ; Auto seul si inconnu. |
| Q-02 | Niveau demandé / envoyé / paramètre / repli affichés | ✅ | ✅ | ⬜ | T2 | Pied de réponse (desktop) et ligne de métadonnées (CLI). |
| Q-03 | « Sans réflexion » réel ou incompatibilité signalée | 🟡 | 🟡 | ⬜ | T2 | Chat et Agent : désactivation réelle ou refus explicite (tests). Correcteur en T8. |
| Q-04 | Niveau rejeté retiré jusqu'à réévaluation | ✅ | ✅ | ⬜ | T2 | Niveau refusé mémorisé, retiré des choix jusqu’à « Actualiser les capacités » (test). |
| Q-05 | Fenêtre de contexte / limite de sortie, auto ou personnalisée | ✅ | 🟡 | ⬜ | T2 | Par modèle : catalogue ou valeur personnalisée ; fenêtre et sortie distinctes. CLI : lecture seule. |
| Q-06 | Compteurs API ou estimation signalée, tokens en cache | ✅ | ✅ | ⬜ | T1 | Compteurs API, cache, estimation signalée ; utilisation de la fenêtre de contexte en T2. |
| Q-07 | Compactage manuel/auto, historique original conservé | 🟡 | 🟡 | ⬜ | T2 | Manuel et automatique, historique original conservé, noms des pièces jointes gardés ; résumé demandé à la suite de la conversation quand son cache est valable (résultats d’outils vus par le modèle), sinon résumé de la transcription. |
| Q-08 | Streaming robuste aux fragments | ✅ | ✅ | ⬜ | T1 | Tests : découpage à chaque taille, UTF-8 et CRLF coupés. |
| Q-09 | Retry configurable (transitoires + 400 JSON tronqué ciblé) | ✅ | ✅ | ⬜ | T1 | Tests : 503 puis succès, 400 ordinaire jamais retenté, 400 « JSON tronqué » retenté. |
| Q-10 | Reprise des réponses interrompues, aucun outil rejoué | 🟡 | 🟡 | ⬜ | T3 | Aucun outil rejoué (retry bloqué dès qu’un appel est reçu ; appels interrompus marqués). Reprise automatique d’une réponse coupée : non implémentée. |
| Q-11 | Historique reconstruit après changement de fournisseur | ✅ | ✅ | ⬜ | T2 | Réflexion jamais renvoyée, images retirées pour un modèle sans vision, rôles fusionnés (test). |

## 8. Modes, agents, orchestration

| ID | Fonctionnalité | D | C | S | T | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| A-01 | Mode Chat vs Agent | ✅ | ✅ | ⬜ | T3 | Chat : outils conversationnels seulement ; Agent : outils selon le mode. |
| A-02 | Agent Plan / Proposition / Exécution appliqués par le moteur | ✅ | ✅ | ⬜ | T3 | Filtrage à l’exposition ET à l’exécution (tests : écriture refusée en Plan, proposition en Proposition). |
| A-03 | Sous-agents (auto/forcé/désactivé, budgets, profondeur, parallélisme, rôles, préréglages) | ✅ | 🟡 | ⬜ | T7 | delegate_tasks : conversations enfants exécutées par le moteur normal (outils, autorisations, boucles), mode jamais plus permissif que le parent. Par défaut : même modèle, réflexion, contexte, skills imposés et serveurs MCP que le parent, aucune limite de tours ni de délai, le parent fixe s'il le veut budget, modèle et réflexion par tâche ; profondeur plafonnée à 5. « Personnaliser les réglages » : profondeur 1–3, parallélisme 1–8, budgets imposés qui plafonnent ceux du parent (tests). CLI : `/subagents` (suivi), délégation par le modèle. |
| A-04 | Worktrees Git pour sous-agents | ✅ | ✅ | ⬜ | T7 | Branche `monolith/sub-…` et worktree dédiés, rapport des fichiers modifiés, suppression du worktree (branche conservée) (test). |
| A-05 | Suivi, rapports, annulation propagée, statut terminé/interrompu/budget | ✅ | 🟡 | ⬜ | T7 | Suivi en direct dans la bulle et en graphe (puce « Voir » de la barre latérale : orchestrateur, sous-agents, modèle, activité en cours, tâches confiées et rapports rendus, fil des échanges), ouverture de la conversation du sous-agent, statuts Terminé / Interrompu / Budget épuisé / Erreur / Annulé, annulation du parent propagée (test). |
| A-06 | Questions interactives (unique/multiple/libre/strict, accordéon, navigation) | ✅ | 🟡 | ⬜ | T3 | Desktop : tuiles, unique par défaut, multiple sur demande, texte, réponse libre, accordéon, navigation, annulation. CLI : réponses numérotées, sans retour arrière. |
| A-07 | Propositions d'actions (4 types, clic unique, consigne consultable) | ✅ | 🟡 | ⬜ | T3 | Desktop : boutons, consigne consultable, usage unique (test). CLI : affichage seulement. |
| A-08 | Détection de boucle configurable | ✅ | ✅ | ⬜ | T3 | Seuil, fenêtre, comparaison exacte/équivalente ; arrêter ou poursuivre une fois (test). |

## 9. Skills, MCP, outils

| ID | Fonctionnalité | D | C | S | T | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| K-01 | Skills activables et configurables individuellement | ✅ | 🟡 | ⬜ | T3 | Réglages › Skills ; CLI : réglage partagé, sans commande de bascule. |
| K-02 | Information (date, système, conversation) | ✅ | ✅ | ⬜ | T3 | Catégories date, système, conversation réglables. |
| K-03 | Sources : lister, lire, glob, grep | ✅ | ✅ | ⬜ | T3 | list_files, read_file, glob_files, grep_files dans la portée. |
| K-04 | Création/édition de fichiers, patch multi-fichiers prévisualisé | ✅ | ✅ | ⬜ | T3 | write_file, edit_file, apply_patch atomique avec aperçu (tests). |
| K-05 | Git (état, diff, log, branches, staging, commit, sync) | ✅ | 🟡 | ⬜ | T4 | Outils agent (lecture auto, écriture et réseau soumis aux autorisations, push/pull/fetch = effet réseau) + panneau Git (tests). CLI : outils de l'agent, sans commande `/git` dédiée. |
| K-06 | Index `index.ohm` | ✅ | ✅ | ⬜ | T6 | file_index_create/read/describe/update : JSON portable, exclusions, bornes (10 000 entrées, 16 Mio), empreintes, explications du modèle marquées à revoir si le contenu change, rapprochement à chaque lecture, jamais d'écriture en mode Plan (test). Maintenance immédiate après une écriture d'outil : au prochain accès. |
| K-07 | RAG local/distant | ✅ | ✅ | ⬜ | T6 | Index des ressources (FTS5) + embeddings facultatifs via une connexion compatible OpenAI, fusion des classements, indexation incrémentale annulable (test avec embeddings simulés). |
| K-08 | Terminaux asynchrones | ✅ | 🟡 | ⬜ | T3–T4 | Outils run_command / read_terminal / kill_terminal ; panneau Terminal (sortie en direct, arrêt, commandes lancées par l'utilisateur). CLI : outils de l'agent. |
| K-09 | Scripts Python | 🟡 | 🟡 | ⬜ | T6 | python_info / python_run (Python 3 du poste détecté : py, python3, python ; délai, sortie, code de retour). Aucun Python embarqué ; non testé automatiquement (dépend du poste). |
| K-10 | Recherche web et lecture de pages/API (artefacts, SSRF bloqué) | ✅ | ✅ | ⬜ | T6–T9 | Client HTTP intégré comme la v1 : web_http_request (Smart : réponse enregistrée + aperçu + plan ; Legacy), web_http_search / web_http_read (lecture ciblée), web_http_configure (user-agent, proxy, cookies, redirections, délai, par conversation) ; web_search (DuckDuckGo via ce client, SearXNG, ou aucun moteur) ; adresses privées refusées à chaque saut (tests). |
| K-11 | Navigateur intégré et DOM | ✅ | ➖ | ➖ | T4 | browser_open/read/dom/click/type : monde JS isolé, refus des champs mot de passe. Adresse locale ou privée (localhost, 127.0.0.1, réseau local) : accord de l'utilisateur demandé (une fois ou toujours par hôte et port), jamais d'accès silencieux. **Chrome du poste** (comme la v1, Réglages › Skills › Navigateur) : Chrome DevTools MCP `chrome-devtools-mcp@1.11.0` via npx, profil dédié dans le dossier de données, outils `chrome__*` à la place des outils intégrés, aussi dans le CLI ; disponible en Agent · Proposition comme en Exécution (avec autorisations) ; testé avec un serveur MCP simulé, pas encore avec un vrai Chrome. Parcours visuel. |
| K-12 | Captures d'écran | ✅ | ➖ | ➖ | T4 | Capture du navigateur intégré, de l'écran ou d'une fenêtre, jointe à la conversation et transmise aux modèles avec vision. Skill désactivé par défaut. |
| K-13 | Lire les images et vidéos | ✅ | ➖ | ➖ | T15 | `view_image` et `view_video` (mode Agent, modèles avec vision) : images (PNG, JPEG, GIF, WebP, AVIF, BMP, ICO, SVG rendu en 1024 px) et vidéos (MP4/H.264, WebM, MOV, Ogg) des ressources ou de la conversation, décodées par Chromium dans une fenêtre cachée sans réseau ; zone en pixels d'origine, zoom (×16 au plus), grille graduée, agrandissement sans lissage, planche de 2 à 25 images horodatées ou image à un instant ; formats non lus (HEIC, TIFF, RAW…) refusés avec un message. Vérifié dans l'application (fichiers générés) et en tests avec un rendu simulé. CLI : non disponible (rendu par l'interface de bureau). |
| K-13 | Contrôle applications/souris/clavier | ⬜ | ➖ | ➖ | T11 | |
| K-14 | Vision dédiée | ✅ | ✅ | ⬜ | T8 | Vision de secours, réglée dans Réglages › Skills (image décrite une fois par le modèle de vision de secours, transmise en texte au modèle sans vision, test) ; outil describe_image ; API vision.describe. Distincte de la vision native, automatique pour tout modèle qui accepte les images. |
| K-15 | Générateur d'assets (skill) | ✅ | ✅ | ⬜ | T8 | asset_create / list / read / export : SVG validé (sans script, événement ni lien externe) et pixel art JSON (palette, images, fps), export SVG/PNG (encodeur PNG intégré) (test). |
| K-16 | Mémoire | ✅ | ✅ | ⬜ | T6 | memory_search / read / save / delete ; outils et administration (tests). |
| K-17 | Planification, synthèse, revue de code, conception complète | 🟡 | 🟡 | ⬜ | T3 | Plan : outil update_plan. Synthèse, revue de code et conception : skills d’instructions (sans outil dédié). |
| K-18 | Skills personnalisés `SKILL.md` (global/projet), création/chargement | ✅ | ✅ | ⬜ | T6 | Dossier skills de l'application et `.monolith/skills` / `.claude/skills` des ressources ; liste dans les instructions, load_skill, read_skill_resource, create_skill, activation individuelle (test). |
| K-19 | MCP : gestion, import JSON prévisualisé, connexion, découverte, activation par conversation, `/mcp` | ✅ | ✅ | ⬜ | T6 | stdio et HTTP streamable (session, flux SSE), secrets chiffrés (variables, en-têtes), import `mcpServers`/`servers` avec aperçu, effets déduits des annotations, activation par conversation, `/mcp` (tests stdio et HTTP). Transport SSE historique non pris en charge. |

## 10. Autorisations et isolation

| ID | Fonctionnalité | D | C | S | T | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| G-01 | Politique Refuser tout / Demander / Règles / Automatique / Autoriser tout | ✅ | 🟡 | ⬜ | T3 | Réglages › Autorisations et réglages rapides de la zone de saisie ; CLI : affichage de la politique (`/rules`). Comme la v1 : **Automatique** soumet chaque action non couverte par la lecture automatique à un modèle validateur choisi (sans outils, action traitée comme donnée non fiable) ; seule une réponse JSON « low » liée à l'action par son identifiant autorise, tout le reste (risque moyen/élevé, réponse invalide, délai de 30 s, validateur absent) demande l'accord ; les accords enregistrés ne dispensent pas de l'analyse. **⚠ Autoriser tout** accepte sans analyse, signalé en orange (icône des réglages rapides). Les règles Refuser et Demander s'appliquent toujours (tests). Validateur au choix : **LANCET Nano 0.4.3 local** (comme la v1 : commandes seules, « non signalée » avec score valide pour passer, autres actions selon les règles) ou modèle d'une connexion configurée (toutes les actions). Demande à la première utilisation (télécharger LANCET Nano, modèle spécifique ou annuler). LANCET Nano et son Python autonome (python-build-standalone 3.13.15, numpy 2.2.6, tokenizers 0.22.2, onnxruntime 1.23.2) sont téléchargés à la demande, révision et empreintes épinglées ; testés avec un faux Python et de fausses archives (extraction tar réelle), vrai modèle non téléchargé sur ce poste. |
| G-02 | Accords ponctuels et persistants, règles outil/famille/ressource/projet, conflits | ✅ | 🟡 | ⬜ | T3 | Accords ponctuels, conversation, projet, global ; refus prioritaire puis spécificité (tests). CLI : règles globales `/allow`, `/deny`. |
| G-03 | Historique des décisions | ✅ | ⬜ | ⬜ | T3 | Historique filtrable par conversation (Réglages › Autorisations). |
| G-04 | Fenêtre d'autorisation (action, cible, paramètres, changements) | ✅ | ✅ | ⬜ | T3 | Action, cible, raison, paramètres et diff/commande attendus. |
| G-05 | Bouclier par bulle d'outil + détails | ✅ | 🟡 | ⬜ | T3 | Bouclier coloré + détails (règle, origine, décision, portée). CLI : symbole par ligne d’outil. |
| G-06 | `edit_source` Raw/Formatted, diff ligne/bloc coloré, hors thread UI | ✅ | 🟡 | ⬜ | T3 | Raw/Formatted, diff Myers ligne/bloc, couleurs, avant/après, numéros de ligne ; Web Worker au-delà de 40 000 caractères. CLI : résumé. |
| G-07 | Sandbox (copie, diff, application sélective) | ✅ | ✅ | ⬜ | T7 | Copies privées des ressources, diff par fichier, application sélective avec détection de conflit (forçage explicite), abandon qui rétablit les ressources (test). Isolation des fichiers seulement : pas de conteneur pour les commandes. |

## 11. Contrôle desktop sans curseur

| ID | Fonctionnalité | D | C | S | T | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| X-01 | Windows : Auto / UIA-API / Legacy séparés souris/clavier | ✅ | ➖ | ➖ | T11 | Skills « Contrôle du clavier » et « Contrôle de la souris » (désactivés par défaut), mode réglé séparément pour chacun (Réglages › Skills). UI Automation par l'API COM native (proxys MSAA/Win32 compris), assistant PowerShell sur thread MTA, délais natifs et délai de 10 s par action. desktop_inspect_ui (fenêtres, arbre borné, element_id opaques expirant après 10 min ou réinspection), clavier (type, set_value ; mots de passe jamais lus), souris (invoke, toggle, select, expand/collapse, scroll, scroll_into_view). Fenêtres de Monolith exclues. Vérifié sur une vraie fenêtre Win32 (test automatique sans focus ni curseur). Legacy (curseur, SendKeys) non testé automatiquement : il déplace la vraie souris. |
| X-02 | Repli Legacy désactivé par défaut, conditions propres | ✅ | ➖ | ➖ | T11 | Repli désactivé par défaut ; activé, il n'a lieu qu'en mode Automatique, sur une capacité absente détectée avant toute action, avec une autorisation distincte (règles puis demande). Jamais de relance après un échec d'exécution ou un délai dépassé ; Legacy bloqué 30 s après un délai UI Automation. Un mode fixe n'est jamais contourné ; « Autoriser l'IA à choisir » (actif par défaut) ne vaut qu'en mode Automatique. Accords permanents distincts UI Automation / Legacy (tests). |
| X-03 | Mode réel et raison du repli affichés | ✅ | ➖ | ➖ | T11 | Résultat transmis au modèle et carte de l'outil : mode configuré, mode réel, raison du repli, choix de l'IA (tests). |
| X-04 | Capacités Linux/macOS déclarées | ✅ | ➖ | ➖ | T11 | Hors Windows, les skills Clavier et Souris sont listés indisponibles avec la raison (macOS : non pris en charge dans cette version ; Linux : non disponible) ; Réglages › À propos détaille les capacités réelles par système. Non vérifié sur macOS/Linux (test conditionnel). |

## 12. Mémoire, index, RAG

| ID | Fonctionnalité | D | C | S | T | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Y-01 | Mémoire conversation / projet / générale / utilisateur, versions, provenance | ✅ | ✅ | ⬜ | T6 | Versions conservées à chaque modification, provenance (vous, agent, écriture forcée), visibilité par portée (test). |
| Y-02 | Vue administrative filtrable, triable, paginée | ✅ | 🟡 | ⬜ | T6 | Réglages › Mémoire : recherche plein texte, filtre de portée, tri, pagination, édition, versions, suppression. CLI : `/memory` (liste et recherche). |
| Y-03 | Lecture initiale forcée (bornée) et écriture forcée (désactivées par défaut) | ✅ | ✅ | ⬜ | T6 | Lecture forcée bornée (1–100, 20 par défaut) dans les instructions (test) ; écriture forcée par requête dédiée comptabilisée. |
| Y-04 | Index portable `index.ohm` | ✅ | ✅ | ⬜ | T6 | Voir K-06. |
| Y-05 | RAG : ressources autorisées, embeddings locaux/distants, index périmé, annulable | ✅ | 🟡 | ⬜ | T6 | Ressources de la conversation, fichiers modifiés signalés, annulation. Embeddings : MiniLM multilingue local (comme la v1 : paraphrase-multilingual-MiniLM-L12-v2 quantifié, 384 dimensions, pooling moyen, CPU) ou connexion compatible OpenAI ; seuls les vecteurs du modèle actuel sont comparés. Sans accès à Hugging Face : fichiers du modèle pris sur le poste (vérifiés par empreinte) ou autre modèle ONNX testé avant adoption. Demande à la première activation (télécharger MiniLM, modèle spécifique ou annuler). Différence avec la v1 : modèle téléchargé à la demande (vérifié par SHA-256) au lieu d'être inclus dans l'exécutable ; exécution par un Python autonome dédié. Testé avec un faux Python ; vrai modèle non téléchargé sur ce poste. |

## 13. Panneaux et outils dédiés

| ID | Fonctionnalité | D | C | S | T | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| W-01 | Navigateur : onglets, adresse, navigation, plein écran, DOM, captures, vue mobile, suspension | 🟡 | ➖ | ➖ | T4 | Onglets, adresse/recherche, précédent/suivant, recharger, vue mobile, outils de développement, navigateur système, effacement des données, partition isolée, téléchargements bloqués. Suspension des onglets inactifs : T15 (perf). |
| W-02 | Terminaux multiples par conversation | ⬜ | ⬜ | ⬜ | T4 | |
| W-03 | Explorateur de fichiers + aperçu Raw/Preview | ✅ | ⬜ | ⬜ | T4 | Arborescence dans la portée, recherche par nom et contenu, aperçu rendu/source (Markdown, HTML isolé, SVG, images, code coloré). |
| W-04 | Panneau Git + propositions de modifications | ✅ | ⬜ | ⬜ | T4 | Statut, diff par fichier, indexer/désindexer/annuler (confirmation), commit, branches, historique, fetch/pull/push (confirmation pour push). |
| W-05 | Traducteur et correcteur | ✅ | ⬜ | ⬜ | T8 | Traduire, corriger (diff des corrections), réécrire ; ton et consignes ; modèle au choix ; consommation enregistrée (test). CLI : T12. |
| W-06 | Générateur d'assets (vectoriel, pixel art, animation, exports) | ✅ | ➖ | ➖ | T8 | Atelier et onglet Assets du panneau : aperçu SVG (animations SMIL/CSS) et pixel art animé, import SVG, export SVG et PNG à l'échelle. Pas d'export GIF/vidéo. |
| W-07 | Benchmark | ✅ | ⬜ | ⬜ | T8 | Plusieurs modèles en parallèle par consigne, répétitions, premier token, durée, tok/s, contrôle de réponse attendue, annulation, synthèse (test). |
| W-08 | Détection de contenu IA | 🟡 | ⬜ | ⬜ | T8 | Indicateurs stylistiques (variabilité, richesse lexicale, répétitions) et avis facultatif d'un modèle, présentés comme indicatifs avec avertissement explicite : aucune détection fiable n'est prétendue (test). |

## 14. Statistiques, diagnostics, tâches planifiées

| ID | Fonctionnalité | D | C | S | T | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Z-01 | Registre de consommation (tous types d'appels, exact/estimé/incomplet) | 🟡 | 🟡 | ⬜ | T2 | Chat, nommage et compactage enregistrés (exact/estimé/incomplet) ; `usage.list` ; mémoire, vision et sous-agents à venir. |
| Z-02 | Dashboard (courbes, filtres, export CSV) | ✅ | ⬜ | ⬜ | T9 | Outils › Tableau de bord : période, connexion, usage ; totaux, histogramme par jour, tableaux par modèle et par usage, export CSV (test des agrégats). |
| Z-03 | Diagnostics (logs, CPU/RAM/GPU, backend de rendu, stockage, export expurgé) | ✅ | ⬜ | ⬜ | T9 | Réglages › Avancé : moteur (mémoire, CPU), processus Electron, GPU et moteur de rendu réellement utilisés, stockage, journaux récents, export JSON expurgé (test). |
| Z-04 | Tâches planifiées CRON (fuseau, prochaine échéance, historique) | ✅ | ⬜ | ⬜ | T9 | CRON 5 champs, macros, noms, fuseau IANA (changements d'heure gérés), aperçu des échéances, exécution immédiate, historique, notification ; pendant que l'application est ouverte, sans rattrapage (test). |

## 15. Apparence et réglages

| ID | Fonctionnalité | D | C | S | T | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| S-01 | Navigation recherchable, ordre imposé (Avancé avant Réinitialisation) | ✅ | ⬜ | ⬜ | T1 | Sections non implémentées affichées avec leur tranche, sans réglage factice. |
| S-02 | Clair / sombre / système, thèmes intégrés, Fluent sombre V2 (#1D6FC8) | ✅ | 🟡 | ⬜ | T1 | Desktop : Monolith, Fluent sombre V2, Graphite, Cyberpunk (néon, sombre), Geek (terminal vert, interface en monospace, sombre), Minimaliste (noir et blanc, clair et sombre) ; un thème intégré peut porter sa forme, ses polices et son CSS (audit axe sans violation). CLI : thèmes monolith, fluent, crt-green, crt-amber, neon. |
| S-03 | Palettes personnalisées, couleurs messages, polices, densité, zoom | ✅ | ➖ | ⬜ | T1 | Couleurs des messages, polices (choix proposés ou police installée saisie par son nom), taille, densité, zoom. Thèmes personnalisés : copie d'un thème, 17 couleurs par variante (claire, sombre ou les deux), arrondi, taille du texte de l'interface, transitions, CSS libre ; aperçu en direct et aperçu intégré de la variante modifiée ; export et import JSON ; validés par le moteur (couleurs sans injection, bornes, 30 thèmes). Audit axe de l'éditeur : aucune violation. |
| S-04 | Nom et logo personnalisables (clair/sombre) | ✅ | ➖ | ⬜ | T9 | Réglages › Apparence : nom affiché, logos clair et sombre (data: ≤ 256 Ko, validés par le moteur), barre de titre et titre de fenêtre. |
| S-05 | Animations de fond (désactivées par défaut) | ✅ | ➖ | ➖ | T9 | Dégradé, aurore, particules ; désactivées si le système demande de réduire les animations. |
| S-06 | Avancé : backend GPU, accélération, rafraîchissement, valeurs réellement utilisées | ✅ | ➖ | ➖ | T9 | Accélération, moteur ANGLE, synchronisation verticale (au prochain démarrage) ; valeurs appliquées, statut des fonctions GPU, fréquence de l'écran. |
| S-07 | Notifications (cloche, système, son) | ✅ | ⬜ | ⬜ | T9 | Cloche (non lues, marquer lu, effacer, ouvrir la conversation), notifications système, son synthétisé ; fin de réponse en arrière-plan, tâches planifiées, erreurs (test du service). |
| S-08 | Archivage/suppression/nettoyage automatiques, réinitialisations ciblées | ✅ | ⬜ | ⬜ | T9 | Archivage des conversations inactives, suppression des archivées, nettoyage des pièces jointes orphelines, au démarrage puis chaque jour ou à la demande (test) ; réinitialisations ciblées (T1). |
| S-09 | Annuler restaure l'état initial ; enregistrements immédiats signalés | ✅ | ⬜ | ➖ | T1 | Aperçu en direct, Annuler restaure ; connexions et réinitialisations marquées « enregistré immédiatement ». |
| S-10 | Réglages › Fonctions IA (une carte par fonction d'appoint) | ✅ | ➖ | ➖ | T16 | Modèle de décision, reconnaissance vocale, Contrôle rapide, validateur du mode Automatique, nommage automatique, vision de secours ; anciens emplacements renvoient vers l'onglet. Audit axe : aucune violation. |
| S-11 | Modèle de décision (choix, oui/non, score → probabilités) | ✅ | 🟡 | ⬜ | T16 | Baseten Elephant 9B par l'API Baseten (/v1/systemone, clé chiffrée), serveur local au même format : Ollama 0.35+ (modèle au choix, vérifié avec un vrai Ollama 0.40 et tev1:0.8b / tev1:4b sur CPU) ou serveur Elephant (script Python fourni pour Linux/WSL avec GPU NVIDIA, non testé faute de GPU), ou connexion de chat (JSON). Essai mémorisé, détection NVIDIA. Sert à Auto intelligent, au validateur (seuil de risque) et au Contrôle rapide (tests avec faux serveur Elephant ; essai dans l'application). Non vérifié contre la vraie API Baseten (pas de clé). |
| S-12 | Reconnaissance vocale : dictée et conversation vocale | ✅ | ➖ | ➖ | T16 | Whisper local (tiny, base, small ; faster-whisper CPU int8, fichiers épinglés SHA-256, environnement Python séparé) ou API /audio/transcriptions d'une connexion ; micro audio seul autorisé pour les fenêtres de Monolith ; transcription en direct (phrase validée à chaque pause, aperçu de la phrase en cours avec Whisper local, retranscription de l'ensemble à l'arrêt jusqu'à 45 s) ; conversation vocale : envoi après un silence (bruit de fond suivi en continu), réponse lue à voix haute (S-14). Vérifié : installation réelle de Whisper tiny, dictée et conversation vocale dans l'application avec un faux micro (enregistrement réel) : texte affiché pendant la parole, envoi automatique après le silence, nouvelle écoute. |
| S-14 | Synthèse vocale : réponses lues à voix haute | ✅ | ➖ | ➖ | T16 | Voix du système, Kyutai Pocket TTS sur le poste (français et anglais, CPU, voix CC0 / CC BY 4.0, fichiers épinglés SHA-256, PyTorch CPU dans un environnement séparé, langue de chaque réponse détectée) ou API /audio/speech d'une connexion. Lecture passage par passage (le suivant se prépare pendant la lecture), vitesse sans changer la hauteur, bouton « Écouter » sous chaque réponse, conversation vocale. Vérifié : installation réelle de Pocket TTS par Monolith (52 s), synthèse française et anglaise relue par Whisper, lecture dans l'application ; API testée avec un faux serveur. Voix du système non vérifiées (pas de voix sous Linux sans speech-dispatcher). |
| S-13 | Contrôle rapide (Windows), façon OpenAI Skydive | 🟡 | ➖ | ➖ | T16 | Barre flottante (demande dictée ou écrite, action en cours, étapes, pause annulable avant une action risquée, Échap deux fois pour arrêter), fenêtre principale réduite ; boucle UI Automation → modèle de décision → renfort du modèle de raisonnement ou question à l'utilisateur. Tests avec un faux bureau et un faux Elephant ; pas encore essayé sur un vrai Windows. Reprise en main à la souris non gérée. |

## 16. Plateformes

| ID | Capacité | Windows | Linux | macOS | Notes |
| --- | --- | --- | --- | --- | --- |
| O-01 | Desktop Electron | ✅ dev, portable et zip vérifiés ; installateur NSIS construit | ⬜ non testé | ⬜ planifié | Zip extrait et démarré en mode portable (données à côté de l'exécutable). Installateur NSIS construit mais non installé sur ce poste. macOS : architecture prévue, non construit ni testé. |
| O-02 | CLI | ✅ bundle Node 24 | ⬜ non testé | ⬜ planifié | Exécutable autonome (SEA) reporté avec le CLI : voir cli-todo.md. |
| O-03 | Serveur + service système | ✅ | ✅ | ➖ | Exécutable autonome du serveur (Windows, Linux) ; service systemd ou tâche Windows : voir `docs/SERVER.md`. |
| O-04 | Protection des secrets système | ✅ DPAPI | 🟡 libsecret, non testé | 🟡 Trousseau, non vérifié | |
| O-05 | Contrôle desktop sémantique | ✅ UI Automation (T11) | ⛔ non disponible (déclaré) | ⛔ non pris en charge (déclaré) | Linux AT-SPI et macOS AX non implémentés ; skills affichés indisponibles avec la raison. |
| O-06 | Android (présent en v1) | ➖ | ➖ | ➖ | **Hors périmètre v3** — signalé : la v1 avait une app Flutter Android. |

## 17. Serveur

| ID | Fonctionnalité | S | T | Notes |
| --- | --- | --- | --- | --- |
| V-01 | Admin web, API, temps réel | ✅ | — | `apps/server` : API REST (JSON), WebSocket `/ws`, administration Vue + PrimeVue intégrée à l'exécutable. Tests HTTP + WebSocket (`apps/server/test`) et vérification de l'administration au navigateur (clair, sombre, mobile). API non décrite en OpenAPI. |
| V-02 | Comptes, rôles, espaces, configuration des postes | ✅ | — | Comptes (scrypt, sessions hachées, limitation des tentatives), administrateurs et responsables d'espace, espaces et membres. Configuration par espace et par utilisateur : skills (libre, proposé, imposé), politique et règles d'autorisation, clés, modèles ; appliquée sur le poste, verrouillée si imposée (tests de bout en bout poste ↔ serveur, vérifié dans l'application). |
| V-03 | Fournisseurs partagés, clés côté serveur | ✅ | — | Clés chiffrées (AES-256-GCM, `data/secret.key`), jamais renvoyées ; relais avec contrôle du modèle et relevé des compteurs (OpenAI, Claude, Gemini). Vérifié avec un faux fournisseur, pas contre les API réelles. |
| V-04 | Exécution cloud, files, simultanéité | ⬜ | — | Non fait : l'IA tourne sur les postes. Voir `server-todo.md`. |
| V-05 | Tâches planifiées sans client | ⬜ | — | Non fait (dépend de V-04). |
| V-06 | Conversations à plusieurs en direct, révocation | ✅ | — | Partage depuis le poste propriétaire (l'IA y tourne), participants en direct, auteurs et couleurs, mode @IA, messages en attente si le propriétaire est hors ligne, fin du partage. Tests de bout en bout et vérification à deux instances de l'application. |
| V-07 | Synchronisation serveur → postes | 🟡 | — | Configuration, fournisseurs partagés, base de connaissance, mémoire partagée et conversations à plusieurs. Les conversations personnelles ne sont pas synchronisées (choix). |
| V-08 | Statistiques, audit, message admin | ✅ | — | Compteurs déclarés par les postes (sans contenu) et relevés par le relais, tableau de bord, versions et compatibilité des postes, journal d'audit, message aux utilisateurs. |
| V-09 | Exécutable autonome, service, mises à jour | 🟡 | — | Node SEA Windows et Linux (construit et lancé en CI). Service installé depuis l'administration (page Service) ou en ligne de commande : tâche planifiée Windows (démarrage de la machine ou session) avec superviseur qui relance le serveur, unité systemd sous Linux ; bascule de l'instance lancée à la main vers le service. Tâche Windows testée réellement en CI (création, démarrage, bascule depuis l'administration, arrêt, retrait) ; systemd vérifié par les fichiers et commandes produits, pas sur une vraie machine. Mises à jour GitHub (`server-v*`) et fichier `.update` hors ligne (vérifiées sous Linux). Pas de sauvegarde depuis l'administration. |

## 18. Distribution et validation

| ID | Fonctionnalité | Statut | T | Notes |
| --- | --- | --- | --- | --- |
| B-01 | Scripts de build reproductibles | ✅ | T0→T14 | `npm run gui:build` (dossier de test artifacts/GUI), `npm run dist:win` (zip + installateur NSIS dans release/), `npm run dist:linux` (AppImage, tar.gz, deb : sur Linux ou en CI), `npm run release:prepare` (SHA256SUMS, refus des données utilisateur). Paquets Windows produits et vérifiés localement en T14 ; paquets Linux non produits sur ce poste. |
| B-02 | Workflows GitHub (CI, release manuelle) | 🟡 | T0→T14 | CI (push, PR) : typecheck, tests, build, licences sur Windows et Linux. Release : déclenchement manuel (ou tag `v*`), paquets + SHA256SUMS en artefacts ; release GitHub publiée par défaut comme version normale (pre-release sur option), en brouillon ou absente au choix ; tag créé sur le commit construit, version déjà publiée jamais remplacée. Publication directe vérifiée sur GitHub avec 3.0.0-alpha.40 (alors en pre-release par défaut). |
| B-03 | Paquets Windows/Linux, archives sans données, SHA-256 | 🟡 | T14 | Windows : MonolithHarness-vX-win-x64.zip (portable) et .exe (NSIS, par utilisateur), SHA256SUMS.txt ; contenu du zip contrôlé (aucune base, clé, journal ni profil) et zip démarré en portable. Linux : configuration AppImage/tar.gz/deb prête, produite par le workflow de release (non vérifiée localement). |
| B-04 | Licences des dépendances | ✅ | T0 | `npm run licenses` : 245 paquets embarqués, échec sur licence incompatible (outils de test comme axe-core exclus : non distribués) ; PrimeVue figé en 4.5 MIT. |
| B-05 | Mise à jour vérifiée avec sauvegarde | ✅ | T14 | Réglages › À propos : Désactivée / Signaler (défaut) / Télécharger et installer à la fermeture ; vérification au démarrage puis toutes les 2 h, ou manuelle. Versions GitHub (loicdelaunay/Monolith), brouillons ignorés, préversions si la version courante en est une ; paquet portable Windows avec empreinte `digest` publiée par GitHub, adresse officielle (redirections vérifiées), taille bornée, SHA-256 vérifié au téléchargement puis revérifié par le moteur, l'hôte et l'installateur. Sauvegarde de la base avant installation ; installateur PowerShell : attend la fermeture, conserve data/ et monolith.location.json, garde l'ancienne version (previous), restaure en cas d'échec, relance ; résultat signalé au démarrage suivant (tests : moteur avec faux GitHub, installateur réel sur dossier de test). Installateur NSIS et Linux : signalement seulement. Aucune version n'est encore publiée sur le dépôt : non testé contre GitHub réel. |
| B-06 | Tests unitaires / intégration / parcours / visuels / accessibilité / perf | ✅ | continu | 121 tests (unitaires, intégration, parcours CLI, UI Automation réelle, installateur réel), captures de la fenêtre réelle à chaque tranche, `npm run quality` : audit d'accessibilité et mesures (fenêtre ≈ 1,1 s après le lancement, conversation de 300 messages ouverte en ≈ 0,1 s, tas JS ≈ 51 Mo, sur ce poste). |
