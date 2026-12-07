# Slidev Workspace New Version

Interface web unifiée pour gérer et consulter toutes vos présentations [Slidev](https://sli.dev), déployée via Docker et auto-synchronisée depuis un dépôt GitHub.

> Fork de [leochiu-a/slidev-workspace](https://github.com/leochiu-a/slidev-workspace) avec support Docker, recherche plein-texte, tags, mode présentateur et export PDF/PPTX.

## Fonctionnalités

- **Indexation automatique** — découverte récursive de toutes les présentations dans le repo
- **Recherche plein-texte** — recherche dans les titres, descriptions, auteurs et contenu markdown
- **Tags & filtres** — ajoutez des tags dans le frontmatter de vos slides, filtrez par tag dans la sidebar
- **Mode présentateur** — bouton dédié sur chaque carte pour ouvrir la vue présentateur Slidev
- **Export PDF/PPTX** — génération automatique au démarrage, téléchargement depuis l'interface
- **Synchronisation GitHub** — `git pull` toutes les 30 secondes, rebuild incrémental des slides modifiées
- **Présenter sur deux appareils** — présentateur sur tablette, affichage sur PC, synchronisés en direct
- **Export HTML interactif** — un seul fichier `.html` autonome et hors-ligne, avec navigation, clics et composants Vue
- **Import de decks (.zip)** — import depuis l'interface web, validé selon le template Couche 8, stocké dans un volume séparé
- **Reverse proxy ready** — `BASE_URL` configurable pour un déploiement derrière Nginx/Traefik

---

## Déploiement rapide

### 1. Copier le fichier de configuration

```bash
cp .env.example .env
```

Renseigner les variables dans `.env` :

```env
GITHUB_REPO=votre-username/votre-repo-slides
GITHUB_PATH=                          # sous-dossier optionnel dans le repo
GITHUB_PAT=ghp_xxxxxxxxxxxxxxxxxxxx   # token PAT avec accès lecture repo
BASE_URL=/                            # / en accès direct, /slides/ derrière un proxy
SLIDES_TITLE=Mes Présentations
```

### 2. Lancer le container

```bash
docker compose up -d
```

L'interface est disponible sur **http://localhost:8084**.

Au premier démarrage, le container :

1. Clone votre repo de slides
2. Installe les dépendances de chaque présentation
3. Build toutes les slides en statique
4. Génère les exports PDF/PPTX
5. Démarre Nginx sur le port 8084

> Le premier démarrage peut prendre plusieurs minutes selon le nombre de slides.

---

## Structure attendue du repo de slides

Chaque présentation doit être un projet Slidev indépendant dans son propre dossier :

```
mon-repo-slides/
├── presentation-1/
│   ├── slides.md
│   ├── package.json       # doit avoir un script "build": "slidev build"
│   └── ...
├── presentation-2/
│   ├── slides.md
│   ├── package.json
│   └── ...
└── ...
```

### Ajouter des tags à une présentation

Dans le frontmatter de `slides.md` :

```yaml
---
title: Ma Présentation
author: Lucas Joblin
date: 2025-06-01
tags:
  - frontend
  - architecture
  - design
---
```

---

## Présenter sur deux appareils (tablette + PC)

Le menu **Présenter** d'une présentation propose :

- **Sur cet appareil (2 onglets)** — comportement classique : affichage + présentateur dans le même navigateur ;
- **Affichage ici, présentateur sur un autre appareil** — ouvre l'affichage sur le PC ; scannez le **QR code** (ou copiez
  le lien) avec la tablette pour ouvrir le mode présentateur.

La tablette pilote : changement de slide, clics `v-click`, chronomètre et dessins sont reproduits en direct sur le PC.

**Les interactions avec les composants des slides sont aussi reproduites** : un clic sur un bouton, un onglet, une
tuile, un risque dans une matrice, une saisie dans un champ de recherche, une case cochée ou le défilement d'un tableau
dans le présentateur se rejoue à l'identique sur l'affichage. Cela marche pour **tous les decks, sans les modifier** :
le présentateur et l'affichage affichent les mêmes composants, et le client de synchronisation rejoue chaque
interaction sur le même élément de la même slide.

Un appareil qui se connecte en cours de route arrive directement sur la slide courante, **avec l'état des composants**.

Limites : le survol, le glisser-déposer et les composants qui dépendent du hasard ou de l'heure ne sont pas
synchronisés. Deux attributs optionnels pour les auteurs de decks :

- `data-sync-id="identifiant"` sur un élément cliquable : identifiant stable (utile pour une liste dont l'ordre change) ;
- `data-sync="off"` : exclure un élément (et son contenu) de la synchronisation.

Fonctionnement : chaque deck est construit avec un petit client de synchronisation (dans une copie temporaire, le
dossier du deck n'est jamais modifié), relié au serveur du conteneur par WebSocket (`/api/sync`). Désactivable avec
`SLIDES_SYNC=false` (retour au build Slidev standard). L'export « HTML interactif » n'est pas concerné (pas de serveur).

> ⚠️ Le reverse proxy devant le conteneur doit laisser passer les **WebSockets** :
>
> ```nginx
> location /slides/ {
>     proxy_pass http://localhost:8084/;
>     proxy_http_version 1.1;
>     proxy_set_header Upgrade $http_upgrade;
>     proxy_set_header Connection "upgrade";
>     proxy_read_timeout 3600s;
> }
> ```
>
> Pas d'authentification : toute personne qui a le lien du présentateur peut piloter la présentation.

---

## Export « HTML interactif » (fichier autonome)

Dans le menu **Export** d'une présentation, **« HTML interactif (hors-ligne) »** génère un **unique fichier `.html`**
à partager (mail, clé USB, Teams…). Il s'ouvre par double-clic dans n'importe quel navigateur, **sans serveur ni
connexion internet**, et garde tout ce que le PDF perd : navigation (flèches, espace, vue d'ensemble `o`),
animations `v-click`, composants Vue interactifs, données `data/*.js|json`, layouts personnalisés.

- Le fichier est **reconstruit à chaque clic** (≈ 20 s à 1 min selon le deck) : il reflète toujours la dernière version.
- Tout est intégré : JS, CSS, images de `public/`, et les polices Google (sous-ensembles latin / latin-ext).
- Taille typique : 2 à 10 Mo selon les images.
- Limites : ce qui vient d'internet dans les slides (iframes, images distantes, appels d'API, `background: random`)
  reste en ligne. Le mode présentateur et la synchronisation entre onglets ne sont pas garantis hors serveur.

---

## Importer un deck depuis l'interface (.zip)

Le bouton **« Importer un deck »** (en haut à droite) permet d'ajouter une présentation sans passer par GitHub.
Les decks importés sont stockés dans le volume Docker **`uploads-data`** (`/workspace/uploads`), séparé du clone
GitHub (`slides-data`) : le `git pull` ne les touche jamais et ils survivent aux redémarrages.

Le zip est validé avant d'être accepté (règles du template Couche 8, `slide/HOW_TO_USE.md`) :

| Règle                                                                                                     | Bloquant         |
| --------------------------------------------------------------------------------------------------------- | ---------------- |
| `slides.md`, `package.json`, `pnpm-lock.yaml` à la racine du zip (ou dans un unique dossier racine)       | ✅               |
| `@slidev/cli` épinglé sur `52.14.2`, `@slidev/theme-seriph` en version exacte (pas de `latest`, `^`, `~`) | ✅               |
| script `build` = `slidev build slides.md`, aucun script d'installation (`postinstall`, `prepare`…)        | ✅               |
| `name` du `package.json` unique parmi tous les decks                                                      | ✅               |
| frontmatter de `slides.md` avec `theme` et `title`                                                        | ✅               |
| aucun asset référencé hors du deck (`../`)                                                                | ✅               |
| images référencées en `/fichier.ext` présentes dans `public/`                                             | ⚠️ avertissement |

Limites : 100 Mo pour le zip, 200 Mo décompressé, 2000 fichiers. `node_modules/`, `dist/`, `.git/` et `__MACOSX/` sont ignorés.

Après validation, le deck est construit en arrière-plan (installation des dépendances, build, exports PDF/PPTX) puis
apparaît dans la liste avec le badge **« Importé »**. Un deck importé peut être supprimé depuis sa carte (icône corbeille) ;
le nom du deck (= son URL `…/<nom>/`) ne doit pas déjà exister, ni dans le repo GitHub ni parmi les imports.

> ⚠️ L'API d'import n'a **pas d'authentification** : un deck importé exécute `pnpm install` et `slidev build` dans le
> conteneur. Protégez l'accès à l'interface (au minimum `/api/slides/upload`) au niveau de votre reverse proxy.

---

## Variables d'environnement

| Variable       | Requis | Défaut               | Description                                       |
| -------------- | ------ | -------------------- | ------------------------------------------------- |
| `GITHUB_REPO`  | ✅     | —                    | Repo GitHub (`username/repo`)                     |
| `GITHUB_PAT`   | ✅     | —                    | Personal Access Token (scope `repo`)              |
| `GITHUB_PATH`  | ❌     | racine               | Sous-dossier dans le repo                         |
| `BASE_URL`     | ❌     | `/`                  | Chemin de base (ex: `/slides/`)                   |
| `SLIDES_TITLE` | ❌     | `Mes Présentations`  | Titre affiché dans la sidebar                     |
| `SLIDES_SYNC`  | ❌     | `true`               | Synchro présentateur ↔ affichage entre appareils |
| `UPLOADS_DIR`  | ❌     | `/workspace/uploads` | Dossier des decks importés (.zip)                 |

---

## Déploiement derrière un reverse proxy

Définir `BASE_URL=/slides/` dans `.env` (ou directement dans le `docker-compose.yml` sur Portainer).

Exemple de configuration Nginx côté hôte :

```nginx
location /slides/ {
    proxy_pass http://localhost:8084/slides/;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
}
```

Aucune configuration supplémentaire n'est nécessaire dans le container — Nginx est déjà configuré pour le sous-chemin.

---

## Image Docker

L'image est publiée automatiquement sur GitHub Container Registry à chaque push sur `main` ou `dev` :

```
ghcr.io/joblinours/slidev-workspace:latest   # branche main
ghcr.io/joblinours/slidev-workspace:dev      # branche dev
ghcr.io/joblinours/slidev-workspace:sha-abc123
```

Pour forcer le pull de la dernière version :

```bash
docker compose pull && docker compose up -d
```

---

## Développement local

```bash
# Installer les dépendances
pnpm install

# Builder le package
pnpm build

# Lancer les tests
pnpm test
```

---

## Licence

MIT — basé sur [leochiu-a/slidev-workspace](https://github.com/leochiu-a/slidev-workspace)
