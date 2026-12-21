'use strict';

const {
  InteractionContextType,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { POSTABLE, PANELS, publishPanel, missingPermissions } = require('./panel');
const views = require('./views');
const tickets = require('./tickets');
const { findPayments, salesStats, explainStripeError, StripeError } = require('./stripe');
const { latestVersion } = require('./release');
const { runDiagnostic } = require('./diagnostic');
const log = require('./log');

const EPHEMERAL = { flags: MessageFlags.Ephemeral };
const ANNOUNCE_PREFIX = 'reka:annonce:';

// Commandes de l'équipe : cachées par défaut aux membres sans « Gérer les messages ».
// Commandes d'administration : cachées sans « Gérer le serveur ».
// Un admin peut changer qui les voit : Paramètres du serveur → Intégrations → reka.
const STAFF = PermissionFlagsBits.ManageMessages;
const ADMIN = PermissionFlagsBits.ManageGuild;

const PERIODS = {
  '7j': { label: '7 derniers jours', days: 7 },
  '30j': { label: '30 derniers jours', days: 30 },
  '12m': { label: '12 derniers mois', days: 365 },
  tout: { label: 'depuis le début', days: null },
};

/** Les commandes, construites depuis la config (offres, sujets d'aide, options activées). */
function buildCommands(config, { stripeEnabled }) {
  const offerChoices = config.offers.slice(0, 25).map((offer) => ({ name: offer.name, value: offer.id }));
  const command = (name, description) =>
    new SlashCommandBuilder().setName(name).setDescription(description).setContexts(InteractionContextType.Guild);
  const withPublic = (builder) =>
    builder.addBooleanOption((option) =>
      option.setName('public').setDescription('Afficher la réponse pour tout le salon (par défaut : pour toi seul)'),
    );

  const list = [
    command('tarifs', 'Les offres REKA, leurs prix et leurs liens de paiement.'),
    withPublic(command('reka', 'Présentation de REKA, configuration requise et téléchargement.')),
  ];
  if (config.links.versionInfo) {
    list.push(withPublic(command('version', 'Dernière version de REKA, sa date et son lien de téléchargement.')));
  }
  if (config.install.steps.length) list.push(withPublic(command('installation', 'Installer REKA en 3 étapes.')));
  if (config.engines.list.length) {
    list.push(withPublic(command('moteurs', "Les moteurs d'effets de REKA et ce qu'ils permettent.")));
  }
  if (config.help.length) {
    list.push(
      withPublic(
        command('aide', 'Solutions aux problèmes courants avec REKA.').addStringOption((option) =>
          option
            .setName('sujet')
            .setDescription('Le problème (vide : tous les sujets)')
            .addChoices(...config.help.map((topic) => ({ name: topic.title, value: topic.id }))),
        ),
      ),
    );
  }

  if (config.tickets.enabled) {
    list.push(
      command('ticket', "Tickets avec l'équipe REKA.")
        .addSubcommand((sub) =>
          sub
            .setName('ouvrir')
            .setDescription("Ouvre un ticket avec l'équipe.")
            .addStringOption((option) => option.setName('offre').setDescription('Offre concernée').addChoices(...offerChoices)),
        )
        .addSubcommand((sub) => sub.setName('fermer').setDescription('Ferme ce ticket.'))
        .addSubcommand((sub) =>
          sub
            .setName('ajouter')
            .setDescription('Équipe : donne accès à ce ticket à une personne.')
            .addUserOption((option) => option.setName('membre').setDescription('Personne à ajouter').setRequired(true)),
        )
        .addSubcommand((sub) =>
          sub
            .setName('retirer')
            .setDescription("Équipe : retire l'accès à ce ticket à une personne.")
            .addUserOption((option) => option.setName('membre').setDescription('Personne à retirer').setRequired(true)),
        )
        .addSubcommand((sub) =>
          sub
            .setName('renommer')
            .setDescription('Équipe : renomme ce ticket.')
            .addStringOption((option) =>
              option.setName('nom').setDescription('Nouveau nom du salon').setRequired(true).setMaxLength(100),
            ),
        ),
    );
  }

  list.push(
    command('lien', "Équipe : envoie le lien de paiement d'une offre à un membre.")
      .addStringOption((option) =>
        option.setName('offre').setDescription('Offre à payer').setRequired(true).addChoices(...offerChoices),
      )
      .addUserOption((option) => option.setName('membre').setDescription('Acheteur (par défaut, dans un ticket : son auteur)'))
      .setDefaultMemberPermissions(STAFF),
  );

  if (stripeEnabled) {
    list.push(
      command('paiement', 'Équipe : vérifie sur Stripe si un membre a payé.')
        .addUserOption((option) => option.setName('membre').setDescription('Membre (par défaut, dans un ticket : son auteur)'))
        .addStringOption((option) => option.setName('email').setDescription('Adresse e-mail utilisée au paiement'))
        .setDefaultMemberPermissions(STAFF),
    );
  }

  if (config.clientRoleId) {
    const member = (option) => option.setName('membre').setDescription('Membre').setRequired(true);
    list.push(
      command('client', 'Équipe : donne ou retire le rôle client.')
        .addSubcommand((sub) => sub.setName('ajouter').setDescription('Donne le rôle client.').addUserOption(member))
        .addSubcommand((sub) => sub.setName('retirer').setDescription('Retire le rôle client.').addUserOption(member))
        .setDefaultMemberPermissions(STAFF),
    );
  }

  list.push(
    command('stats', 'Admin : tickets ouverts et ventes Stripe sur une période.')
      .addStringOption((option) =>
        option
          .setName('periode')
          .setDescription('Période (par défaut : 30 derniers jours)')
          .addChoices(...Object.entries(PERIODS).map(([value, { label }]) => ({ name: label, value }))),
      )
      .setDefaultMemberPermissions(ADMIN),
    command('annonce', 'Admin : publie une annonce aux couleurs de REKA.')
      .addChannelOption((option) =>
        option.setName('salon').setDescription('Salon de l\'annonce (par défaut : ce salon)').addChannelTypes(...POSTABLE),
      )
      .addRoleOption((option) => option.setName('mention').setDescription('Rôle à mentionner (facultatif)'))
      .setDefaultMemberPermissions(ADMIN),
    command('diagnostic', 'Admin : vérifie la configuration du bot sur ce serveur.').setDefaultMemberPermissions(ADMIN),
    command('panneau', 'Admin : publie ou met à jour un panneau (tarifs ou commandes).')
      .addStringOption((option) =>
        option
          .setName('type')
          .setDescription('Panneau à publier (par défaut : tarifs)')
          .addChoices({ name: 'Tarifs', value: 'prix' }, { name: 'Commandes', value: 'commandes' }),
      )
      .addChannelOption((option) =>
        option
          .setName('salon')
          .setDescription('Salon où publier le panneau (par défaut : ce salon)')
          .addChannelTypes(...POSTABLE),
      )
      .setDefaultMemberPermissions(ADMIN),
  );

  return list;
}

/* ------------------------------------------------------------ panneaux */

// Commandes des membres affichées sur le panneau des commandes, par thème.
const DIRECTORY = [
  { name: 'Découvrir REKA', commands: ['reka', 'version', 'installation', 'moteurs'] },
  { name: 'Tarifs et aide', commands: ['tarifs', 'aide'] },
  { name: 'Tickets', commands: ['ticket ouvrir', 'ticket fermer'] },
];
const DIRECTORY_TEXT = { 'ticket fermer': 'Ferme ton ticket, depuis son salon.' };

/**
 * Les groupes de commandes du panneau. Une commande enregistrée sur le serveur
 * s'affiche en mention cliquable ; sinon, en texte.
 */
function commandsDirectory(config, guild) {
  const built = new Map(buildCommands(config, { stripeEnabled: false }).map((command) => [command.name, command.toJSON()]));
  return DIRECTORY.map((group) => ({
    name: group.name,
    lines: group.commands
      .map((full) => {
        const [name, sub] = full.split(' ');
        const data = built.get(name);
        if (!data) return null;
        const description = DIRECTORY_TEXT[full] ?? (sub ? data.options?.find((o) => o.name === sub)?.description : data.description);
        if (!description) return null;
        const id = guild?.commands.cache.find((registered) => registered.name === name)?.id;
        return { mention: id ? `</${full}:${id}>` : `\`/${full}\``, description };
      })
      .filter(Boolean),
  }));
}

/** Contenu d'un panneau : « prix » (tarifs) ou « commandes ». */
function panelPayload(kind, config, guild) {
  return kind === 'commandes' ? views.commandsPanelMessage(config, commandsDirectory(config, guild)) : views.panelMessage(config);
}

/** Réponses d'information partagées par les commandes et les boutons du panneau des commandes. */
async function infoView(name, config, context) {
  switch (name) {
    case 'tarifs':
      return views.pricesView(config, context);
    case 'version': {
      let info = null;
      try {
        info = await latestVersion(config.links.versionInfo);
      } catch (err) {
        log.warn(`Version de REKA illisible : ${err.message}`);
      }
      return views.versionView(config, { info, logoUrl: context.logoUrl });
    }
    case 'installation':
      return views.installView(config, context);
    case 'moteurs':
      return views.enginesView(config, context);
    case 'aide':
      return views.helpView(config, { logoUrl: context.logoUrl });
    default:
      return null;
  }
}

/* ------------------------------------------------------------------ outils */

/** Membre visé : l'option « membre », sinon l'auteur du ticket où la commande est lancée. */
function targetUserId(interaction) {
  return interaction.options.getUser('membre')?.id ?? tickets.ticketOwner(interaction.channel);
}

async function staffOnly(interaction, config) {
  if (tickets.isStaff(interaction, config)) return true;
  await interaction.reply({ ...EPHEMERAL, content: "Réservé à l'équipe." });
  return false;
}

async function adminOnly(interaction) {
  if (interaction.memberPermissions?.has(ADMIN)) return true;
  await interaction.reply({ ...EPHEMERAL, content: 'Réservé aux personnes qui peuvent gérer le serveur.' });
  return false;
}

/** Réponse privée, ou visible par tout le salon avec l'option « public ». */
function replyView(interaction, view) {
  const visible = interaction.options.getBoolean('public') ?? false;
  return interaction.reply(visible ? view : { ...EPHEMERAL, ...view });
}

/* ------------------------------------------------------------------ annonce */

function announceModal(channelId, roleId) {
  const input = (id, style, max, required, placeholder) => {
    const builder = new TextInputBuilder().setCustomId(id).setStyle(style).setMaxLength(max).setRequired(required);
    return placeholder ? builder.setPlaceholder(placeholder) : builder;
  };
  return new ModalBuilder()
    .setCustomId(`${ANNOUNCE_PREFIX}${channelId}:${roleId ?? '-'}`)
    .setTitle('Nouvelle annonce')
    .addLabelComponents(
      new LabelBuilder().setLabel('Titre').setTextInputComponent(input('titre', TextInputStyle.Short, 256, true)),
      new LabelBuilder()
        .setLabel('Message')
        .setDescription('Le texte accepte le gras (**texte**), les listes et les liens.')
        .setTextInputComponent(input('message', TextInputStyle.Paragraph, 4000, true)),
      new LabelBuilder()
        .setLabel('Image (facultatif)')
        .setDescription('Adresse https d\'une image à afficher sous le message.')
        .setTextInputComponent(input('image', TextInputStyle.Short, 500, false, 'https://…')),
    );
}

async function startAnnouncement(interaction) {
  const channel = interaction.options.getChannel('salon') ?? interaction.channel;
  const role = interaction.options.getRole('mention');
  if (!POSTABLE.includes(channel?.type)) {
    return interaction.reply({ ...EPHEMERAL, content: "Ce salon n'accepte pas d'annonce (salon textuel attendu)." });
  }
  const lacking = missingPermissions(channel);
  if (lacking.length) {
    return interaction.reply({ ...EPHEMERAL, content: `Permissions manquantes dans ${channel} : ${lacking.join(', ')}.` });
  }
  return interaction.showModal(announceModal(channel.id, role?.id));
}

/** Envoi du formulaire d'annonce. */
async function handleModal(interaction, config, context) {
  if (!interaction.customId.startsWith(ANNOUNCE_PREFIX)) return undefined;
  if (!interaction.memberPermissions?.has(ADMIN)) {
    return interaction.reply({ ...EPHEMERAL, content: 'Réservé aux personnes qui peuvent gérer le serveur.' });
  }
  const [channelId, roleId] = interaction.customId.slice(ANNOUNCE_PREFIX.length).split(':');
  const channel = await interaction.client.channels.fetch(channelId).catch(() => null);
  if (!channel) return interaction.reply({ ...EPHEMERAL, content: 'Salon introuvable.' });

  const title = interaction.fields.getTextInputValue('titre').trim();
  const message = interaction.fields.getTextInputValue('message').trim();
  const image = interaction.fields.getTextInputValue('image').trim();
  const notes = [];
  let imageUrl = null;
  if (image) {
    try {
      if (new URL(image).protocol === 'https:') imageUrl = image;
    } catch {
      // adresse invalide : signalée ci-dessous
    }
    if (!imageUrl) notes.push("L'image a été ignorée : il faut une adresse qui commence par https://.");
  }

  const payload = { embeds: [views.announcementEmbed(config, { title, message, imageUrl, logoUrl: context.logoUrl })] };
  if (roleId && roleId !== '-') {
    const everyone = roleId === interaction.guild.id;
    payload.content = everyone ? '@everyone' : `<@&${roleId}>`;
    payload.allowedMentions = everyone ? { parse: ['everyone'] } : { roles: [roleId] };
    const role = interaction.guild.roles.cache.get(roleId);
    const canPing = channel.permissionsFor(interaction.client.user)?.has(PermissionFlagsBits.MentionEveryone);
    if (!canPing && (everyone || !role?.mentionable)) {
      notes.push("La mention n'a notifié personne : donne au bot « Mentionner @everyone » ou rends le rôle mentionnable.");
    }
  }

  await interaction.deferReply(EPHEMERAL);
  const sent = await channel.send(payload);
  log.info(`Annonce publiée par ${interaction.user.username} dans #${channel.name}.`);
  return interaction.editReply([`Annonce publiée : ${sent.url}`, ...notes].join('\n'));
}

/* ---------------------------------------------------------------- commandes */

async function handleCommand(interaction, config, context) {
  const findOffer = (id) => config.offers.find((offer) => offer.id === id);

  switch (interaction.commandName) {
    case 'tarifs':
      return interaction.reply({ ...EPHEMERAL, ...views.pricesView(config, context) });

    case 'reka':
      return replyView(interaction, views.aboutView(config, context));

    case 'version': {
      const visible = interaction.options.getBoolean('public') ?? false;
      await interaction.deferReply(visible ? {} : EPHEMERAL);
      return interaction.editReply(await infoView('version', config, context));
    }

    case 'installation':
    case 'moteurs':
      return replyView(interaction, await infoView(interaction.commandName, config, context));

    case 'aide':
      return replyView(interaction, views.helpView(config, { topicId: interaction.options.getString('sujet'), logoUrl: context.logoUrl }));

    case 'ticket': {
      const sub = interaction.options.getSubcommand();
      if (sub === 'ouvrir') {
        return tickets.openTicket(interaction, config, findOffer(interaction.options.getString('offre')), context.logoUrl);
      }
      if (sub === 'fermer') return tickets.askClose(interaction, config);
      if (sub === 'ajouter') return tickets.addMember(interaction, config, interaction.options.getUser('membre', true));
      if (sub === 'retirer') return tickets.removeMember(interaction, config, interaction.options.getUser('membre', true));
      if (sub === 'renommer') return tickets.renameTicket(interaction, config, interaction.options.getString('nom', true));
      return undefined;
    }

    case 'lien': {
      if (!(await staffOnly(interaction, config))) return undefined;
      const offer = findOffer(interaction.options.getString('offre', true));
      const userId = targetUserId(interaction);
      if (!offer) return interaction.reply({ ...EPHEMERAL, content: "Cette offre n'existe plus." });
      if (!userId) {
        return interaction.reply({ ...EPHEMERAL, content: 'Indique le membre, ou lance la commande dans son ticket.' });
      }
      const view = views.offerView(offer, config, { userId, logoUrl: context.logoUrl, withTicket: false });
      return interaction.reply({
        ...view,
        content: `<@${userId}>, voici ton lien de paiement.`,
        allowedMentions: { users: [userId] },
      });
    }

    case 'paiement': {
      if (!(await staffOnly(interaction, config))) return undefined;
      const email = interaction.options.getString('email') ?? undefined;
      const userId = targetUserId(interaction) ?? undefined;
      if (!userId && !email) {
        return interaction.reply({ ...EPHEMERAL, content: "Indique le membre ou l'e-mail, ou lance la commande dans son ticket." });
      }
      await interaction.deferReply(EPHEMERAL);
      try {
        const found = await findPayments(config, context.stripeKey, { userId, email });
        return interaction.editReply(views.paymentsView(config, { userId, email, ...found, logoUrl: context.logoUrl }));
      } catch (err) {
        if (err instanceof StripeError) return interaction.editReply({ content: explainStripeError(err) });
        throw err;
      }
    }

    case 'client': {
      if (!(await staffOnly(interaction, config))) return undefined;
      const adding = interaction.options.getSubcommand() === 'ajouter';
      const user = interaction.options.getUser('membre', true);
      const role = interaction.guild.roles.cache.get(config.clientRoleId);
      if (!role) return interaction.reply({ ...EPHEMERAL, content: 'Le rôle client (clientRoleId) est introuvable.' });
      const member = await interaction.guild.members.fetch(user.id).catch(() => null);
      if (!member) return interaction.reply({ ...EPHEMERAL, content: "Ce membre n'est pas sur le serveur." });
      if (member.roles.cache.has(role.id) === adding) {
        return interaction.reply({ ...EPHEMERAL, content: `${user} ${adding ? 'a déjà' : "n'a pas"} le rôle ${role}.` });
      }
      try {
        const reason = `${adding ? 'Donné' : 'Retiré'} par ${interaction.user.username}`;
        await (adding ? member.roles.add(role, reason) : member.roles.remove(role, reason));
      } catch (err) {
        if (err.code === 50013) {
          return interaction.reply({
            ...EPHEMERAL,
            content: `Le bot ne peut pas gérer ${role} : donne-lui « Gérer les rôles » et place son rôle au-dessus.`,
          });
        }
        throw err;
      }
      return interaction.reply({
        content: adding ? `${user} a maintenant le rôle ${role}.` : `${user} n'a plus le rôle ${role}.`,
        allowedMentions: { users: adding ? [user.id] : [] },
      });
    }

    case 'stats': {
      if (!(await adminOnly(interaction))) return undefined;
      const period = PERIODS[interaction.options.getString('periode') ?? '30j'];
      const since = period.days ? Math.floor(Date.now() / 1000) - period.days * 86400 : undefined;
      const openTickets = config.tickets.enabled ? tickets.countOpenTickets(interaction.guild) : null;
      await interaction.deferReply(EPHEMERAL);
      let sales = null;
      let missingOffers = [];
      if (context.stripeKey) {
        try {
          ({ sales, missingOffers } = await salesStats(config, context.stripeKey, since));
        } catch (err) {
          if (err instanceof StripeError) return interaction.editReply({ content: explainStripeError(err) });
          throw err;
        }
      }
      return interaction.editReply(
        views.statsView(config, { periodLabel: period.label, openTickets, sales, missingOffers, logoUrl: context.logoUrl }),
      );
    }

    case 'annonce':
      if (!(await adminOnly(interaction))) return undefined;
      return startAnnouncement(interaction);

    case 'diagnostic': {
      if (!(await adminOnly(interaction))) return undefined;
      await interaction.deferReply(EPHEMERAL);
      const checks = await runDiagnostic(interaction, config, context);
      return interaction.editReply(views.diagnosticView(config, { checks, logoUrl: context.logoUrl }));
    }

    case 'panneau': {
      if (!(await adminOnly(interaction))) return undefined;
      const kind = interaction.options.getString('type') ?? 'prix';
      const channel = interaction.options.getChannel('salon') ?? interaction.channel;
      await interaction.deferReply(EPHEMERAL);
      const { message, updated } = await publishPanel(channel, kind, panelPayload(kind, config, interaction.guild));
      return interaction.editReply(`Panneau ${PANELS[kind].label} ${updated ? 'mis à jour' : 'publié'} : ${message.url}`);
    }

    default:
      return undefined;
  }
}

module.exports = { buildCommands, handleCommand, handleModal, panelPayload, commandsDirectory, infoView };
