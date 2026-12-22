(() => {
  "use strict";

  // DiscordTranslate (Bunny/Vendetta) — port do plugin "translate" da
  // extensão Discord Toolkit. Traduz o que você envia (PT -> EN por padrão)
  // usando o mesmo endpoint do Google Translate da extensão.
  const { metro, patcher, plugin, ui, commands, logger } = vendetta;
  const storage = (plugin && plugin.storage) || {};

  const DEFAULTS = {
    enabled: true,
    sourceLanguage: "auto",
    targetLanguage: "en",
    casualLowercase: true,
    removeFinalPeriod: true,
    expandSlang: true,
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
    // Mesmo formato tratado na extensão: [["texto traduzido","pt"]]
    if (Array.isArray(data) && Array.isArray(data[0]) && typeof data[0][0] === "string") {
      return data
        .filter((part) => Array.isArray(part) && typeof part[0] === "string")
        .map((part) => part[0])
        .join("");
    }
    if (Array.isArray(data) && data.every((part) => typeof part === "string" || part == null)) {
      return data.filter((part) => typeof part === "string").join("");
    }
    if (data && Array.isArray(data.sentences)) {
      return data.sentences.map((s) => (s && s.trans) || "").join("");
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
    const translated = parseGoogleResponse(data).trim();
    if (!translated) throw new Error("tradução vazia");
    return translated;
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
          unpatches.push(patcher.instead(MessageActions, "sendMessage", makeSendPatch(1)));
        } catch (e) {
          toast("DiscordTranslate erro (sendMessage): " + (e && e.message ? e.message : e));
        }
        try {
          if (typeof MessageActions.editMessage === "function") {
            unpatches.push(patcher.instead(MessageActions, "editMessage", makeSendPatch(2)));
          }
        } catch (e) {
          toast("DiscordTranslate erro (editMessage): " + (e && e.message ? e.message : e));
        }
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
      toast("DiscordTranslate ativado");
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
