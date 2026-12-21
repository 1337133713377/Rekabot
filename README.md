<div align="center">

<img src="assets/logo.png" alt="REKA" width="160">

# Bot Discord REKA

Panneau des tarifs, détail des offres, liens de paiement Stripe et tickets.

</div>

## Ce que fait le bot

Dans le salon des prix, le bot publie un panneau : la bannière REKA, la liste des offres avec leur prix, et des boutons.

| Bouton | Réponse (visible par la personne seule) |
|---|---|
| **Traitement Micro**, **Traitement Diffusion**, **Bundle Micro + Diffusion** | Détail de l'offre, prix, et bouton **Payer** vers le lien Stripe |
| **Le logiciel REKA** | Présentation, fonctions, configuration requise, téléchargement |
| **Licence** | Ce que la licence de REKA autorise et interdit |
| **Ouvrir un ticket** | Crée un salon privé entre la personne et l'équipe |

Le lien de paiement porte l'identifiant Discord de l'acheteur (`client_reference_id`) : dans le Dashboard Stripe, chaque paiement indique qui l'a fait sur Discord.

Les boutons restent valables après un redémarrage. Au démarrage, le bot met à jour le panneau existant au lieu d'en publier un nouveau.

## 1. Créer le bot sur Discord

1. [Discord Developer Portal](https://discord.com/developers/applications) → **New Application** → nom : `reka`.
2. Onglet **Bot** → **Reset Token** → copie le jeton. Il ne doit jamais être partagé ni publié.
3. Aucun *Privileged Gateway Intent* n'est nécessaire.

Le logo du dossier `assets` devient l'avatar du bot au premier démarrage s'il n'en a pas.

## 2. Héberger sur bot-hosting.net

1. Crée un déploiement **Node.js** (la version par défaut convient, Node 18 minimum).
2. Onglet **Files** : envoie tout le dossier, sauf `node_modules` et `.env`. L'import depuis GitHub marche aussi.
3. Onglet **Startup** : *Entry file* = `index.js` (valeur par défaut). `npm install` se lance tout seul à chaque démarrage.
4. Onglet **Environment** : ajoute la variable `DISCORD_TOKEN` avec le jeton, et coche **secret**.
5. Démarre. La console affiche le **lien d'invitation** du bot : ouvre-le pour l'ajouter au serveur.

Permissions demandées par le lien : Voir les salons, Envoyer des messages, Intégrer des liens, Joindre des fichiers, Voir les anciens messages, Gérer les salons (pour les tickets).

## 3. Configurer `config.json`

Pour copier un identifiant : Discord → Paramètres → Avancés → **Mode développeur**, puis clic droit sur le serveur, le salon ou le rôle → **Copier l'identifiant**.

| Clé | Rôle |
|---|---|
| `guildId` | Ton serveur : `/panneau` n'y est enregistrée que là, et la console prévient si le bot n'y est pas. Vide : tous les serveurs du bot. |
| `pricesChannelId` | Salon des prix. Le panneau y est publié ou mis à jour à chaque démarrage. Vide : utilise `/panneau`. |
| `tickets.enabled` | `true` pour afficher le bouton **Ouvrir un ticket**. |
| `tickets.categoryId` | Catégorie où créer les tickets. |
| `tickets.staffRoleIds` | Rôles de l'équipe qui voient les tickets, par exemple `["123456789012345678"]`. |
| `offers` | Les offres : nom, prix, prix barré (`regularPrice`), textes, lien Stripe (`paymentUrl`). |
| `pricing.attachDiscordId` | `false` pour ne pas joindre l'identifiant Discord au paiement. |
| `brand.color` | Couleur des encadrés. |

Les textes peuvent s'écrire sur une ligne, ou en liste de lignes. Après une modification, redémarre le bot : le panneau se met à jour tout seul.

Pour vérifier la configuration sans te connecter à Discord :

```bash
npm run check
```

## Commande

| Commande | Qui | Effet |
|---|---|---|
| `/panneau [salon]` | Gérer le serveur | Publie le panneau dans le salon, ou met à jour celui qui y est déjà |

La commande est enregistrée sur chaque serveur où se trouve le bot, au démarrage et quand il rejoint un serveur. Seules les personnes avec la permission **Gérer le serveur** la voient. Si elle n'apparaît pas, regarde la console : un message indique la cause (par exemple un bot invité sans `applications.commands`).

## Tickets

Un ticket par personne. Le salon n'est visible que par son auteur, les rôles de l'équipe et le bot. Ouvert depuis une offre, il indique l'offre concernée. L'auteur ou l'équipe le ferment avec **Fermer le ticket**, après confirmation ; le salon est alors supprimé.

## Fichiers

```
index.js          démarrage et vérification de la config
config.json       offres, liens, textes, salons
assets/           logo et bannière
src/bot.js        connexion, commande, boutons
src/views.js      contenu des messages
src/panel.js      publication du panneau
src/tickets.js    tickets
src/config.js     lecture et vérification de config.json
```

## Licence

© 2026 Regrettable et Zerka. Tous droits réservés. Ce bot n'est pas open source : voir [LICENSE](LICENSE).
