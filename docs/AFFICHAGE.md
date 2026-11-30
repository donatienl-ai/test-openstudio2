# Règles d'affichage d'OpenStudio (responsive)

L'espace client doit s'afficher correctement sur **tous les écrans**, du petit téléphone (320 px) au grand écran (1920 px et plus), au doigt comme à la souris. Ces règles sont non négociables : toute nouvelle page ou tout nouveau composant doit les respecter.

## Les 8 règles

| # | Règle | Seuil |
|---|-------|-------|
| R1 | La page ne défile **jamais** horizontalement | largeur de la page = largeur de l'écran |
| R2 | Aucun élément ne sort de l'écran ni de son conteneur | sauf tableau dans un conteneur à défilement horizontal voulu (`.os-tbl`) |
| R3 | Aucun élément ne se superpose à un autre | aucune intersection entre deux blocs du flux normal |
| R4 | Aucun texte n'est coupé | les mots longs passent à la ligne ; une coupure volontaire (`…`) a toujours une infobulle (`title`) |
| R5 | Tout texte est lisible | **12 px minimum** |
| R6 | Chaque bouton visible est réellement cliquable | rien ne le recouvre (pastille flottante, barre collante, fenêtre) |
| R7 | Cibles cliquables assez grandes | **24 px** minimum partout ; **44 px** sur écran tactile ou largeur de téléphone (≤ 760 px) |
| R8 | Un en-tête ne passe jamais sur deux lignes | dès que la navigation ne tient plus sur une ligne, elle devient un menu burger (détection automatique `navFit()`, quelle que soit la largeur : nom d'entreprise long, zoom…) |

## Où elles vivent dans le code

Bloc `RÈGLES D'AFFICHAGE — garde-fous responsive` à la **fin** de la feuille de style d'`index.html` (il doit rester en dernier pour primer sur le reste). Il contient :

- les garde-fous globaux (médias jamais plus larges que leur conteneur, `min-width:0` des enfants de grilles, retour à la ligne des textes longs, 12 px minimum, tailles de cibles, pastille et fenêtres qui ne masquent rien) ;
- les correctifs ciblés issus de l'audit du 30 novembre 2026.

## Bonnes pratiques pour écrire une nouvelle page

1. **Grilles** : `repeat(auto-fill, minmax(min(240px, 100%), 1fr))` — jamais `minmax(240px, 1fr)` seul (déborde quand l'écran est plus étroit que 240 px + marges). Une colonne unique : `minmax(0, 1fr)`, pas `1fr`.
2. **Largeurs fixes** : interdites sur un élément qui vit dans une grille ou une carte. Utiliser `width:100%` + `aspect-ratio`. Ne jamais réutiliser une classe utilitaire de format (`.r169`, `.r11`, `.r916`) hors de l'aperçu du parcours de création : elles fixent une largeur.
3. **Textes** : pas de `white-space:nowrap` sur un texte de longueur variable (titre de vidéo, nom d'entreprise, e-mail) sans `text-overflow:ellipsis` **et** attribut `title`.
4. **Boutons** : au moins 44 px de haut sur mobile ; un lien-bouton isolé (« Tout voir ») au moins 24 px.
5. **Éléments flottants** (`position:fixed`) : prévoir l'espace en bas de page pour qu'ils ne recouvrent jamais le dernier bouton, et les masquer quand une fenêtre ou le menu mobile est ouvert.
6. **Icônes cliquables** : jamais empilées ni superposées.

## Contrôle automatique

`tools/audit-affichage/` ouvre l'espace client dans Chrome avec un faux back-end (données volontairement difficiles : nom d'entreprise très long, titres sans espace, formats 9:16 / 16:9 / 1:1, commandes prêtes, en cours, en erreur), parcourt **25 écrans** (accueil, menu mobile, parcours de création étapes 1 à 4, livraison, Mes émissions, Mes vidéos, Commandes, Factures, Performances, Mon accès, Nos offres, fenêtres Recharge / Monteur / Publier / Modifier) sur **10 largeurs** (320, 360, 390, 414, 751, 768, 1024, 1280, 1440, 1920 px) et vérifie R1 à R8.

```sh
pip install playwright && playwright install chromium   # une fois
tools/audit-affichage/make_media.sh                     # vidéos de test (ffmpeg)
python3 tools/audit-affichage/run.py . /tmp/audit --shots
```

Le rapport (`report.json`) liste chaque défaut avec l'élément concerné ; `--shots` enregistre une capture de chaque écran en défaut. Options : `--w=320,390` (largeurs), `--only=accueil,factures` (écrans). **Objectif : `TOTAL 0` avant chaque mise en ligne.** Ajouter un écran à la liste `STATES` de `run.py` dès qu'une nouvelle page est créée.

Résultat au 30 novembre 2026 : 1 911 défauts avant correction, **0 après**.
