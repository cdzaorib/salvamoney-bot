'use strict';

const { isCreateCodeCommand, isSwitchAccountCommand } = require('./commands');
const { DEFAULT_GROUP, normalizeAccessTag } = require('../services/user-service');
const { firstName } = require('./finance-utils');
const { samePhone } = require('./phone');
const { backIn } = require('./welcome');

// A conta é o número de WhatsApp. O código de 6 dígitos de antes ainda entra, só no número que criou a conta.
const TAG_ONLY_MESSAGE = 'Aqui a sua conta é o seu número de WhatsApp, sem código nem senha. Envie *entrar* para acessar ou *criar conta* para começar.';
const TAG_NOT_FOUND_MESSAGE = 'Não encontrei conta com esse código. Aqui no WhatsApp você nem precisa dele: envie *entrar* para acessar a conta deste número ou *criar conta* para começar.';
const TAG_OWNER_MISMATCH_MESSAGE = 'Esse código é de uma conta ligada a outro número de WhatsApp, e cada conta vale para um número só. Para usar este número, envie *entrar* (se já tem conta nele) ou *criar conta*.';
const TAG_OWNER_MISSING_MESSAGE = 'Não consegui confirmar de qual WhatsApp é essa conta. Para usar este número, envie *criar conta*.';

function normalizePhone(phone) {
  return String(phone || '').replace(/\D/g, '');
}

function createAccountService({
  db,
  firebaseOps,
  saveSession,
  todayIso,
  userService,
}) {
  const { get, ref } = firebaseOps;

  function isLegacyGroupCommand(text) {
    return isCreateCodeCommand(text) ||
      isSwitchAccountCommand(text) ||
      /^(grupo|trocar grupo|criar grupo)\b/i.test(text);
  }

  async function saveAccessSession(phone, user) {
    const tag = normalizeAccessTag(user?.tag || user?.shareTag);
    const session = {
      group: DEFAULT_GROUP,
      user: tag,
      name: user?.name || user?.nome || '',
      tag,
      updatedAt: todayIso(),
    };

    await saveSession(phone, session);

    return session;
  }

  function ownerValidationMessage(phone, user) {
    const ownerPhone = normalizePhone(user?.phone);

    if (!ownerPhone) {
      return TAG_OWNER_MISSING_MESSAGE;
    }

    return samePhone(ownerPhone, phone) ? null : TAG_OWNER_MISMATCH_MESSAGE;
  }

  async function processarComandoConta({ phone, texto, sessao }) {
    const enterMatch = String(texto || '').match(/^entrar\s+(.+)$/i);

    if (enterMatch) {
      const tag = normalizeAccessTag(enterMatch[1]);

      if (!tag) {
        return TAG_ONLY_MESSAGE;
      }

      // Quem tem conta neste número já entrou sozinho: o código só confirma.
      if (normalizeAccessTag(sessao?.tag) === tag && sessao?.user === tag && sessao?.group === DEFAULT_GROUP) {
        return `Você já está na sua conta${sessao.name ? `, ${firstName(sessao.name)}` : ''}. 🙂 É só me chamar por aqui.`;
      }

      const foundUser = await userService.getUserByAccessTag(tag);

      if (!foundUser) {
        const snap = await get(ref(db, `grupos/${DEFAULT_GROUP}/usuarios/${tag}`));

        if (!snap.exists()) {
          return TAG_NOT_FOUND_MESSAGE;
        }

        const siteUser = snap.val() || {};
        const validationMessage = ownerValidationMessage(phone, siteUser);

        if (validationMessage) {
          return validationMessage;
        }

        await saveAccessSession(phone, {
          name: siteUser.nome || '',
          tag,
        });

        return backIn({ name: firstName(siteUser.nome) });
      }

      const validationMessage = ownerValidationMessage(phone, foundUser);

      if (validationMessage) {
        return validationMessage;
      }

      await saveAccessSession(phone, foundUser);

      return backIn({ name: firstName(foundUser.name) });
    }

    if (isLegacyGroupCommand(texto)) {
      return TAG_ONLY_MESSAGE;
    }

    return null;
  }

  return {
    processarComandoConta,
    saveAccessSession,
  };
}

module.exports = {
  TAG_NOT_FOUND_MESSAGE,
  TAG_OWNER_MISMATCH_MESSAGE,
  TAG_OWNER_MISSING_MESSAGE,
  TAG_ONLY_MESSAGE,
  createAccountService,
};
