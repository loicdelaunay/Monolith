# Mesures de performances

Chaque mesure indique ses conditions. Elles décrivent la configuration de référence, pas une garantie sur tous les systèmes. Protocole reproductible : `npm run build` puis `npm run quality` ou `npm run perf` (voir plus bas).

## 2026-12-21 — moteur seul, protocole `npm run perf:engine`

Conditions : conteneur Linux (4 cœurs, Node 22), moteur sans interface, faux fournisseur local ; chaque agent lit un fichier d'environ 16 Ko par tour. Le retard est celui de la boucle d'événements du moteur : pendant ce temps, l'application ne reçoit aucune réponse.

| Mesure | Avant (3.0.0-alpha.52) | Après |
| --- | --- | --- |
| 1 agent, 100 outils : durée | 4,9 s | 1,4 s |
| 1 agent, 100 outils : enregistrement des réponses | 2,9 s | 0,03 s |
| 1 agent, 100 outils : retard max | 102 ms | 33 ms |
| 6 agents, 60 outils chacun : durée | 11,2 s | 3,4 s |
| 6 agents, 60 outils chacun : enregistrement | 6,6 s | 0,10 s |
| 6 agents, 60 outils chacun : retard max | 271 ms | 50 ms |
| Sauvegarde d'une base de 600 Mo : retard max | 668 ms | 238 ms |

Ce qui a changé : une réponse en cours est enregistrée élément par élément (table `message_live_parts`), et écrite en entier une seule fois à la fin ; les pièces jointes sont lues sans décoder les réponses ; les recherches de fichiers tournent dans un thread séparé.

Limites : une seule configuration ; `messages.list` renvoie toujours tout le contenu d'une conversation à l'ouverture (65 Mo et environ 0,2 s de blocage pour 2 000 outils).

## 2026-12-05 — longues conversations d'agent, protocole `npm run perf`

Conditions : conteneur Linux (Electron 44.9.3 sous Xvfb, rendu logiciel), bundles de production (`npm run build`), profil isolé créé par `scripts/seed-perf.ts` : une conversation d'agent de 60 échanges et 2 550 appels d'outils (réflexion, outils, Markdown avec code), 400 conversations dans la barre latérale, 6 conversations en génération simultanée sur un faux fournisseur local (900 caractères par seconde chacune). Fenêtre 1280 × 820. Une « tâche longue » est un blocage du thread d'interface de plus de 50 ms. Les valeurs absolues dépendent de la machine : c'est l'écart avant/après, mesuré avec le même script, qui compte.

| Mesure | Avant (3.0.0-alpha.38) | Après |
| --- | --- | --- |
| Ouverture de la conversation (clic → messages affichés) | 1 481 ms, pire blocage 1 226 ms | 218 ms, pire blocage 82 ms |
| Nœuds DOM après ouverture | 36 697 | 10 795 |
| Tas JavaScript de l'interface | 125 Mo | 30 Mo |
| Remontée dans la conversation (chargement des messages précédents) | 1 blocage de 1 074 ms | 2 blocages, pire 67 ms |
| Tour d'agent en direct (120 outils), 6 conversations en génération | 7 tâches longues, 747 ms bloqués, retard max 508 ms | 0 tâche longue, retard max 25 ms |
| Long bloc de code en cours d'écriture (`PERF_TOOL_ROUNDS=0 PERF_ANSWER=code`) | 8 images/s, 102 tâches longues, retard max 5,3 s | 60 images/s, 0 tâche longue |
| Changement de conversation pendant la génération | 753 ms, blocage 373 ms | 149 ms, blocage 64 ms |
| Réflexion affichée dépliée (`PERF_DISPLAY=expanded`) : ouverture | 1 465 ms | 279 ms |

Ce qui a changé : les cartes d'outils ne sont créées qu'à l'ouverture de leur bloc et à l'approche de l'écran ; le suivi du défilement ne force plus de calcul de mise en page ; la barre latérale lit un index des conversations au lieu de les parcourir toutes pour chaque ligne ; la coloration syntaxique est calculée dans un Web Worker ; un bloc de code en cours d'écriture ne reçoit que ses nouvelles lignes.

Limites : une seule configuration, sans carte graphique ; faux fournisseur à débit constant ; le moteur (processus séparé) et le processus principal ne sont pas mesurés ; `messages.list` renvoie encore tous les messages d'une conversation à l'ouverture (seul leur affichage est fait par blocs).

## 2026-10-27 — 3.0.0-alpha.12, protocole `npm run quality`

Conditions : Windows 11 Pro 26200, RTX 3090, 64 Go ; bundles de production (`npm run build`) lancés par Electron, profil de démonstration neuf avec une conversation de 300 messages (Markdown, code, tableaux), thème sombre, fenêtre 1600 × 1028. Trois exécutions consécutives.

| Mesure | Valeur | Remarques |
| --- | --- | --- |
| Lancement → début du chargement de la fenêtre | 1,05 à 1,07 s | Depuis le lancement de la commande (`npx electron`, démarrage du moteur compris). |
| DOM prêt (depuis le début du chargement) | 87 à 95 ms | |
| Ouverture de la conversation de 300 messages | 94 à 128 ms | Clic → messages affichés (2 images) ; 80 messages rendus (fenêtrage). |
| Tas JavaScript de l'interface | 51 à 54 Mo | Après l'ouverture de la conversation et des réglages. |
| Nœuds DOM | ≈ 3 100 | |

Limites : une seule configuration ; pas de mesure du défilement continu ni de comparaison Linux ; le tas JS n'inclut ni le moteur ni le processus principal.

## 2026-10-27 — 3.0.0-alpha.1, build Windows empaqueté

Conditions : Windows 11 Pro 26200, build `electron-builder --win dir` (Electron 44.9.3), profil vide dans un dossier temporaire, fenêtre affichée sans interaction, thème sombre système. Mesure par `Get-Process` (temps CPU cumulé et mémoire) sur les 5 processus de l'application, après 8 s de stabilisation.

| Mesure | Valeur | Remarques |
| --- | --- | --- |
| CPU au repos sur 20 s | 0,000 s cumulés | Résolution de l'horloge des processus Windows ≈ 15 ms : aucun réveil mesurable. Aucune boucle d'attente, aucun minuteur périodique. |
| Mémoire de travail totale | ≈ 405 Mo | Principal, rendu, GPU, service réseau et moteur (`utilityProcess`). |
| Mémoire privée totale | ≈ 229 Mo | |

Limites : pas encore de mesure du temps de démarrage instrumentée, du défilement de longues conversations (virtualisation prévue en T2) ni de comparaison Linux. Le bundle principal de l'interface (≈ 1,6 Mo) n'est pas encore découpé ; les grammaires de coloration sont chargées à la demande.
