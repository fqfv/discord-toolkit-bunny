(() => {
  "use strict";

  // DiscordTranslate (Bunny/Vendetta) — port do plugin "translate" da
  // extensão Discord Toolkit. Traduz o que você envia (PT -> EN por padrão)
  // usando o mesmo endpoint do Google Translate da extensão.
  const { metro, patcher, plugin, ui, commands, logger, utils } = vendetta;
  const storage = (plugin && plugin.storage) || {};

  const DEFAULTS = {
    enabled: false,
    sourceLanguage: "auto",
    targetLanguage: "en",
    casualLowercase: true,
    removeFinalPeriod: true,
    expandSlang: true,
    translateIncoming: false,
    incomingReplaceOnly: false,
    incomingEphemeral: true,
    smartGlossary: true,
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
  // Lucas pediu só o botão: nada de traduzir sozinho, nem o que ele
  // manda nem o que ele recebe. Desliga os dois uma vez na atualização;
  // dá pra religar nas configurações se ele quiser.
  try {
    if (!storage.buttonOnlyV1) {
      storage.enabled = false;
      storage.translateIncoming = false;
      storage.buttonOnlyV1 = true;
    }
  } catch (e) {}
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
      ...(typeof GLOSSARY !== "undefined" && glossaryOn()
        ? (GLOSSARY.protectedTerms || [])
            .map((e) => e.term)
            .filter(Boolean)
            .sort((a, b) => b.length - a.length)
            .map((term) => new RegExp(escapeRegExp(term), "gi"))
        : []),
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

  async function translateOutgoing(content, targetOverride) {
    const target = targetOverride || setting("targetLanguage");
    const targetIsEnglish = String(target).toLowerCase().indexOf("en") === 0;
    if (targetIsEnglish) {
      const local = localOutgoingTranslation(content);
      if (local) return casualStyle(local);
    }
    const guarded = protect(content);
    let query = guarded.text;
    // Glossário antes das gírias: regras como "mds do céu" precisam do texto original.
    if (targetIsEnglish) query = applyOutgoingPre(query, content);
    if (setting("expandSlang")) query = expandSlang(query);
    const translated = await translateText(query, target, setting("sourceLanguage"));
    let styled = targetIsEnglish ? applyOutgoingPost(translated, content) : translated;
    // Restaura protegidos depois do estilo casual, pra manter maiúsculas
    // de nomes como Counter-Strike 2.
    return guarded.restore(casualStyle(styled));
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
    const query =
      String(target).toLowerCase().indexOf("pt") === 0
        ? applyIncomingPre(guarded.text, message.content)
        : guarded.text;
    const result = await translateWithDetect(query, target);
    // Já está no idioma de destino (ex.: português) ou não mudou: ignora.
    if (result.detected && result.detected.split("-")[0] === target.split("-")[0]) return null;
    let translated = guarded.restore(result.text);
    if (String(target).toLowerCase().indexOf("pt") === 0) {
      translated = applyIncomingPost(translated, message.content);
    }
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
    const query = applyIncomingPre(guarded.text, original);
    let result = await translateWithDetect(query, target);
    if (result.detected && result.detected.split("-")[0] === target.split("-")[0]) {
      // Já está em português: traduz para inglês com glossário completo.
      return translateOutgoing(original, setting("targetLanguage") || "en");
    }
    return applyIncomingPost(guarded.restore(result.text), original);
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


  // ---- Glossário inteligente (processor.json da extensão) ----
  // Regras direcionais PT<->EN: exatas, frases, regex com condição de
  // origem, termos protegidos, passthrough e pós-processamento.
  const GLOSSARY = {"conversationTranslate":[{"pattern":"^burr[oa]$","to":"idiot"},{"pattern":"^burr[oa]s$","to":"idiots"},{"pattern":"^(?:eu\\s+)?fui\\s+(?:muito|mt)\\s+burr[oa]$","to":"that was really dumb of me"},{"pattern":"^(?:eu\\s+)?fui\\s+burr[oa]$","to":"that was dumb of me"},{"pattern":"^(?:eu\\s+)?sou\\s+(?:muito|mt)\\s+burr[oa]$","to":"I'm so dumb"},{"pattern":"^(?:eu\\s+)?sou\\s+burr[oa]$","to":"I'm dumb"},{"pattern":"^(?:voc[eê]|vc|c[eê]|tu)\\s+(?:[eé]|[eé]s)\\s+(?:muito|mt)\\s+burr[oa]$","to":"you're so dumb"},{"pattern":"^(?:voc[eê]|vc|c[eê]|tu)\\s+(?:[eé]|[eé]s)\\s+burr[oa]$","to":"you're dumb"},{"pattern":"^(?:eu\\s+)?(?:n[aã]o|n|nn)\\s+sou\\s+burr[oa]$","to":"I'm not dumb"},{"pattern":"^(?:n[aã]o|n|nn)\\s+me\\s+cham(?:a|e)\\s+de\\s+burr[oa]$","to":"don't call me dumb"},{"pattern":"^(?:deixa|deixe|para|pare)\\s+de\\s+ser\\s+burr[oa]$","to":"stop being dumb"},{"pattern":"^que\\s+burrice$","to":"that was dumb"},{"pattern":"^(?:eu\\s+)?pisei\\s+na\\s+bola$","to":"I messed up"},{"pattern":"^foi\\s+mal,?\\s+(?:eu\\s+)?pisei\\s+na\\s+bola$","to":"sorry, I messed up"},{"pattern":"^(?:voc[eê]|vc|tu)\\s+pisou\\s+na\\s+bola\\s+comigo$","to":"you let me down"},{"pattern":"^(?:eu\\s+)?vacilei$","to":"I messed up"},{"pattern":"^foi\\s+vacilo\\s+meu$","to":"that was my bad"},{"pattern":"^(?:n[aã]o|n|nn)\\s+viaja$","to":"don't be ridiculous"},{"pattern":"^(?:eu\\s+)?viajei\\s+na\\s+maionese$","to":"I was way off"},{"pattern":"^(?:eu\\s+)?(?:t[oô]|estou)\\s+boiando$","to":"I'm lost"},{"pattern":"^(?:eu\\s+)?(?:n[aã]o|n|nn)\\s+(?:t[oô]|estou)\\s+acompanhando$","to":"I'm not following"},{"pattern":"^(?:agora\\s+caiu\\s+a\\s+ficha|caiu\\s+a\\s+ficha\\s+agora)$","to":"it just clicked"},{"pattern":"^(?:eu\\s+)?(?:t[oô]|estou)\\s+por\\s+fora$","to":"I'm out of the loop"},{"pattern":"^me\\s+(?:p[oõ]e|ponha)\\s+a\\s+par$","to":"fill me in"},{"pattern":"^me\\s+d[aá]\\s+um\\s+toque$","to":"let me know"},{"pattern":"^(?:eu\\s+)?(?:t[oô]|estou)\\s+de\\s+saco\\s+cheio$","to":"I'm fed up"},{"pattern":"^(?:n[aã]o|n|nn)\\s+ench(?:e|a)\\s+o\\s+saco$","to":"stop bugging me"},{"pattern":"^(?:eu\\s+)?(?:t[oô]|estou)\\s+de\\s+boa\\s+com\\s+isso$","to":"I'm cool with that"},{"pattern":"^(?:fica|fique)\\s+[aà]\\s+vontade$","to":"make yourself comfortable"},{"pattern":"^nem\\s+esquenta$","to":"don't worry about it"},{"pattern":"^(?:me\\s+)?deu\\s+branco$","to":"my mind went blank"},{"pattern":"^(?:eu\\s+)?(?:t[oô]|estou)\\s+brincando$","to":"I'm kidding"},{"pattern":"^(?:(?:voc[eê]|vc)\\s+)?(?:t[aá]|est[aá])\\s+me\\s+zoando$","to":"are you kidding me"},{"pattern":"^sem\\s+condi[çc][oõ]es$","to":"I can't even"},{"pattern":"^(?:eu\\s+)?(?:n[aã]o|n|nn)\\s+vou\\s+dar\\s+conta$","to":"I won't be able to handle it"},{"pattern":"^isso\\s+(?:n[aã]o|n|nn)\\s+[eé]\\s+(?:a\\s+)?minha\\s+praia$","to":"that's not my thing"}],"exactTranslate":[{"from":"para","to":"stop"},{"from":"para!","to":"stop!"},{"from":"bom dia pra quem quase perdeu a manhã inteira","to":"good morning to whoever almost missed the whole morning"},{"from":"quer jogar uma mais tarde?","to":"wanna play a game later?"},{"from":"foi mal, só vi agora. você ainda tá acordada?","to":"sorry, I just saw this. are you still awake?"},{"from":"tô sim mas já desisti de jogar kkk","to":"yeah, but I already gave up on playing lol"},{"from":"mais ou menos, fui dormir tarde estudando","to":"kinda, I stayed up late studying"},{"from":"a oferta de jogar ainda tá de pé?","to":"is that offer to play still on the table?"},{"from":"aproveita antes que apareça uma excursão inteira do nada","to":"enjoy it before a whole tour group shows up out of nowhere"},{"from":"ainda quer jogar ou hoje já não rola mais?","to":"do you still wanna play or is tonight not happening anymore?"},{"from":"sabiaaa, agora você merece não fazer absolutamente nada","to":"I knew ittt, now you deserve to do absolutely nothing"},{"from":"problema da Maya de amanhã. vai dormir","to":"that's tomorrow Maya's problem. go to sleep"},{"from":"o sonho acaba quando alguém marca uma reunião com câmera às oito da manhã","to":"the dream ends when someone schedules an on-camera meeting for eight in the morning"},{"from":"criminoso","to":"that's criminal"},{"from":"eu imaginei kkk tá tranquila","to":"I figured lol, you're good"},{"from":"aham","to":"uh-huh"},{"from":"hoje eu passo, minha cabeça já tá cheia demais","to":"I'll pass today, my head's already too full"},{"from":"dormi nove horas e ainda acordaria de novo se pudesse","to":"I slept for nine hours and I'd still go back to sleep if I could"},{"from":"até as seis, mas provavelmente vou sair atrasada","to":"until six, but I'll probably get out late"},{"from":"tá tudo bem entre a gente, eu só preferi falar","to":"we're good, I just wanted to say something"},{"from":"e eu prefiro que você fale mesmo, obrigado por ser direta","to":"and I'd rather you say something, thanks for being direct"},{"from":"acordei com chuva e agora não quero sair da cama","to":"I woke up to rain and now I don't wanna get out of bed"},{"from":"infelizmente minhas contas não aceitaram essa justificativa","to":"unfortunately my bills didn't accept that excuse"},{"from":"tô, sem sono nenhum","to":"yeah, I'm not tired at all"},{"from":"bom dia gente, quanto tempo","to":"morning everyone, it's been a while"},{"from":"a gente não sumiu, você que nunca mais apareceu","to":"we didn't disappear, you're the one who stopped showing up"},{"from":"eu topo, mas só fico livre depois das nove","to":"I'm down, but I won't be free until after nine"},{"from":"menos pior do que eu esperava","to":"not as bad as I expected"},{"from":"meu chefe marcou reunião faltando dez minutos pra eu sair","to":"my boss scheduled a meeting ten minutes before I was supposed to leave"},{"from":"isso aí já é perseguição pessoal","to":"that's basically a personal attack at this point"},{"from":"por mim sim, o que vocês querem jogar?","to":"I'm down, what do you guys wanna play?"},{"from":"já criei a lobby, faltam vocês","to":"I already made the lobby, just waiting on you guys"},{"from":"hoje eu acordei estranhamente disposta","to":"I woke up weirdly energized today"},{"from":"voltou, era só o Discord sendo o Discord","to":"it's back, it was just Discord being Discord"},{"from":"todo mundo pronto? vou dar play","to":"everyone ready? I'm gonna press play"},{"from":"espera, meu áudio tá atrasado","to":"wait, my audio's out of sync"},{"from":"achei meio paia vocês terem começado sem me chamar","to":"it was kinda lame that you guys started without inviting me"},{"from":"as notificações não chegaram pra mim, eu realmente não vi","to":"I didn't get the notifications, I genuinely didn't see them"},{"from":"foi mal então, achei que você tava ignorando","to":"my bad then, I thought you were ignoring this"},{"from":"nem me lembra","to":"don't remind me"},{"from":"clássico, todo mundo vai terminar cinco minutos antes","to":"classic, everyone's gonna finish five minutes before"},{"from":"vou apagar cedo hoje, boa noite gente","to":"I'm gonna pass out early tonight, good night guys"},{"from":"entra em call, eu tô fazendo jantar","to":"hop in vc, I'm making dinner"},{"from":"já vou, só vou terminar isso aqui","to":"I'm coming, just finishing this up"},{"from":"vou trocar a entrada e entrar de novo","to":"I'm gonna switch inputs and rejoin"},{"from":"como a gente foi de jogar Valorant pra ver vídeo de culinária","to":"how did we go from playing Valorant to watching cooking videos"},{"from":"esse vídeo apareceu pra mim e infelizmente lembrei de vocês","to":"this video popped up for me and unfortunately it reminded me of you guys"},{"from":"o infelizmente foi necessário?","to":"was the unfortunately necessary?"},{"from":"vou nessa antes que eu estrague meu sono de novo","to":"I'm gonna head out before I ruin my sleep schedule again"},{"from":"não acredito que eu aceitei trabalhar tão cedo","to":"I can't believe I agreed to work this early"},{"from":"não é dinheiro suficiente pra pensar nele","to":"it's not enough money to think about it"},{"from":"quer distrair a cabeça jogando alguma coisa?","to":"wanna take your mind off things and play something?"},{"from":"a gente espera, ninguém tá pronto mesmo","to":"we'll wait, no one's ready anyway"},{"from":"aconteceram vários eventos paralelos kkkkk","to":"a bunch of other things happened lmao"},{"from":"perfeito, tô entrando","to":"perfect, I'm joining"},{"from":"vocês podiam ter me tirado da call mds","to":"you guys could've disconnected me from vc omg"},{"from":"odeio vocês","to":"I hate you guys"},{"from":"eu topo, e dessa vez vou aparecer no horário","to":"I'm down, and this time I'll show up on time"},{"from":"valeu pelo mês gente, foi caótico mas foi divertido","to":"thanks for this month guys, it was chaotic but it was fun"},{"from":"vou apagar já já","to":"I'm about to pass out"},{"from":"eu tava mutado esse tempo todo?","to":"was I muted that whole time?"},{"from":"isso saiu mais grosso do que eu queria","to":"that came out harsher than I meant"},{"from":"achei que tinha me esquecido","to":"I thought you'd forgotten about me"},{"from":"hoje tá parado aqui","to":"it's slow here today"},{"from":"acordei morrendo de sono","to":"I woke up really sleepy"},{"from":"não printa isso","to":"don't screenshot that"},{"from":"a gente nunca consegue marcar","to":"we can never find a time"},{"from":"manda invite","to":"send me the invite"},{"from":"dormi igual uma pedra","to":"I slept like a rock"},{"from":"cheguei no trabalho","to":"I just got to work"},{"from":"tô no almoço agora","to":"I'm on my lunch break rn"},{"from":"meu chefe tá me enchendo o saco","to":"my boss is getting on my nerves"},{"from":"só vou tomar banho e entro","to":"I'll hop on after I shower"},{"from":"me dá uns 20 min","to":"gimme like 20 minutes"},{"from":"vale a pena?","to":"is it worth it?"},{"from":"tô assistindo uma série","to":"I'm watching a show"},{"from":"eu tava resolvendo umas coisas","to":"I was taking care of some stuff"},{"from":"meu Discord não notificou","to":"I didn't get a Discord notification"},{"from":"prefiro que você seja sincero","to":"I'd rather you be honest"},{"from":"bom dia seus desocupados","to":"morning, you bums"},{"from":"alguém vai entrar hoje?","to":"anyone getting on today?"},{"from":"tira ele da party","to":"kick him from the party"},{"from":"eu avisei","to":"I told you"},{"from":"bora trocar de jogo","to":"let's play something else"},{"from":"vocês tão em call?","to":"are you guys in vc?"},{"from":"ninguém me responde nessa porra","to":"nobody fucking answers me"},{"from":"minha mãe entrou no quarto","to":"my mom came into my room"},{"from":"vou pegar água","to":"I'm gonna grab some water"},{"from":"para de inventar","to":"stop making stuff up"},{"from":"não acredito nisso","to":"I can't believe this"},{"from":"vocês são horríveis","to":"you guys are the worst"},{"from":"você ainda quer jogar algum dia?","to":"do you still wanna play sometime?"},{"from":"dessa vez vai","to":"it'll work out this time"},{"from":"confirma comigo amanhã","to":"check with me tomorrow"},{"from":"gostei que você lembrou","to":"I'm glad you remembered"},{"from":"você lembra de tudo kkk","to":"you remember everything lol"},{"from":"parece que foi ontem","to":"feels like yesterday"},{"from":"o tempo passou rápido","to":"time flew by"},{"from":"highkey quero jogar agora","to":"highkey wanna play rn"},{"from":"sorry pelo spam","to":"sorry for the spam"},{"from":"tranquilo nada, uma cliente já brigou comigo por causa de gelo","to":"not even close, a customer already argued with me over ice"},{"from":"Maya mesmo, e você?","to":"just Maya, what about you?"},{"from":"justo, não queria ter te deixado no vácuo","to":"fair, I didn't mean to leave you hanging"},{"from":"tá tudo bem, eu também esqueço de olhar o Discord direto","to":"it's all good, I forget to check Discord all the time too"},{"from":"você prefere jogar em call ou sem?","to":"do you prefer playing on voice or not?"},{"from":"pode ser, mas vou ficar mutada um pouco porque minha família tá aqui","to":"sure, but I'll be muted for a bit because my family is here"},{"from":"vai dar bom, você parece saber bastante disso","to":"you'll do fine, you seem to know a lot about that stuff"},{"from":"eu queria, mas se eu abrir o jogo hoje já era. amanhã eu topo","to":"I want to, but if I open the game today it's over for me. I'm down tomorrow"},{"from":"meu amigo chamou pra jogar hoje, quer entrar com a gente?","to":"my friend asked me to play today, wanna join us?"},{"from":"totalmente justo, posso perguntar se ele topa jogar sem call primeiro","to":"totally fair, I can ask if he's okay playing without voice first"},{"from":"vdd","to":"true"},{"from":"simmm, me chama quando forem jogar","to":"yeah, hmu when you guys play"},{"from":"se isso acontecer comigo, não precisa inventar desculpa. só fala que precisa de espaço","to":"if that happens with me, you don't have to make up an excuse. just say you need some space"},{"from":"obrigada por ontem, eu tava bem sobrecarregada","to":"thanks for yesterday, I was really overwhelmed"},{"from":"so far sim, tô de folga pelo menos","to":"so far yeah, at least I have the day off"},{"from":"desculpa, eu capotei antes de responder","to":"sorry, I passed out before I could reply"},{"from":"tá de pé ainda?","to":"are we still on?"},{"from":"não começa ainda, tô atualizando o jogo","to":"don't start yet, I'm updating the game"},{"from":"para de falar com a gente e vai terminar então kkk","to":"stop talking to us and go finish it then lol"},{"from":"honestly não, vou pegar agora","to":"honestly, no, I'm gonna get some now"},{"from":"bom dia meus queridos desempregados","to":"good morning, my dear unemployed people"},{"from":"alguém entra em call comigo enquanto eu arrumo o quarto?","to":"anyone wanna hop in vc with me while I clean my room?"},{"from":"quero sim, me chama quando vocês entrarem","to":"yeah, hmu when you guys get on"},{"from":"hoje eu realmente vou dormir cedo, não me chamem","to":"I'm actually going to bed early tonight, don't invite me to anything"},{"from":"eu posso entrar, mas fair warning eu tô horrível hoje","to":"I can join, but fair warning, I feel awful today"},{"from":"a gente tá na call falando de absolutamente nada","to":"we're in vc talking about absolutely nothing"},{"from":"eu dormi com o fone na cabeça de novo","to":"I fell asleep with my headset on again"},{"from":"quanto tempo, você não aparecia aqui fazia dias","to":"it's been a while, you hadn't been around in days"},{"from":"eu tava viajando e quase não abri o Discord","to":"I was traveling and barely checked Discord"},{"from":"bora fechar o mês com uma call hoje?","to":"wanna end the month with a vc tonight?"},{"from":"quanto tempo","to":"it's been a while"},{"from":"quanto tempo!","to":"it's been a while!"},{"from":"quanto tempo kkk","to":"it's been a while lol"},{"from":"nossa, quanto tempo","to":"wow, it's been a while"},{"from":"nossa, quanto tempo!","to":"wow, it's been a while!"},{"from":"caramba, quanto tempo","to":"wow, it's been a while"},{"from":"faz tempo que a gente não se fala","to":"it's been a while since we last talked"},{"from":"faz tempo que não conversamos","to":"it's been a while since we last talked"},{"from":"quanto tempo que a gente não se fala","to":"it's been a while since we last talked"},{"from":"quanto tempo, como você tá?","to":"it's been a while, how are you?"},{"from":"quanto tempo, como vc tá?","to":"it's been a while, how are you?"},{"from":"quanto tempo, tudo bem?","to":"it's been a while, how are you?"},{"from":"quanto tempo?","to":"how long?"},{"from":"quanto tempo demora?","to":"how long does it take?"},{"from":"quanto tempo isso demora?","to":"how long does this take?"},{"from":"quanto tempo vai demorar?","to":"how long is it gonna take?"},{"from":"bom dia gente","to":"morning everyone"},{"from":"alguém acordado?","to":"anyone awake?"},{"from":"acordei atrasada pra aula de novo","to":"i woke up late for class again"},{"from":"eu nem dormi ainda","to":"i haven't even slept yet"},{"from":"tô indo trabalhar, respondo depois","to":"i'm heading to work, i'll reply later"},{"from":"hoje eu tô disponível depois das seis","to":"i'm free after six today"},{"from":"alguém anima jogar mais tarde?","to":"anyone down to play later?"},{"from":"eu topo, mas só depois do trabalho","to":"i'm down, but only after work"},{"from":"me marca quando vocês forem","to":"ping me when you guys start"},{"from":"fechou, te aviso","to":"sounds good, i'll let you know"},{"from":"meu intervalo acabou, volto mais tarde","to":"my break's over, i'll be back later"},{"from":"desculpa o sumiço, hoje tá corrido","to":"sorry i disappeared, today's been hectic"},{"from":"como tá o dia de vocês?","to":"how's everyone's day going?"},{"from":"horrível, esse cliente não para de reclamar","to":"awful, this customer won't stop complaining"},{"from":"pelo menos já passou da metade","to":"at least it's already past the halfway point"},{"from":"true, podia ser pior","to":"true, could be worse"},{"from":"alguém quer entrar em call enquanto eu termino isso?","to":"anyone wanna hop in vc while i finish this?"},{"from":"não consigo falar agora, mas posso ficar ouvindo","to":"i can't talk rn, but i can listen"},{"from":"entra aí mesmo","to":"join anyway"},{"from":"já tô entrando","to":"joining now"},{"from":"a professora cancelou a aula do nada","to":"the professor canceled class out of nowhere"},{"from":"então você tá livre agora?","to":"so are you free now?"},{"from":"por enquanto sim","to":"for now, yeah"},{"from":"quer jogar uma partida rapidinha?","to":"wanna play a quick game?"},{"from":"eu queria, mas tenho um trabalho pra entregar","to":"i'd love to, but i've got an assignment due"},{"from":"tranquilo, fica pra depois","to":"no worries, we can do it later"},{"from":"talvez à noite eu consiga","to":"i might be able to tonight"},{"from":"beleza, me avisa se der","to":"alright, lmk if you can"},{"from":"terminei finalmente","to":"finally done"},{"from":"aí sim, entra na call","to":"nice, hop in vc"},{"from":"bora então?","to":"shall we, then?"},{"from":"já abri o jogo","to":"i've got the game open"},{"from":"segura dois minutinhos","to":"gimme two minutes"},{"from":"dois minutos de quem sempre demora meia hora","to":"two minutes from the person who always takes half an hour"},{"from":"para kkkkk hoje vai ser rápido","to":"stop lmao, it'll be quick today"},{"from":"quem vai criar a lobby?","to":"who's making the lobby?"},{"from":"manda o código aqui","to":"drop the code here"},{"from":"meu jogo travou na tela de loading","to":"my game's stuck on the loading screen"},{"from":"caiu pra todo mundo ou só pra mim?","to":"did everyone get disconnected or just me?"},{"from":"só você, entra de novo","to":"just you, join again"},{"from":"wtf, por que meu ping tá tão alto?","to":"wtf, why is my ping so high?"},{"from":"tenta reiniciar o roteador talvez","to":"maybe try restarting your router"},{"from":"vocês ainda vão jogar hoje?","to":"are you guys still playing today?"},{"from":"acho que sim, só estamos esperando o leo","to":"i think so, we're just waiting for leo"},{"from":"ele falou que vinha e sumiu","to":"he said he was coming and disappeared"},{"from":"clássico dele","to":"classic him"},{"from":"desculpa gente, aconteceu um negócio aqui em casa","to":"sorry guys, something came up at home"},{"from":"tá tudo bem?","to":"is everything okay?"},{"from":"tá sim, só não vou conseguir entrar hoje","to":"yeah, i just won't be able to join today"},{"from":"de boa, cuida das suas coisas","to":"all good, take care of what you need to"},{"from":"a gente tenta amanhã","to":"we can try again tomorrow"},{"from":"tomara que fique tudo bem","to":"hope everything's okay"},{"from":"alguém quer jogar comigo ou vão me ignorar de novo?","to":"anyone wanna play with me or are you guys gonna ignore me again?"},{"from":"eu não te ignorei, tava longe do pc","to":"i wasn't ignoring you, i was away from my pc"},{"from":"sei, vou fingir que acredito","to":"sure, i'll pretend i believe you"},{"from":"entra aí, tô sozinho na lobby","to":"hop on, i'm alone in the lobby"},{"from":"me dá cinco minutos","to":"gimme five minutes"},{"from":"sem pressa, ainda tô escolhendo personagem","to":"no rush, i'm still picking a character"},{"from":"sorry, eu pensei que vocês já tinham começado","to":"sorry, i thought you guys had already started"},{"from":"ainda não, tamo esperando você","to":"not yet, we're waiting for you"},{"from":"ah então já vou","to":"oh okay, I'm coming now"},{"from":"mais uma e eu vou dormir","to":"one more then i'm going to bed"},{"from":"você falou isso três partidas atrás","to":"you said that three games ago"},{"from":"agora é sério kkk","to":"i'm serious this time lol"},{"from":"foi mal, eu apaguei no meio da call","to":"sorry, i passed out during the call"},{"from":"relaxa, a gente percebeu","to":"no worries, we noticed"},{"from":"ainda tem alguém acordado?","to":"anyone still up?"},{"from":"tô aqui mas quase dormindo","to":"i'm here but barely awake"},{"from":"ainda tá de pé pra hoje?","to":"are we still on for today?"},{"from":"acho que sim, mas posso me atrasar","to":"i think so, but i might be late"},{"from":"talvez meia hora","to":"maybe half an hour"},{"from":"sem problema, a gente espera","to":"no worries, we'll wait"},{"from":"meu pc resolveu atualizar justo agora","to":"my pc decided to update right now"},{"from":"lógico que resolveu","to":"of course it did"},{"from":"pode começar sem mim","to":"you can start without me"},{"from":"eu entro quando terminar","to":"i'll join when it's done"},{"from":"valeu por essa semana, foi divertido","to":"thanks for this week, it was fun"},{"from":"mesmo com metade dos planos dando errado","to":"even though half our plans fell through"},{"from":"semana que vem a gente tenta de novo","to":"we'll try again next week"},{"from":"me chama mesmo se eu estiver offline","to":"ping me even if i'm offline"},{"from":"oii, você apareceu nas minhas sugestões então fiquei curiosa kkk","to":"hii, you popped up in my suggestions so i got curious lol"},{"from":"foi mal se foi meio aleatório","to":"sorry if that was kinda random"},{"from":"como você tá?","to":"how are you?"},{"from":"o que você anda fazendo ultimamente?","to":"what have you been up to lately?"},{"from":"hi, hoje eu tô disponível","to":"hi, i'm free today"},{"from":"hoje eu tô livre se quiser jogar alguma coisa","to":"i'm free today if you wanna play something"},{"from":"sem pressão, só achei que seria legal","to":"no pressure, i just thought it'd be fun"},{"from":"talvez mais tarde","to":"maybe later"},{"from":"de boa, me avisa","to":"all good, just lmk"},{"from":"vou estar por aqui","to":"i'll be around"},{"from":"e aí, ainda tá afim de jogar?","to":"hey, are you still down to play?"},{"from":"ou deixa pra outro dia?","to":"or should we do it another day?"},{"from":"acho que você ficou ocupado kkk","to":"i'm guessing you got busy lol"},{"from":"sem pressa, responde quando puder","to":"no rush, reply whenever you can"},{"from":"boa noitee","to":"goodnightt"},{"from":"bom diaa, dormiu bem?","to":"good morningg, did you sleep well?"},{"from":"não precisa responder agora, sei que tá cedo","to":"you don't have to reply rn, i know it's early"},{"from":"eu trabalho até as seis hoje","to":"i work until six today"},{"from":"depois disso eu consigo jogar","to":"i can play after that"},{"from":"tá livre hoje à noite?","to":"are you free tonight?"},{"from":"tô no intervalo agora","to":"i'm on my break rn"},{"from":"como tá seu dia?","to":"how's your day going?"},{"from":"boa tarde","to":"hey"},{"from":"saio do trabalho daqui a pouco","to":"i get off work soon"},{"from":"te chamo quando chegar em casa","to":"i'll hit you up when i get home"},{"from":"cheguei em casa agora","to":"i just got home"},{"from":"ainda quer jogar?","to":"still wanna play?"},{"from":"acho que hoje não vai rolar né kkk","to":"guess it's not happening today lol"},{"from":"sem problema, só queria saber pra não ficar esperando","to":"no worries, i just wanted to know so i wasn't waiting around"},{"from":"se não quiser jogar, pode falar de boa","to":"it's totally fine if you don't feel like playing, just lmk"},{"from":"foi mal, capotei","to":"sorry, i passed out"},{"from":"relaxa, acontece","to":"you're good, it happens"},{"from":"ngl achei que você tinha me ignorado","to":"ngl i thought you were ignoring me"},{"from":"mas tá tudo bem kkk","to":"but we're good lol"},{"from":"você consegue jogar hoje?","to":"can you play today?"},{"from":"talvez outro dia, essa semana tá corrida","to":"maybe another day, this week's been kinda hectic"},{"from":"tranquilo, me avisa quando estiver mais livre","to":"no worries, just lmk when you have more time"},{"from":"não quero ficar te pressionando","to":"i don't wanna pressure you"},{"from":"a gente pode só conversar também, não precisa ser jogo","to":"we can just talk too, it doesn't have to be a game"},{"from":"o que você faz da vida?","to":"what do you do for work?"},{"from":"o que você faz de bom?","to":"what are you up to?"},{"from":"heyy, como foi o trabalho?","to":"heyy, how was work?"},{"from":"tive um dia longo pra caralho","to":"i had such a long-ass day"},{"from":"só quero desligar o cérebro e jogar alguma coisa","to":"i just wanna turn my brain off and play something"},{"from":"você entra hoje?","to":"are you getting on today?"},{"from":"posso jogar só umas duas partidas","to":"i can only play a couple games"},{"from":"qual jogo você tá afim?","to":"what do you feel like playing?"},{"from":"qualquer coisa pra mim tá bom","to":"i'm down for whatever"},{"from":"você escolhe","to":"you pick"},{"from":"já aviso que eu sou ruim kkk","to":"just a heads up, i'm bad lol"},{"from":"não me julga se eu fizer merda","to":"don't judge me if i mess up"},{"from":"me carrega então","to":"carry me then"},{"from":"entra na call?","to":"wanna hop in vc?"},{"from":"hoje prefiro jogar sem call, tudo bem?","to":"i'd rather play without vc today, is that okay?"},{"from":"não é nada pessoal, só tô sem energia pra falar","to":"it's nothing personal, i just don't have the energy to talk rn"},{"from":"posso só ouvir se quiser","to":"i can just listen if you want"},{"from":"sorry, eu achei que você ainda tava online","to":"sorry, i thought you were still online"},{"from":"tô free hoje depois das oito","to":"i'm free after eight today"},{"from":"maybe amanhã?","to":"maybe tomorrow?"},{"from":"eu topo, but só mais tarde","to":"i'm down, just not until later"},{"from":"não precisa responder rn","to":"you don't have to reply rn"},{"from":"me chama when you're free","to":"hmu when you're free"},{"from":"idk se você ainda quer jogar","to":"idk if you still wanna play"},{"from":"btw, ainda tá de pé?","to":"btw, are we still on?"},{"from":"wdym, achei que a gente tinha combinado","to":"wdym, I thought we'd agreed"},{"from":"tá acordado?","to":"you still up?"},{"from":"eu devia estar dormindo kkk","to":"i should be asleep lol"},{"from":"perdi o sono e pensei em jogar","to":"i couldn't sleep and thought i'd play something"},{"from":"se eu sumir, eu dormi","to":"if i disappear, i fell asleep"},{"from":"não quero te acordar, responde amanhã","to":"i don't wanna wake you up, you can reply tomorrow"},{"from":"ainda tá de pé pra jogar?","to":"are you still down to play?"},{"from":"a gente joga por uma horinha e vai dormir","to":"we can play for like an hour and then go to bed"},{"from":"meu jogo crashou, já volto","to":"my game crashed, brb"},{"from":"minha net tá horrível hoje","to":"my internet's awful today"},{"from":"foi divertido ontem, mesmo com meu jogo crashando kkk","to":"yesterday was fun even with my game crashing lol"},{"from":"eu tava animada pra finalmente jogar com você","to":"i was looking forward to finally playing with you"},{"from":"valeu por jogar comigo","to":"thanks for playing with me"},{"from":"quando quiser jogar de novo, me avisa","to":"lmk whenever you wanna play again"},{"from":"não quero ser a única sempre chamando","to":"i don't wanna be the only one always asking"},{"from":"não precisa ser agora, só quero saber se você ainda tem vontade","to":"it doesn't have to be right now, i just wanna know if you still want to"}],"protectedTerms":[{"term":"Counter-Strike 2"},{"term":"Stardew Valley"},{"term":"Lethal Company"},{"term":"Dead by Daylight"},{"term":"Baldur's Gate 3"},{"term":"Risk of Rain 2"},{"term":"Risk of Rain"},{"term":"League of Legends"},{"term":"Arc Raiders"},{"term":"New York"},{"term":"FINAL FANTASY XIV"},{"term":"VRChat"},{"term":"Discord"},{"term":"Roblox"},{"term":"Minecraft"},{"term":"VALORANT"},{"term":"Moonhaven"},{"term":"Pokémon TCG"},{"term":"Pokémon"},{"term":"Pokemon"},{"term":"Gholdengo"},{"term":"Mega Absol"},{"term":"Absol"},{"term":"TCG"},{"term":"Bicyclists"},{"term":"Wubby"},{"term":"Mickey Mouse"},{"term":"online Mickeys"},{"term":"EPIC"},{"term":"LoL"}],"preTranslate":[{"from":"mas no começo eu não achei tão legal","to":"but I didn't like it that much at first"},{"from":"mas no comeco eu nao achei tao legal","to":"but I didn't like it that much at first"},{"from":"mano do céu","to":"oh my god"},{"from":"mds do céu","to":"oh my god"},{"from":"caraca","to":"damn"},{"from":"caramba","to":"damn"},{"from":"cacete","to":"damn"},{"from":"eita porra","to":"holy shit"},{"from":"eita","to":"damn"},{"from":"vish","to":"yikes"},{"from":"vixe","to":"yikes"},{"from":"ixi","to":"yikes"},{"from":"ih rapaz","to":"oh damn"},{"from":"oxe","to":"wait what"},{"from":"oxente","to":"wait what"},{"from":"afe","to":"ugh"},{"from":"aff","to":"ugh"},{"from":"socorro","to":"help"},{"from":"socorro mano","to":"dude help"},{"from":"puta que pariu","to":"holy shit"},{"from":"puta merda","to":"holy shit"},{"from":"que porra é essa","to":"what the fuck is this"},{"from":"que porra","to":"what the fuck"},{"from":"nem fudendo","to":"no fucking way"},{"from":"nem a pau","to":"no way"},{"from":"nem ferrando","to":"no way"},{"from":"do nada","to":"out of nowhere"},{"from":"sem meme","to":"no joke"},{"from":"sem zoeira","to":"no joke"},{"from":"sem brincadeira","to":"no joke"},{"from":"sério mesmo","to":"for real"},{"from":"na moral","to":"for real"},{"from":"na moralzinha","to":"for real"},{"from":"mano","to":"dude"},{"from":"meu mano","to":"my dude"},{"from":"parça","to":"bro"},{"from":"broder","to":"brother"},{"from":"brodi","to":"bro"},{"from":"véi","to":"dude"},{"from":"vei","to":"dude"},{"from":"mlk","to":"dude"},{"from":"eaí","to":"what's up"},{"from":"eae","to":"what's up"},{"from":"coe","to":"what's up"},{"from":"coé","to":"what's up"},{"from":"opa","to":"hey"},{"from":"oi sumido","to":"hey stranger"},{"from":"bom dia mano","to":"morning dude"},{"from":"vlw","to":"thanks"},{"from":"obrigadão","to":"thanks a lot"},{"from":"brigadão","to":"thanks a lot"},{"from":"tmj","to":"I got you"},{"from":"mals","to":"my bad"},{"from":"meio paia","to":"kinda lame"},{"from":"paia","to":"lame"},{"from":"brabíssimo","to":"insane"},{"from":"daora","to":"cool"},{"from":"muito foda","to":"really sick"},{"from":"foda demais","to":"so damn good"},{"from":"insano","to":"insane"},{"from":"bizarro","to":"crazy"},{"from":"doideira","to":"crazy"},{"from":"loucurada","to":"crazy stuff"},{"from":"seloco","to":"that's crazy"},{"from":"se loko","to":"that's crazy"},{"from":"se louco","to":"that's crazy"},{"from":"tá maluco","to":"that's crazy"},{"from":"ta maluco","to":"that's crazy"},{"from":"tá doido","to":"that's crazy"},{"from":"ta doido","to":"that's crazy"},{"from":"chapou","to":"lost it"},{"from":"cringe","to":"cringe"},{"from":"que vergonha alheia","to":"that's secondhand embarrassment"},{"from":"vergonha alheia","to":"secondhand embarrassment"},{"from":"chorando de rir","to":"crying laughing"},{"from":"intankável","to":"unhinged"},{"from":"intankavel","to":"unhinged"},{"from":"real oficial","to":"for real"},{"from":"na verdade","to":"actually"},{"from":"atendimento ao cliente","to":"customer service"},{"from":"conversar por voz","to":"talk over voice chat"},{"from":"literalmente eu","to":"literally me"},{"from":"eu real","to":"literally me"},{"from":"caiu a ficha","to":"it finally clicked"},{"from":"pode crer","to":"for sure"},{"from":"sdds","to":"saudades"},{"from":"sdd","to":"saudades"},{"from":"qq coisa","to":"qualquer coisa"},{"from":"ctz","to":"com certeza"},{"from":"dnv","to":"de novo"},{"from":"dps","to":"depois"},{"from":"agr","to":"agora"},{"from":"hj","to":"hoje"},{"from":"qnd","to":"quando"},{"from":"qdo","to":"quando"},{"from":"cmg","to":"comigo"},{"from":"ctg","to":"com você"},{"from":"gnt","to":"gente"},{"from":"glr","to":"galera"},{"from":"pfv","to":"por favor"},{"from":"pfvr","to":"por favor"},{"from":"por favor","to":"please"},{"from":"obg","to":"obrigado"},{"from":"obgd","to":"obrigado"},{"from":"flw","to":"see ya"},{"from":"tchau","to":"bye"},{"from":"add","to":"add"},{"from":"msm","to":"mesmo"},{"from":"sqn","to":"said no one ever"},{"from":"né","to":"right"},{"from":"neh","to":"right"},{"from":"tipo assim","to":"like"},{"from":"meio que","to":"kinda"},{"from":"literalmente","to":"literally"},{"from":"basicamente","to":"basically"},{"from":"n sei","to":"não sei"},{"from":"sla","to":"sei lá"},{"from":"nn","to":"não","flags":"g"},{"from":"ss","to":"sim","flags":"g"},{"from":"pprt","to":"for real"},{"from":"papo reto","to":"for real"},{"from":"manda print","to":"send a screenshot"},{"from":"tirar print","to":"take a screenshot"},{"from":"dm","to":"DM"},{"from":"pv","to":"DM"},{"from":"manda dm","to":"send me a DM"},{"from":"server","to":"server"},{"from":"servidor","to":"server"},{"from":"canal","to":"channel"},{"from":"banir","to":"ban"},{"from":"mutar","to":"mute"},{"from":"desmutar","to":"unmute"},{"from":"me marca","to":"ping me"},{"from":"não me marca","to":"don't ping me"},{"from":"nao me marca","to":"don't ping me"},{"from":"bugado","to":"bugged"},{"from":"crashado","to":"crashed"},{"from":"resetar","to":"reset"},{"from":"reiniciar","to":"restart"},{"from":"corrigir","to":"fix"},{"from":"dar erro","to":"throw an error"},{"from":"não funciona","to":"doesn't work"},{"from":"nao funciona","to":"doesn't work"},{"from":"como assim não funciona","to":"what do you mean it doesn't work"},{"from":"como assim nao funciona","to":"what do you mean it doesn't work"},{"from":"como assim","to":"what do you mean"},{"from":"como você tem um wallpaper animado","to":"how do you get an animated wallpaper"},{"from":"como vc tem um wallpaper animado","to":"how do you get an animated wallpaper"},{"from":"como você tem wallpaper animado","to":"how do you get an animated wallpaper"},{"from":"como vc tem wallpaper animado","to":"how do you get an animated wallpaper"},{"from":"como você tem um papel de parede animado","to":"how do you get an animated wallpaper"},{"from":"como vc tem um papel de parede animado","to":"how do you get an animated wallpaper"},{"from":"wallpaper que se mexe","to":"wallpaper that moves"},{"from":"papel de parede que se mexe","to":"wallpaper that moves"},{"from":"wallpaper animado","to":"animated wallpaper"},{"from":"papel de parede animado","to":"animated wallpaper"},{"from":"wallpaper se mexendo","to":"moving wallpaper"},{"from":"papel de parede se mexendo","to":"moving wallpaper"},{"from":"wallpaper em movimento","to":"moving wallpaper"},{"from":"papel de parede em movimento","to":"moving wallpaper"},{"from":"foto de perfil","to":"profile picture"},{"from":"banner de perfil","to":"profile banner"},{"from":"como faz pra","to":"how do you"},{"from":"como faz para","to":"how do you"}],"englishPassthrough":[{"pattern":"^\\s*(?:h+i+|he+y+|hello+|yo+)\\s*[!?.]*\\s*$"},{"pattern":"^\\s*(?:h+i+|he+y+|hello+|yo+)\\s+(?:<@!?\\d+>|@[\\p{L}\\p{N}_.-]+)\\s*[!?.]*\\s*$"},{"pattern":"^\\s*(?:ye+s+|yeah+|yep+|yup+|no|nope+|nah+|cool|nice|sure|okay|ok|great|awesome|perfect|fair|same|true|bet|word|damn|wow|maybe|fine|lol|lmao|thanks|sorry|alright|actually|whatever|anyway|real|deal)\\s*[!?.]*\\s*$"},{"pattern":"^\\s*(?:all\\s+good|my\\s+bad|fair\\s+enough|will\\s+do|let\\s+me\\s+know)\\s*[!?.]*\\s*$"},{"pattern":"^\\s*(?:thanks|thank\\s+you)(?:\\s+(?:bro|dude|man))?\\s*[!?.]*\\s*$"},{"pattern":"^\\s*that\\s+sounds\\s+(?:nice|cool|good|great|awesome|fun|rough|hard)\\s*[!?.]*\\s*$"},{"pattern":"^\\s*how(?:'s|\\s+is|\\s+was)\\s+your\\s+(?:day|night|week|weekend)\\s*[?!.]*\\s*$"}],"englishShorthand":[{"pattern":"\\bh+i+\\b","to":"hi"},{"pattern":"\\bhe+y+\\b","to":"hey"},{"pattern":"\\bhello+\\b","to":"hello"},{"pattern":"\\byo+\\b","to":"yo"},{"pattern":"\\bno{2,}\\b","to":"no"},{"pattern":"\\bhm{2,}\\b","to":"hmm"},{"pattern":"\\boki+\\b","to":"okay"},{"pattern":"\\b(?:all\\s+good|my\\s+bad|fair\\s+enough|let\\s+me\\s+know)\\b","to":"$&"},{"pattern":"\\b(?:yes|nope|yeah|yep|yup|nah|cool|nice|sure|okay|ok|great|awesome|perfect|fair|same|true|bet|word|damn|wow|maybe|fine|lol|lmao|thanks|sorry|alright|actually|whatever|anyway|bro|dude|lowkey|cooked|vibin|chillin|chilling|furry)\\b","to":"$&"},{"pattern":"\\blolol\\b","to":"lolol","flags":"g"},{"pattern":"\\bdef\\b","to":"def","flags":"g"},{"pattern":"\\bSOL\\b","to":"SOL","flags":"g"},{"pattern":"\\b(?:u|ur|im|ive|ill|dont|cant|wont)\\b","to":"$&"},{"pattern":"\\bgm+\\b","to":"good morning"},{"pattern":"\\bgn\\b","to":"good night","flags":"g"},{"pattern":"\\bhbd\\b","to":"happy birthday"},{"pattern":"\\bhru\\b","to":"how are you"},{"pattern":"\\b(?:wdym|wym)\\b","to":"what do you mean"},{"pattern":"\\bwyd\\b","to":"what are you doing"},{"pattern":"\\bwya\\b","to":"where are you"},{"pattern":"\\bwbu\\b","to":"what about you"},{"pattern":"\\bhbu\\b","to":"how about you"},{"pattern":"\\bwdyt\\b","to":"what do you think"},{"pattern":"\\bwsg\\b","to":"what's good"},{"pattern":"\\bwtw\\b","to":"what's up"},{"pattern":"\\bidk\\b","to":"I don't know"},{"pattern":"\\bidc\\b","to":"I don't care"},{"pattern":"\\bikr\\b","to":"I know right"},{"pattern":"\\bimo\\b","to":"in my opinion"},{"pattern":"\\bimho\\b","to":"in my humble opinion"},{"pattern":"\\bngl\\b","to":"not gonna lie"},{"pattern":"\\btbh\\b","to":"to be honest"},{"pattern":"\\bbtw\\b","to":"by the way"},{"pattern":"\\bfyi\\b","to":"for your information"},{"pattern":"\\bafaik\\b","to":"as far as I know"},{"pattern":"\\biirc\\b","to":"if I remember correctly"},{"pattern":"\\bidts\\b","to":"I don't think so"},{"pattern":"\\blmk\\b","to":"let me know"},{"pattern":"\\bnvm\\b","to":"never mind"},{"pattern":"\\bofc\\b","to":"of course"},{"pattern":"\\bicl\\b","to":"I can't lie"},{"pattern":"\\bistg\\b","to":"I swear to god"},{"pattern":"\\bong\\b","to":"on god","flags":"g"},{"pattern":"\\bsmh\\b","to":"shaking my head"},{"pattern":"\\bbrb\\b","to":"be right back"},{"pattern":"\\bbbl\\b","to":"be back later"},{"pattern":"\\bttyl\\b","to":"talk to you later"},{"pattern":"\\b(?:gtg|g2g)\\b","to":"got to go"},{"pattern":"\\bomw\\b","to":"on my way"},{"pattern":"\\bhmu\\b","to":"hit me up"},{"pattern":"\\brn\\b","to":"right now","flags":"g"},{"pattern":"\\batm\\b","to":"at the moment","flags":"g"},{"pattern":"\\bafk\\b","to":"away from keyboard"},{"pattern":"\\birl\\b","to":"in real life"},{"pattern":"\\basap\\b","to":"as soon as possible"},{"pattern":"\\b(?:tmr|tmrw)\\b","to":"tomorrow"},{"pattern":"\\byday\\b","to":"yesterday"},{"pattern":"\\bb4\\b","to":"before"},{"pattern":"\\b2day\\b","to":"today"},{"pattern":"\\b2nite\\b","to":"tonight"},{"pattern":"\\bilysm\\b","to":"I love you so much"},{"pattern":"\\bily\\b","to":"I love you"},{"pattern":"\\bimy\\b","to":"I miss you"},{"pattern":"\\btysm\\b","to":"thank you so much"},{"pattern":"\\bty\\b","to":"thank you"},{"pattern":"\\byw\\b","to":"you're welcome"},{"pattern":"\\b(?:thx|thnx)\\b","to":"thanks"},{"pattern":"\\b(?:pls|plz)\\b","to":"please"},{"pattern":"\\bnp\\b(?!\\.)","to":"no problem","flags":"g"},{"pattern":"\\b(?:jkjk|jk)\\b","to":"just kidding"},{"pattern":"\\bnbd\\b","to":"no big deal"},{"pattern":"\\btmi\\b","to":"too much information"},{"pattern":"\\biykyk\\b","to":"if you know you know"},{"pattern":"\\bmbn\\b","to":"must be nice"},{"pattern":"^\\s*mb\\s*([!?.,]*)\\s*$","to":"my bad$1","flags":"g"},{"pattern":"\\bfrfr\\b","to":"for real for real","flags":"g"},{"pattern":"^\\s*fr\\s*([!?.,]*)\\s*$","to":"for real$1","flags":"g"},{"pattern":"\\baf\\b","to":"as fuck","flags":"g"},{"pattern":"\\bfml\\b","to":"fuck my life"},{"pattern":"\\bffs\\b","to":"for fuck's sake"},{"pattern":"\\bstfu\\b","to":"shut the fuck up"},{"pattern":"\\bwtf+\\b","to":"what the fuck"},{"pattern":"\\bwth\\b","to":"what the hell"},{"pattern":"\\btf\\b","to":"the fuck","flags":"g"},{"pattern":"\\bbc\\b","to":"because","flags":"g"},{"pattern":"\\btho\\b","to":"though"},{"pattern":"\\brly\\b","to":"really"},{"pattern":"\\bsry\\b","to":"sorry"},{"pattern":"\\b(?:prob|probs)\\b","to":"probably"},{"pattern":"\\bppl\\b","to":"people"},{"pattern":"\\bsmth\\b","to":"something"},{"pattern":"\\bcya\\b","to":"see you","flags":"g"},{"pattern":"\\bion\\s+(?=(?:know|care|think|want|like|need|see|remember|understand)\\b)","to":"I don't ","flags":"g"}],"preRegex":[{"pattern":"\\bfaltam?\\s+(\\d+(?:[.,]\\d+)*)\\s+(reais|real|d[oó]lares|d[oó]lar|euros|euro|libras?\\s+esterlinas?)\\b","to":"há um déficit de $1 $2","flags":"giu","sourcePattern":"^(?![\\s\\S]*[\"“”‘’'\\x60])(?![\\s\\S]*\\b(?:texto|frase|palavra|expressão|expressao|escrito|escrita|citação|citacao)\\b)"},{"pattern":"\\bfaltam?\\s+((?:R\\$|US\\$|[$€£])\\s*\\d+(?:[.,]\\d+)*)(?![\\p{L}\\p{M}\\p{N}_])","to":"há um déficit de $1","flags":"giu","sourcePattern":"^(?![\\s\\S]*[\"“”‘’'\\x60])(?![\\s\\S]*\\b(?:texto|frase|palavra|expressão|expressao|escrito|escrita|citação|citacao)\\b)"},{"pattern":"(^|[.!?;])([ \\t]*)(?:[ée]\\s+)?(?:isso|isto)\\s+que\\s+d[áa]\\s+(?=(?:arrumar|organizar|cozinhar|deixar|ignorar|trabalhar|estudar|dormir|comer|acordar|comprar|sair|viajar|correr|jogar|beber|esquecer|fazer)\\b)","to":"$1$2esse é o resultado de ","sourcePattern":"^(?![\\s\\S]*[\"“”`])(?![\\s\\S]*\\b(?:texto|frase|palavra|expressão|expressao|escrito|escrita|citação|citacao)\\b)","flags":"giu"},{"pattern":"\\b(?:tá|ta|está|esta)\\s+osso\\b","to":"things are rough","flags":"giu"},{"pattern":"\\bcorretor(?=\\s+(?:do|de)\\s+(?:(?:meu|seu|nosso)\\s+)?(?:celular|teclado)\\b)","to":"autocorretor","flags":"giu"},{"pattern":"^combinado[.!]\\s*","to":"Agreed. ","flags":"iu"},{"pattern":"^\\s*boa\\s+noite\\s+mano([,!?.]*)\\s*$","to":"good evening dude$1"},{"pattern":"^\\s*(?:agora|agr)\\s+(?:n[ãa]o|nao|nn|n)\\s*([!?.…]*)$","to":"not right now$1"},{"pattern":"^\\s*(?:eu\\s+)?vou\\s+apagar\\s+(?:j[áa]\\s+j[áa]|daqui\\s+a\\s+pouco|logo)\\s*([!?.…]*)$","to":"I'm about to pass out$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:tava|estava|fiquei)\\s+mutad[oa]\\s+(?:esse|o)\\s+tempo\\s+todo\\s*([?!.]*\\?[?!.]*)\\s*$","to":"was I muted that whole time$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:tava|estava|fiquei)\\s+mutad[oa]\\s+(?:esse|o)\\s+tempo\\s+todo\\s*([!.]*)\\s*$","to":"I was muted that whole time$1"},{"pattern":"^\\s*(?:isso|aquilo)\\s+(?:saiu|soou)\\s+mais\\s+gross[oa]\\s+do\\s+que\\s+eu\\s+(?:queria|pretendia)\\s*([!?.]*)$","to":"that came out harsher than I meant$1"},{"pattern":"^\\s*achei\\s+que\\s+(?:(?:você|voce|vc|cê|ce)\\s+)?tinha\\s+me\\s+esquecido\\s*([!?.]*)$","to":"I thought you'd forgotten about me$1"},{"pattern":"^\\s*hoje\\s+(?:t[áa]|est[áa])\\s+parad[oa]\\s+(?:aqui|no\\s+(?:trabalho|trampo|caf[ée]))\\s*([!?.]*)$","to":"it's slow here today$1"},{"pattern":"^\\s*(?:eu\\s+)?acordei\\s+morrendo\\s+de\\s+sono\\s*([!?.]*)$","to":"I woke up exhausted$1"},{"pattern":"^\\s*(?:n[ãa]o|nao)\\s+printa\\s+(?:isso|aquilo)\\s*([!?.]*)$","to":"don't screenshot that$1"},{"pattern":"^\\s*a\\s+gente\\s+nunca\\s+consegue\\s+(?:marcar|combinar)(?:\\s+um\\s+hor[áa]rio)?\\s*([!?.]*)$","to":"we can never find a time$1"},{"pattern":"^\\s*manda\\s+(?:o\\s+)?invite\\s*([!?.]*)$","to":"send me the invite$1"},{"pattern":"^\\s*(?:ainda\\s+(?:t[áa]|est[áa])\\s+de\\s+p[ée]|(?:t[áa]|est[áa])\\s+de\\s+p[ée]\\s+ainda)\\s*([?!.]*)$","to":"are we still on$1"},{"pattern":"^\\s*(?:sim+|quero\\s+sim|eu\\s+topo),?\\s+me\\s+chama\\s+quando\\s+(?:vocês|voces)\\s+(?:forem\\s+jogar|entrarem)\\s*([!?.]*)$","to":"yeah, hmu when you guys get on$1"},{"pattern":"^\\s*(?:eu\\s+)?topo,?\\s+me\\s+chama\\s+quando\\s+(?:você|voce|vc)\\s+estiver\\s+livre\\s*([!?.]*)$","to":"I'm down, hmu when you're free$1"},{"pattern":"^\\s*(?:quanto\\s+tempo|nossa,?\\s+quanto\\s+tempo),?\\s+(?:você|voce|vc)\\s+(?:n[ãa]o|nao)\\s+aparecia\\s+(?:aqui\\s+)?fazia\\s+dias\\s*([!?.]*)$","to":"it's been a while, you hadn't been around in days$1"},{"pattern":"^\\s*p[áa]ra\\s*([!?.…]*)$","to":"stop$1"},{"pattern":"^\\s*(hi|\\uE100\\d+\\uE101),?\\s+hoje\\s+eu\\s+(?:t[oô]|to|estou)\\s+(?:dispon[ií]vel|livre)\\s*([?!.]*)$","to":"$1, I'm free today$2"},{"pattern":"^\\s*oi+,?\\s+hoje\\s+eu\\s+(?:t[oô]|to|estou)\\s+(?:dispon[ií]vel|livre)\\s*([?!.]*)$","to":"hi, I'm free today$1"},{"pattern":"^\\s*hoje\\s+eu\\s+(?:t[oô]|to|estou)\\s+(?:dispon[ií]vel|livre)\\s*([?!.]*)$","to":"I'm free today$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:t[oô]|to|estou)\\s+(?:dispon[ií]vel|livre)\\s+hoje\\s*([?!.]*)$","to":"I'm free today$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:t[oô]|to|estou)\\s+dispon[ií]vel\\s+hoje\\s+(?:à|a)\\s+noite\\s*([?!.]*)$","to":"I'm free tonight$1"},{"pattern":"^\\s*hoje\\s+depois\\s+das?\\s+(\\d{1,2})\\s+(?:eu\\s+)?(?:t[oô]|to|estou)\\s+(?:dispon[ií]vel|livre)\\s*([?!.]*)$","to":"I'm free after $1 today$2"},{"pattern":"^\\s*amanh[ãa]\\s+(?:eu\\s+)?(?:t[oô]|to|estou)\\s+(?:dispon[ií]vel|livre)\\s*([?!.]*)$","to":"I'm free tomorrow$1"},{"pattern":"^\\s*(?:agora\\s+)?(?:eu\\s+)?(?:t[oô]|to|estou)\\s+meio\\s+ocupad[oa]\\s*(?:agora)?\\s*([?!.]*)$","to":"I'm kinda busy right now$1"},{"pattern":"^\\s*(sorry|\\uE100\\d+\\uE101),?\\s+hoje\\s+eu\\s+(?:n[ãa]o|nao)\\s+consigo\\s*([?!.]*)$","to":"$1, I can't today$2"},{"pattern":"^\\s*hoje\\s+(?:eu\\s+)?(?:n[ãa]o|nao)\\s+consigo\\s*([?!.]*)$","to":"I can't today$1"},{"pattern":"^\\s*(hi|\\uE100\\d+\\uE101),?\\s+hoje\\s+eu\\s+posso\\s+jogar\\s*([?!.]*)$","to":"$1, I can play today$2"},{"pattern":"^\\s*oi+,?\\s+hoje\\s+eu\\s+posso\\s+jogar\\s*([?!.]*)$","to":"hi, I can play today$1"},{"pattern":"^\\s*(?:eu\\s+)?posso\\s+s[oó]\\s+mais\\s+tarde\\s*([?!.]*)$","to":"I can only do it later$1"},{"pattern":"^\\s*(?:eu\\s+)?consigo\\s+depois\\s+do\\s+meu\\s+turno\\s*([?!.]*)$","to":"I can do it after my shift$1"},{"pattern":"^\\s*(?:eu\\s+)?tenho\\s+uma\\s+horinha\\s+livre\\s+agora\\s*([?!.]*)$","to":"I've got about an hour free right now$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:t[oô]|to|estou)\\s+livre\\s+finalmente\\s*([?!.]*)$","to":"finally free$1"},{"pattern":"^\\s*minha\\s+noite\\s+(?:t[áa]|est[áa])\\s+livre\\s*([?!.]*)$","to":"I'm free tonight$1"},{"pattern":"^\\s*(?:ent[ãa]o\\s+)?(?:você|voce|vc)\\s+(?:t[áa]|est[áa])\\s+(?:dispon[ií]vel|livre)\\s+agora\\s*([?!.]*)$","to":"so are you free now$1"},{"pattern":"^\\s*(?:você|voce|vc)\\s+(?:t[áa]|est[áa])\\s+(?:dispon[ií]vel|livre)\\s+hoje\\s+(?:à|a)\\s+noite\\s*([?!.]*)$","to":"are you free tonight$1"},{"pattern":"^\\s*se\\s+(?:tiver|estiver)\\s+livre\\s+hoje,?\\s+me\\s+chama\\s*([?!.]*)$","to":"hmu if you're free today$1"},{"pattern":"^\\s*quando\\s+quiser,?\\s+me\\s+chama\\s*([?!.]*)$","to":"hmu whenever you want$1"},{"pattern":"^\\s*me\\s+chama\\s+quando\\s+acordar\\s*([?!.]*)$","to":"hmu when you wake up$1"},{"pattern":"^\\s*me\\s+chamem\\s+se\\s+forem\\s+jogar\\s*([?!.]*)$","to":"hmu if you guys are playing$1"},{"pattern":"^\\s*eu\\s+te\\s+chamei\\s+ontem\\s+e\\s+(?:você|voce|vc)\\s+(?:n[ãa]o|nao)\\s+respondeu\\s*([?!.]*)$","to":"I messaged you yesterday and you didn't reply$1"},{"pattern":"^\\s*eu\\s+(?:tava|estava)\\s+esperando\\s+(?:você|voce|vc)\\s+me\\s+chamar\\s*([?!.]*)$","to":"I was waiting for you to message me$1"},{"pattern":"^\\s*eu\\s+ia\\s+te\\s+chamar\\s+de\\s+novo,?\\s+mas\\s+fiquei\\s+com\\s+vergonha\\s*([?!.]*)$","to":"I was gonna message you again, but I got shy$1"},{"pattern":"^\\s*posso\\s+te\\s+chamar\\s+(?:pra|para)\\s+jogar\\s+ou\\s+(?:você|voce|vc)\\s+(?:t[áa]|est[áa])\\s+ocupad[oa]\\s*([?!.]*)$","to":"wanna play, or are you busy$1"},{"pattern":"^\\s*foi\\s+mal\\s+insistir\\s+tanto\\s*([?!.]*)$","to":"sorry for being so pushy$1"},{"pattern":"^\\s*se\\s+eu\\s+estiver\\s+te\\s+incomodando,?\\s+pode\\s+falar\\s*([?!.]*)$","to":"tell me if I'm bothering you$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:n[ãa]o|nao)\\s+quis\\s+mandar\\s+outra\\s+mensagem\\s+e\\s+parecer\\s+chat[oa]\\s*([?!.]*)$","to":"I didn't wanna double text and seem annoying$1"},{"pattern":"^\\s*(?:vamos|vamo|bora)\\s+s[oó]\\s+uma\\s+partidinha\\s*([?!.]*)$","to":"let's just play one game$1"},{"pattern":"^\\s*entra\\s+s[oó]\\s+um\\s+pouquinho\\s*([?!.]*)$","to":"just hop on for a bit$1"},{"pattern":"^\\s*se\\s+estiver\\s+cansad[oa],?\\s+deixa\\s+(?:pra|para)\\s+l[áa]\\s*([?!.]*)$","to":"if you're tired, don't worry about it$1"},{"pattern":"^\\s*se\\s+(?:você|voce|vc)\\s+animar\\s+mais\\s+tarde,?\\s+eu\\s+(?:t[oô]|to|estou)\\s+por\\s+aqui\\s*([?!.]*)$","to":"if you feel like it later, I'll be around$1"},{"pattern":"^\\s*d[áa]\\s+(?:pra|para)\\s+jogar\\s+hoje\\s*([?!.]*)$","to":"can we play today$1"},{"pattern":"^\\s*(?:bora|vamos|vamo)\\s+jogar\\s+mais\\s+tarde\\s*([?!.]*)$","to":"wanna play later$1"},{"pattern":"^\\s*(?:você|voce|vc)\\s+vai\\s+jogar\\s+hoje\\s*([?!.]*)$","to":"are you playing today$1"},{"pattern":"^\\s*quer\\s+jogar\\s+quando\\s*([?!.]*)$","to":"when do you wanna play$1"},{"pattern":"^\\s*outro\\s+dia\\s+a\\s+gente\\s+joga\\s*([?!.]*)$","to":"we can play another day$1"},{"pattern":"^\\s*hoje\\s+vai\\s+dar\\s*([?!.]*)$","to":"does today work$1"},{"pattern":"^\\s*e\\s+amanh[ãa]\\s*([?!.]*)$","to":"what about tomorrow$1"},{"pattern":"^\\s*acho\\s+que\\s+hoje\\s+eu\\s+consigo\\s*([?!.]*)$","to":"I think I can make it today$1"},{"pattern":"^\\s*s[oó]\\s+consigo\\s+depois\\s+da\\s+meia[- ]?noite\\s*([?!.]*)$","to":"I can only play after midnight$1"},{"pattern":"^\\s*hoje\\s+eu\\s+trabalho\\s+at[ée]\\s+tarde\\s*([?!.]*)$","to":"I'm working late today$1"},{"pattern":"^\\s*amanh[ãa]\\s+com\\s+certeza\\s+eu\\s+consigo\\s*([?!.]*)$","to":"I can definitely make it tomorrow$1"},{"pattern":"^\\s*hoje\\s+ficou\\s+complicado\\s*([?!.]*)$","to":"today's not looking too good$1"},{"pattern":"^\\s*acho\\s+melhor\\s+deixar\\s+(?:pra|para)\\s+amanh[ãa]\\s*([?!.]*)$","to":"I think we should just do it tomorrow$1"},{"pattern":"^\\s*(?:bora|vamos|vamo)\\s+call\\s+mais\\s+tarde\\s*([?!.]*)$","to":"wanna hop on a call later$1"},{"pattern":"^\\s*eu\\s+entro\\s+depois\\s+do\\s+trabalho\\s*([?!.]*)$","to":"I'll join after work$1"},{"pattern":"^\\s*eu\\s+entro\\s+quando\\s+terminar\\s+isso\\s+aqui\\s*([?!.]*)$","to":"I'll join when I'm done with this$1"},{"pattern":"^\\s*posso\\s+entrar\\s+com\\s+(?:vocês|voces)\\s*([?!.]*)$","to":"can I join you guys$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:n[ãa]o|nao)\\s+quero\\s+atrapalhar\\s*([?!.]*)$","to":"I don't wanna intrude$1"},{"pattern":"^\\s*boa\\s+tarde,?\\s+gente\\s*([?!.]*)$","to":"hey guys$1"},{"pattern":"^\\s*boa\\s+noite+,?\\s+algu[eé]m\\s+(?:ainda\\s+)?acordad[oa]\\s*([?!.]*)$","to":"heyy, anyone still up$1"},{"pattern":"^\\s*madrugada\\s+bate\\s+diferente\\s+(?:k{2,}|rs+|ha(?:ha)+)\\s*([?!.]*)$","to":"late nights hit different lol$1"},{"pattern":"^\\s*(?:vocês|voces)\\s+v[ãa]o\\s+ficar\\s+em\\s+call\\s+at[ée]\\s+que\\s+horas\\s*([?!.]*)$","to":"how late are you guys staying in the call$1"},{"pattern":"^\\s*bom\\s+trabalho\\s+(?:pra|para)\\s+quem\\s+(?:t[áa]|est[áa])\\s+indo\\s+trabalhar\\s*([?!.]*)$","to":"hope work goes well for anyone heading in$1"},{"pattern":"^\\s*hoje\\s+o\\s+movimento\\s+(?:tava|estava)\\s+(?:insano|insane)\\s*([?!.]*)$","to":"it was insanely busy today$1"},{"pattern":"^\\s*(?:eu\\s+)?queria\\s+muito\\s+jogar\\s+(?:contigo|com\\s+você|com\\s+voce)\\s*([?!.]*)$","to":"I'd really like to play with you$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:t[oô]|to|estou)\\s+dispon[ií]vel\\s+(?:pra|para)\\s+a\\s+entrevista\\s+amanh[ãa]\\s*([?!.]*)$","to":"I'm available for the interview tomorrow$1"},{"pattern":"^\\s*com\\s+certeza\\s*([?!.]*)$","to":"for sure$1"},{"pattern":"^\\s*de\\s+boa,?\\s+me\\s+avisa\\s+quando\\s+(?:você|voce|vc)\\s+animar\\s*([?!.]*)$","to":"all good, just let me know when you feel like it$1"},{"pattern":"^\\s*(sorry|\\uE100\\d+\\uE101),?\\s+eu\\s+pensei\\s+que\\s+seria\\s+legal\\s*([?!.]*)$","to":"$1, I thought it'd be fun$2"},{"pattern":"^\\s*(all\\s+good|\\uE100\\d+\\uE101),?\\s+sem\\s+pressão\\s*([?!.]*)$","to":"$1, no pressure$2"},{"pattern":"^\\s*e\\s+a[ií],?\\s+(?:você|voce|vc)?\\s*(?:tá|ta|está|esta)\\s+a\\s+fim\\s+de\\s+jogar\\s+hoje\\s*([?!.]*)$","to":"hey, feel like playing today$1"},{"pattern":"^\\s*fechou,?\\s+(hmu|\\uE100\\d+\\uE101)\\s+quando\\s+(?:você|voce|vc)\\s+estiver\\s+livre\\s*([?!.]*)$","to":"sounds good, $1 when you're free$2"},{"pattern":"^\\s*(fair|\\uE100\\d+\\uE101),?\\s+me\\s+avisa\\s+quando\\s+souber\\s*([?!.]*)$","to":"$1, let me know when you know$2"},{"pattern":"^\\s*(my\\s+bad|\\uE100\\d+\\uE101),?\\s+eu\\s+devia\\s+ter\\s+avisado\\s+antes\\s*([?!.]*)$","to":"$1, I should've let you know earlier$2"},{"pattern":"^\\s*relaxa,?\\s+acontece\\s*([?!.]*)$","to":"you're good, it happens$1"},{"pattern":"^\\s*(bro|\\uE100\\d+\\uE101)\\s+(?:você|voce|vc)\\s+(?:tá|ta|está|esta)\\s+me\\s+enrolando\\s+(?:k{3,}|h+a+h+a+|rs{2,})\\s*([?!.]*)$","to":"$1, you keep putting me off lmao$2"},{"pattern":"^\\s*mas\\s+real,?\\s+(?:você|voce|vc)\\s+ainda\\s+quer\\s+jogar\\s+algum\\s+dia\\s*([?!.]*)$","to":"but fr, do you still wanna play sometime$1"},{"pattern":"^\\s*então\\s+me\\s+chama\\s+quando\\s+der\\s*([?!.]*)$","to":"then hmu whenever you can$1"},{"pattern":"^\\s*foi\\s+mal,?\\s+(?:não|nao)\\s+quero\\s+ficar\\s+insistindo\\s*([?!.]*)$","to":"my bad, I don't wanna keep pushing$1"},{"pattern":"^\\s*quer\\s+que\\s+eu\\s+pare\\s+de\\s+chamar\\s+(?:pra|para)\\s+jogar\\s*([?!.]*)$","to":"do you want me to stop asking you to play$1"},{"pattern":"^\\s*(?:não|nao)\\s+precisa\\s+parar,?\\s+eu\\s+gosto\\s+quando\\s+(?:você|voce|vc)\\s+chama\\s*([?!.]*)$","to":"you don't have to stop, I like it when you ask$1"},{"pattern":"^\\s*(actually|\\uE100\\d+\\uE101),?\\s+talvez\\s+eu\\s+consiga\\s+hoje\\s+depois\\s+das\\s+dez\\s*([?!.]*)$","to":"$1, I might be able to do it after ten today$2"},{"pattern":"^\\s*sério\\s*\\?\\s*eu\\s+topo\\s*([?!.]*)$","to":"really? I'm down$1"},{"pattern":"^\\s*(?:tô|to|estou)\\s+sim,?\\s+entra\\s+(?:na\\s+)?call\\s*([?!.]*)$","to":"yeah, hop in the call$1"},{"pattern":"^\\s*(lol|\\uE100\\d+\\uE101)\\s+eu\\s+(?:tava|estava)\\s+começando\\s+a\\s+levar\\s+(?:pro|para\\s+o)\\s+pessoal\\s*([?!.]*)$","to":"$1, I was starting to take it personally$2"},{"pattern":"^\\s*(ok|\\uE100\\d+\\uE101)\\s+(?:você|voce|vc)\\s+ganhou\\s+essa\\s*([?!.]*)$","to":"$1, you win this one$2"},{"pattern":"^\\s*(?:bora|vamos|vamo)\\s+jogar\\s+hoje\\s*([?!.]*)$","to":"wanna play today$1"},{"pattern":"^\\s*tranquil[oa],?\\s+deixa\\s+(?:pra|para)\\s+outro\\s+dia\\s*([?!.]*)$","to":"no worries, we can do it another day$1"},{"pattern":"^\\s*quero\\s+sim,?\\s+só\\s+(?:não|nao)\\s+consigo\\s+prometer\\s+um\\s+horário\\s*([?!.]*)$","to":"yeah, I do, I just can't promise a time$1"},{"pattern":"^\\s*cheguei,?\\s+(?:você|voce|vc)\\s+ainda\\s+(?:tá|ta|está|esta)\\s+jogando\\s*([?!.]*)$","to":"I'm here, are you still playing$1"},{"pattern":"^\\s*(ngl|\\uE100\\d+\\uE101)\\s+eu\\s+achei\\s+que\\s+(?:você|voce|vc)\\s+tinha\\s+desistido\\s+de\\s+jogar\\s+comigo\\s*([?!.]*)$","to":"$1, I thought you'd given up on playing with me$2"},{"pattern":"^\\s*(btw|\\uE100\\d+\\uE101),?\\s+amanhã\\s+eu\\s+trabalho\\s+cedo\\s*([?!.]*)$","to":"$1, I work early tomorrow$2"},{"pattern":"^\\s*então\\s+hoje\\s+só\\s+uma\\s+partida\\s+mesmo\\s*([?!.]*)$","to":"then just one game tonight$1"},{"pattern":"^\\s*eu\\s+falei\\s+que\\s+seria\\s+legal\\s+(?:k{3,}|h+a+h+a+|rs{2,})\\s*([?!.]*)$","to":"I told you it'd be fun lmao$1"},{"pattern":"^\\s*tudo\\s+bem,?\\s+(lmk|\\uE100\\d+\\uE101)\\s+quando\\s+quiser\\s+jogar\\s*([?!.]*)$","to":"all good, $1 when you wanna play$2"},{"pattern":"^\\s*tudo\\s+bem,?\\s+(let\\s+me\\s+know|\\uE100\\d+\\uE101)\\s*([?!.]*)$","to":"all good, $1$2"},{"pattern":"^\\s*(sorry|\\uE100\\d+\\uE101),?\\s+eu\\s+(?:não|nao)\\s+quis\\s+te\\s+enrolar\\s*([?!.]*)$","to":"$1, I didn't mean to keep putting you off$2"},{"pattern":"^\\s*(deal|\\uE100\\d+\\uE101),?\\s+eu\\s+aviso\\s*([?!.]*)$","to":"$1, I'll let you know$2"},{"pattern":"^\\s*(maybe|\\uE100\\d+\\uE101),?\\s+depende\\s+do\\s+horário\\s*([?!.]*)$","to":"$1, depends on the time$2"},{"pattern":"^\\s*(tbh|\\uE100\\d+\\uE101)\\s+eu\\s+só\\s+(?:tô|to|estou)\\s+cansad[oa]\\s*([?!.]*)$","to":"$1, I'm just tired$2"},{"pattern":"^\\s*(wait|\\uE100\\d+\\uE101),?\\s+(?:você|voce|vc)\\s+falou\\s+hoje\\s+ou\\s+amanhã\\s*([?!.]*)$","to":"$1, did you say today or tomorrow$2"},{"pattern":"^\\s*(wdym|\\uE100\\d+\\uE101)\\s+(?:você|voce|vc)\\s+(?:não|nao)\\s+viu\\s+minhas\\s+mensagens\\s*([?!.]*)$","to":"$1, you didn't see my messages$2"},{"pattern":"^\\s*(damn|\\uE100\\d+\\uE101),?\\s+isso\\s+foi\\s+rápido\\s*([?!.]*)$","to":"$1, that was fast$2"},{"pattern":"^\\s*(whatever|\\uE100\\d+\\uE101),?\\s+eu\\s+topo\\s*([?!.]*)$","to":"$1, I'm down$2"},{"pattern":"^\\s*(idk|\\uE100\\d+\\uE101),?\\s+talvez\\s+outro\\s+dia,?\\s+(?:tô|to|estou)\\s+cansad[oa]\\s*([?!.]*)$","to":"$1, maybe another day, I'm tired$2"},{"pattern":"^\\s*talvez\\s+outro\\s+dia\\s*([?!.]*)$","to":"maybe another day$1"},{"pattern":"^\\s*tudo\\s+bem,?\\s+me\\s+avisa\\s+quando\\s+(?:você|voce|vc)\\s+animar\\s*([?!.]*)$","to":"all good, just let me know when you feel like it$1"},{"pattern":"^\\s*eu\\s+(?:tô|to|estou)\\s+zoando,?\\s+fica\\s+tranquil[oa]\\s*([?!.]*)$","to":"I'm kidding, don't worry$1"},{"pattern":"^\\s*ah\\s+vai,?\\s+(?:é|e)\\s+rapidinho\\s*([?!.]*)$","to":"come on, it'll be quick$1"},{"pattern":"^\\s*(?:mano|dude),?\\s+eu\\s+realmente\\s+(?:não|nao)\\s+consigo\\s+agora\\s*([?!.]*)$","to":"dude, I really can't right now$1"},{"pattern":"^\\s*tudo\\s+bem,?\\s+só\\s+respeita\\s+quando\\s+eu\\s+disser\\s+que\\s+(?:não|nao)\\s*([?!.]*)$","to":"it's okay, just respect it when I say no$1"},{"pattern":"^\\s*só\\s+(?:não|nao)\\s+fica\\s+chatead[oa]\\s+se\\s+eu\\s+(?:não|nao)\\s+puder\\s*([?!.]*)$","to":"just don't get upset if I can't$1"},{"pattern":"^\\s*sem\\s+problema,?\\s+só\\s+(?:não|nao)\\s+some\\s+(?:k{3,}|h+a+h+a+|rs{2,})\\s*([?!.]*)$","to":"no worries, just don't disappear on me lol$1"},{"pattern":"^\\s*legal\\s*([?!.]*)$","to":"cool$1"},{"pattern":"^\\s*sim\\s*([?!.]*)$","to":"yeah$1"},{"pattern":"^\\s*cafeteria\\s*([?!.]*)$","to":"coffee shop$1"},{"pattern":"^\\s*eu\\s+trabalho\\s+em\\s+uma\\s+cafeteria\\s*([?!.]*)$","to":"I work at a coffee shop$1"},{"pattern":"^\\s*hoje\\s+o\\s+atendimento\\s+foi\\s+puxado\\s*([?!.]*)$","to":"customer service was rough today$1"},{"pattern":"^\\s*eu\\s+trabalho\\s+atendendo\\s+clientes,?\\s+então\\s+passo\\s+o\\s+dia\\s+inteiro\\s+resolvendo\\s+problema\\s+dos\\s+outros\\s*([?!.]*)$","to":"I work in customer service, so I spend all day solving other people's problems$1"},{"pattern":"^\\s*o\\s+trabalho\\s+foi\\s+corrido\\s*([?!.]*)$","to":"work was busy$1"},{"pattern":"^\\s*eu\\s+tava\\s+pensando\\s+em\\s+entrar\\s+em\\s+call\\s+mais\\s+tarde,?\\s+mas\\s+ainda\\s+preciso\\s+tomar\\s+banho,?\\s+comer\\s+alguma\\s+coisa\\s+e\\s+descansar\\s+um\\s+pouco\\s+porque\\s+meu\\s+turno\\s+hoje\\s+acabou\\s+comigo\\s+(lol|\\uE100\\d+\\uE101)\\s*([?!.]*)$","to":"I was thinking about hopping on a call later, but I still need to shower, eat something, and rest for a bit because my shift wiped me out today $1$2"},{"pattern":"^\\s*se\\s+eu\\s+(?:não|nao)\\s+apagar\\s+de\\s+sono,?\\s+entro\\s+em\\s+call\\s+depois\\s*([?!.]*)$","to":"if I don't fall asleep, I'll hop on a call later$1"},{"pattern":"^\\s*como\\s+eu\\s+posso\\s+te\\s+chamar\\s*([?!.]*)$","to":"what should I call you$1"},{"pattern":"^\\s*pode\\s+me\\s+chamar\\s+de\\s+([\\p{L}\\p{M}'’_-]+)\\s*([?!.]*)$","to":"you can call me $1$2"},{"pattern":"^\\s*prazer\\s+em\\s+te\\s+conhecer,?\\s+([\\p{L}\\p{M}'’_-]+)\\s*([?!.]*)$","to":"nice to meet you, $1$2"},{"pattern":"^\\s*igualment+e+\\s*([?!.]*)$","to":"you tooo$1"},{"pattern":"^\\s*sou\\s+atendente\\s+em\\s+um\\s+café,?\\s+então\\s+passo\\s+o\\s+dia\\s+inteiro\\s+falando\\s+com\\s+cliente\\s*([?!.]*)$","to":"I'm a barista at a cafe, so I spend all day talking to customers$1"},{"pattern":"^\\s*foi\\s+mal\\s+pela\\s+demora,?\\s+meu\\s+turno\\s+ontem\\s+acabou\\s+comigo\\s*([?!.]*)$","to":"sorry for the late reply, my shift yesterday wore me out$1"},{"pattern":"^\\s*acho\\s+que\\s+vou\\s+jogar\\s+alguma\\s+coisa\\s+(?:pra|para)\\s+desligar\\s+a\\s+cabeça\\s*([?!.]*)$","to":"I think I'm gonna play something to switch my brain off$1"},{"pattern":"^\\s*qual\\s+rota\\s+(?:você|voce|vc)\\s+joga\\s*([?!.]*)$","to":"what role do you play$1"},{"pattern":"^\\s*por\\s+pouco,?\\s+um\\s+cara\\s+derrubou\\s+café\\s+no\\s+balcão\\s+e\\s+ficou\\s+olhando\\s+(?:pra|para)\\s+mim\\s+como\\s+se\\s+eu\\s+tivesse\\s+feito\\s+isso\\s*([?!.]*)$","to":"barely, a guy spilled coffee on the counter and looked at me like I'd done it$1"},{"pattern":"^\\s*pergunta\\s+aleatória\\s*[:,]?\\s+(?:você|voce|vc)\\s+gosta\\s+de\\s+conversar\\s+em\\s+call\\s*([?!.]*)$","to":"random question: do you like talking on voice calls$1"},{"pattern":"^\\s*quer\\s+assistir\\s+comigo\\s+pelo\\s+(Discord|\\uE000\\d+\\uE001)\\s+mais\\s+tarde\\s*([?!.]*)$","to":"wanna watch it with me on $1 later$2"},{"pattern":"^\\s*umas\\s+nove\\s+funciona\\s+(?:pra|para)\\s+(?:você|voce|vc)\\s*([?!.]*)$","to":"does around nine work for you$1"},{"pattern":"^\\s*bora{2,}\\s*([?!.]*)$","to":"let's goo$1"},{"pattern":"^\\s*desculpa\\s+se\\s+eu\\s+fiquei\\s+quiet[oa]\\s+em\\s+alguns\\s+momentos,?\\s+eu\\s+demoro\\s+um\\s+pouco\\s+(?:pra|para)\\s+me\\s+soltar\\s*([?!.]*)$","to":"sorry if I went quiet sometimes, it takes me a little while to open up$1"},{"pattern":"^\\s*limpando\\s+a\\s+casa\\s+e\\s+resolvendo\\s+umas\\s+coisas\\s+que\\s+eu\\s+enrolei\\s+a\\s+semana\\s+inteira\\s*([?!.]*)$","to":"cleaning the house and taking care of some things I put off all week$1"},{"pattern":"^\\s*eu\\s+apaguei\\s+assim\\s+que\\s+a\\s+gente\\s+parou\\s+de\\s+jogar\\s*([?!.]*)$","to":"I passed out as soon as we stopped playing$1"},{"pattern":"^\\s*exatamente,?\\s+parece\\s+bem\\s+natural\\s*([?!.]*)$","to":"exactly, it feels really natural$1"},{"pattern":"^\\s*quer\\s+fazer\\s+outra\\s+call\\s+depois\\s+do\\s+trabalho\\s+algum\\s+dia\\s*([?!.]*)$","to":"wanna hop on another call after work sometime$1"},{"pattern":"^\\s*quero\\s+sim,?\\s+talvez\\s+na\\s+terça\\s+se\\s+eu\\s+(?:não|nao)\\s+sair\\s+muito\\s+tarde\\s*([?!.]*)$","to":"yeah, I'd like to. maybe Tuesday if I don't get off too late$1"},{"pattern":"^\\s*fof(?:o|a|inho|inha)\\s*([?!.]*)$","to":"cute$1"},{"pattern":"^\\s*sim{2,}\\s*([?!.]*)$","to":"yeahh$1"},{"pattern":"^\\s*forças\\s*([?!.]*)$","to":"hang in there$1"},{"pattern":"^\\s*(?:não|nao)\\s+(?:é|e)\\s+possível\\s*([?!.]*)$","to":"no way$1"},{"pattern":"^\\s*aí\\s+sim\\s*([?!.]*)$","to":"let's go$1"},{"pattern":"^\\s*fica\\s+tranquil[oa]\\s*([?!.]*)$","to":"don't worry$1"},{"pattern":"^\\s*cheguei\\s+em\\s+casa\\s*([?!.]*)$","to":"I just got home$1"},{"pattern":"^\\s*(?:o\\s+)?turno\\s+(?:foi\\s+)?tranquilo\\s*([?!.]*)$","to":"the shift was pretty chill$1"},{"pattern":"^\\s*(?:a\\s+)?fila\\s+(?:não|nao)\\s+acaba\\s*([?!.]*)$","to":"the line never ends$1"},{"pattern":"^\\s*quem\\s+entra\\s+na\\s+call\\s*([?!.]*)$","to":"who's joining the call$1"},{"pattern":"^\\s*(?:bora|vamos|vamo)\\s+jogar\\s+depois\\s*([?!.]*)$","to":"wanna play later$1"},{"pattern":"^\\s*sou\\s+atendente\\s+(?:em|numa|em\\s+uma)\\s+cafeteria\\s*([?!.]*)$","to":"I work at a coffee shop$1"},{"pattern":"^\\s*me\\s+chamem\\s+quando\\s+forem\\s+jogar\\s*([?!.]*)$","to":"hmu when you guys are gonna play$1"},{"pattern":"^\\s*se\\s+(?:vocês|voces)\\s+forem\\s+jogar,?\\s+me\\s+chamem\\s*([?!.]*)$","to":"if you guys are gonna play, hmu$1"},{"pattern":"^\\s*(?:você|voce|vc)\\s+trabalha\\s+com\\s+(?:o\\s+qu[eê]|oque|oq)\\s+mesmo\\s*([?!.]*)$","to":"what do you do for work again$1"},{"pattern":"^\\s*(?:não|nao)\\s+(?:é|e)\\s+bom\\s+se\\s+cobrar\\s+muito\\s*([?!.]*)$","to":"it's not good to be too hard on yourself$1"},{"pattern":"^\\s*(?:você|voce|vc)\\s+parece\\s+alguém\\s+com\\s+quem\\s+dá\\s+(?:pra|para)\\s+falar\\s+de\\s+tudo\\s*([?!.]*)$","to":"you seem like someone who's easy to talk to about anything$1"},{"pattern":"^\\s*pode\\s+falar\\s+se\\s+(?:você|voce|vc)\\s+preferir\\s+só\\s+amizade\\s*([?!.]*)$","to":"tell me if you'd rather just be friends$1"},{"pattern":"^\\s*todo\\s+mundo\\s+aqui\\s+em\\s+casa\\s+já\\s+dormiu\\s*([?!.]*)$","to":"everyone here is already asleep$1"},{"pattern":"^\\s*(?:não|nao)\\s+(?:tô|to|estou)\\s+te\\s+zoando\\s*([?!.]*)$","to":"I'm not making fun of you$1"},{"pattern":"^\\s*eu\\s+consigo\\s+entrar\\s+(?:na\\s+call\\s+)?por\\s+vinte\\s+minutos\\s*([?!.]*)$","to":"I can join the call for twenty minutes$1"},{"pattern":"^\\s*eu\\s+consigo\\s+entrar\\s+(?:na\\s+call\\s+)?por\\s+(\\d+)\\s+minutos\\s*([?!.]*)$","to":"I can join the call for $1 minutes$2"},{"pattern":"^\\s*eu\\s+sempre\\s+confundo\\s+o\\s+fuso(?:\\s+horário)?\\s*([?!.]*)$","to":"I always get the time zones mixed up$1"},{"pattern":"^\\s*boa\\s+sorte\\s+com\\s+os\\s+clientes,?\\s+espero\\s+que\\s+ninguém\\s+invente\\s+moda\\s*([?!.]*)$","to":"good luck with the customers, hopefully no one gives you a hard time$1"},{"pattern":"^\\s*(?:não|nao)\\s+(?:é|e)\\s+possível\\s+(?:k{3,}|h+a+h+a+|rs{2,})\\s*([?!.]*)$","to":"no way lmao$1"},{"pattern":"^\\s*(?:pra|para)\\s+mim\\s+tanto\\s+faz,?\\s+amanhã\\s+eu\\s+entro\\s+mais\\s+tarde\\s*([?!.]*)$","to":"either works for me, I start later tomorrow$1"},{"pattern":"^\\s*entrei,?\\s+mas\\s+meu\\s+microfone\\s+(?:tá|ta|está|esta)\\s+muito\\s+baixo\\s*([?!.]*)$","to":"I'm in, but is my mic too quiet$1"},{"pattern":"^\\s*bom\\s+dia,?\\s+sobreviveram\\s+(?:à|a)\\s+madrugada\\s*([?!.]*)$","to":"good morning, did you guys survive last night$1"},{"pattern":"^\\s*o\\s+(Discord|\\uE000\\d+\\uE001)\\s+de\\s+(?:vocês|voces)\\s+também\\s+(?:tá|ta|está|esta)\\s+travando\\s+ou\\s+(?:é|e)\\s+só\\s+o\\s+meu\\s*([?!.]*)$","to":"is $1 lagging for you guys too, or is it just me$2"},{"pattern":"^\\s*voltei,?\\s+era\\s+só\\s+o\\s+(Discord|\\uE000\\d+\\uE001)\\s+sendo\\s+o\\s+(Discord|\\uE000\\d+\\uE001)\\s+mesmo\\s*([?!.]*)$","to":"I'm back, it was just $1 being $2$3"},{"pattern":"^\\s*(?:você|voce|vc)\\s+(?:tá|ta|está|esta)\\s+cortando\\s+muito\\s*([?!.]*)$","to":"you're cutting out really bad$1"},{"pattern":"^\\s*vou\\s+sair\\s+(?:pra|para)\\s+jantar\\s+com\\s+uns\\s+amigos,?\\s+talvez\\s+eu\\s+entre\\s+mais\\s+tarde\\s*([?!.]*)$","to":"I'm going out to dinner with some friends, I might join later$1"},{"pattern":"^\\s*cheguei,?\\s+ainda\\s+tem\\s+vaga\\s*([?!.]*)$","to":"I'm here, is there still room$1"},{"pattern":"^\\s*j[aá]\\s+passou\\s+da\\s+meia-noite\\s+aqui,?\\s+vou\\s+nessa\\s*([?!.]*)$","to":"it's already past midnight here, I'm gonna head out$1"},{"pattern":"^\\s*(wdym|\\uE100\\d+\\uE101)\\s+ficou\\s+perfeito\\s*([?!.]*)$","to":"$1, it looks perfect$2"},{"pattern":"^\\s*calma,?\\s+gente,?\\s+essa\\s+partida\\s+j[aá]\\s+(?:tá|ta|está|esta)\\s+acabando\\s+e\\s+ele\\s+entra\\s+na\\s+próxima\\s*([?!.]*)$","to":"chill guys, this game's almost over and he can join the next one$1"},{"pattern":"^\\s*(ngl|\\uE100\\d+\\uE101)\\s+eu\\s+j[aá]\\s+(?:tô|to|estou)\\s+com\\s+sono\\s+mas\\s+(?:não|nao)\\s+quero\\s+sair\\s*([?!.]*)$","to":"$1, I'm already sleepy but I don't wanna leave$2"},{"pattern":"^\\s*querem\\s+entrar\\s+em\\s+call\\s+enquanto\\s+eu\\s+jogo\\s*\\?\\s*nem\\s+precisa\\s+jogar\\s+junto\\s*([?!.]*)$","to":"wanna hop in a call while I play? you don't even have to play with me$1"},{"pattern":"^\\s*posso\\s+entrar\\s+daqui\\s+a\\s+pouco,?\\s+(?:tô|to|estou)\\s+terminando\\s+de\\s+almoçar\\s*([?!.]*)$","to":"I can join in a bit, I'm finishing lunch$1"},{"pattern":"^\\s*a\\s+gente\\s+ainda\\s+vai\\s+ver\\s+aquele\\s+filme\\s+hoje\\s+ou\\s+ficou\\s+(?:pra|para)\\s+outro\\s+dia\\s*([?!.]*)$","to":"are we still watching that movie today, or are we leaving it for another day$1"},{"pattern":"^\\s*amanhã\\s+eu\\s+pego\\s+o\\s+turno\\s+da\\s+manhã\\s+de\\s+novo,?\\s+então\\s+hoje\\s+(?:não|nao)\\s+posso\\s+ficar\\s+acordad[oa]\\s+até\\s+tarde\\s*([?!.]*)$","to":"I'm working the morning shift again tomorrow, so I can't stay up late tonight$1"},{"pattern":"^\\s*eu\\s+só\\s+entro\\s+ao\\s+meio-dia\\s+amanhã,?\\s+finalmente\\s+uma\\s+vitória\\s*([?!.]*)$","to":"I don't start until noon tomorrow, finally a win$1"},{"pattern":"^\\s*querem\\s+combinar\\s+algum\\s+dia\\s+(?:pra|para)\\s+jogar\\s+de\\s+novo\\s+essa\\s+semana\\s*\\?\\s*se\\s+a\\s+gente\\s+deixar\\s+(?:pra|para)\\s+decidir\\s+na\\s+hora,?\\s+nunca\\s+vai\\s+bater\\s+o\\s+horário\\s+de\\s+todo\\s+mundo\\s*([?!.]*)$","to":"wanna pick a day to play again this week? if we leave it until the last minute, everyone's schedules will never line up$1"},{"pattern":"^\\s*terça\\s+eu\\s+consigo,?\\s+mas\\s+talvez\\s+chegue\\s+uns\\s+quinze\\s+minutos\\s+atrasad[oa]\\s*([?!.]*)$","to":"Tuesday works for me, but I might be about fifteen minutes late$1"},{"pattern":"^\\s*terça\\s+eu\\s+consigo,?\\s+mas\\s+talvez\\s+chegue\\s+uns\\s+(\\d+)\\s+minutos\\s+atrasad[oa]\\s*([?!.]*)$","to":"Tuesday works for me, but I might be about $1 minutes late$2"},{"pattern":"^\\s*fechado\\s+então\\s*([?!.]*)$","to":"it's a plan then$1"},{"pattern":"^\\s*(?:eu\\s+)?passei\\s+vergonha\\s*([?!.]*)$","to":"I embarrassed myself$1"},{"pattern":"^\\s*que\\s+vergonha\\s*([?!.]*)$","to":"that's embarrassing$1"},{"pattern":"^\\s*(?:eu\\s+)?vou\\s+passar\\s+vergonha\\s*([?!.]*)$","to":"I'm going to embarrass myself$1"},{"pattern":"^\\s*oi\\s+oi{2,}\\s*([?!.]*)$","to":"hi hi$1"},{"pattern":"^\\s*(?:você|voce|vc)\\s+apareceu\\s+nas\\s+minhas\\s+sugestões,?\\s+(?:aí|ai)\\s+fiquei\\s+curios[oa]\\s+e\\s+te\\s+adicionei\\s*([?!.]*)$","to":"you popped up in my suggestions, so I got curious and added you$1"},{"pattern":"^\\s*eu\\s+nunca\\s+tinha\\s+visto\\s+muito\\s+essa\\s+(?:função|funcao)\\s+antes\\s+(lol|\\uE100\\d+\\uE101)\\s*([?!.]*)$","to":"I'd never really seen that feature before $1$2"},{"pattern":"^\\s*(lolol|\\uE100\\d+\\uE101)\\s+relaxa\\s*([?!.]*)$","to":"$1 no worries$2"},{"pattern":"^\\s*são\\s+uns\\s+(?:servidores|servers?)\\s+bem\\s+aleatórios\\s+(?:pra|para)\\s+gente\\s+ter\\s+em\\s+comum\\s*([?!.]*)$","to":"those are pretty random servers to have in common$1"},{"pattern":"^\\s*bom,?\\s+hoje\\s+de\\s+manhã\\s+eu\\s+só\\s+dormi\\s+até\\s+mais\\s+tarde\\s+e\\s+fiquei\\s+de\\s+boa\\s+com\\s+meu\\s+gato\\s*([?!.]*)$","to":"well, this morning I just slept in and chilled with my cat$1"},{"pattern":"^\\s*hoje\\s+de\\s+manhã\\s+eu\\s+(?:fiquei\\s+)?dormindo\\s+até\\s+mais\\s+tarde\\s+e\\s+(?:fiquei\\s+)?de\\s+boa\\s+com\\s+meu\\s+gato\\s*([?!.]*)$","to":"this morning I slept in and chilled with my cat$1"},{"pattern":"^\\s*dormir\\s+até\\s+mais\\s+tarde\\s+com\\s+(?:o\\s+)?seu\\s+gato\\s+parece\\s+a\\s+melhor\\s+manhã\\s+possível(?:,?\\s+sinceramente|\\s+(?:ngl|\\uE100\\d+\\uE101))?\\s*([?!.]*)$","to":"sleeping in with your cat sounds like the best morning, honestly$1"},{"pattern":"^\\s*sinceramente,?\\s+só\\s+tenho\\s+trabalhado\\s+e\\s+ficado\\s+de\\s+boa(?:\\s+na\\s+maior\\s+parte\\s+do\\s+tempo)?\\s*([?!.]*)$","to":"honestly, I've mostly just been working and chilling$1"},{"pattern":"^\\s*trabalhar\\s+e\\s+ficar\\s+de\\s+boa,?\\s+sinceramente\\s+(?:é|e)\\s+só\\s+isso\\s+que\\s+existe\\s*([?!.]*)$","to":"working and chilling, that's all there is honestly$1"},{"pattern":"^\\s*só\\s+tenho\\s+ficado\\s+de\\s+boa\\s*([?!.]*)$","to":"I've just been chillin$1"},{"pattern":"^\\s*de\\s+boa,?\\s+só\\s+(?:relaxando|descansando)\\s*([?!.]*)$","to":"just chillin$1"},{"pattern":"^\\s*então\\s+amanhã\\s+vai\\s+ser\\s+tranquilo\\s*(😎?)([?!.]*)$","to":"so tomorrow's chill $1$2"},{"pattern":"^\\s*(?:você|voce|vc)\\s+conhece\\s+(?:o\\s+)?(TCG|\\uE000\\d+\\uE001)\\s*([?!.]*)$","to":"are you familiar with the $1$2"},{"pattern":"^\\s*(?:não|nao)\\s+conheço\\s+super\\s+bem\\s+(tbh|\\uE100\\d+\\uE101),?\\s+mas\\s+sei\\s+um\\s+pouco\\s*([?!.]*)$","to":"I'm not super familiar $1, but I know a little$2"},{"pattern":"^\\s*(Gholdengo|\\uE000\\d+\\uE001)\\s+parece\\s+(?:daora|cool)\\s+(tho|\\uE100\\d+\\uE101)\\s*([?!.]*)$","to":"$1 sounds cool $2$3"},{"pattern":"^\\s*(Gholdengo|Mega\\s+Absol|Absol|\\uE000\\d+\\uE001)\\s+parece\\s+(?:legal|daora|cool)\\s*([?!.]*)$","to":"$1 sounds cool$2"},{"pattern":"^\\s*(Mega\\s+Absol|\\uE000\\d+\\uE001)\\s+(?:é|e)\\s+meio\\s+brabo\\s*([?!.]*)$","to":"$1 goes kinda hard$2"},{"pattern":"^\\s*e\\s+sim,?\\s+(Absol|\\uE000\\d+\\uE001)\\s+(?:é|e)\\s+muito\\s+(?:daora|cool)\\s*([?!.]*)$","to":"and yeah, $1 is so sick$2"},{"pattern":"^\\s*de\\s+(Pokémon|Pokemon|\\uE000\\d+\\uE001)\\s*([?!.]*)$","to":"$1$2"},{"pattern":"^\\s*e\\s+(?:você|voce|vc),?\\s+(?:o\\s*que|oque|oq)\\s+tem\\s+feito\\s+ultimamente\\s*([?!.]*)$","to":"what about you? what have you been up to lately$1"},{"pattern":"^\\s*sim,?\\s+mas\\s+que\\s+absurdo,?\\s+(?:você|voce|vc)\\s+parou\\s+de\\s+responder\\s+um\\s+estranho\\s+(/s|\\uE000\\d+\\uE001|\\uE100\\d+\\uE101)\\s*([?!.]*)$","to":"yeah, what the heck? you stopped responding to a stranger $1$2"},{"pattern":"^\\s*(he+y+|\\uE100\\d+\\uE101)\\s+😭\\s+(?:ok|\\uE100\\d+\\uE101),?\\s+isso\\s+(?:tá|ta|está|esta)\\s+feio\\s+de\\s+verdade\\s*([?!.]*)$","to":"$1 😭 okay, this is actually bad$2"},{"pattern":"^\\s*(?:oi{2,}|he+y+|\\uE100\\d+\\uE101)?\\s*😭?\\s*(?:ok|\\uE100\\d+\\uE101|tá|ta),?\\s+isso\\s+(?:tá|ta|está|esta)\\s+feio\\s+(?:mesmo|de\\s+verdade)\\s*([?!.]*)$","to":"heyy 😭 okay, this is actually bad$1"},{"pattern":"^\\s*eu\\s+acabei\\s+de\\s+perceber\\s+quanto\\s+tempo\\s+passou\\s+(lol|\\uE100\\d+\\uE101)\\s*([?!.]*)$","to":"I just realized how long it's been $1$2"},{"pattern":"^\\s*isso\\s+(?:kinda|meio\\s+que)\\s+acaba\\s+comigo,?\\s+mas\\s+(?:às|as)\\s+vezes\\s+(?:é|e)\\s+tranquilo\\s*([?!.]*)$","to":"it kinda drains me, but it's chill sometimes$1"},{"pattern":"^\\s*eu\\s+sou\\s+engenheir[oa]\\s+de\\s+P\\s*&\\s*D\\s+em\\s+uma\\s+empresa\\s+de\\s+computadores\\s*([?!.]*)$","to":"I'm an R&D engineer at a computer company$1"},{"pattern":"^\\s*ganhei\\s+alguns\\s+torneiozinhos\\s*([?!.]*)$","to":"I won a few lil tournaments$1"},{"pattern":"^\\s*ganhei\\s+um\\s+playmat\\s+muito\\s+(?:daora|cool)\\s+por\\s+vencer\\s+a\\s+copa\\s+(tho|\\uE100\\d+\\uE101)\\s*([?!.]*)$","to":"I got a sick playmat for winning the cup $1$2"},{"pattern":"^\\s*ganhei\\s+um\\s+(?:tapete|playmat)\\s+(?:muito\\s+foda|really\\s+sick|muito\\s+(?:daora|cool))\\s+por\\s+vencer\\s+a\\s+copa\\s*([?!.]*)$","to":"I got a sick playmat for winning the cup$1"},{"pattern":"^\\s*(?:aquele|esse)\\s+(?:tapete|playmat)\\s+(?:é|e|tá|ta|está|esta|parece)\\s+(?:muito\\s+foda|really\\s+sick|muito\\s+(?:daora|cool))\\s*([?!.]*)$","to":"that playmat looks sick$1"},{"pattern":"^\\s*bom\\s+dia{2,}\\s*([?!.]*)$","to":"good morningg$1"},{"pattern":"^\\s*esse\\s+playmat\\s+(?:tá|ta|está|esta)\\s+muito\\s+(?:daora|cool)\\s+mesmo\\s*([?!.]*)$","to":"that playmat actually looks sick$1"},{"pattern":"^\\s*130\\s+pessoas\\s+(?:é|e)\\s+meio\\s+absurdo\\s+também\\s+(wtf|\\uE100\\d+\\uE101)\\s*([?!.]*)$","to":"130 people is kinda crazy too $1$2"},{"pattern":"^\\s*(?:você|voce|vc)\\s+esperava\\s+ganhar\\s+ou\\s+(?:kinda|meio\\s+que)\\s+só\\s+aconteceu\\s*([?!.]*)$","to":"were you expecting to win, or did it just kinda happen$1"},{"pattern":"^\\s*no\\s+online\\s+eu\\s+(?:kinda|meio\\s+que)\\s+(?:não|nao)\\s+fazia\\s+ideia\\s*([?!.]*)$","to":"with the online one, I had no idea what to expect$1"},{"pattern":"^\\s*só\\s+tinha\\s+(?:literalmente|literally)\\s+mais\\s+um\\s+jogador\\s+bom\\s+entre\\s+os\\s+130\\s*(😂?)([?!.]*)$","to":"there was literally only one other good player out of the 130 $1$2"},{"pattern":"^\\s*a\\s+copa\\s+(def|\\uE100\\d+\\uE101)\\s+teve\\s+uma\\s+competição\\s+mais\\s+difícil\\s*([?!.]*)$","to":"the cup $1 had tougher competition$2"},{"pattern":"^\\s*(?:tô|to|estou)\\s+falando\\s+sério,?\\s+os\\s+torneios\\s+online\\s+são\\s+muito\\s+oito\\s+ou\\s+oitenta\\s*([?!.]*)$","to":"I'm serious, the online tournaments are super hit or miss$1"},{"pattern":"^\\s*(?:é|e)\\s+difícil\\s+esperar\\s+que\\s+vai\\s+ganhar\\s*([?!.]*)$","to":"it's hard to expect to win$1"},{"pattern":"^\\s*esse\\s+(?:é|e)\\s+o\\s+padrão\\s+que\\s+eu\\s+estabeleço\\s+(?:pra|para)\\s+mim\\s+mesmo\\s*([?!.]*)$","to":"that's the standard I hold myself to$1"},{"pattern":"^\\s*a\\s+parte\\s+de\\s+só\\s+ter\\s+mais\\s+um\\s+jogador\\s+bom\\s+entre\\s+130\\s+(?:tá|ta|está|esta)\\s+acabando\\s+comigo\\s*([?!.]*)$","to":"the \"one other good player out of 130\" part is killing me$1"},{"pattern":"^\\s*mas\\s+sinceramente,?\\s+essa\\s+mentalidade\\s+faz\\s+sentido\\s*([?!.]*)$","to":"but honestly, that mindset makes sense$1"},{"pattern":"^\\s*(?:sim,?\\s+)?tem\\s+que\\s+se\\s+cobrar\\s+bastante\\s+(?:pra|para)\\s+continuar\\s+competitivo\\s*([?!.]*)$","to":"yeah, you gotta hold yourself to high standards to stay competitive$1"},{"pattern":"^\\s*(?:é|e)\\s+o\\s+padrão\\s+que\\s+eu\\s+exijo\\s+de\\s+mim\\s+mesmo\\s*([?!.]*)$","to":"that's the standard I hold myself to$1"},{"pattern":"^\\s*essas\\s+coisas\\s+competitivas\\s+parecem\\s+ficar\\s+insuportáveis\\s+bem\\s+rápido\\s+se\\s+sua\\s+mentalidade\\s+piorar\\s+muito\\s*([?!.]*)$","to":"competitive stuff seems like it'd get miserable fast if your mindset gets too bad$1"},{"pattern":"^\\s*amanhã\\s+(?:é|e)\\s+dia\\s+de\\s+viajar\\s*([?!.]*)$","to":"tomorrow is a travel day$1"},{"pattern":"^\\s*então,?\\s+como\\s+acabou\\s+sendo\\s+o\\s+torneio\\s*([?!.]*)$","to":"so, how did the tournament end up going$1"},{"pattern":"^\\s*uh+h*,?\\s+foi\\s+muito\\s+mal\\s*([?!.]*)$","to":"uhh, it went really badly$1"},{"pattern":"^\\s*foi\\s+muito\\s+mal\\s*([?!.]*)$","to":"it went really badly$1"},{"pattern":"^\\s*como\\s+(?:você|voce|vc)\\s+consegue\\s+perder\\s+o\\s+passaporte\\s+ao\\s+mesmo\\s+tempo\\s+que\\s+o\\s+torneio\\s+dá\\s+errado\\s+(omg|\\uE100\\d+\\uE101)\\s*([?!.]*)$","to":"how do you even lose your passport at the same time as the tournament going bad $1$2"},{"pattern":"^\\s*(?:tô|to|estou)\\s+completamente\\s+ferrad[oa]\\s*([?!.]*)$","to":"I'm completely screwed$1"},{"pattern":"^\\s*da\\s+hora\\s*([?!.]*)$","to":"cool$1"},{"pattern":"^\\s*isso\\s+(?:é|e)\\s+da\\s+hora\\s*([?!.]*)$","to":"that's cool$1"},{"pattern":"^\\s*que\\s+da\\s+hora\\s*([?!.]*)$","to":"that's so cool$1"},{"pattern":"^\\s*(?:(?:o\\s*que|oque|o\\s+q|oq|que\\s+que|q\\s+q)\\s+(?:(?:você|voce|vc|cê|ce|tu)\\s+)?faz|(?:(?:você|voce|vc|cê|ce|tu)\\s+)?faz\\s+(?:o\\s*que|oque|o\\s+q|oq))\\s+da\\s+vida\\s*([?!.]*)$","to":"what do you do for work$1"},{"pattern":"^\\s*(?:com\\s+(?:o\\s*qu[eê]|oqu[eê]|o\\s+q|oq)\\s+(?:(?:você|voce|vc|cê|ce|tu)\\s+)?trabalha|(?:(?:você|voce|vc|cê|ce|tu)\\s+)?trabalha\\s+com\\s+(?:o\\s*qu[eê]|oqu[eê]|o\\s+q|oq))\\s*([?!.]*)$","to":"what do you do for work$1"},{"pattern":"^\\s*(?:com\\s+(?:o\\s*que|oque|o\\s+q|oq)\\s+(?:(?:você|voce|vc|cê|ce|tu)\\s+)?trabalha|(?:(?:você|voce|vc|cê|ce|tu)\\s+)?(?:tá|ta|está|esta)\\s+trabalhando\\s+com\\s+(?:o\\s*que|oque|o\\s+q|oq))\\s+(?:atualmente|hoje\\s+em\\s+dia)\\s*([?!.]*)$","to":"what do you do for work these days$1"},{"pattern":"^\\s*em\\s+que\\s+área\\s+(?:você|voce|vc|cê|ce|tu)\\s+trabalha\\s*([?!.]*)$","to":"what field do you work in$1"},{"pattern":"^\\s*(?:você|voce|vc|cê|ce|tu)\\s+(?:estuda\\s+ou\\s+trabalha|trabalha\\s+ou\\s+estuda)\\s*([?!.]*)$","to":"do you study or work$1"},{"pattern":"^\\s*(?:o\\s*que|oque|o\\s+q|oq)\\s+(?:você|voce|vc|cê|ce|tu)\\s+estuda\\s*([?!.]*)$","to":"what are you studying$1"},{"pattern":"^\\s*(?:você|voce|vc|cê|ce|tu)\\s+gosta\\s+do\\s+que\\s+faz\\s*([?!.]*)$","to":"do you like what you do$1"},{"pattern":"^\\s*como\\s+(?:você|voce|vc|cê|ce|tu)\\s+entrou\\s+nessa\\s+área\\s*([?!.]*)$","to":"how did you get into that field$1"},{"pattern":"^\\s*trabalha\\s+com\\s+isso\\s+h[áa]\\s+quanto\\s+tempo\\s*([?!.]*)$","to":"how long have you been doing that$1"},{"pattern":"^\\s*seu\\s+trabalho\\s+costuma\\s+ser\\s+tranquilo\\s+ou\\s+corrido\\s*([?!.]*)$","to":"is your job usually chill or busy$1"},{"pattern":"^\\s*(?:você|voce|vc|cê|ce|tu)\\s+trabalha\\s+de\\s+casa\\s+ou\\s+presencialmente\\s*([?!.]*)$","to":"do you work from home or in person$1"},{"pattern":"^\\s*por\\s+que\\s+(?:você|voce|vc|cê|ce|tu)\\s+escolheu\\s+esse\\s+curso\\s*([?!.]*)$","to":"why did you choose that course$1"},{"pattern":"^\\s*(?:(?:o\\s*que|oque|o\\s+q|oq)\\s+(?:(?:você|voce|vc|cê|ce|tu)\\s+)?fez|(?:(?:você|voce|vc|cê|ce|tu)\\s+)?fez\\s+(?:o\\s*que|oque|o\\s+q|oq))\\s+de\\s+bom\\s+hoje\\s*([?!.]*)$","to":"what did you get up to today$1"},{"pattern":"^\\s*(?:(?:o\\s*que|oque|o\\s+q|oq)\\s+(?:(?:você|voce|vc|cê|ce|tu)\\s+)?fez|(?:(?:você|voce|vc|cê|ce|tu)\\s+)?fez\\s+(?:o\\s*que|oque|o\\s+q|oq))\\s+de\\s+bom\\s+ontem\\s*([?!.]*)$","to":"what did you get up to yesterday$1"},{"pattern":"^\\s*(?:(?:o\\s*que|oque|o\\s+q|oq)\\s+(?:(?:você|voce|vc|cê|ce|tu)\\s+)?fez|(?:(?:você|voce|vc|cê|ce|tu)\\s+)?fez\\s+(?:o\\s*que|oque|o\\s+q|oq))\\s+de\\s+bom\\s+no\\s+fim\\s+de\\s+semana\\s*([?!.]*)$","to":"what did you get up to over the weekend$1"},{"pattern":"^\\s*(?:(?:o\\s*que|oque|o\\s+q|oq)\\s+(?:(?:você|voce|vc|cê|ce|tu)\\s+)?(?:tem\\s+feito|anda\\s+fazendo)|(?:(?:você|voce|vc|cê|ce|tu)\\s+)?(?:tem\\s+feito|anda\\s+fazendo)\\s+(?:o\\s*que|oque|o\\s+q|oq))\\s+de\\s+bom\\s*([?!.]*)$","to":"what have you been up to$1"},{"pattern":"^\\s*(?:(?:o\\s*que|oque|o\\s+q|oq)\\s+(?:(?:você|voce|vc|cê|ce|tu)\\s+)?(?:tem\\s+feito|anda\\s+fazendo)|(?:(?:você|voce|vc|cê|ce|tu)\\s+)?(?:tem\\s+feito|anda\\s+fazendo)\\s+(?:o\\s*que|oque|o\\s+q|oq))\\s+ultimamente\\s*([?!.]*)$","to":"what have you been up to lately$1"},{"pattern":"^\\s*(?:(?:o\\s*que|oque|o\\s+q|oq)\\s+(?:(?:você|voce|vc|cê|ce|tu)\\s+)?(?:tem\\s+feito|anda\\s+fazendo)|(?:(?:você|voce|vc|cê|ce|tu)\\s+)?(?:tem\\s+feito|anda\\s+fazendo)\\s+(?:o\\s*que|oque|o\\s+q|oq))\\s*([?!.]*)$","to":"what have you been up to$1"},{"pattern":"^\\s*(?:tem\\s+feito|(?:você|voce|vc|cê|ce|tu)\\s+tem\\s+feito)\\s+alguma\\s+coisa\\s+interessante\\s+ultimamente\\s*([?!.]*)$","to":"have you been up to anything interesting lately$1"},{"pattern":"^\\s*e\\s+aí,?\\s*(?:o\\s*que|oque|o\\s+q|oq)\\s+(?:(?:você|voce|vc|cê|ce|tu)\\s+)?anda\\s+aprontando\\s*([?!.]*)$","to":"so, what have you been up to$1"},{"pattern":"^\\s*e\\s+aí,?\\s+fazendo\\s+(?:o\\s*qu[eê]|oqu[eê]|o\\s+q|oq)\\s+de\\s+bom\\s*([?!.]*)$","to":"so, what are you up to$1"},{"pattern":"^\\s*(?:(?:o\\s*qu[eê]|oqu[eê]|o\\s+q|oq)\\s+(?:(?:você|voce|vc|cê|ce|tu)\\s+)?(?:tá|ta|está|esta)\\s+fazendo|(?:(?:você|voce|vc|cê|ce|tu)\\s+)?(?:(?:tá|ta|está|esta)\\s+)?fazendo\\s+(?:o\\s*qu[eê]|oqu[eê]|o\\s+q|oq))\\s+de\\s+bom\\s*([?!.]*)$","to":"what are you up to$1"},{"pattern":"^\\s*(?:(?:o\\s*que|oque|o\\s+q|oq)\\s+(?:(?:você|voce|vc|cê|ce|tu)\\s+)?faz|(?:(?:você|voce|vc|cê|ce|tu)\\s+)?faz\\s+(?:o\\s*que|oque|o\\s+q|oq))\\s+de\\s+bom\\s*([?!.]*)$","to":"what are you up to$1"},{"pattern":"^\\s*(?:(?:o\\s*que|oque|o\\s+q|oq)\\s+(?:(?:você|voce|vc|cê|ce|tu)\\s+)?(?:tá|ta|está|esta)\\s+fazendo|(?:(?:você|voce|vc|cê|ce|tu)\\s+)?(?:tá|ta|está|esta)\\s+fazendo\\s+(?:o\\s*que|oque|o\\s+q|oq))\\s+(?:agora|no\\s+momento)\\s*([?!.]*)$","to":"what are you doing right now$1"},{"pattern":"^\\s*(?:(?:o\\s*que|oque|o\\s+q|oq)\\s+(?:(?:você|voce|vc|cê|ce|tu)\\s+)?(?:tá|ta|está|esta)\\s+fazendo|(?:(?:você|voce|vc|cê|ce|tu)\\s+)?(?:tá|ta|está|esta)\\s+fazendo\\s+(?:o\\s*que|oque|o\\s+q|oq))\\s*([?!.]*)$","to":"what are you doing$1"},{"pattern":"^\\s*(?:(?:o\\s*qu[eê]|oqu[eê]|o\\s+q|oq)\\s+(?:(?:você|voce|vc|cê|ce|tu)\\s+)?vai\\s+fazer|(?:(?:você|voce|vc|cê|ce|tu)\\s+)?vai\\s+fazer\\s+(?:o\\s*qu[eê]|oqu[eê]|o\\s+q|oq))\\s+de\\s+bom\\s+hoje\\s*([?!.]*)$","to":"what are you up to today$1"},{"pattern":"^\\s*(?:(?:o\\s*qu[eê]|oqu[eê]|o\\s+q|oq)\\s+(?:(?:você|voce|vc|cê|ce|tu)\\s+)?vai\\s+fazer|(?:(?:você|voce|vc|cê|ce|tu)\\s+)?vai\\s+fazer\\s+(?:o\\s*qu[eê]|oqu[eê]|o\\s+q|oq))\\s+de\\s+bom\\s+(?:amanhã|amanha)\\s*([?!.]*)$","to":"what are you up to tomorrow$1"},{"pattern":"^\\s*(?:(?:você|voce|vc|cê|ce|tu)\\s+)?vai\\s+fazer\\s+alguma\\s+coisa\\s+de\\s+bom\\s+no\\s+fim\\s+de\\s+semana\\s*([?!.]*)$","to":"do you have any fun plans for the weekend$1"},{"pattern":"^\\s*tem\\s+algum\\s+plano\\s+(?:pro|para\\s+o)\\s+fim\\s+de\\s+semana\\s*([?!.]*)$","to":"do you have any plans for the weekend$1"},{"pattern":"^\\s*como\\s+(?:estão|estao)\\s+as\\s+coisas\\s+por\\s+aí\\s*([?!.]*)$","to":"how are things going over there$1"},{"pattern":"^\\s*(?:o\\s*que|oque|o\\s+q|oq)\\s+tem\\s+de\\s+novo\\s*([?!.]*)$","to":"what's new$1"},{"pattern":"^\\s*qual\\s+foi\\s+a\\s+melhor\\s+parte\\s+da\\s+sua\\s+semana\\s*([?!.]*)$","to":"what was the best part of your week$1"},{"pattern":"^\\s*(?:(?:o\\s*que|oque|o\\s+q|oq)\\s+(?:(?:você|voce|vc|cê|ce|tu)\\s+)?faz|(?:(?:você|voce|vc|cê|ce|tu)\\s+)?faz\\s+(?:o\\s*que|oque|o\\s+q|oq))\\s+(?:no\\s+(?:seu\\s+)?tempo\\s+livre|nas\\s+horas\\s+vagas)\\s*([?!.]*)$","to":"what do you do in your free time$1"},{"pattern":"^\\s*(?:(?:o\\s*que|oque|o\\s+q|oq)\\s+(?:(?:você|voce|vc|cê|ce|tu)\\s+)?faz|(?:(?:você|voce|vc|cê|ce|tu)\\s+)?faz\\s+(?:o\\s*que|oque|o\\s+q|oq))\\s+(?:pra|para|por)\\s+diversão\\s*([?!.]*)$","to":"what do you do for fun$1"},{"pattern":"^\\s*(?:o\\s*que|oque|o\\s+q|oq)\\s+(?:você|voce|vc|cê|ce|tu)\\s+gosta\\s+de\\s+fazer\\s*([?!.]*)$","to":"what do you like to do$1"},{"pattern":"^\\s*quais\\s+são\\s+seus\\s+hobbies\\s*([?!.]*)$","to":"what are your hobbies$1"},{"pattern":"^\\s*como\\s+(?:você|voce|vc|cê|ce|tu)\\s+costuma\\s+passar\\s+o\\s+fim\\s+de\\s+semana\\s*([?!.]*)$","to":"how do you usually spend your weekends$1"},{"pattern":"^\\s*(?:você|voce|vc|cê|ce|tu)\\s+(?:é|e)\\s+mais\\s+caseir[oa]\\s+ou\\s+gosta\\s+de\\s+sair\\s*([?!.]*)$","to":"are you more of a homebody, or do you like going out$1"},{"pattern":"^\\s*(?:o\\s*que|oque|o\\s+q|oq)\\s+(?:você|voce|vc|cê|ce|tu)\\s+curte\\s+fazer\\s+quando\\s+(?:não|nao)\\s+(?:tá|ta|está|esta)\\s+trabalhando\\s*([?!.]*)$","to":"what do you like doing when you're not working$1"},{"pattern":"^\\s*tem\\s+algum\\s+hobby\\s+que\\s+(?:você|voce|vc|cê|ce|tu)\\s+queria\\s+começar\\s*([?!.]*)$","to":"is there a hobby you'd like to get into$1"},{"pattern":"^\\s*qual\\s+foi\\s+a\\s+última\\s+coisa\\s+nova\\s+que\\s+(?:você|voce|vc|cê|ce|tu)\\s+tentou\\s*([?!.]*)$","to":"what's the last new thing you tried$1"},{"pattern":"^\\s*que\\s+assunto\\s+(?:você|voce|vc|cê|ce|tu)\\s+conseguiria\\s+falar\\s+por\\s+horas\\s*([?!.]*)$","to":"what could you talk about for hours$1"},{"pattern":"^\\s*(?:o\\s*que|oque|o\\s+q|oq)\\s+te\\s+deixa\\s+animad[oa]\\s+ultimamente\\s*([?!.]*)$","to":"what have you been excited about lately$1"},{"pattern":"^\\s*me\\s+conta\\s+mais\\s+sobre\\s+(?:você|voce|vc)\\s*([?!.]*)$","to":"tell me more about yourself$1"},{"pattern":"^\\s*como\\s+(?:você|voce|vc|cê|ce|tu)\\s+se\\s+descreveria\\s*([?!.]*)$","to":"how would you describe yourself$1"},{"pattern":"^\\s*(?:você|voce|vc|cê|ce|tu)\\s+se\\s+considera\\s+tímid[oa]\\s+ou\\s+extrovertid[oa]\\s*([?!.]*)$","to":"would you say you're shy or outgoing$1"},{"pattern":"^\\s*qual\\s+(?:é|e)\\s+uma\\s+coisa\\s+aleatória\\s+que\\s+(?:você|voce|vc|cê|ce|tu)\\s+gosta\\s*([?!.]*)$","to":"what's one random thing you like$1"},{"pattern":"^\\s*qual\\s+(?:é|e)\\s+uma\\s+coisa\\s+que\\s+quase\\s+ninguém\\s+sabe\\s+sobre\\s+(?:você|voce|vc)\\s*([?!.]*)$","to":"what's something almost no one knows about you$1"},{"pattern":"^\\s*(?:o\\s*que|oque|o\\s+q|oq)\\s+mais\\s+importa\\s+(?:pra|para)\\s+(?:você|voce|vc)\\s+numa\\s+amizade\\s*([?!.]*)$","to":"what matters most to you in a friendship$1"},{"pattern":"^\\s*(?:você|voce|vc|cê|ce|tu)\\s+costuma\\s+confiar\\s+nas\\s+pessoas\\s+rápido\\s*([?!.]*)$","to":"do you usually trust people quickly$1"},{"pattern":"^\\s*(?:você|voce|vc|cê|ce|tu)\\s+prefere\\s+grupos\\s+grandes\\s+ou\\s+conversar\\s+com\\s+uma\\s+pessoa\\s+só\\s*([?!.]*)$","to":"do you prefer big groups or talking one-on-one$1"},{"pattern":"^\\s*sempre\\s+morou\\s+aí\\s*([?!.]*)$","to":"have you always lived there$1"},{"pattern":"^\\s*sente\\s+falta\\s+de\\s+onde\\s+(?:você|voce|vc|cê|ce|tu)\\s+cresceu\\s*([?!.]*)$","to":"do you miss where you grew up$1"},{"pattern":"^\\s*(?:você|voce|vc|cê|ce|tu)\\s+tem\\s+irmãos\\s*([?!.]*)$","to":"do you have any siblings$1"},{"pattern":"^\\s*sua\\s+família\\s+mora\\s+perto\\s*([?!.]*)$","to":"does your family live nearby$1"},{"pattern":"^\\s*qual\\s+lugar\\s+(?:você|voce|vc|cê|ce|tu)\\s+gostaria\\s+de\\s+conhecer\\s*([?!.]*)$","to":"where would you like to visit$1"},{"pattern":"^\\s*(?:você|voce|vc|cê|ce|tu)\\s+demora\\s+(?:pra|para)\\s+se\\s+soltar\\s*([?!.]*)$","to":"does it take you a while to open up$1"},{"pattern":"^\\s*qual\\s+(?:é|e)\\s+(?:o\\s+)?seu\\s+tipo\\s+de\\s+humor\\s*([?!.]*)$","to":"what kind of sense of humor do you have$1"},{"pattern":"^\\s*(?:o\\s*que|oque|o\\s+q|oq)\\s+te\\s+trouxe\\s+(?:pra|para)\\s+esse\\s+(?:server|servidor)\\s*([?!.]*)$","to":"what brought you to this server$1"},{"pattern":"^\\s*como\\s+(?:você|voce|vc|cê|ce|tu)\\s+encontrou\\s+esse\\s+(?:server|servidor)\\s*([?!.]*)$","to":"how did you find this server$1"},{"pattern":"^\\s*(?:você|voce|vc|cê|ce|tu)\\s+entrou\\s+por\\s+causa\\s+de\\s+algum\\s+amigo\\s*([?!.]*)$","to":"did you join because of a friend$1"},{"pattern":"^\\s*(?:o\\s*que|oque|o\\s+q|oq)\\s+te\\s+fez\\s+entrar\\s+no\\s+(\\uE000\\d+\\uE001|vrchat)\\s*([?!.]*)$","to":"what got you into $1$2"},{"pattern":"^\\s*(?:o\\s*que|oque|o\\s+q|oq)\\s+(?:você|voce|vc|cê|ce|tu)\\s+faz\\s+no\\s+(\\uE000\\d+\\uE001|vrchat)\\s*([?!.]*)$","to":"what do you do on $1$2"},{"pattern":"^\\s*(?:o\\s*que|oque|o\\s+q|oq)\\s+te\\s+fez\\s+me\\s+chamar\\s*([?!.]*)$","to":"what made you reach out$1"},{"pattern":"^\\s*por\\s+que\\s+(?:você|voce|vc|cê|ce|tu)\\s+resolveu\\s+falar\\s+comigo\\s*([?!.]*)$","to":"what made you decide to talk to me$1"},{"pattern":"^\\s*(?:você|voce|vc|cê|ce|tu)\\s+costuma\\s+conhecer\\s+gente\\s+pelo\\s+(\\uE000\\d+\\uE001|discord)\\s*([?!.]*)$","to":"do you usually meet people through $1$2"},{"pattern":"^\\s*(?:você|voce|vc|cê|ce|tu)\\s+costuma\\s+entrar\\s+em\\s+call\\s+ou\\s+prefere\\s+texto\\s*([?!.]*)$","to":"do you usually hop on calls, or do you prefer texting$1"},{"pattern":"^\\s*mas\\s+(?:o\\s*que|oque|o\\s+q|oq)\\s+(?:você|voce|vc|cê|ce|tu)\\s+joga\\s*([?!.]*)$","to":"but what games do you play$1"},{"pattern":"^\\s*(?:você|voce|vc|cê|ce|tu)\\s+costuma\\s+jogar\\s+sozinh[oa]\\s+ou\\s+com\\s+amigos\\s*([?!.]*)$","to":"do you usually play alone or with friends$1"},{"pattern":"^\\s*tem\\s+algum\\s+jogo\\s+que\\s+(?:você|voce|vc|cê|ce|tu)\\s+queria\\s+experimentar\\s*([?!.]*)$","to":"is there a game you'd like to try$1"},{"pattern":"^\\s*qual\\s+artista\\s+(?:você|voce|vc|cê|ce|tu)\\s+mais\\s+escuta\\s+ultimamente\\s*([?!.]*)$","to":"which artist have you been listening to the most lately$1"},{"pattern":"^\\s*(?:você|voce|vc|cê|ce|tu)\\s+assiste\\s+muita\\s+série\\s*([?!.]*)$","to":"do you watch a lot of TV shows$1"},{"pattern":"^\\s*tem\\s+algum\\s+filme\\s+ou\\s+série\\s+(?:pra|para)\\s+recomendar\\s*([?!.]*)$","to":"is there a movie or show you'd recommend$1"},{"pattern":"^\\s*qual\\s+(?:é|e)\\s+(?:o\\s+)?seu\\s+main\\s*([?!.]*)$","to":"who do you main$1"},{"pattern":"^\\s*se\\s+tiver\\s+vaga,?\\s+eu\\s+entro\\s*([?!.]*)$","to":"if you've got room, I'll join$1"},{"pattern":"^\\s*sério\\s*\\?\\s*como\\s+assim\\s*([?!.]*)$","to":"really? what do you mean$1"},{"pattern":"^\\s*e\\s+como\\s+foi\\s+isso\\s*([?!.]*)$","to":"and what was that like$1"},{"pattern":"^\\s*(?:o\\s*que\\s+aconteceu\\s+depois|e\\s+depois)\\s*([?!.]*)$","to":"what happened next$1"},{"pattern":"^\\s*isso\\s+sempre\\s+foi\\s+assim\\s*([?!.]*)$","to":"has it always been like that$1"},{"pattern":"^\\s*(?:o\\s*que|oque|o\\s+q|oq)\\s+fez\\s+(?:você|voce|vc|cê|ce|tu)\\s+pensar\\s+assim\\s*([?!.]*)$","to":"what made you think that$1"},{"pattern":"^\\s*por\\s+que\\s+isso\\s+(?:é|e)\\s+importante\\s+(?:pra|para)\\s+(?:você|voce|vc)\\s*([?!.]*)$","to":"why is that important to you$1"},{"pattern":"^\\s*como\\s+(?:você|voce|vc|cê|ce|tu)\\s+se\\s+sente\\s+sobre\\s+isso\\s*([?!.]*)$","to":"how do you feel about that$1"},{"pattern":"^\\s*faz\\s+sentido,?\\s+quer\\s+explicar\\s+melhor\\s*([?!.]*)$","to":"that makes sense, do you want to explain a bit more$1"},{"pattern":"^\\s*(?:não|nao)\\s+precisa\\s+responder\\s+se\\s+(?:não|nao)\\s+quiser\\s*([?!.]*)$","to":"you don't have to answer if you don't want to$1"},{"pattern":"^\\s*e\\s+(?:você|voce|vc|cê|ce|tu),?\\s+(?:o\\s*que|oque|o\\s+q|oq)\\s+acha\\s+disso\\s*([?!.]*)$","to":"what about you? what do you think about it$1"},{"pattern":"^\\s*qual\\s+foi\\s+a\\s+parte\\s+mais\\s+difícil\\s*([?!.]*)$","to":"what was the hardest part$1"},{"pattern":"^\\s*acontece\\s+comigo\\s+também\\s*([?!.]*)$","to":"that happens to me too$1"},{"pattern":"^\\s*fala\\s+mais\\s+sobre\\s+isso\\s*([?!.]*)$","to":"tell me more about that$1"},{"pattern":"^\\s*se\\s+(?:não|nao)\\s+se\\s+importar\\s+de\\s+falar\\s*([?!.]*)$","to":"if you don't mind talking about it$1"},{"pattern":"^\\s*quer\\s+continuar\\s+conversando\\s+depois\\s*([?!.]*)$","to":"do you want to keep talking later$1"},{"pattern":"^\\s*quer\\s+jogar\\s+(?:qualquer|algum)\\s+dia\\s*([?!.]*)$","to":"do you want to play sometime$1"},{"pattern":"^\\s*(?:você|voce|vc|cê|ce|tu)\\s+toparia\\s+jogar\\s+comigo\\s*([?!.]*)$","to":"would you be down to play with me$1"},{"pattern":"^\\s*se\\s+quiser,?\\s+a\\s+gente\\s+pode\\s+conversar\\s+em\\s+call\\s*([?!.]*)$","to":"if you want, we can hop on a call$1"},{"pattern":"^\\s*me\\s+avisa\\s+quando\\s+estiver\\s+livre\\s*([?!.]*)$","to":"let me know when you're free$1"},{"pattern":"^\\s*podemos\\s+continuar\\s+esse\\s+assunto\\s+depois\\s*([?!.]*)$","to":"we can pick this back up later$1"},{"pattern":"^\\s*gostei\\s+de\\s+conversar\\s+com\\s+(?:você|voce|vc)\\s+hoje\\s*([?!.]*)$","to":"I enjoyed talking to you today$1"},{"pattern":"^\\s*foi\\s+legal\\s+te\\s+conhecer\\s+melhor\\s*([?!.]*)$","to":"it was nice getting to know you better$1"},{"pattern":"^\\s*espero\\s+que\\s+a\\s+gente\\s+converse\\s+de\\s+novo\\s*([?!.]*)$","to":"I hope we talk again$1"},{"pattern":"^\\s*(?:não|nao)\\s+precisa\\s+ter\\s+pressa\\s+(?:pra|para)\\s+responder\\s*([?!.]*)$","to":"no rush to reply$1"},{"pattern":"^\\s*me\\s+chama\\s+quando\\s+quiser\\s+conversar\\s*([?!.]*)$","to":"hmu whenever you feel like talking$1"},{"pattern":"^\\s*posso\\s+te\\s+chamar\\s+mais\\s+tarde\\s*([?!.]*)$","to":"can I message you later$1"},{"pattern":"^\\s*hoje\\s+ficou\\s+(?:meio\\s+)?(?:em\\s+cima\\s+(?:da\\s+hora|cool)|last-minute)\\s*([?!.]*)$","to":"today's a little last-minute$1"},{"pattern":"^\\s*se\\s+(?:não|nao)\\s+der,?\\s+tudo\\s+bem\\s*([?!.]*)$","to":"no worries if you can't$1"},{"pattern":"^\\s*a\\s+gente\\s+marca\\s+outro\\s+dia\\s*([?!.]*)$","to":"we can plan something for another day$1"},{"pattern":"^\\s*sem\\s+(?:pressão|pressao|compromisso)\\s*([?!.]*)$","to":"no pressure$1"},{"pattern":"^\\s*(?:o\\s*que|oque|o\\s+q|oq|no\\s+que)\\s+(?:(?:você|voce|vc|cê|ce|tu)\\s+)?(?:faz|sabe\\s+fazer|é)\\s+bem\\s*([?!.]*)$","to":"what are you good at$1"},{"pattern":"^\\s*tanto\\s+faz\\s*([?!.]*)$","to":"either is fine$1"},{"pattern":"^\\s*(?:(?:pra|para|por)\\s+mim,?\\s+tanto\\s+faz|tanto\\s+faz\\s+(?:pra|para|por)\\s+mim)\\s*([?!.]*)$","to":"either is fine with me$1"},{"pattern":"^\\s*tanto\\s+faz\\s+(?:o\\s*que|oque|o\\s+q|oq)\\s+(?:você|voce|vc|cê|ce|tu)\\s+escolher\\s*([?!.]*)$","to":"whatever you choose is fine with me$1"},{"pattern":"^\\s*(?:foi\\s+mal|mal\\s+aí)\\s*([,!?.].*)?$","to":"sorry$1"},{"pattern":"^\\s*relaxa\\s*([,!?.].*)?$","to":"don't worry$1"},{"pattern":"^\\s*sem\\s+problema\\b(.*)$","to":"no worries$1"},{"pattern":"^\\s*de\\s+boa\\s*(\\?)\\s*$","to":"all good$1"},{"pattern":"^\\s*de\\s+boa\\s*,\\s*(.+)$","to":"no worries, $1"},{"pattern":"^\\s*de\\s+boa\\s*([!.]*)$","to":"all good$1"},{"pattern":"^\\s*(?:tá|ta)\\s+ligado\\s*([?!.]*)$","to":"you know$1"},{"pattern":"^\\s*se\\s+liga\\s+nisso\\s*([!?.]*)$","to":"check this out$1"},{"pattern":"^\\s*(?:tamo\\s+junto|é\\s+n[oó]is)\\s*([!?.]*)$","to":"we got this$1"},{"pattern":"^\\s*tamo\\s+junto,?\\s+se\\s+precisar\\s+pode\\s+falar\\s+comigo\\s*([!?.]*)$","to":"I've got you, if you need anything you can talk to me$1"},{"pattern":"^\\s*fechadão\\s*([!?.]*)$","to":"sounds good$1"},{"pattern":"^\\s*(?:fudeu|lascou|ferrou)\\s*([!?.]*)$","to":"we're screwed$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:(?:tô|to)\\s+nem\\s+aí|nem\\s+ligo)\\s*([!?.]*)$","to":"I don't care$1"},{"pattern":"^\\s*(?:(?:você|voce|vc)\\s+)?(?:tá|ta)\\s+viajando\\s*([!?.]*)$","to":"you're tripping$1"},{"pattern":"^\\s*(?:eu\\s+)?morri\\s+de\\s+rir\\s*([!?.]*)$","to":"I'm dying laughing$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:tankei\\s+(?:não|nao)|(?:não|nao)\\s+tankei)\\s*([!?.]*)$","to":"I couldn't handle it$1"},{"pattern":"^\\s*deu\\s+ruim\\s*([!?.]*)$","to":"it went wrong$1"},{"pattern":"^\\s*(?:tá|ta)\\s+(?:osso|foda|tenso)\\s*([!?.]*)$","to":"it's rough$1"},{"pattern":"^\\s*bateu\\s+uma\\s+preguiça\\s*([!?.]*)$","to":"I got lazy$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:tô|to|estou)\\s+com\\s+sono\\s*([!?.]*)$","to":"I'm sleepy$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:tô|to|estou)\\s+com\\s+preguiça\\s*([!?.]*)$","to":"I'm feeling lazy$1"},{"pattern":"^\\s*(?:eu\\s+)?acho\\s+que\\s+sim\\s*([!?.]*)$","to":"I think so$1"},{"pattern":"^\\s*(?:eu\\s+)?acho\\s+que\\s+(?:não|nao)\\s*([!?.]*)$","to":"I don't think so$1"},{"pattern":"^\\s*qualquer\\s+coisa\\s+me\\s+chama\\s*([!?.]*)$","to":"hmu if you need anything$1"},{"pattern":"^\\s*(?:meu\\s+deus(?:\\s+do\\s+céu)?|nossa\\s+senhora(?:\\s+do\\s+céu)?|jesus\\s+amado|misericórdia)\\s*([!?.]*)$","to":"oh my god$1"},{"pattern":"^\\s*credo\\s*([!?.]*)$","to":"yikes$1"},{"pattern":"^\\s*que\\s+isso(?:\\s+(?:mano|cara))?\\s*([!?.]*)$","to":"what is that$1"},{"pattern":"^\\s*nada\\s+a\\s+ver\\s*([!?.]*)$","to":"that makes no sense$1"},{"pattern":"^\\s*sem\\s+noção\\s*([!?.]*)$","to":"that's messed up$1"},{"pattern":"^\\s*pelo\\s+amor\\s+de\\s+deus\\s*([,!?.].*)?$","to":"for god's sake$1"},{"pattern":"^\\s*bjs+\\s*([!?.]*)$","to":"take care$1","flags":"g"},{"pattern":"^\\s*abs\\s*([!?.]*)$","to":"take care$1","flags":"g"},{"pattern":"^\\s*oi{2,}\\s*([!?.]*)$","to":"heyy$1"},{"pattern":"^\\s*oi{2,}\\s*,?\\s*tudo\\s+bem\\s*([?!.]*)$","to":"heyy, how are you$1"},{"pattern":"^\\s*entendi\\s*([!?.]*)$","to":"got it$1"},{"pattern":"^\\s*sério\\s*(\\?)\\s*$","to":"really$1"},{"pattern":"^\\s*sério\\s*\\?\\s+(.+)$","to":"really? $1"},{"pattern":"^\\s*eu\\s+topo\\s*([!?.]*)$","to":"I'm down$1"},{"pattern":"^\\s*eu\\s+(?:topo|toparia)\\s+jogar\\s+(.+)$","to":"I'm down to play $1"},{"pattern":"^\\s*eu\\s+(?:topo|toparia)\\s+uma\\s+partida\\s*([!?.]*)$","to":"I'd be down for a game$1"},{"pattern":"^\\s*me\\s+chama\\s*([!?.]*)$","to":"hmu$1"},{"pattern":"^\\s*me\\s+chama\\s+(?:depois|mais\\s+tarde)\\s*([!?.]*)$","to":"hmu later$1"},{"pattern":"^\\s*combinado\\s*([!?.]*)$","to":"sounds good$1"},{"pattern":"^\\s*até\\s+mais\\s*([!?.]*)$","to":"see you later$1"},{"pattern":"^\\s*(?:tá|ta)\\s+de\\s+boa\\s*(\\?)$","to":"all good$1"},{"pattern":"^\\s*(?:tá|ta)\\s+de\\s+boa\\s*([!.]*)$","to":"all good$1"},{"pattern":"^\\s*zika\\s*([!?.]*)$","to":"awesome$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:não|nao)\\s+sei\\s*([!?.]*)$","to":"I don't know$1"},{"pattern":"^\\s*como\\s+(?:você|voce|vc)\\s+tem\\s+passado\\s*([?!.]*)$","to":"how have you been$1"},{"pattern":"^\\s*achei\\s+sua\\s+bio\\s+muito\\s+(?:boa|legal),?\\s+ela\\s+tem\\s+personalidade\\s*([!?.]*)$","to":"I thought your bio was really nice, it has personality$1"},{"pattern":"^\\s*(?:ah\\s+tá|ah\\s+ta)\\s*([!?.]*)$","to":"oh okay$1"},{"pattern":"^\\s*saquei\\s*([!?.]*)$","to":"gotcha$1"},{"pattern":"^\\s*pois\\s+é\\s*([!?.]*)$","to":"yeah$1"},{"pattern":"^\\s*como\\s+(?:você|voce|vc|cê|ce|tu)\\s+(?:tá|ta|está|esta)\\s*([?!.]*)$","to":"how are you$1"},{"pattern":"^\\s*como\\s+(?:você|voce|vc|cê|ce|tu)\\s+(?:anda|tem\\s+estado)\\s*([?!.]*)$","to":"how have you been$1"},{"pattern":"^\\s*(?:como\\s+andam\\s+as\\s+coisas|e\\s+as\\s+coisas)\\s*([?!.]*)$","to":"how are things$1"},{"pattern":"^\\s*(?:tá|ta)\\s+por\\s+aí\\s*([?!.]*)$","to":"you around$1"},{"pattern":"^\\s*(?:você|voce|vc|cê|ce)\\s+(?:tá|ta|está|esta)\\s+aí\\s*([?!.]*)$","to":"you there$1"},{"pattern":"^\\s*posso\\s+falar\\s+rapidinho\\s*([?!.]*)$","to":"got a minute$1"},{"pattern":"^\\s*posso\\s+te\\s+perguntar\\s+uma\\s+coisa\\s*([?!.]*)$","to":"can I ask you something$1"},{"pattern":"^\\s*e\\s+(?:você|voce|vc|cê|ce|tu)\\s*([?!.]*)$","to":"what about you$1"},{"pattern":"^\\s*pode\\s+ser\\s*([!.]*)$","to":"sure, that works$1"},{"pattern":"^\\s*por\\s+mim\\s+(?:tudo\\s+bem|tá\\s+bom|ta\\s+bom)\\s*([!?.]*)$","to":"works for me$1"},{"pattern":"^\\s*(?:não|nao)\\s+rola\\s*([!?.]*)$","to":"that won't work for me$1"},{"pattern":"^\\s*deixa\\s+(?:pra|para)\\s+lá\\s*([!?.]*)$","to":"never mind$1"},{"pattern":"^\\s*(?:calma|pera|espera)\\s+aí\\s*([!?.]*)$","to":"wait a sec$1"},{"pattern":"^\\s*só\\s+vi\\s+agora\\s*([!?.]*)$","to":"just saw this$1"},{"pattern":"^\\s*(?:bora|vamo|vamos)\\s+jogar\\s*([?!.]*)$","to":"wanna play$1"},{"pattern":"^\\s*(?:bora|vamo|vamos)\\s+(?:call|pra\\s+call|para\\s+call)\\s*([?!.]*)$","to":"wanna hop on a call$1"},{"pattern":"^\\s*(?:(?:você|voce|vc|cê|ce)\\s+)?topa\\s*([?!.]*)$","to":"are you up for it$1"},{"pattern":"^\\s*(?:(?:você|voce|vc|cê|ce)\\s+)?(?:tá|ta|está|esta)\\s+a\\s+fim\\s+de\\s+jogar\\s*([?!.]*)$","to":"feel like playing$1"},{"pattern":"^\\s*quando\\s+puder,?\\s+me\\s+chama\\s*([!?.]*)$","to":"hmu when you're free$1"},{"pattern":"^\\s*me\\s+chama\\s+no\\s+(?:\\uE000\\d+\\uE001|\\uE100\\d+\\uE101|discord|DM|pv|privado)\\s*([!?.]*)$","to":"DM me$1"},{"pattern":"^\\s*me\\s+avisa\\s+quando\\s+chegar\\s*([!?.]*)$","to":"let me know when you get there$1"},{"pattern":"^\\s*qualquer\\s+coisa,?\\s+(?:eu\\s+)?(?:tô|to|estou)\\s+aqui\\s*([!?.]*)$","to":"I'm here if you need anything$1"},{"pattern":"^\\s*se\\s+quiser\\s+conversar,?\\s+(?:eu\\s+)?(?:tô|to|estou)\\s+aqui\\s*([!?.]*)$","to":"I'm here if you wanna talk$1"},{"pattern":"^\\s*se\\s+quiser\\s+desabafar,?\\s+(?:eu\\s+)?(?:tô|to|estou)\\s+aqui\\s*([!?.]*)$","to":"I'm here if you wanna vent$1"},{"pattern":"^\\s*que\\s+merda\\s*([!?.]*)$","to":"that sucks$1"},{"pattern":"^\\s*deve\\s+ser\\s+(?:difícil|dificil)\\s*([!?.]*)$","to":"that must be hard$1"},{"pattern":"^\\s*vai\\s+dar\\s+tudo\\s+certo\\s*([!?.]*)$","to":"it'll be okay$1"},{"pattern":"^\\s*melhoras\\s*([!?.]*)$","to":"hope you feel better$1"},{"pattern":"^\\s*nem\\s+me\\s+fala\\s*([!?.]*)$","to":"tell me about it$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:tô|to|estou)\\s+(?:no\\s+trabalho|no\\s+trampo|trabalhando)\\s*([!?.]*)$","to":"I'm at work$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:faço|faco)\\s+home\\s+office\\s*([!?.]*)$","to":"I work from home$1"},{"pattern":"^\\s*(?:eu\\s+)?saí\\s+agora\\s+do\\s+trabalho\\s*([!?.]*)$","to":"I just got off work$1"},{"pattern":"^\\s*hoje\\s+(?:tá|ta|está|esta)\\s+puxado\\s*([!?.]*)$","to":"today's been rough$1"},{"pattern":"^\\s*hoje\\s+(?:tá|ta|está|esta)\\s+corrido\\s*([!?.]*)$","to":"it's been a busy day$1"},{"pattern":"^\\s*(?:eu\\s+)?jogo\\s+de\\s+vez\\s+em\\s+quando\\s*([!?.]*)$","to":"I play every now and then$1"},{"pattern":"^\\s*(?:eu\\s+)?ando\\s+jogando\\s+(.+?)([!?.]*)$","to":"I've been playing $1 lately$2"},{"pattern":"^\\s*(?:eu\\s+)?só\\s+jogo\\s+por\\s+diversão\\s*([!?.]*)$","to":"I only play for fun$1"},{"pattern":"^\\s*ranked\\s+me\\s+estressa\\s+(?:demais|muito)\\s*([!?.]*)$","to":"ranked stresses me out way too much$1"},{"pattern":"^\\s*que\\s+tipo\\s+de\\s+jogo\\s+(?:você|voce|vc|cê|ce)\\s+curte\\s*([?!.]*)$","to":"what kind of games are you into$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:não|nao)\\s+me\\s+sinto\\s+confortável\\s+com\\s+isso\\s*([!?.]*)$","to":"I'm not comfortable with that$1"},{"pattern":"^\\s*(?:eu\\s+)?prefiro\\s+(?:não|nao)\\s+falar\\s+disso\\s*([!?.]*)$","to":"I'd rather not talk about that$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:não|nao)\\s+quero\\s+entrar\\s+nesse\\s+assunto\\s*([!?.]*)$","to":"I don't want to get into that$1"},{"pattern":"^\\s*(?:não|nao)\\s+leva\\s+pro\\s+pessoal\\s*([!?.]*)$","to":"don't take it personally$1"},{"pattern":"^\\s*(?:não|nao)\\s+leva\\s+a\\s+mal\\s*([!?.]*)$","to":"don't take this the wrong way$1"},{"pattern":"^\\s*(?:não|nao)\\s+(?:é|e)\\s+nada\\s+contra\\s+(?:você|voce|vc|cê|ce)\\s*([!?.]*)$","to":"it's nothing personal$1"},{"pattern":"^\\s*hoje\\s+(?:eu\\s+)?(?:não|nao)\\s+(?:tô|to|estou)\\s+a\\s+fim\\s+de\\s+conversar\\s*([!?.]*)$","to":"I don't feel like talking today$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:não|nao)\\s+curto\\s+(?:ligação|ligacao|call|calls)\\s*([!?.]*)$","to":"I'm not really into calls$1"},{"pattern":"^\\s*avisa\\s+antes\\s+de\\s+ligar\\s*([!?.]*)$","to":"text me before you call$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:não|nao)\\s+(?:tô|to|estou)\\s+procurando\\s+nada\\s+sério\\s*([!?.]*)$","to":"I'm not looking for anything serious$1"},{"pattern":"^\\s*(?:eu\\s+)?quero\\s+só\\s+amizade\\s*([!?.]*)$","to":"I just want to be friends$1"},{"pattern":"^\\s*oi,?\\s+vi\\s+seu\\s+perfil\\s+e\\s+resolvi\\s+te\\s+chamar\\s*([!?.]*)$","to":"hi, I saw your profile and decided to message you$1"},{"pattern":"^\\s*vi\\s+seu\\s+perfil\\s+e\\s+resolvi\\s+te\\s+chamar\\s*([!?.]*)$","to":"I saw your profile and decided to message you$1"},{"pattern":"^\\s*desculpa\\s+aparecer\\s+(?:do\\s+nada|out\\s+of\\s+nowhere),?\\s+só\\s+queria\\s+dizer\\s+oi\\s*([!?.]*)$","to":"sorry for messaging you out of nowhere, I just wanted to say hi$1"},{"pattern":"^\\s*(?:eu\\s+)?comecei\\s+faz\\s+pouco,?\\s+então\\s+ainda\\s+(?:não|nao)\\s+manjo\\s+muito\\s*([!?.]*)$","to":"I only started recently, so I don't know much about it yet$1"},{"pattern":"^\\s*(?:eu\\s+)?jogo\\s+de\\s+vez\\s+em\\s+quando\\s+quando\\s+tenho\\s+tempo\\s*([!?.]*)$","to":"I play every now and then when I have some free time$1"},{"pattern":"^\\s*(?:você|voce|vc|cê|ce)?\\s*j[aá]\\s+comeu\\s*([?!.]*)$","to":"have you eaten yet$1"},{"pattern":"^\\s*(?:não|nao)\\s+precisa\\s+responder\\s+agora,?\\s+sem\\s+pressa\\s*([!?.]*)$","to":"no need to reply right now, no rush$1"},{"pattern":"^\\s*(?:eu\\s+)?achei\\s+que\\s+tinha\\s+respondido,?\\s+(?:foi\\s+mal|desculpa)\\s*([!?.]*)$","to":"I thought I'd replied, sorry$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:não|nao)\\s+tava\\s+te\\s+ignorando,?\\s+só\\s+fiquei\\s+ocupad[oa]\\s*([!?.]*)$","to":"I wasn't ignoring you, I was just busy$1"},{"pattern":"^\\s*(?:eu\\s+)?me\\s+enrolei\\s+com\\s+umas\\s+coisas\\s+e\\s+esqueci\\s+de\\s+responder\\s*([!?.]*)$","to":"I got caught up with some stuff and forgot to reply$1"},{"pattern":"^\\s*(?:eu\\s+)?te\\s+respondo\\s+direito\\s+quando\\s+tiver\\s+mais\\s+tempo\\s*([!?.]*)$","to":"I'll give you a proper reply when I have more time$1"},{"pattern":"^\\s*qual\\s+dia\\s+fica\\s+melhor\\s+(?:pra|para)\\s+(?:você|voce|vc|cê|ce)\\s*([?!.]*)$","to":"what day works best for you$1"},{"pattern":"^\\s*esse\\s+horário\\s+(?:funciona|dá\\s+certo)\\s+(?:pra|para)\\s+(?:você|voce|vc|cê|ce)\\s*([?!.]*)$","to":"does this time work for you$1"},{"pattern":"^\\s*se\\s+(?:não|nao)\\s+der\\s+hoje,?\\s+a\\s+gente\\s+deixa\\s+(?:pra|para)\\s+outro\\s+dia\\s*([!?.]*)$","to":"if today doesn't work, we can do it another day$1"},{"pattern":"^\\s*(?:eu\\s+)?prefiro\\s+conversar\\s+por\\s+texto\\s+antes\\s+de\\s+entrar\\s+em\\s+call\\s*([!?.]*)$","to":"I prefer texting for a bit before hopping on a call$1"},{"pattern":"^\\s*vamos\\s+com\\s+calma\\s+e\\s+ver\\s+no\\s+que\\s+dá\\s*([!?.]*)$","to":"let's take things slow and see where this goes$1"},{"pattern":"^\\s*o\\s+trabalho\\s+foi\\s+tranquilo\\s+hoje\\s+ou\\s+foi\\s+corrido\\s*([?!.]*)$","to":"was work chill today or was it busy$1"},{"pattern":"^\\s*o\\s+que\\s+(?:você|voce|vc|cê|ce)\\s+mais\\s+gosta\\s+no\\s+seu\\s+trabalho\\s*([?!.]*)$","to":"what do you like most about your job$1"},{"pattern":"^\\s*isso\\s+faz\\s+bastante\\s+sentido\\s*([!?.]*)$","to":"that makes a lot of sense$1"},{"pattern":"^\\s*(?:isso\\s+)?faz\\s+sentido\\s*([!?.]*)$","to":"that makes sense$1"},{"pattern":"^\\s*faz\\s+sentido\\s+quando\\s+(?:você|voce|vc|cê|ce)\\s+explica\\s+assim\\s*([!?.]*)$","to":"that makes sense when you explain it like that$1"},{"pattern":"^\\s*faz\\s+sentido\\s+quando\\s+(.+)$","to":"that makes sense when $1"},{"pattern":"^\\s*(?:isso\\s+)?(?:não|nao)\\s+faz\\s+sentido\\s*([!?.]*)$","to":"that doesn't make sense$1"},{"pattern":"^\\s*(?:sua|seu)\\s+perfeit[oa]\\s*([!?.]*)$","to":"you're perfect$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:não|nao)\\s+sinto\\s+a\\s+mesma\\s+coisa\\s*([!?.]*)$","to":"I don't feel the same way$1"},{"pattern":"^\\s*gosto\\s+de\\s+conversar\\s+com\\s+(?:você|voce|vc),?\\s+mas\\s+prefiro\\s+continuar\\s+s[oó]\\s+como\\s+amigos\\s*([!?.]*)$","to":"I like talking to you, but I'd rather just stay friends$1"},{"pattern":"^\\s*(?:eu\\s+)?ainda\\s+(?:não|nao)\\s+sei\\s+o\\s+que\\s+sinto\\s+por\\s+(?:você|voce|vc)\\s*([!?.]*)$","to":"I still don't know how I feel about you$1"},{"pattern":"^\\s*preciso\\s+de\\s+um\\s+tempo\\s+(?:pra|para)\\s+pensar\\s*([!?.]*)$","to":"I need some time to think$1"},{"pattern":"^\\s*podemos\\s+ir\\s+mais\\s+devagar\\s*([?!.]*)$","to":"can we take things slower$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:não|nao)\\s+disse\\s+que\\s+sim\\s*([!?.]*)$","to":"I didn't say yes$1"},{"pattern":"^\\s*se\\s+eu\\s+disser\\s+(?:não|nao),?\\s+quero\\s+que\\s+(?:você|voce|vc)\\s+respeite\\s*([!?.]*)$","to":"if I say no, I need you to respect that$1"},{"pattern":"^\\s*(?:não|nao)\\s+me\\s+pressione\\s+(?:pra|para)\\s+responder\\s*([!?.]*)$","to":"don't pressure me to reply$1"},{"pattern":"^\\s*isso\\s+passou\\s+do\\s+meu\\s+limite\\s*([!?.]*)$","to":"that crossed a boundary for me$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:não|nao)\\s+estou\\s+confort[áa]vel\\s+com\\s+esse\\s+tipo\\s+de\\s+coment[áa]rio\\s*([!?.]*)$","to":"I'm not comfortable with that kind of comment$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:não|nao)\\s+estou\\s+tentando\\s+brigar\\s+com\\s+(?:você|voce|vc)\\s*([!?.]*)$","to":"I'm not trying to argue with you$1"},{"pattern":"^\\s*podemos\\s+conversar\\s+quando\\s+estivermos\\s+mais\\s+calmos\\s*([?!.]*)$","to":"can we talk when we've both calmed down$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:estou|tô|to)\\s+a\\s+fim\\s+de\\s+(?:você|voce|vc)\\s*([!?.]*)$","to":"I'm into you$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:estou|tô|to)\\s+ficando\\s+com\\s+alguém\\s*([!?.]*)$","to":"I'm seeing someone$1"},{"pattern":"^\\s*a\\s+gente\\s+(?:tá|ta|está|esta)\\s+ficando\\s*([!?.]*)$","to":"we're seeing each other$1"},{"pattern":"^\\s*(?:eu\\s+)?fiquei\\s+com\\s+ele\\s+na\\s+festa\\s*([!?.]*)$","to":"I made out with him at the party$1"},{"pattern":"^\\s*(?:eu\\s+)?fiquei\\s+com\\s+ela\\s+na\\s+festa\\s*([!?.]*)$","to":"I made out with her at the party$1"},{"pattern":"^\\s*(?:eu\\s+)?s[oó]\\s+(?:estava|tava)\\s+sendo\\s+simp[áa]tic[oa],?\\s+(?:não|nao)\\s+(?:estava|tava)\\s+dando\\s+em\\s+cima\\s+de\\s+(?:você|voce|vc)\\s*([!?.]*)$","to":"I was just being friendly, I wasn't hitting on you$1"},{"pattern":"^\\s*ele\\s+deu\\s+em\\s+cima\\s+de\\s+mim\\s*([!?.]*)$","to":"he hit on me$1"},{"pattern":"^\\s*ela\\s+deu\\s+em\\s+cima\\s+de\\s+mim\\s*([!?.]*)$","to":"she hit on me$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:não|nao)\\s+quero\\s+te\\s+iludir\\s*([!?.]*)$","to":"I don't want to lead you on$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:não|nao)\\s+(?:tô|to|estou)\\s+bem\\s+hoje,?\\s+mas\\s+(?:não|nao)\\s+quero\\s+falar\\s+sobre\\s+isso\\s*([!?.]*)$","to":"I'm not doing well today, but I don't want to talk about it$1"},{"pattern":"^\\s*minha\\s+ansiedade\\s+(?:tá|ta|está|esta)\\s+muito\\s+forte\\s+hoje\\s*([!?.]*)$","to":"my anxiety is really bad today$1"},{"pattern":"^\\s*meu\\s+terapeuta\\s+disse\\s+que\\s+eu\\s+preciso\\s+respeitar\\s+meus\\s+limites\\s*([!?.]*)$","to":"my therapist said I need to respect my boundaries$1"},{"pattern":"^\\s*comecei\\s+a\\s+tomar\\s+um\\s+rem[eé]dio\\s+novo\\s*([!?.]*)$","to":"I started taking a new medication$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:não|nao)\\s+estou\\s+te\\s+ignorando,?\\s+s[oó]\\s+estou\\s+sem\\s+energia\\s*([!?.]*)$","to":"I'm not ignoring you, I just don't have the energy right now$1"},{"pattern":"^\\s*(?:você|voce|vc)\\s+(?:não|nao)\\s+precisa\\s+fingir\\s+que\\s+(?:está|esta|tá|ta)\\s+tudo\\s+bem\\s*([!?.]*)$","to":"you don't have to pretend everything's okay$1"},{"pattern":"^\\s*quer\\s+que\\s+eu\\s+só\\s+escute\\s+ou\\s+(?:você|voce|vc)\\s+quer\\s+um\\s+conselho\\s*([?!.]*)$","to":"do you want me to just listen, or do you want advice$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:não|nao)\\s+vou\\s+contar\\s+isso\\s+(?:pra|para)\\s+ningu[eé]m\\s*([!?.]*)$","to":"I won't tell anyone about this$1"},{"pattern":"^\\s*quer\\s+que\\s+eu\\s+chame\\s+algu[eé]m\\s+de\\s+confian(?:ça|ca)\\s*([?!.]*)$","to":"do you want me to call someone you trust$1"},{"pattern":"^\\s*(?:eu\\s+)?estou\\s+pensando\\s+em\\s+me\\s+machucar\\s*([!?.]*)$","to":"I'm thinking about hurting myself$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:não|nao)\\s+quero\\s+mais\\s+estar\\s+aqui\\s*([!?.]*)$","to":"I don't want to be here anymore$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:não|nao)\\s+tenho\\s+inten(?:ção|cao)\\s+de\\s+fazer\\s+nada\\s+agora\\s*([!?.]*)$","to":"I don't plan on doing anything right now$1"},{"pattern":"^\\s*fica\\s+comigo\\s+até\\s+eu\\s+me\\s+acalmar\\s*([?!.]*)$","to":"can you stay with me until I calm down$1"},{"pattern":"^\\s*(?:não|nao)\\s+existe\\s+jeito\\s+certo\\s+de\\s+lidar\\s+com\\s+o\\s+luto\\s*([!?.]*)$","to":"there's no right way to grieve$1"},{"pattern":"^\\s*meus\\s+pronomes\\s+s[ãa]o\\s+ela\\s+e\\s+dela\\s*([!?.]*)$","to":"my pronouns are she/her$1"},{"pattern":"^\\s*meus\\s+pronomes\\s+s[ãa]o\\s+ele\\s+e\\s+dele\\s*([!?.]*)$","to":"my pronouns are he/him$1"},{"pattern":"^\\s*prefiro\\s+que\\s+usem\\s+linguagem\\s+neutra\\s+comigo\\s*([!?.]*)$","to":"I'd prefer people to use gender-neutral language when referring to me$1"},{"pattern":"^\\s*(?:por\\s+favor|please)\\s+(?:não|nao)\\s+me\\s+chama\\s+pelo\\s+meu\\s+nome\\s+antigo\\s*([!?.]*)$","to":"please don't use my old name$1"},{"pattern":"^\\s*(?:eu\\s+)?sou\\s+uma\\s+pessoa\\s+trans\\s*([!?.]*)$","to":"I'm trans$1"},{"pattern":"^\\s*(?:eu\\s+)?tenho\\s+defici[eê]ncia\\s+auditiva\\s*([!?.]*)$","to":"I have a hearing impairment$1"},{"pattern":"^\\s*preciso\\s+de\\s+legendas\\s+(?:pra|para)\\s+acompanhar\\s*([!?.]*)$","to":"I need captions to follow along$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:não|nao)\\s+consigo\\s+acompanhar\\s+a\\s+conversa\\s+t[ãa]o\\s+r[áa]pido\\s*([!?.]*)$","to":"I can't keep up with the conversation when it's this fast$1"},{"pattern":"^\\s*isso\\s+(?:não|nao)\\s+(?:é|e)\\s+frescura\\s+nem\\s+desculpa\\s*([!?.]*)$","to":"this isn't me being dramatic, and it's not an excuse$1"},{"pattern":"^\\s*(?:eu\\s+)?sou\\s+ateu\\s*([!?.]*)$","to":"I'm an atheist$1"},{"pattern":"^\\s*(?:eu\\s+)?respeito\\s+sua\\s+f[eé]\\s+mesmo\\s+(?:não|nao)\\s+acreditando\\s*([!?.]*)$","to":"I respect your faith even though I don't share it$1"},{"pattern":"^\\s*(?:não|nao)\\s+usa\\s+minha\\s+religi[ãa]o\\s+como\\s+piada\\s*([!?.]*)$","to":"don't make jokes about my religion$1"},{"pattern":"^\\s*(?:não|nao)\\s+generaliza\\s+todo\\s+mundo\\s+do\\s+meu\\s+pa[ií]s\\s*([!?.]*)$","to":"don't generalize about everyone from my country$1"},{"pattern":"^\\s*(?:você|voce|vc)\\s+tem\\s+alguma\\s+fonte\\s+confi[áa]vel\\s*([?!.]*)$","to":"do you have a reliable source$1"},{"pattern":"^\\s*(?:você|voce|vc)\\s+entendeu\\s+meu\\s+argumento\\s+de\\s+outro\\s+jeito\\s*([!?.]*)$","to":"you took my argument a different way$1"},{"pattern":"^\\s*vamos\\s+encerrar\\s+esse\\s+assunto\\s+antes\\s+que\\s+vire\\s+briga\\s*([!?.]*)$","to":"let's drop this topic before it turns into an argument$1"},{"pattern":"^\\s*(?:não|nao)\\s+manda\\s+o\\s+c[oó]digo\\s+de\\s+verifica(?:ção|cao)\\s+(?:pra|para)\\s+ningu[eé]m\\s*([!?.]*)$","to":"don't send the verification code to anyone$1"},{"pattern":"^\\s*(?:não|nao)\\s+compartilha\\s+meu\\s+endere[çc]o\\s+com\\s+ningu[eé]m\\s*([!?.]*)$","to":"don't share my address with anyone$1"},{"pattern":"^\\s*apaga\\s+essa\\s+foto\\s+(?:por\\s+favor|please)\\s*([!?.]*)$","to":"please delete that photo$1"},{"pattern":"^\\s*(?:eu\\s+)?estou\\s+pensando\\s+em\\s+procurar\\s+um\\s+advogado\\s*([!?.]*)$","to":"I'm thinking about talking to a lawyer$1"},{"pattern":"^\\s*(?:eu\\s+)?(?:não|nao)\\s+quero\\s+denunciar\\s+isso\\s+ainda\\s*([!?.]*)$","to":"I don't want to report this yet$1"},{"pattern":"^\\s*(?:eu\\s+)?vou\\s+fazer\\s+um\\s+boletim\\s+de\\s+ocorr[eê]ncia\\s*([!?.]*)$","to":"I'm going to file a police report$1"},{"pattern":"^\\s*estão\\s+espalhando\\s+mentiras\\s+sobre\\s+mim\\s*([!?.]*)$","to":"people are spreading lies about me$1"},{"pattern":"^\\s*(?:eu\\s+)?só\\s+quero\\s+resolver\\s+isso\\s+sem\\s+criar\\s+mais\\s+drama\\s*([!?.]*)$","to":"I just want to sort this out without any more drama$1"},{"pattern":"^\\s*(?:você|voce|vc)\\s+invadiu\\s+meu\\s+espa[çc]o\\s+pessoal\\s*([!?.]*)$","to":"you got into my personal space$1"},{"pattern":"^\\s*(?:eu\\s+)?preciso\\s+sair\\s+dessa\\s+conversa\\s+agora\\s*([!?.]*)$","to":"I need to step away from this conversation now$1"},{"pattern":"^\\s*a\\s+gente\\s+conversa\\s+de\\s+novo\\s+quando\\s+estiver\\s+mais\\s+calmo\\s*([!?.]*)$","to":"we can talk again when you're calmer$1"},{"pattern":"^\\s*poxa,?\\s+parece\\s+puxado\\s*([!?.]*)$","to":"that sounds rough$1"},{"pattern":"^\\s*sua\\s+bio\\s+me\\s+chamou\\s+atenção\\s*([!?.]*)$","to":"your bio caught my eye$1"},{"pattern":"^\\s*achei\\s+sua\\s+bio\\s+muito\\s+(?:boa|legal)\\s*([!?.]*)$","to":"I really liked your bio$1"},{"pattern":"^\\s*espero\\s+que\\s+(?:tudo\\s+bem|(?:não|nao)\\s+seja\\s+estranho)\\s*(.*)$","to":"hope that's okay $1"},{"pattern":"^\\s*eu\\s+vi\\s+seu\\s+perfil\\s+(?:do\\s+nada|out\\s+of\\s+nowhere)\\s+e\\s+achei\\s+sua\\s+bio\\s+muito\\s+legal(?:,?\\s*aí\\s+resolvi\\s+dar\\s+oi)?\\s*([!?.]*)$","to":"I randomly came across your profile and thought your bio was really nice, so I wanted to say hi$1"},{"pattern":"^\\s*você\\s+muda\\s+ela\\s+com\\s+frequência\\s+ou\\s+essa\\s+já\\s+virou\\s+sua\\s+marca\\s*([?!.]*)$","to":"do you change it often or is that kind of your signature thing$1"},{"pattern":"^\\s*(?:eu\\s+)?me\\s+identifico\\s+com\\s+isso\\s+também(?:,?\\s+sinceramente)?\\s*([!?.]*)$","to":"I relate to that too$1"},{"pattern":"^\\s*(?:eu\\s+)?me\\s+identifico\\s+com\\s+isso(?:,?\\s+sinceramente)?\\s*([!?.]*)$","to":"I relate to that$1"},{"pattern":"^\\s*eu\\s+ainda\\s+jogo\\s+às\\s+vezes,?\\s+mas\\s+bem\\s+menos\\s+que\\s+antes\\s*([!?.]*)$","to":"I still play sometimes, just not as much as I used to$1"},{"pattern":"^\\s*(?:agora|hoje\\s+em\\s+dia)\\s+eu\\s+jogo\\s+mais\\s+casualmente\\s*([!?.]*)$","to":"I'm more of a casual player now$1"},{"pattern":"^\\s*eu\\s+nunca\\s+conseguiria\\s+jogar\\s+só\\s+com\\s+um\\s+boneco,?\\s+eu\\s+ficaria\\s+maluc[oa]\\s*([!?.]*)$","to":"I could never play only one champion, it would drive me crazy$1"},{"pattern":"^\\s*qual\\s+(?:boneco|champ|campeão)\\s+(?:você|voce|vc)\\s+(?:joga|maina)\\s*([?!.]*)$","to":"what champion do you play$1"},{"pattern":"^\\s*qual\\s+(?:boneco|champ|campeão)\\s+(?:você|voce|vc)\\s+(?:é|e)\\s+mono\\s*([?!.]*)$","to":"who do you one-trick$1"},{"pattern":"^\\s*(?:você|voce|vc)\\s+(?:joga|costuma\\s+jogar)\\s+em\\s+dupla\\s+com\\s+esse\\s+amigo(?:\\s+com\\s+frequência)?\\s*([?!.]*)$","to":"do you duo with that friend a lot$1"},{"pattern":"^\\s*se\\s+(?:você|voce)\\s+quiser\\s+jogar\\s+algum\\s+dia,?\\s+eu\\s+(?:toparia|topo)\\s+uma\\s+partida\\s+tranquila\\s*([!?.]*)$","to":"if you ever feel like playing sometime, I'd be down for a chill game$1"},{"pattern":"^\\s*composições\\s+meme\\s+sempre\\s+acabam\\s+virando\\s+(?:algo\\s+sério|a\\s+coisa\\s+real)\\s*([!?.]*)$","to":"meme comps always end up becoming the real thing somehow$1"},{"pattern":"^\\s*uma\\s+comp\\s+meme\\s*([!?.]*)$","to":"a meme comp$1"},{"pattern":"^\\s*desculpa\\s+a\\s+demora\\s+(?:pra|para)\\s+responder,?\\s+eu\\s+(?:não|nao)\\s+entro\\s+muito\\s+no\\s+(\\uE000\\d+\\uE001|discord)\\s*(.*)$","to":"sorry for the late reply, I don't check $1 very often $2"},{"pattern":"^\\s*(?:foi\\s+mal|desculpa)(?:\\s+pela?|\\s+a)?\\s+demora(?:\\s+(?:pra|para)\\s+responder)?\\s*([!?.]*)$","to":"sorry for the late reply$1"},{"pattern":"^\\s*eu\\s+(?:não|nao)\\s+entro\\s+muito\\s+no\\s+(\\uE000\\d+\\uE001|discord)\\s*([!?.]*)$","to":"I don't check $1 very often$2"},{"pattern":"^\\s*essa\\s+semana\\s+(?:tá|ta|está|esta)\\s+(?:bem\\s+)?mais\\s+puxada\\s+(?:pra|para)\\s+mim\\s*([!?.]*)$","to":"this week has been a lot more hectic for me$1"},{"pattern":"^\\s*as\\s+notícias\\s+continuam\\s+uma\\s+merda\\s+e\\s+me\\s+deixam\\s+estressad[oa]\\s*([!?.]*)$","to":"the news still sucks and stresses me out$1"},{"pattern":"^\\s*com\\s+o\\s+que\\s+(?:você|voce)\\s+trabalha\\s*([?!.]*)$","to":"what do you do for work$1"},{"pattern":"^\\s*(?:você|voce)\\s+prefere\\s+a\\s+parte\\s+prática\\s+ou\\s+os\\s+momentos\\s+mais\\s+parados\\s*([?!.]*)$","to":"do you prefer the hands-on part or the slower moments$1"},{"pattern":"^\\s*sinceramente\\s*,?\\s*eu\\s+queria\\s+te\\s+conhecer\\s+melhor\\s*([!?.]*)$","to":"honestly, I'd like to get to know you better$1"},{"pattern":"^\\s*eu\\s+queria\\s+te\\s+conhecer\\s+melhor\\s*([!?.]*)$","to":"I'd like to get to know you better$1"},{"pattern":"^\\s*queria\\s+te\\s+conhecer\\s+melhor\\s*([!?.]*)$","to":"I'd like to get to know you better$1"},{"pattern":"^\\s*tenho\\s+gostado\\s+muito\\s+de\\s+conversar\\s+com\\s+(?:você|voce)\\s*([!?.]*)$","to":"I've really been enjoying talking to you$1"},{"pattern":"^\\s*tenho\\s+gostado\\s+de\\s+conversar\\s+com\\s+(?:você|voce)\\s*([!?.]*)$","to":"I've been enjoying talking to you$1"},{"pattern":"^\\s*eu\\s+topo,?\\s+mas\\s+só\\s+vou\\s+conseguir\\s+no\\s+sábado\\s*([!?.]*)$","to":"I'd be down, but I won't be able to until Saturday$1"},{"pattern":"^\\s*me\\s+avisa\\s+quando\\s+estiver\\s+livre\\s+e\\s+a\\s+gente\\s+combina\\s*([!?.]*)$","to":"let me know when you're free and we can figure something out$1"},{"pattern":"^\\s*(?:pode\\s+)?me\\s+cham(?:a|ar)\\s+quando\\s+(.+)$","to":"hmu when $1"},{"pattern":"^\\s*quando\\s+(.+?),?\\s+me\\s+chama\\s*([!?.]*)$","to":"hmu when $1$2"},{"pattern":"^\\s*fico\\s+de\\s+prontidão\\s+(.+)$","to":"I'm on standby $1"},{"pattern":"^\\s*o\\s+tempo\\s+(?:está|esta|tá|ta)\\s+gostoso\\s*([!?.]*)$","to":"the weather's nice$1"},{"pattern":"^\\s*o\\s+ambiente\\s+no\\s+trabalho\\s+tava\\s+tranquilo\\s+hoje\\s*([!?.]*)$","to":"the vibe at work was pretty chill today$1"},{"pattern":"^\\s*eu\\s+tentei\\s+agora\\s+e\\s+o\\s+launcher\\s+crashou\\s+(?:meu\\s+)?(\\uE000\\d+\\uE001|discord)\\s+e\\s+me\\s+deslogou\\s*([!?.]*)$","to":"I just tried it and the launcher crashed my $1 and logged me out$2"},{"pattern":"^\\s*fala\\s+(?:my\\s+dude|dude|cara|querido)\\s*([!?.]*)\\s*$","to":"what's up dude$1"},{"pattern":"^\\s*e\\s*aí(?:\\s+(?:dude|cara))?\\s*([!?.]*)\\s*$","to":"what's up$1"},{"pattern":"^\\s*(?:qual\\s+foi|salve)(?:\\s+(?:dude|cara))?\\s*([!?.]*)\\s*$","to":"what's up$1"},{"pattern":"^\\s*(?:beleza|blz)\\s*(\\?)\\s*$","to":"all good$1"},{"pattern":"^\\s*(?:beleza|blz)\\s*([!.]*)\\s*$","to":"alright$1"},{"pattern":"^\\s*(?:suave|sussa|tranquilo|firmeza)\\s*(\\?)\\s*$","to":"all good$1"},{"pattern":"^\\s*(?:suave|sussa|tranquilo|firmeza)\\s*([!.]*)\\s*$","to":"all good$1"},{"pattern":"^\\s*maravilha\\s*([!?.]*)\\s*$","to":"great$1"},{"pattern":"^\\s*mas\\s+(?:você|voce|vc)\\s+(?:não|nao|n|nn)\\s+diz\\s+(?:que|quais?)\\s+jogos?\\s*[?!.]*\\s*$","to":"but you haven't said which games you play"},{"pattern":"^\\s*quanto\\s+[ée]\\s+([0-9+*/().\\s-]+)\\s*\\?\\s*$","to":"what is $1?"},{"pattern":"^\\s*superou\\s*[?!.]*\\s*$","to":"surpassed it"},{"pattern":"^\\s*vagabundo\\s*[?!.]*\\s*$","to":"you bum"},{"pattern":"^\\s*safado\\s*[?!.]*\\s*$","to":"you jerk"},{"pattern":"^\\s*nossa\\s*([,!?.…]*)\\s*$","to":"wow$1"},{"pattern":"^\\s*valeu(?:\\s+(?:mano|cara))?\\s*([!?.]*)\\s*$","to":"thanks$1"},{"pattern":"^\\s*(?:massa|top)\\s*([!?.]*)\\s*$","to":"awesome$1"},{"pattern":"^\\s*(?:fé|demorou|demorô|fechou)\\s*([!?.]*)\\s*$","to":"sounds good$1"},{"pattern":"^\\s*partiu\\s*([!?.]*)\\s*$","to":"let's go$1"},{"pattern":"^\\s*falou\\s*([!?.]*)\\s*$","to":"see ya$1"},{"pattern":"^\\s*morri\\s*([!?.]*)\\s*$","to":"I'm dead$1"},{"pattern":"^\\s*viajou\\s*([!?.]*)\\s*$","to":"you're tripping$1"},{"pattern":"^\\s*d\\+\\s*([!?.]*)\\s*$","to":"awesome$1"},{"pattern":"^\\s*tipo\\s*,","to":"like,"},{"pattern":"\\b(no|neste|nesse|este|esse)\\s+fds\\b","to":"$1 fim de semana"},{"pattern":"\\bpr[oó]ximo\\s+fds\\b","to":"próximo fim de semana"},{"pattern":"^\\s*perdi\\s+tudo\\s+(?:k{2,}|rsrs+|ha(?:ha)+)\\s*[!?.]*\\s*$","to":"I'm crying laughing"},{"pattern":"^\\s*quebrei\\s+(?:k{2,}|rsrs+|ha(?:ha)+)\\s*[!?.]*\\s*$","to":"I'm dying"},{"pattern":"^\\s*(?:fala|e\\s+aí|eai)\\s*,?\\s*parceiro\\s*([!?.]*)\\s*$","to":"what's up, bro$1"},{"pattern":"^\\s*(parceiro|velho|moleque)\\s*,","to":"dude,"},{"pattern":"^\\s*(?:está|esta|tá|ta)\\s+tudo\\s+bem\\s*\\?\\s*$","to":"is everything okay?"},{"pattern":"^\\s*(?:você|voce|vc|cê|ce)\\s+(?:está|esta|tá|ta)\\s+bem\\s*\\?\\s*$","to":"are you okay?"},{"pattern":"^\\s*(?:tudo|td)\\s+(?:bem|bom)\\s*\\?\\s*$","to":"how are you?"},{"pattern":"^\\s*(?:tudo|td)\\s+(?:bem|bom)[.!]*\\s*$","to":"I'm good"},{"pattern":"\\btd\\s+(?:bem|bom)\\b","to":"okay"},{"pattern":"\\bk{5,}\\b|\\b(?:huehue+|huahuahua+)\\b","to":"lmao"},{"pattern":"\\bk{2,4}\\b|\\brs+\\b|\\brsrs+\\b|\\bha(?:ha)+\\b","to":"lol"},{"pattern":"\\bmds+\\b","to":"omg"},{"pattern":"\\bpqp+\\b","to":"holy shit"},{"pattern":"\\bsl+c+\\b","to":"that's crazy"},{"pattern":"\\bvc\\b","to":"você"},{"pattern":"(?<![\\p{L}\\p{N}_])cê(?![\\p{L}\\p{N}_])","to":"você"},{"pattern":"\\bce\\b","to":"você","flags":"g"},{"pattern":"\\btbm\\b","to":"também"},{"pattern":"\\btb\\b","to":"também"},{"pattern":"\\bmt\\b(?!\\.?\\s+[A-Z])","to":"muito","flags":"g"},{"pattern":"\\bmto\\b","to":"muito"},{"pattern":"\\bmtos\\b","to":"muitos"},{"pattern":"\\bmta\\b","to":"muita"},{"pattern":"\\bmts\\b","to":"muitos"},{"pattern":"\\bmsg\\b","to":"mensagem"},{"pattern":"\\bmsgs\\b","to":"mensagens"},{"pattern":"\\batt\\b","to":"atualização"},{"pattern":"\\bctz\\b","to":"com certeza"},{"pattern":"\\bpfv+r?\\b","to":"por favor"},{"pattern":"\\bobg+d?a?\\b","to":"obrigado"},{"pattern":"\\bvl+w+\\b","to":"valeu"},{"pattern":"\\bblz+\\b","to":"alright"},{"pattern":"\\bflw+\\b","to":"see ya"},{"pattern":"\\bsdd+s?\\b","to":"saudades"},{"pattern":"\\bsla+\\b","to":"sei lá"},{"pattern":"\\bqnd\\b|\\bqdo\\b","to":"quando"},{"pattern":"\\b(dps|dp)\\b","to":"depois"},{"pattern":"\\bagr\\b","to":"agora"},{"pattern":"\\bhj\\b","to":"hoje"},{"pattern":"\\bamanha\\b","to":"amanhã"},{"pattern":"\\b(n|nn)\\s+sei\\b","to":"não sei"},{"pattern":"\\b(n|nn)\\s+entendi\\b","to":"não entendi"},{"pattern":"\\b(n|nn)\\s+funciona\\b","to":"não funciona"},{"pattern":"\\b(n|nn)\\s+vou\\b","to":"não vou"},{"pattern":"\\b(n|nn)\\s+quero\\b","to":"não quero"},{"pattern":"\\b(n|nn)\\s+tem\\b","to":"não tem"},{"pattern":"^\\s*pq\\b","to":"por que"},{"pattern":"\\bpq\\s*\\?","to":"why?"},{"pattern":"\\bpq\\b","to":"porque"},{"pattern":"\\bpra\\b","to":"para"},{"pattern":"^\\s*q\\s*\\?*\\s*$","to":"what?"},{"pattern":"\\bq\\b","to":"que"},{"pattern":"(?<![\\p{L}\\p{N}_])tô(?![\\p{L}\\p{N}_])","to":"estou"}],"safePostRegex":[{"pattern":"\\b(for|have|having|had|eat|eating|ate)\\s+(a\\s+)?lunch\\b","to":"$1 $2dinner","sourcePattern":"^(?![\\s\\S]*[\"“”`])(?![\\s\\S]*\\b(?:breakfast|lunch|brunch|almoç[\\p{L}]*|almoc[\\p{L}]*|lanch[\\p{L}]*|meio[- ]dia|texto|frase|palavra|expressão|expressao|escrito|escrita|citação|citacao)\\b)[\\s\\S]*\\b(?:jantar|jantei|jantamos|jantou|jantaram|jantando|jantava|jantávamos|jantavamos|janto|jantarei|jantaria)\\b","flags":"giu"},{"pattern":"\\bi(?:['’]?m|\\s+am)\\s+available\\s+tonight\\b|\\btonight\\s+i(?:['’]?m|\\s+am)\\s+available\\b","to":"I'm free tonight","sourcePattern":"^(?!.*\\b(?:entrevista|reuni[ãa]o|consulta|atendimento|vaga|agenda|cliente|suporte|plant[ãa]o)\\b).*\\b(?:hoje\\s+)?(?:à|a)\\s+noite\\b.*\\bdispon[ií]vel\\b|^(?!.*\\b(?:entrevista|reuni[ãa]o|consulta|atendimento|vaga|agenda|cliente|suporte|plant[ãa]o)\\b).*\\bdispon[ií]vel\\b.*\\b(?:hoje\\s+)?(?:à|a)\\s+noite\\b"},{"pattern":"\\bnow\\s+i(?:['’]?m|\\s+am)\\s+kinda\\s+busy\\b|\\bi(?:['’]?m|\\s+am)\\s+kinda\\s+busy\\s+now\\b","to":"I'm kinda busy right now","sourcePattern":"\\bagora\\b.*\\bmeio\\s+ocupad[oa]\\b|\\bmeio\\s+ocupad[oa]\\b.*\\bagora\\b"},{"pattern":"\\bmy\\s+(?:night|evening)\\s+is\\s+free\\b","to":"I'm free tonight","sourcePattern":"\\bminha\\s+noite\\s+(?:t[áa]|est[áa])\\s+livre\\b"},{"pattern":"\\bshall\\s+we\\s+play\\b|\\blet['’]?s\\s+play\\b","to":"wanna play","sourcePattern":"^\\s*(?:bora|vamo|vamos)\\s+jogar\\b"},{"pattern":"\\bi\\s+(?:come|go)\\s+in\\s+after\\s+work\\b","to":"I'll join after work","sourcePattern":"\\beu\\s+entro\\s+depois\\s+do\\s+trabalho\\b"},{"pattern":"\\bcan\\s+i\\s+come\\s+in\\s+with\\s+you\\b","to":"can I join you guys","sourcePattern":"\\bposso\\s+entrar\\s+com\\s+(?:vocês|voces)\\b"},{"pattern":"^\\s*good\\s+afternoon\\s+(?:people|everyone|guys)\\b","to":"hey guys","sourcePattern":"^\\s*boa\\s+tarde,?\\s+gente\\b"},{"pattern":"^\\s*good\\s+night,?\\s+anyone\\s+(?:awake|still\\s+awake)\\b","to":"heyy, anyone still up","sourcePattern":"^\\s*boa\\s+noite+.*algu[eé]m.*acordad[oa]"},{"pattern":"\\bdawn\\s+hits?\\s+different(?:ly)?\\b","to":"late nights hit different","sourcePattern":"\\bmadrugada\\s+bate\\s+diferente\\b"},{"pattern":"\\bi\\s+was\\s+going\\s+to\\s+call\\s+you\\b","to":"I was going to message you","sourcePattern":"\\bia\\s+te\\s+chamar\\b(?=[^.!?]*\\b(?:discord|dm|mensagem|aqui|pv)\\b)(?![^.!?]*\\b(?:telefone|ligar|liga[çc][ãa]o)\\b)"},{"pattern":"\\bi\\s+called\\s+you\\b","to":"I messaged you","sourcePattern":"\\bte\\s+chamei\\b(?=[^.!?]*\\b(?:discord|dm|mensagem|aqui|pv)\\b)(?![^.!?]*\\b(?:telefone|ligar|liga[çc][ãa]o)\\b)"}],"incomingPreTranslate":[{"from":"furry works","to":"furry artwork"},{"from":"furry work","to":"furry artwork"}],"incomingPreRegex":[{"pattern":"\\bI\\s+smell\\s+like(?=\\s+\\S)","to":"I give off a smell like","flags":"giu","sourcePattern":"^(?![\\s\\S]*[\"“”`])(?![\\s\\S]*\\b(?:phrases?|words?|expression|quoted|spelling|translation|translate|means|lyrics?|song\\s+title)\\b)"},{"pattern":"\\b((?:(?:my|your|his|her|our|their|the)\\s+)?eyes\\s+(?:are|were)\\s+(?:going|getting)\\s+)fuzzy\\b","to":"$1blurry","flags":"giu","sourcePattern":"^(?![\\s\\S]*[\"“”`])(?![\\s\\S]*\\b(?:phrases?|words?|expression|quoted|spelling|translation|translate|drawings?|drawn|paintings?|painted|photos?|pictures?|portraits?|screenshots?|renders?|rendered|statues?|models?|toys?)\\b)"},{"pattern":"\\bonce(?=\\s+(?:(?:I|you|we|they)(?:['’]ve|\\s+have)|(?:he|she|it)\\s+has)\\s+(?:(?:already|just|finally)\\s+)?(?:eaten|rested|finished|arrived|checked|completed|read|left|returned|cleaned|slept|showered|paid|done|had|taken|found|received|seen|met|sent|heard|tried|washed|bought)\\b)","to":"after","flags":"giu","sourcePattern":"^(?![\\s\\S]*[\"“”`])(?![\\s\\S]*\\b(?:phrases?|words?|expression|quoted|spelling|translation|translate|means)\\b)"},{"pattern":"\\b((?:bought|borrowed|ordered|got|have|had|found|made|own|owns|has)\\s+(?:some|several|both|two|three|four|five|six|seven|eight|nine|ten|\\d+)\\b[^.!?;]{0,100}?\\band\\s+)one\\s+(won['’]t|will\\s+not)(?=\\s+(?:fold|close|open|fit|start|work|turn\\s+on)\\b)","to":"$1one of them $2","flags":"giu","sourcePattern":"^(?!.*\\b(?:money|cash|water|oil|time|sugar|flour|rice|milk|phrases?|quotes?|quoted|literal|text|spelling|words?|instructions?|files?)\\b)"},{"pattern":"\\byou(?:['’]re|\\s+are)\\s+sorted(?=\\s*(?:[.!?;]|$))","to":"you're all set","flags":"giu","sourcePattern":"^(?!.*\\b(?:sorting|sorted\\s+(?:into|by|in)|alphabetically|numerically|classified|classification|groups?|categories|arrays?|algorithms?|database|database\\s+records?)\\b)"},{"pattern":"^will\\s+do([.!]|$)","to":"I'll do that$1","flags":"iu"},{"pattern":"^agreed([.!]|$)","to":"I agree$1","flags":"iu"},{"pattern":"^deal([.!]|$)","to":"We have a deal$1","flags":"iu"},{"pattern":"\\bquite\\s+a\\s+bit\\b","to":"a lot","flags":"giu"},{"pattern":"^\\s*i['’]?m\\s+down\\s*[!?.]*\\s*$","to":"eu topo"},{"pattern":"^\\s*hmu\\s+when\\s+you(?:['’]?re|\\s+are)\\s+free\\s*[!?.]*\\s*$","to":"me chama quando estiver livre"},{"pattern":"^\\s*my\\s+bad,?\\s+i\\s+passed\\s+out\\s*[!?.]*\\s*$","to":"foi mal, eu apaguei"},{"pattern":"^\\s*i(?:['’]?m|\\s+am)\\s+at\\s+work\\s+(?:rn|right\\s+now)\\s*[!?.]*\\s*$","to":"tô no trabalho agora"},{"pattern":"^\\s*are\\s+we\\s+still\\s+on\\s*\\?+\\s*$","to":"ainda tá de pé?"},{"pattern":"^\\s*we\\s+can\\s+(?:take\\s+a\\s+)?rain\\s*check\\s*[!?.]*\\s*$","to":"a gente deixa pra outro dia"},{"pattern":"^\\s*i(?:['’]?m|\\s+am)\\s+not\\s+feeling\\s+it\\s+today\\s*[!?.]*\\s*$","to":"não tô muito a fim hoje"},{"pattern":"^\\s*i\\s+got\\s+caught\\s+up\\s+with\\s+(?:some\\s+)?stuff\\s*[!?.]*\\s*$","to":"me enrolei com umas coisas"},{"pattern":"^\\s*it(?:['’]?s|\\s+has)\\s+been\\s+a\\s+minute\\s*[!?.]*\\s*$","to":"faz tempo"},{"pattern":"^\\s*long\\s+time\\s+no\\s+see\\s*[!?.]*\\s*$","to":"quanto tempo"},{"pattern":"^\\s*who(?:['’]?s|\\s+is)\\s+hopping\\s+on\\s*\\?+\\s*$","to":"quem vai entrar?"},{"pattern":"^\\s*drop\\s+the\\s+invite\\s*[!?.]*\\s*$","to":"manda o convite"},{"pattern":"^\\s*was\\s+i\\s+muted\\s+this\\s+whole\\s+time\\s*\\?+\\s*$","to":"eu tava mutado esse tempo todo?"},{"pattern":"^\\s*lowkey\\s+miss\\s+you\\s*[!?.]*\\s*$","to":"meio que sinto sua falta"},{"pattern":"^\\s*no\\s+shot\\s*[!?.]*\\s*$","to":"nem ferrando"},{"pattern":"^\\s*bet\\s*[!?.]*\\s*$","to":"fechou"},{"pattern":"^\\s*say\\s+less\\s*[!?.]*\\s*$","to":"fechou"},{"pattern":"^\\s*i(?:['’]?m|\\s+am)\\s+cooked\\s*[!?.]*\\s*$","to":"tô ferrado"},{"pattern":"^\\s*that(?:['’]?s|\\s+is)\\s+wild\\s*[!?.]*\\s*$","to":"que loucura"},{"pattern":"^\\s*brb\\s*[!?.]*\\s*$","to":"já volto"},{"pattern":"^\\s*no\\s+sweat\\s*[!?.]*\\s*$","to":"no problem"},{"pattern":"^\\s*word\\s*[!?.]*\\s*$","to":"got it"},{"pattern":"^\\s*i['’]?d\\s+be\\s+down\\s*[!?.]*\\s*$","to":"eu toparia"},{"pattern":"\\b(?:it['’]?s|it\\s+is)\\s+a\\s+mixed\\s+bag\\b","to":"it's a mix of good and bad"},{"pattern":"\\bstuffed\\s+my\\s+face\\s+with\\b","to":"ate a lot of"},{"pattern":"\\bbricked\\s+my\\s+computer\\b","to":"ruined my computer"},{"pattern":"\\bone[- ]trick\\s+support\\s+player\\b","to":"support player who only plays one champion"},{"pattern":"^\\s*chilling\\s*[!?.]*\\s*$","to":"just relaxing"},{"pattern":"\\bwbu\\b","to":"what about you"},{"pattern":"\\bhbu\\b","to":"how about you"},{"pattern":"\\b(?:vibin|vibing)(?=\\s+(?:with\\s+(?:you|friends)|at\\s+home|here|alone)\\b|\\s*[.!?]*$)","to":"relaxing"},{"pattern":"\\blowkey\\s+cooked\\b","to":"kind of in trouble"},{"pattern":"\\b(?:i['’]?m|im)\\s+oki+\\b","to":"I'm okay"},{"pattern":"\\bim\\b","to":"I'm","flags":"g"},{"pattern":"\\blmk\\b","to":"let me know","flags":"g"},{"pattern":"\\brn\\b","to":"right now","flags":"g"},{"pattern":"\\bya\\b(?=\\s+(?:wanna|want|need|can|could|are|do|did|have|got|think)\\b)","to":"you","flags":"g"},{"pattern":"\\b(?:in|on)\\s+vc\\b","to":"in voice chat","flags":"g"},{"pattern":"\\b(join|enter|leave|left)\\s+(?:the\\s+)?vc\\b","to":"$1 voice chat","flags":"g"},{"pattern":"\\b(wanna|want\\s+to|where\\s+(?:do|would)\\s+you\\s+want\\s+to)\\s+vc\\b","to":"$1 voice chat","flags":"g"},{"pattern":"\\b(talk|talking|chat|chatting)\\s+(?:on|in)\\s+(?:a\\s+)?call\\b","to":"$1 on a voice call","sourcePattern":"^(?!.*\\b(?:doctor|nurse|shift|hospital|on[- ]call\\s+(?:duty|work))\\b)"},{"pattern":"\\b(?:vibin|vibing)\\s+(?:to|with)\\s+(?:this|that|the|some)\\s+(song|music|playlist|beat|album)\\b","to":"enjoying the $1"},{"pattern":"^\\s*not\\s+really(\\s*\\?)?\\s*([!.]*)\\s*$","to":"não muito$1$2"},{"pattern":"\\bno\\s+shot\\b","to":"no way"},{"pattern":"\\bno\\s+sweat\\b","to":"no problem"},{"pattern":"\\bif\\s+you(?:['’]?re|\\s+are)\\s+down\\s+to\\s+(?=(?:try|play|join|talk|chat|go|hang\\s+out|watch)\\b)","to":"if you're willing to "}],"incomingPostTranslate":[{"from":"apenas relaxando","to":"de boa","sourcePattern":"^\\s*chilling\\s*[!?.]*\\s*$"},{"from":"só relaxando","to":"de boa","sourcePattern":"^\\s*chilling\\s*[!?.]*\\s*$"},{"from":"obras de arte peludas","to":"artes furry","sourcePattern":"\\bfurry\\s+(?:works?|art(?:work)?s?)\\b"},{"from":"obras peludas","to":"artes furry","sourcePattern":"\\bfurry\\s+(?:works?|art(?:work)?s?)\\b"},{"from":"artes peludas","to":"artes furry","sourcePattern":"\\bfurry\\s+(?:works?|art(?:work)?s?)\\b"},{"from":"arte peluda","to":"arte furry","sourcePattern":"\\bfurry\\s+(?:works?|art(?:work)?s?)\\b"},{"from":"ei","to":"oi","sourcePattern":"^\\s*hey+\\s*[!?.]*\\s*$"}],"incomingPostRegex":[{"pattern":"(^|[.!?;]\\s*)(?:Eu\\s+)?exalo\\s+(?:(?:um|o)\\s+)?cheiro\\s+de\\b","to":"$1Estou com cheiro de","flags":"giu","sourcePattern":"^(?=[\\s\\S]*\\bI\\s+smell\\s+like\\b)(?![\\s\\S]*[\"“”`])(?![\\s\\S]*\\b(?:phrases?|words?|expression|quoted|spelling|translation|translate|means|lyrics?|song\\s+title)\\b)"},{"pattern":"\\b(imposto|taxa)\\s+(?:d[eo]\\s+)?irm[aã]o\\b","to":"$1 da irmã","sourcePattern":"^(?![\\s\\S]*[\"“”`])(?![\\s\\S]*\\b(?:brother|brothers|phrase|word|text|quote|literal|written|called)\\b)[\\s\\S]*\\bsister\\s+tax\\b","flags":"giu"},{"pattern":"\\bse\\s+(?:valer|vale)\\s+a\\s+pena(?=\\s*[.!?…]*\\s*$)","to":"se isso servir de algo","flags":"giu","sourcePattern":"(?:^|[,;])\\s*for\\s+what\\s+it(?:['’]s|\\s+is)\\s+worth\\s*[.!?…]*\\s*$"},{"pattern":"\\bGOSTA\\s+EPIC\\b","to":"GOSTA DA EPIC","sourcePattern":"^\\s*[A-Z\\s!?.,]+EPIC[A-Z\\s!?.,]*$","flags":"g"},{"pattern":"\\bDE\\s+EPIC\\b","to":"DA EPIC","sourcePattern":"^\\s*[A-Z\\s!?.,]+EPIC[A-Z\\s!?.,]*$","flags":"g"},{"pattern":"\\bgosta\\s+EPIC\\b","to":"gosta da EPIC","sourcePattern":"\\bEPIC\\b"},{"pattern":"\\bde\\s+EPIC\\b","to":"da EPIC","sourcePattern":"\\bEPIC\\b"}]};
  const regexCache = new Map();

  function compileRule(pattern, flags) {
    const key = pattern + "\u0000" + (flags || "");
    if (regexCache.has(key)) return regexCache.get(key);
    let compiled = null;
    try {
      let f = flags || "giu";
      if (f.indexOf("g") === -1) f += "g";
      compiled = new RegExp(pattern, f);
    } catch (e) {
      compiled = null;
    }
    regexCache.set(key, compiled);
    return compiled;
  }

  function ruleAllowed(entry, original) {
    if (!entry.sourcePattern) return true;
    const re = compileRule(entry.sourcePattern, "iu");
    if (!re) return false;
    re.lastIndex = 0;
    return re.test(original);
  }

  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  // Substituição literal não-cascata: saída de uma regra não dispara outra.
  function applyLiteralRules(text, entries, original) {
    const sorted = (entries || [])
      .filter((e) => e && e.from && typeof e.to === "string" && ruleAllowed(e, original))
      .sort((a, b) => b.from.length - a.from.length);
    const replacements = [];
    let out = text;
    for (const entry of sorted) {
      const boundary = entry.boundary !== false;
      const pattern = boundary
        ? "(^|[^\\p{L}\\p{N}_])(" + escapeRegExp(entry.from) + ")(?![\\p{L}\\p{N}_])"
        : "(" + escapeRegExp(entry.from) + ")";
      const re = compileRule(pattern, "giu");
      if (!re) continue;
      re.lastIndex = 0;
      out = out.replace(re, (match, prefix) => {
        const placeholder = "\uE200" + replacements.length + "\uE201";
        replacements.push(entry.to);
        return boundary ? prefix + placeholder : placeholder;
      });
    }
    return out.replace(/\uE200(\d+)\uE201/g, (m, i) => replacements[Number(i)] || "");
  }

  function applyRegexRules(text, entries, original) {
    let out = text;
    for (const entry of entries || []) {
      if (!entry || !entry.pattern || typeof entry.to !== "string") continue;
      if (!ruleAllowed(entry, original)) continue;
      const re = compileRule(entry.pattern, entry.flags || "giu");
      if (!re) continue;
      try {
        re.lastIndex = 0;
        out = out.replace(re, entry.to);
      } catch (e) {}
    }
    return out;
  }

  function glossaryOn() {
    return !!setting("smartGlossary");
  }

  // Tradução local completa (sem Google): exatas, conversa e passthrough.
  function localOutgoingTranslation(content) {
    if (!glossaryOn()) return null;
    const trimmed = content.trim();
    for (const entry of GLOSSARY.englishPassthrough || []) {
      const re = compileRule(entry.pattern, "iu");
      if (re) {
        re.lastIndex = 0;
        if (re.test(trimmed)) return trimmed;
      }
    }
    const lower = trimmed.toLowerCase();
    for (const entry of GLOSSARY.exactTranslate || []) {
      if (entry.from && entry.from.toLowerCase() === lower) return entry.to;
    }
    for (const entry of GLOSSARY.conversationTranslate || []) {
      const re = compileRule(entry.pattern, "iu");
      if (re) {
        re.lastIndex = 0;
        if (re.test(trimmed)) return entry.to;
      }
    }
    return null;
  }

  function applyOutgoingPre(query, original) {
    if (!glossaryOn()) return query;
    let out = applyLiteralRules(query, GLOSSARY.preTranslate, original);
    out = applyRegexRules(out, GLOSSARY.preRegex, original);
    out = applyRegexRules(out, GLOSSARY.englishShorthand, original);
    return out;
  }

  function applyOutgoingPost(translated, original) {
    if (!glossaryOn()) return translated;
    return applyRegexRules(translated, GLOSSARY.safePostRegex, original);
  }

  function applyIncomingPre(query, original) {
    if (!glossaryOn()) return query;
    let out = applyLiteralRules(query, GLOSSARY.incomingPreTranslate, original);
    out = applyRegexRules(out, GLOSSARY.incomingPreRegex, original);
    return out;
  }

  function applyIncomingPost(translated, original) {
    if (!glossaryOn()) return translated;
    let out = applyLiteralRules(translated, GLOSSARY.incomingPostTranslate, original);
    out = applyRegexRules(out, GLOSSARY.incomingPostRegex, original);
    return out;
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
      row("Glossário inteligente", "Regras da extensão: frases prontas, gírias, termos protegidos e correções de contexto.", toggle("smartGlossary")),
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
            return { content: await translateOutgoing(String(texto), idioma) };
          },
        });
        if (typeof unregister === "function") unpatches.push(unregister);
      } catch (e) {
        if (logger && logger.error) logger.error("DiscordTranslate: comando não registrou", e);
        toast("DiscordTranslate: comando /traduzir indisponível (" + (e && e.message ? e.message : e) + ")");
      }
      toast("DiscordTranslate v0.4.1 ativado — só o botão");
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
