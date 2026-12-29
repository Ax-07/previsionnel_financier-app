# Prévisionnel financier

**Application métier · Modélisation de données · Moteur de calcul TypeScript**

Application web de construction et de simulation de dossiers prévisionnels. L'objectif est de structurer les hypothèses d'activité et de financement, puis de produire des résultats cohérents au travers d'un moteur de calcul documenté et testable.

## Fonctionnalités

- Dossiers et hypothèses (commune, pessimiste, réaliste, optimiste).
- Saisie des activités, charges, personnel, investissements et financement.
- Calculs de compte de résultat, bilan, BFR, trésorerie et TVA.
- Scénarios, séries temporelles et calendriers d'exercice.
- Interface responsive, tableaux et édition de documents.
- Tests de règles métier et de cohérence du pipeline.

## Architecture

```mermaid
flowchart TD
    U[Interface Next.js et React] --> H[Hypothèses et scénarios]
    H --> P[Modèles Prisma et PostgreSQL]
    H --> F[Pipeline de calcul financier]
    F --> R[Résultats et tableaux]
    R --> U
    T[Tests Vitest] --> F
```

| Couche | Technologies |
| --- | --- |
| Interface | Next.js 16, React 19, TypeScript, Tailwind CSS, shadcn/ui |
| Données | PostgreSQL, Prisma, migrations versionnées |
| Métier | Pipeline de calcul, hypothèses, séries financières |
| Qualité | Vitest, ESLint, documentation des règles |

## Installation locale

Prérequis : Node.js compatible avec les dépendances du projet, pnpm et une base PostgreSQL de développement.

```bash
git clone https://github.com/Ax-07/previsionnel_financier-app.git
cd previsionnel_financier-app
pnpm install
```

Créer un fichier `.env` local avec une variable `DATABASE_URL` pointant vers une base dédiée au développement. Ne jamais utiliser une base de production.

```bash
pnpm exec prisma generate --schema=./prisma
pnpm exec prisma migrate dev --schema=./prisma
pnpm dev
```

Ouvrir http://localhost:3000. Adapter les paramètres d'environnement aux fonctionnalités utilisées.

## Tests et code source

```bash
pnpm test
pnpm lint
```

- [Modèles Prisma](prisma/model)
- [Règles de calcul documentées](src/lib/finance/REGLES_CALCUL_FINANCE.md)
- [Pipeline de calcul](src/lib/finance/pipeline/build.ts)
- [Tests du moteur financier](src/lib/finance/__tests__)
- [Configuration du projet](package.json)

## État et limites

Application métier en développement. Les règles et calculs documentés constituent le périmètre technique du projet, pas une certification comptable ou fiscale. Les résultats doivent être contrôlés avant usage professionnel. Utiliser uniquement des données fictives lors des démonstrations publiques.
