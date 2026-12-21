'use strict';

const { InteractionContextType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { POSTABLE, publishPanel } = require('./panel');
const { aboutView, helpView, offerView, paymentsView, pricesView } = require('./views');
const tickets = require('./tickets');
const { findPayments, explainStripeError, StripeError } = require('./stripe');

const EPHEMERAL = { flags: MessageFlags.Ephemeral };

// Commandes de l'équipe : cachées par défaut aux membres sans « Gérer les messages ».
// Un admin peut changer qui les voit : Paramètres du serveur → Intégrations → reka.
const STAFF = PermissionFlagsBits.ManageMessages;

/** Les commandes, construites depuis la config (choix des offres et des sujets d'aide). */
function buildCommands(config, { stripeEnabled }) {
  const offerChoices = config.offers.slice(0, 25).map((offer) => ({ name: offer.name, value: offer.id }));
  const command = (name, description) =>
    new SlashCommandBuilder().setName(name).setDescription(description).setContexts(InteractionContextType.Guild);

  const list = [
    command('tarifs', 'Les offres REKA, leurs prix et leurs liens de paiement.'),
    command('reka', 'Présentation de REKA, configuration requise et téléchargement.'),
  ];

  if (config.help.length) {
    list.push(
      command('aide', 'Solutions aux problèmes courants avec REKA.')
        .addStringOption((option) =>
          option
            .setName('sujet')
            .setDescription('Le problème (vide : tous les sujets)')
            .addChoices(...config.help.map((topic) => ({ name: topic.title, value: topic.id }))),
        )
        .addBooleanOption((option) =>
          option.setName('public').setDescription('Afficher la réponse pour tout le salon (par défaut : pour toi seul)'),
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
        ),
    );
  }

  list.push(
    command('lien', "Équipe : envoie le lien de paiement d'une offre à un membre.")
      .addStringOption((option) =>
        option.setName('offre').setDescription('Offre à payer').setRequired(true).addChoices(...offerChoices),
      )
      .addUserOption((option) => option.setName('membre').setDescription("Acheteur (par défaut, dans un ticket : son auteur)"))
      .setDefaultMemberPermissions(STAFF),
  );

  if (stripeEnabled) {
    list.push(
      command('paiement', "Équipe : vérifie sur Stripe si un membre a payé.")
        .addUserOption((option) => option.setName('membre').setDescription("Membre (par défaut, dans un ticket : son auteur)"))
        .addStringOption((option) => option.setName('email').setDescription('Adresse e-mail utilisée au paiement'))
        .setDefaultMemberPermissions(STAFF),
    );
  }

  list.push(
    command('panneau', 'Publie ou met à jour le panneau des tarifs REKA.')
      .addChannelOption((option) =>
        option
          .setName('salon')
          .setDescription('Salon où publier le panneau (par défaut : ce salon)')
          .addChannelTypes(...POSTABLE),
      )
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  );

  return list;
}

/** Membre visé : l'option « membre », sinon l'auteur du ticket où la commande est lancée. */
function targetUserId(interaction) {
  return interaction.options.getUser('membre')?.id ?? tickets.ticketOwner(interaction.channel);
}

async function staffOnly(interaction, config) {
  if (tickets.isStaff(interaction, config)) return true;
  await interaction.reply({ ...EPHEMERAL, content: "Réservé à l'équipe." });
  return false;
}

async function handleCommand(interaction, config, context) {
  const findOffer = (id) => config.offers.find((offer) => offer.id === id);

  switch (interaction.commandName) {
    case 'tarifs':
      return interaction.reply({ ...EPHEMERAL, ...pricesView(config, context) });

    case 'reka':
      return interaction.reply({ ...EPHEMERAL, ...aboutView(config, context) });

    case 'aide': {
      const visible = interaction.options.getBoolean('public') ?? false;
      const view = helpView(config, { topicId: interaction.options.getString('sujet'), logoUrl: context.logoUrl });
      return interaction.reply(visible ? view : { ...EPHEMERAL, ...view });
    }

    case 'ticket': {
      const sub = interaction.options.getSubcommand();
      if (sub === 'ouvrir') {
        return tickets.openTicket(interaction, config, findOffer(interaction.options.getString('offre')), context.logoUrl);
      }
      if (sub === 'fermer') return tickets.askClose(interaction, config);
      if (sub === 'ajouter') return tickets.addMember(interaction, config, interaction.options.getUser('membre', true));
      if (sub === 'retirer') return tickets.removeMember(interaction, config, interaction.options.getUser('membre', true));
      return undefined;
    }

    case 'lien': {
      if (!(await staffOnly(interaction, config))) return undefined;
      const offer = findOffer(interaction.options.getString('offre', true));
      const userId = targetUserId(interaction);
      if (!offer) return interaction.reply({ ...EPHEMERAL, content: "Cette offre n'existe plus." });
      if (!userId) {
        return interaction.reply({ ...EPHEMERAL, content: "Indique le membre, ou lance la commande dans son ticket." });
      }
      const view = offerView(offer, config, { userId, logoUrl: context.logoUrl, withTicket: false });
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
        return interaction.editReply(paymentsView(config, { userId, email, ...found, logoUrl: context.logoUrl }));
      } catch (err) {
        if (err instanceof StripeError) return interaction.editReply({ content: explainStripeError(err) });
        throw err;
      }
    }

    case 'panneau': {
      const channel = interaction.options.getChannel('salon') ?? interaction.channel;
      await interaction.deferReply(EPHEMERAL);
      const { message, updated } = await publishPanel(channel, config);
      return interaction.editReply(`Panneau ${updated ? 'mis à jour' : 'publié'} : ${message.url}`);
    }

    default:
      return undefined;
  }
}

module.exports = { buildCommands, handleCommand };
