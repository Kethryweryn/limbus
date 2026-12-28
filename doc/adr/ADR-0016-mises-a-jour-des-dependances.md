---
id: ADR-0016
titre: Mises à jour des dépendances par Dependabot, avec délai et majeures bloquées ignorées
statut: accepté
date: 2026-10-27
liens: [ADR-0002]
---

# ADR-0016 : Mises à jour des dépendances par Dependabot

*Rédigé a posteriori, pour la configuration `.github/dependabot.yml` du 2026-10-27.*

## Contexte

Les dépendances n'étaient pas suivies. Fusionner une PR de mise à jour la déploie en production ([ADR-0002](ADR-0002-deploiement-continu.md)). Une version piégée (paquet compromis) est en général retirée du registre en quelques jours.

## Décision

- **npm** : chaque lundi à 06:00 (Europe/Paris).
  - Une PR groupée pour les versions mineures et correctifs (`mineures-et-correctifs`), et une PR par version majeure, à lire avant de fusionner.
  - **Délai de 7 jours** (`cooldown`) avant de proposer une nouvelle version.
  - 10 PR ouvertes au plus. Avec la limite par défaut de 5, les PR de versions majeures bloquaient la PR groupée.
- **GitHub Actions** : chaque mois, en une PR groupée.
- La CI valide chaque PR ; on fusionne en squash.
- **Majeures ignorées**, parce qu'elles dépendent d'une autre dépendance qui n'a pas encore suivi :
  - `h3` : fixé en v1 pour correspondre à Nitro ;
  - `typescript` : typescript-eslint 8 exige une version inférieure à 6.1 ;
  - `@vite-pwa/assets-generator` : `@vite-pwa/nuxt` 1.1 exigeait la version 1 (exclusion retirée le 2026-11-23 : `@vite-pwa/nuxt` 2 accepte la version 2) ;
  - `pinia` et `@pinia/nuxt` : chaque version de l'un exige une majeure précise de l'autre. Une PR qui n'en monte qu'un échoue, on les monte donc ensemble à la main.
- Le motif de chaque exclusion est écrit en commentaire dans le fichier ; une exclusion se retire quand le blocage disparaît.

## Note du 2026-11-20

Quand un avis grave vise un paquet qu'une dépendance épingle à une version exacte, et qu'une version corrigée existe dans la même majeure, on force cette version par `overrides` dans `package.json`, sans attendre la dépendance. Premier cas : `effect` (avis [GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw), corrigé en 3.22.1), que `@prisma/config` épingle en 3.20.0. `effect` ne sert qu'à l'outil Prisma en ligne de commande : il n'est pas dans le serveur en service, mais le déploiement lance cet outil sur le serveur (`prisma generate`, `prisma migrate deploy`) ; les tests d'intégration de la CI jouent les migrations avec la version forcée. Le forçage de `@hono/node-server`, plus ancien, suit la même forme. Un forçage se retire quand la dépendance demande elle-même une version corrigée. L'exemption d'[ADR-0094](ADR-0094-exemptions-de-l-audit.md) reste réservée aux avis sans version corrigée.

## Note du 2026-12-07

Le forçage s'étend à un avis grave dont le seul correctif est dans une autre majeure, quand le paquet ne sert qu'à construire l'application. Premier cas : `tar`, dont la version 7 cumule des avis graves (par exemple [GHSA-mpg7-vg3p-wc3m](https://github.com/advisories/GHSA-mpg7-vg3p-wc3m)) corrigés seulement en 8. `@mapbox/node-pre-gyp`, qu'emploie `@vercel/nft` dans la construction par Nitro, demande `tar` ^7 : on force ^8.1.4. Il n'est pas dans le serveur en service ; la construction de la CI vérifie que tout marche avec la version forcée. Le forçage se retire quand `@mapbox/node-pre-gyp` demande lui-même la version 8. Les avis sur `cross-spawn` et `ws`, corrigés dans la majeure demandée, n'ont demandé qu'une mise à jour du verrou.

## Note du 2026-12-07 (bis)

Le même forçage s'applique aux avis moyens que Dependabot signale, pour fermer ses alertes, quand le paquet ne sert qu'à la construction ou aux outils de développement. Le forçage vise seulement les majeures touchées, pour ne pas casser les dépendants d'une autre majeure : `glob@11` et `glob@13` (`workbox-build`, `@vercel/nft`) passent en ^14.0.6, et `minimatch@10` (`readdir-glob`, `typescript-eslint`) passe en ^11.0.10. `minimatch` 11 a retiré `makeRe`, qu'appelait `eslint-plugin-import-x` 4.17 ; le verrou passe donc à la 4.19, qui ne l'appelle plus. Ces forçages se retirent quand les dépendants demandent eux-mêmes les versions corrigées.

## Note du 2026-12-08

Le forçage de `@hono/node-server` est retiré : plus aucune dépendance ne tire ce paquet, absent du verrou. Un forçage se retire aussi quand le paquet qu'il vise a quitté l'arbre des dépendances.

## Note du 2026-12-21

`magic-string` 1.x est forcée en 1.4.5 (`"magic-string@1": "1.4.5"`). Le verrou de la PR Dependabot 285 gardait la 1.4.5, mais `npm ci` la refusait et réclamait la 1.5.2, publiée le jour même ; `npm install` aurait donc installé une version sans les 7 jours d’attente. Les paquets qui demandent la 0.30 ne sont pas touchés. À retirer une fois la 1.5.x vieille de 7 jours : supprimer la ligne, relancer `npm install` et vérifier `npm ci`.

## Note du 2026-12-28

`mysql2` est forcée en ^3.25.0 pour fermer l’avis grave GHSA-f763-mv98-7rv9 (injection SQL), qui bloquait l’audit de la CI. Prisma la fixe en 3.24.4 et db0 (par @nuxt/fonts) la tire aussi ; Limbus, sur PostgreSQL, ne la charge jamais. La 3.27.0 installée a plus de 7 jours ; sa dépendance `sql-escaper` est gardée en 1.10.5 dans le verrou, la 1.10.6 n’ayant que 3 jours. Cette 1.10.6 corrige pourtant une faille d’échappement (un `--` suivi d’un caractère de suppression n’était pas lu comme un commentaire) : sans conséquence ici, puisque `mysql2` n’est jamais chargée, mais npm garde la 1.10.5 tant qu’elle satisfait ^1.10.0. À la prochaine mise à jour, une fois ses 7 jours passés, la monter avec `npm update sql-escaper`. À retirer quand Prisma demande une `mysql2` corrigée. `postcss-selector-parser` passe en 7.2.1 sans forçage, ce qui ferme l’avis moyen. Le forçage de `magic-string` reste : la 1.5.3, dernière version, n’a pas encore 7 jours.

## Conséquences

- Les correctifs de sécurité arrivent avec 7 jours de retard ; `npm audit` en CI signale entre-temps les vulnérabilités graves des dépendances de production. Depuis [ADR-0094](ADR-0094-exemptions-de-l-audit.md), un avis sans correctif qui ne touche pas le serveur en service peut en être exempté, nommément.
- Les majeures ignorées doivent être revérifiées de temps en temps, puisque Dependabot ne les propose plus.

## Options écartées

- **Renovate** : plus souple (fusion automatique, groupes liés), mais une application de plus à installer et configurer.
- **Fusion automatique des correctifs** : chaque fusion est un déploiement ; on garde un regard humain.
