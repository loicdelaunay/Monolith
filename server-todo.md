# Serveur Monolith — suite

Le serveur est en place : voir [`docs/SERVER.md`](docs/SERVER.md) (installation, configuration, administration, mises à jour) et la section 17 de [`docs/FEATURE-MATRIX.md`](docs/FEATURE-MATRIX.md).

Choix de conception retenus (2026-12-16) :

- l'IA tourne sur les postes ; une conversation à plusieurs tourne sur le poste de son propriétaire, le serveur relaie et conserve les messages ;
- les clés partagées restent sur le serveur, les postes passent par son relais ;
- la configuration s'applique selon l'espace actif du poste, celle de l'utilisateur par-dessus ;
- la mémoire partagée est publiée directement (après accord de l'utilisateur sur son poste) ;
- base de connaissance commune et par espace ;
- administrateurs et responsables d'espace ;
- les conversations personnelles restent sur les postes ;
- le serveur a ses propres releases (`server-v<version>`), publiées seulement quand une modification le touche ; la compatibilité se vérifie par numéro de protocole ;
- un fichier `.update` déposé à côté du serveur s'installe sur action de l'administrateur ;
- les postes envoient leurs compteurs de consommation (jamais le contenu).

## Reste à faire

| Réf. | Sujet | Notes |
| --- | --- | --- |
| V-04 | Exécution de l'IA sur le serveur | File d'exécution, simultanéité, annulation ; utile aux tâches sans poste et aux conversations dont le propriétaire est hors ligne. |
| V-05 | Tâches planifiées sans poste | Dépend de V-04 (réutiliser `SchedulerService`). |
| V-09 | Service Windows | Aujourd'hui une tâche planifiée au démarrage : pas de relance automatique après un arrêt inattendu (un vrai service demanderait un hôte SCM). |
| V-09 | Sauvegarde et restauration depuis l'administration | Aujourd'hui : copie du dossier `data/` serveur arrêté. |
| V-09 | Mise à jour sous Windows | Remplacement de l'exécutable en cours d'exécution et relance vérifiés sous Linux seulement. |
| — | API décrite en OpenAPI | Les routes sont dans `apps/server/src/app.ts`. |
| — | Base de connaissance : PDF et documents Office | Listés et téléchargeables, contenu non lu par l'IA. |
| — | Conversations à plusieurs : pièces jointes | Restent sur le poste du propriétaire (remplacées par leur nom pour les participants). |
| — | CLI : auteurs dans les conversations à plusieurs | L'interface du CLI n'affiche pas encore le nom des auteurs. |
| — | Administration en anglais | Interface d'administration en français seulement. |
| — | Quotas par utilisateur ou par espace | Consommation mesurée, pas encore plafonnée. |
