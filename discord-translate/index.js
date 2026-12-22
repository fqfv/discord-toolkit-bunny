(() => {
  "use strict";

  // DiscordTranslate (Bunny/Vendetta) — port do plugin "translate" da
  // extensão Discord Toolkit. Traduz o que você envia (PT -> EN por padrão)
  // usando o mesmo endpoint do Google Translate da extensão.
  const { metro, patcher, plugin, ui, commands, logger, utils } = vendetta;
  const storage = (plugin && plugin.storage) || {};

  const DEFAULTS = {
    enabled: true,
    sourceLanguage: "auto",
    targetLanguage: "en",
    casualLowercase: true,
    removeFinalPeriod: true,
    expandSlang: true,
    translateIncoming: true,
    incomingReplaceOnly: false,
    incomingEphemeral: true,
    receivedTargetLanguage: "pt",
  };
  try {
    for (const key of Object.keys(DEFAULTS)) {
      if (storage[key] === undefined) storage[key] = DEFAULTS[key];
    }
  } catch (e) {
    // Se o storage do cliente recusar, usa os padrões em memória.
    for (const key of Object.keys(DEFAULTS)) {
      if (storage[key] === undefined) {
        try { storage[key] = DEFAULTS[key]; } catch (e2) {}
      }
    }
  }
  function setting(key) {
    return storage[key] === undefined ? DEFAULTS[key] : storage[key];
  }

  const GOOGLE_TRANSLATE_URL = "https://clients5.google.com/translate_a/t";
  let unpatches = [];

  function toast(message) {
    try {
      ui.toasts.showToast(message);
    } catch (e) {}
  }

  // Gírias/abreviações PT-BR expandidas antes de traduzir (versão enxuta
  // do glossário da extensão; o glossário completo fica para a v2).
  const SLANG = {
    vc: "você",
    vcs: "vocês",
    tbm: "também",
    tb: "também",
    pra: "para",
    pro: "para o",
    pq: "porque",
    q: "que",
    hj: "hoje",
    agr: "agora",
    dps: "depois",
    cmg: "comigo",
    ctg: "contigo",
    obg: "obrigado",
    vlw: "valeu",
    blz: "beleza",
    tmj: "estamos juntos",
    "tô": "estou",
    "tá": "está",
    "né": "não é",
    "mds": "meu deus",
    "sla": "sei lá",
    "ngm": "ninguém",
    "td": "tudo",
    "mt": "muito",
    "mto": "muito",
    "dps": "depois",
    "fml": "família",
    "cr": "cara",
    "mn": "mano",
    "véi": "cara",
    "oxe": "nossa",
    "eita": "nossa",
  };

  function expandSlang(text) {
    let out = text;
    for (const [slang, full] of Object.entries(SLANG)) {
      const escaped = slang.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp("(^|[^A-Za-zÀ-ÿ])" + escaped + "(?=$|[^A-Za-zÀ-ÿ])", "gi");
      out = out.replace(re, (match, prefix) => prefix + full);
    }
    return out;
  }

  // Protege menções, emojis custom, links e código da tradução.
  function protect(text) {
    const saved = [];
    const patterns = [
      /```[\s\S]*?```/g,
      /`[^`\n]+`/g,
      /<a?:[A-Za-z0-9_]+:\d+>/g,
      /<@[!&]?\d+>/g,
      /<#\d+>/g,
      /https?:\/\/\S+/g,
    ];
    let out = text;
    for (const pattern of patterns) {
      out = out.replace(pattern, (match) => {
        const token = "ZXQ" + saved.length + "QXZ";
        saved.push(match);
        return token;
      });
    }
    return {
      text: out,
      restore(translated) {
        let result = translated;
        saved.forEach((original, i) => {
          const token = new RegExp("ZXQ" + i + "QXZ", "gi");
          result = result.replace(token, original);
        });
        return result;
      },
    };
  }

  function parseGoogleResponse(data) {
    // Mesmo formato tratado na extensão: [["texto traduzido","en"]]
    // O segundo item é o idioma detectado do texto original.
    if (Array.isArray(data) && Array.isArray(data[0]) && typeof data[0][0] === "string") {
      return {
        text: data
          .filter((part) => Array.isArray(part) && typeof part[0] === "string")
          .map((part) => part[0])
          .join(""),
        detected: typeof data[0][1] === "string" ? data[0][1] : null,
      };
    }
    if (Array.isArray(data) && data.every((part) => typeof part === "string" || part == null)) {
      return { text: data.filter((part) => typeof part === "string").join(""), detected: null };
    }
    if (data && Array.isArray(data.sentences)) {
      return {
        text: data.sentences.map((s) => (s && s.trans) || "").join(""),
        detected: data.src || null,
      };
    }
    throw new Error("resposta inesperada do Google Translate");
  }

  async function translateText(text, targetLanguage, sourceLanguage) {
    const params =
      "?client=dict-chrome-ex" +
      "&sl=" + encodeURIComponent(sourceLanguage || "auto") +
      "&tl=" + encodeURIComponent(targetLanguage || "en") +
      "&q=" + encodeURIComponent(text);
    const response = await fetch(GOOGLE_TRANSLATE_URL + params);
    if (!response.ok) throw new Error("Google Translate respondeu " + response.status);
    const data = await response.json();
    const parsed = parseGoogleResponse(data);
    const translated = parsed.text.trim();
    if (!translated) throw new Error("tradução vazia");
    return translated;
  }

  async function translateWithDetect(text, targetLanguage) {
    const params =
      "?client=dict-chrome-ex" +
      "&sl=auto" +
      "&tl=" + encodeURIComponent(targetLanguage || "pt") +
      "&q=" + encodeURIComponent(text);
    const response = await fetch(GOOGLE_TRANSLATE_URL + params);
    if (!response.ok) throw new Error("Google Translate respondeu " + response.status);
    const parsed = parseGoogleResponse(await response.json());
    return { text: parsed.text.trim(), detected: parsed.detected };
  }

  function casualStyle(text) {
    let out = text.trim();
    if (setting("casualLowercase")) out = out.toLowerCase();
    if (setting("removeFinalPeriod") && out.endsWith(".") && !out.endsWith("..")) {
      out = out.slice(0, -1);
    }
    return out;
  }

  async function translateOutgoing(content) {
    const guarded = protect(content);
    let query = guarded.text;
    if (setting("expandSlang")) query = expandSlang(query);
    const translated = await translateText(query, setting("targetLanguage"), setting("sourceLanguage"));
    return casualStyle(guarded.restore(translated));
  }

  function shouldTranslate(content) {
    if (!content || content.length > 1500) return false;
    const trimmed = content.trim();
    if (!trimmed || trimmed.startsWith("/") || trimmed.startsWith("!")) return false;
    // Sem letras de verdade (só emoji/link/menção) não traduz.
    const letters = trimmed
      .replace(/https?:\/\/\S+/g, "")
      .replace(/<[^>]+>/g, "")
      .replace(/[^A-Za-zÀ-ÿ]/g, "");
    return letters.length >= 2;
  }

  function makeSendPatch(messageIndex) {
    return async (args, orig) => {
      try {
        const message = args[messageIndex];
        if (!setting("enabled") || !message || typeof message.content !== "string") {
          return orig(...args);
        }
        // Começar com // manda a mensagem original, sem traduzir.
        if (message.content.startsWith("//")) {
          message.content = message.content.slice(2).replace(/^\s+/, "");
          return orig(...args);
        }
        if (!shouldTranslate(message.content)) return orig(...args);
        const translated = await translateOutgoing(message.content);
        if (translated) message.content = translated;
      } catch (e) {
        if (logger && logger.error) logger.error("DiscordTranslate falhou", e);
        toast("Tradutor falhou, enviando o texto original");
      }
      return orig(...args);
    };
  }

  // ---- Mensagens recebidas ----
  // Traduz o que os outros mandam para português e mostra embaixo da
  // mensagem original (ou substitui, se a opção estiver ligada).
  // Mensagens já em português são ignoradas pelo idioma detectado.
  const incomingDone = new Set();
  let fluxDispatcher = null;
  let currentUserId = null;

  function getFluxDispatcher() {
    if (fluxDispatcher) return fluxDispatcher;
    try {
      fluxDispatcher =
        (metro.common && metro.common.FluxDispatcher) ||
        metro.findByProps("dispatch", "subscribe") ||
        null;
    } catch (e) {
      fluxDispatcher = null;
    }
    return fluxDispatcher;
  }

  function getCurrentUserId() {
    if (currentUserId) return currentUserId;
    try {
      const UserStore = metro.findByStoreName && metro.findByStoreName("UserStore");
      const me = UserStore && UserStore.getCurrentUser && UserStore.getCurrentUser();
      if (me && me.id) currentUserId = me.id;
    } catch (e) {}
    return currentUserId;
  }

  function shouldTranslateIncoming(message) {
    if (!setting("translateIncoming") || !message) return false;
    if (typeof message.content !== "string" || !message.content.trim()) return false;
    if (message.content.length > 1500) return false;
    if (message.content.indexOf("\n\u{1F310} ") !== -1) return false;
    // Só mensagem normal e resposta; ignora sistema, chamada, pin etc.
    if (message.type !== undefined && message.type !== 0 && message.type !== 19) return false;
    const authorId = message.author && message.author.id;
    if (authorId && authorId === getCurrentUserId()) return false;
    if (message.id && incomingDone.has(message.id + ":" + message.content.length)) return false;
    return shouldTranslate(message.content);
  }

  async function translateIncomingMessage(message) {
    if (!shouldTranslateIncoming(message)) return null;
    const key = message.id ? message.id + ":" + message.content.length : null;
    if (key) {
      incomingDone.add(key);
      if (incomingDone.size > 500) incomingDone.clear();
    }
    const target = setting("receivedTargetLanguage") || "pt";
    const guarded = protect(message.content);
    const result = await translateWithDetect(guarded.text, target);
    // Já está no idioma de destino (ex.: português) ou não mudou: ignora.
    if (result.detected && result.detected.split("-")[0] === target.split("-")[0]) return null;
    const translated = guarded.restore(result.text);
    if (!translated || translated.trim() === message.content.trim()) return null;
    return {
      translated,
      newContent: setting("incomingReplaceOnly")
        ? translated
        : message.content + "\n\u{1F310} " + translated,
    };
  }

  // Mostra a tradução como mensagem efêmera do Clyde ("Só você pode ver
  // isso • Dismiss message"), igual na referência do Lucas.
  function showEphemeral(channelId, text) {
    try {
      const bot = metro.findByProps("sendBotMessage");
      if (bot && typeof bot.sendBotMessage === "function" && channelId) {
        bot.sendBotMessage(channelId, text);
        return true;
      }
    } catch (e) {}
    try {
      if (ui.alerts && ui.alerts.showConfirmationAlert) {
        ui.alerts.showConfirmationAlert({
          title: "Tradução",
          content: text,
          confirmText: "Fechar",
        });
        return true;
      }
    } catch (e) {}
    toast(text);
    return false;
  }

  // Tradução sob demanda (botão no menu): outro idioma -> PT; PT -> EN.
  async function translateForDisplay(message) {
    const original = String(message.content || "").split("\n\u{1F310} ")[0];
    const guarded = protect(original);
    const target = setting("receivedTargetLanguage") || "pt";
    let result = await translateWithDetect(guarded.text, target);
    if (result.detected && result.detected.split("-")[0] === target.split("-")[0]) {
      result = await translateWithDetect(guarded.text, setting("targetLanguage") || "en");
    }
    return guarded.restore(result.text);
  }

  function dispatchTranslated(message, newContent) {
    const dispatcher = getFluxDispatcher();
    if (!dispatcher || !dispatcher.dispatch) return false;
    const updated = {};
    for (const key of Object.keys(message)) updated[key] = message[key];
    updated.content = newContent;
    dispatcher.dispatch({ type: "MESSAGE_UPDATE", message: updated });
    return true;
  }

  async function handleIncoming(message, ephemeral) {
    try {
      const result = await translateIncomingMessage(message);
      if (!result) return;
      if (ephemeral && setting("incomingEphemeral") && !setting("incomingReplaceOnly")) {
        if (showEphemeral(message.channel_id, "\u{1F310} " + result.translated)) return;
      }
      dispatchTranslated(message, result.newContent);
    } catch (e) {
      if (logger && logger.error) logger.error("DiscordTranslate incoming falhou", e);
    }
  }

  async function handleIncomingBatch(messages) {
    if (!Array.isArray(messages)) return;
    const queue = messages.slice();
    const workers = [];
    for (let i = 0; i < 4; i++) {
      workers.push(
        (async () => {
          while (queue.length) {
            await handleIncoming(queue.shift(), false);
          }
        })()
      );
    }
    await Promise.all(workers);
  }

  function setupIncoming(MessageActions) {
    const dispatcher = getFluxDispatcher();
    if (dispatcher && dispatcher.subscribe && dispatcher.unsubscribe) {
      const onCreate = (event) => {
        if (event && event.message) handleIncoming(event.message, true);
      };
      const onLoadMessages = (event) => {
        if (event && event.messages) handleIncomingBatch(event.messages);
      };
      dispatcher.subscribe("MESSAGE_CREATE", onCreate);
      dispatcher.subscribe("LOAD_MESSAGES_SUCCESS", onLoadMessages);
      unpatches.push(() => {
        try { dispatcher.unsubscribe("MESSAGE_CREATE", onCreate); } catch (e) {}
        try { dispatcher.unsubscribe("LOAD_MESSAGES_SUCCESS", onLoadMessages); } catch (e) {}
      });
      return true;
    }
    // Sem FluxDispatcher: traduz antes da mensagem entrar na tela.
    if (MessageActions && typeof MessageActions.receiveMessage === "function") {
      unpatches.push(
        patcher.instead("receiveMessage", MessageActions, async (args, orig) => {
          try {
            const message = args[1];
            const result = await translateIncomingMessage(message);
            if (result && message) message.content = result.newContent;
          } catch (e) {}
          return orig(...args);
        })
      );
      return true;
    }
    return false;
  }


  function setupContextMenu() {
    const LazyActionSheet = metro.findByProps("openLazy", "hideActionSheet");
    if (!LazyActionSheet) return false;
    const React = metro.common.React;
    let icon = null;
    try {
      const names = ["ic_locale_24px", "LanguageIcon", "GlobeEarthIcon", "ic_globe_24px"];
      for (const name of names) {
        icon = ui.assets && ui.assets.getAssetIDByName && ui.assets.getAssetIDByName(name);
        if (icon) break;
      }
    } catch (e) {}

    // Acha a lista de botões do menu em qualquer estrutura da árvore:
    // um array com itens que têm label + onPress (as linhas do menu).
    function findButtons(node, seen, depth) {
      if (!node || depth > 12) return null;
      if (Array.isArray(node)) {
        const isRows = node.some(
          (c) => c && c.props && typeof c.props.label === "string" && typeof c.props.onPress === "function"
        );
        if (isRows) return node;
        for (const child of node) {
          const found = findButtons(child, seen, depth + 1);
          if (found) return found;
        }
        return null;
      }
      if (typeof node === "object") {
        if (seen.has(node)) return null;
        seen.add(node);
        const props = node.props || {};
        const candidates = [props.children, node.children];
        for (const candidate of candidates) {
          const found = findButtons(candidate, seen, depth + 1);
          if (found) return found;
        }
      }
      return null;
    }

    unpatches.push(
      patcher.before("openLazy", LazyActionSheet, (args) => {
        const component = args[0];
        const key = args[1];
        const msg = args[2];
        if (!key || String(key).indexOf("MessageLongPress") === -1) return;
        const message = msg && msg.message;
        if (!message || typeof message.content !== "string") return;
        if (!shouldTranslate(message.content.split("\n\u{1F310} ")[0])) return;
        if (!component || typeof component.then !== "function") return;

        component.then((instance) => {
          const target =
            instance && typeof instance.default === "function"
              ? instance
              : { default: instance };
          if (typeof target.default !== "function") return;
          const unpatch = patcher.after("default", target, (a, res) => {
            try {
              React.useEffect(() => () => unpatch(), []);
            } catch (e) {}
            try {
              const buttons = findButtons(res, new Set(), 0);
              if (!buttons) {
                toast("Traduzir: não achei os botões do menu (" + key + ")");
                return;
              }
              const already = buttons.some(
                (c) => c && c.props && c.props.label === "Traduzir mensagem"
              );
              if (already) return;
              // Clona o tipo de uma linha existente do menu (mesmo visual).
              const sample = buttons.find(
                (c) => c && c.props && typeof c.props.label === "string"
              );
              const RowType = sample && sample.type;
              if (!RowType) return;
              let iconElement = sample.props.icon;
              try {
                const sheetModule = metro.findByProps("ActionSheetRow");
                const ActionSheetRow = sheetModule && sheetModule.ActionSheetRow;
                if (icon && ActionSheetRow && ActionSheetRow.Icon) {
                  iconElement = React.createElement(ActionSheetRow.Icon, { source: icon });
                }
              } catch (e) {}
              buttons.unshift(
                React.createElement(RowType, {
                  label: "Traduzir mensagem",
                  icon: iconElement,
                  onPress: async () => {
                    try { LazyActionSheet.hideActionSheet(); } catch (e) {}
                    toast("Traduzindo...");
                    try {
                      const translated = await translateForDisplay(message);
                      const channelId =
                        message.channel_id || (msg.channel && msg.channel.id);
                      showEphemeral(channelId, "\u{1F310} " + translated);
                    } catch (e) {
                      toast("Falha ao traduzir a mensagem");
                    }
                  },
                })
              );
            } catch (e) {
              if (logger && logger.error) logger.error("DiscordTranslate menu falhou", e);
              toast("Traduzir erro no menu: " + (e && e.message ? e.message : e));
            }
          });
        });
      })
    );
    return true;
  }

  function Settings() {
    const React = metro.common.React;
    const RN = metro.common.ReactNative;
    const [, setTick] = React.useState(0);
    const refresh = () => setTick((t) => t + 1);

    const row = (label, hint, control) =>
      React.createElement(
        RN.View,
        {
          style: {
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingVertical: 12,
            paddingHorizontal: 16,
          },
        },
        React.createElement(
          RN.View,
          { style: { flex: 1, paddingRight: 12 } },
          React.createElement(RN.Text, { style: { color: "#fff", fontSize: 16 } }, label),
          hint
            ? React.createElement(RN.Text, { style: { color: "#b5bac1", fontSize: 13, marginTop: 2 } }, hint)
            : null
        ),
        control
      );

    const toggle = (key) =>
      React.createElement(RN.Switch, {
        value: !!setting(key),
        onValueChange: (value) => {
          storage[key] = value;
          refresh();
        },
      });

    return React.createElement(
      RN.ScrollView,
      { style: { flex: 1 } },
      row("Traduzir ao enviar", "Você escreve em português e a mensagem vai traduzida. Comece com // para enviar sem traduzir.", toggle("enabled")),
      row("Minúsculas casual", "Deixa a tradução toda em minúsculas, igual na extensão.", toggle("casualLowercase")),
      row("Tirar ponto final", "Remove o ponto no fim da frase traduzida.", toggle("removeFinalPeriod")),
      row("Expandir gírias", "vc, tbm, pra, tô etc. viram a palavra inteira antes de traduzir.", toggle("expandSlang")),
      row("Traduzir recebidas", "Mensagens dos outros em outro idioma ganham a tradução em português embaixo.", toggle("translateIncoming")),
      row("Recebidas: só tradução", "Substitui a mensagem recebida pela tradução, sem mostrar o original.", toggle("incomingReplaceOnly")),
      row("Recebidas: só pra você", "Tradução nova aparece como mensagem efêmera (só você pode ver, dá pra dispensar).", toggle("incomingEphemeral")),
      row(
        "Idioma de destino",
        "Código do idioma: en, es, pt, ja...",
        React.createElement(RN.TextInput, {
          value: String(setting("targetLanguage") || "en"),
          autoCapitalize: "none",
          autoCorrect: false,
          maxLength: 8,
          style: {
            color: "#fff",
            backgroundColor: "#1e1f22",
            borderRadius: 8,
            paddingHorizontal: 12,
            paddingVertical: 8,
            minWidth: 72,
            textAlign: "center",
          },
          onChangeText: (value) => {
            storage.targetLanguage = value.trim().toLowerCase() || "en";
            refresh();
          },
        })
      ),
      React.createElement(
        RN.Text,
        { style: { color: "#b5bac1", fontSize: 13, padding: 16 } },
        "Comando: /traduzir texto idioma — traduz e envia. Port do Discord Toolkit."
      )
    );
  }

  return {
    onLoad() {
      // Cada etapa isolada: se uma falhar, o plugin continua ativado e
      // mostra o erro num toast, em vez de desligar sozinho.
      let MessageActions = null;
      try {
        MessageActions =
          metro.findByProps("sendMessage", "editMessage") ||
          metro.findByProps("sendMessage", "receiveMessage") ||
          metro.findByProps("sendMessage");
      } catch (e) {
        toast("DiscordTranslate erro (buscar mensagens): " + (e && e.message ? e.message : e));
      }
      if (!MessageActions || typeof MessageActions.sendMessage !== "function") {
        toast("DiscordTranslate: não achei o módulo de mensagens");
      } else {
        try {
          unpatches.push(patcher.instead("sendMessage", MessageActions, makeSendPatch(1)));
        } catch (e) {
          toast("DiscordTranslate erro (sendMessage): " + (e && e.message ? e.message : e));
        }
        try {
          if (typeof MessageActions.editMessage === "function") {
            unpatches.push(patcher.instead("editMessage", MessageActions, makeSendPatch(2)));
          }
        } catch (e) {
          toast("DiscordTranslate erro (editMessage): " + (e && e.message ? e.message : e));
        }
      }

      try {
        if (!setupIncoming(MessageActions)) {
          toast("DiscordTranslate: tradução de recebidas indisponível neste cliente");
        }
      } catch (e) {
        toast("DiscordTranslate erro (recebidas): " + (e && e.message ? e.message : e));
      }

      try {
        if (!setupContextMenu()) {
          toast("DiscordTranslate: botão Traduzir indisponível neste cliente");
        }
      } catch (e) {
        toast("DiscordTranslate erro (botão): " + (e && e.message ? e.message : e));
      }

      try {
        if (!commands || typeof commands.registerCommand !== "function") {
          throw new Error("commands.registerCommand indisponível");
        }
        const unregister = commands.registerCommand({
          name: "traduzir",
          displayName: "traduzir",
          description: "Traduz um texto e envia no chat",
          displayDescription: "Traduz um texto e envia no chat",
          options: [
            {
              name: "texto",
              displayName: "texto",
              description: "Texto para traduzir",
              displayDescription: "Texto para traduzir",
              type: 3,
              required: true,
            },
            {
              name: "idioma",
              displayName: "idioma",
              description: "Idioma de destino (en, es, pt...)",
              displayDescription: "Idioma de destino (en, es, pt...)",
              type: 3,
              required: false,
            },
          ],
          execute: async (args) => {
            const texto = (args.find((a) => a.name === "texto") || {}).value || "";
            const idioma = (args.find((a) => a.name === "idioma") || {}).value || setting("targetLanguage");
            const guarded = protect(String(texto));
            let query = guarded.text;
            if (setting("expandSlang")) query = expandSlang(query);
            const translated = await translateText(query, idioma, "auto");
            return { content: casualStyle(guarded.restore(translated)) };
          },
        });
        if (typeof unregister === "function") unpatches.push(unregister);
      } catch (e) {
        if (logger && logger.error) logger.error("DiscordTranslate: comando não registrou", e);
        toast("DiscordTranslate: comando /traduzir indisponível (" + (e && e.message ? e.message : e) + ")");
      }
      toast("DiscordTranslate v0.3.1 ativado");
    },
    onUnload() {
      for (const unpatch of unpatches) {
        try {
          unpatch();
        } catch (e) {}
      }
      unpatches = [];
    },
    settings: Settings,
  };
})()
