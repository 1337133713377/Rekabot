<div align="center">

<img src="assets/logo.png" alt="REKA" width="160">

# Bot Discord REKA

Panneau des tarifs, panneau des commandes, détail des offres, liens de paiement Stripe, annonce des paiements et tickets.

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

Dans le salon des commandes, un second panneau présente les commandes du bot pour les membres, avec des boutons qui donnent la même réponse que la commande, en privé : **Tarifs**, **Le logiciel REKA**, **Version**, **Installation**, **Moteurs d'effets**, **Aide**, **Licence** et **Ouvrir un ticket**. Les noms de commande y sont cliquables. Les commandes de l'équipe n'y figurent pas.

Les boutons restent valables après un redémarrage. Au démarrage, le bot met à jour les panneaux existants au lieu d'en publier de nouveaux.

Dans le salon des paiements, le bot annonce chaque paiement Stripe réussi : l'offre, le montant, le membre Discord qui a payé, son nom et son e-mail, son ticket s'il en a un ouvert, et un bouton **Voir dans Stripe**. Voir [Annonce des paiements](#annonce-des-paiements).

Le bot donne un rôle aux membres qui affichent le tag du serveur, et le retire quand ils l'enlèvent. Voir [Rôle de soutien](#rôle-de-soutien).

## 1. Créer le bot sur Discord

1. [Discord Developer Portal](https://discord.com/developers/applications) → **New Application** → nom : `reka`.
2. Onglet **Bot** → **Reset Token** → copie le jeton. Il ne doit jamais être partagé ni publié.
3. Même onglet, *Privileged Gateway Intents* : active **Server Members Intent**. Il sert seulement au [rôle de soutien](#rôle-de-soutien) ; sans lui, le reste du bot marche.

Le logo du dossier `assets` devient l'avatar du bot au premier démarrage s'il n'en a pas.

## 2. Héberger sur bot-hosting.net

1. Crée un déploiement **Node.js** (la version par défaut convient, Node 18 minimum).
2. Onglet **Files** : envoie tout le dossier, sauf `node_modules` et `.env`. L'import depuis GitHub marche aussi.
3. Onglet **Startup** : *Entry file* = `index.js` (valeur par défaut). `npm install` se lance tout seul à chaque démarrage.
4. Onglet **Environment** : ajoute la variable `DISCORD_TOKEN` avec le jeton, et coche **secret**.
5. Démarre. La console affiche le **lien d'invitation** du bot : ouvre-le pour l'ajouter au serveur.

Permissions demandées par le lien : Voir les salons, Envoyer des messages, Intégrer des liens, Joindre des fichiers, Voir les anciens messages, Gérer les salons (pour les tickets), Gérer les rôles (pour le rôle de soutien et `/client`).

## 3. Configurer `config.json`

Pour copier un identifiant : Discord → Paramètres → Avancés → **Mode développeur**, puis clic droit sur le serveur, le salon ou le rôle → **Copier l'identifiant**.

| Clé | Rôle |
|---|---|
| `guildId` | Ton serveur : les commandes n'y sont enregistrées que là, et la console prévient si le bot n'y est pas. Vide : tous les serveurs du bot. |
| `pricesChannelId` | Salon des prix. Le panneau des tarifs y est publié ou mis à jour à chaque démarrage. Vide : utilise `/panneau type:Tarifs`. |
| `commandsChannelId` | Salon des commandes. Le panneau des commandes y est publié ou mis à jour à chaque démarrage. Vide : utilise `/panneau type:Commandes`. |
| `paymentsChannelId` | Salon où chaque paiement réussi est annoncé. Demande la clé Stripe. Vide : pas d'annonce. |
| `clientRoleId` | Rôle donné par `/client` (par exemple « Client »). Vide : `/client` n'existe pas. Le bot a alors besoin de **Gérer les rôles**, et son rôle doit être au-dessus du rôle client. |
| `supportRole` | Rôle donné aux membres qui affichent le tag du serveur : son nom ou son identifiant. Demande `guildId`. Vide : pas de rôle. Voir [Rôle de soutien](#rôle-de-soutien). |
| `tickets.enabled` | `true` pour afficher le bouton **Ouvrir un ticket**. |
| `tickets.categoryId` | Catégorie où créer les tickets. |
| `tickets.staffRoleIds` | Rôles de l'équipe qui voient les tickets, par exemple `["123456789012345678"]`. |
| `offers` | Les offres : nom, prix, prix barré (`regularPrice`), textes, lien Stripe (`paymentUrl`). |
| `pricing.attachDiscordId` | `false` pour ne pas joindre l'identifiant Discord au paiement. |
| `commandsPanel` | Titre et texte du panneau des commandes. |
| `brand.color` | Couleur des encadrés. |

Les textes peuvent s'écrire sur une ligne, ou en liste de lignes. Après une modification, redémarre le bot : les panneaux se mettent à jour tout seuls.

Pour vérifier la configuration sans te connecter à Discord :

```bash
npm run check
```

## Commandes

| Commande | Qui | Effet |
|---|---|---|
| `/tarifs` | Tout le monde | Les offres et leurs boutons, en réponse privée |
| `/reka` | Tout le monde | Présentation de REKA, configuration requise, téléchargement |
| `/version` | Tout le monde | Dernière version de REKA, date, taille, empreinte SHA-256 et téléchargement |
| `/installation` | Tout le monde | Installer REKA en 3 étapes, avec les liens de Voicemeeter et REAPER |
| `/moteurs` | Tout le monde | Les 5 moteurs d'effets, ce qu'ils pilotent et le délai ajouté à la voix |
| `/aide [sujet]` | Tout le monde | Solution à un problème courant (SmartScreen, effets, REAPER, son qui craque, Discord, mises à jour, réglages) |
| `/ticket ouvrir [offre]` | Tout le monde | Ouvre un ticket, comme le bouton du panneau |
| `/ticket fermer` | Auteur du ticket, équipe | Ferme le ticket, après confirmation |
| `/ticket ajouter membre`, `/ticket retirer membre` | Équipe | Donne ou retire l'accès au ticket à une autre personne |
| `/ticket renommer nom` | Équipe | Renomme le ticket (Discord limite à 2 renommages toutes les 10 minutes) |
| `/lien offre [membre]` | Équipe | Envoie dans le salon le lien de paiement d'une offre, au nom du membre (dans un ticket : son auteur) |
| `/paiement [membre] [email]` | Équipe | Vérifie sur Stripe si le membre a payé, et quelle offre (voir plus bas) |
| `/client ajouter membre`, `/client retirer membre` | Équipe | Donne ou retire le rôle client (si `clientRoleId` est rempli) |
| `/stats [periode]` | Gérer le serveur | Tickets ouverts et ventes Stripe par offre sur 7 jours, 30 jours, 12 mois ou depuis le début |
| `/annonce [salon] [mention]` | Gérer le serveur | Ouvre un formulaire (titre, message, image) et publie une annonce aux couleurs de REKA |
| `/diagnostic` | Gérer le serveur | Vérifie les salons des prix, des commandes et des paiements, les tickets, les rôles (équipe, client, soutien) et la clé Stripe, et dit quoi corriger |
| `/panneau [type] [salon]` | Gérer le serveur | Publie le panneau des tarifs (par défaut) ou des commandes, ou met à jour celui qui y est déjà |

`/reka`, `/version`, `/installation`, `/moteurs` et `/aide` répondent en privé ; avec l'option `public`, la réponse s'affiche pour tout le salon, pratique pour répondre à quelqu'un.

L'équipe, ce sont les rôles de `tickets.staffRoleIds` et les membres qui peuvent gérer le serveur, les salons ou les messages. Les commandes de l'équipe sont cachées aux autres membres ; pour changer qui les voit : Paramètres du serveur → **Intégrations** → reka.

Pour qu'une mention de `/annonce` notifie, le bot a besoin de **Mentionner @everyone**, ou le rôle doit être mentionnable.

Les commandes sont enregistrées sur le serveur `guildId` au démarrage. Si elles n'apparaissent pas, regarde la console : un message indique la cause (par exemple un bot invité sans `applications.commands`). Dans Discord, **Ctrl+R** recharge la liste.

### Clé Stripe

L'annonce des paiements, `/paiement` et les ventes de `/stats` demandent une clé Stripe. Elle lit les paiements sans pouvoir rien modifier.

1. Dashboard Stripe → **Développeurs** → **Clés API** → **Créer une clé restreinte**.
2. Donne-lui seulement **Checkout Sessions : lecture** et **Payment Links : lecture**. Laisse vides les limites d'**adresses IP** et d'**ASN** (Autonomous system numbers) : bot-hosting.net n'y figurerait pas, et Stripe refuserait la clé.
3. Sur bot-hosting.net, onglet **Environment** : variable `STRIPE_SECRET_KEY` avec cette clé (`rk_live_…`), cochée **secret**. Colle la clé seule, sans guillemets. Redémarre.
4. La console affiche `Clé Stripe lue : rk_live_…abcd, 107 caractères` : les 4 derniers caractères doivent être ceux de la clé dans Stripe. Si Stripe la refuse, la console et `/diagnostic` disent pourquoi.

Le bot retrouve un paiement par l'identifiant Discord joint au lien de paiement, ou par l'adresse e-mail donnée dans l'option `email`.

### Annonce des paiements

Avec `paymentsChannelId` et la clé Stripe, le bot relit Stripe toutes les 20 secondes et annonce chaque nouveau paiement réussi dans ce salon. Il n'y a pas de webhook à configurer.

- **Réserve ce salon à l'équipe** : les annonces montrent le nom et l'e-mail des acheteurs. `/diagnostic` prévient si tout le monde le voit.
- Le bot a besoin dans ce salon de **Voir le salon**, **Envoyer des messages** et **Intégrer des liens**.
- Au premier démarrage, les paiements déjà faits ne sont pas annoncés.
- Les paiements annoncés sont notés dans `data/paiements.json` : rien n'est annoncé deux fois, et un paiement fait pendant que le bot est éteint est annoncé au redémarrage. Garde ce dossier quand tu mets à jour les fichiers du bot.
- **Membre** indique « Non relié » quand l'acheteur a ouvert le lien de paiement ailleurs que sur Discord : retrouve-le par son e-mail.

## Rôle de soutien

Un membre qui affiche le tag du serveur à côté de son pseudo reçoit le rôle `supportRole` ; il le perd quand il enlève le tag ou affiche celui d'un autre serveur.

1. Developer Portal → ton application → **Bot** → active **Server Members Intent**, puis enregistre.
2. Paramètres du serveur → **Rôles** : donne **Gérer les rôles** au rôle du bot, et place-le **au-dessus** du rôle de soutien.
3. Redémarre le bot. La console affiche `Rôle de soutien actif` ; sinon, elle dit quoi corriger, comme `/diagnostic`.

- Le changement est suivi en direct. Le bot relit aussi tous les membres au démarrage puis toutes les 10 minutes : ce qui a changé pendant un arrêt est rattrapé.
- Le nom du rôle est comparé sans majuscules, accents, espaces ni émojis. Si deux rôles ont le même nom, mets l'identifiant.
- Un rôle donné à la main à un membre sans tag n'est pas retiré. Les membres vus avec le tag sont notés dans `data/soutiens.json` : garde ce dossier quand tu mets à jour les fichiers du bot.

## Tickets

Un ticket par personne. Le salon n'est visible que par son auteur, les rôles de l'équipe et le bot. Ouvert depuis une offre, il indique l'offre concernée. L'auteur ou l'équipe le ferment avec **Fermer le ticket**, après confirmation ; le salon est alors supprimé.

## Fichiers

```
index.js          démarrage et vérification de la config
config.json       offres, liens, textes, salons
assets/           logo et bannière
src/bot.js        connexion et boutons
src/commands.js   commandes
src/stripe.js     lecture des paiements Stripe (/paiement, /stats, annonces)
src/payments.js   annonce des paiements
src/support.js    rôle de soutien (tag du serveur)
src/release.js    dernière version de REKA (/version)
src/diagnostic.js vérifications de /diagnostic
src/views.js      contenu des messages
src/panel.js      publication des panneaux
src/tickets.js    tickets
src/config.js     lecture et vérification de config.json
```

## Licence

© 2026 Regrettable et Zerka. Tous droits réservés. Ce bot n'est pas open source : voir [LICENSE](LICENSE).
