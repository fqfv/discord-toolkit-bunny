(function (exports, vendetta, metro, uiComponents, utils, React, metroCommon, assets, ui, plugin, storage) {
  "use strict";

  // DiscordTranslate v0.6.0 (Kettu/Bunny) — port do plugin "translate"
  // da extensão Discord Toolkit (zip enviado pelo Lucas), refeito a
  // pedido dele (29/12/2026): SOMENTE duas funções manuais.
  //   1. Botão "Traduzir mensagem" ao segurar uma mensagem.
  //   2. Comando /traduzir texto [idioma] — traduz e envia.
  // Nada de tradução automática: nenhum patch no envio nem no
  // recebimento de mensagens. Mensagem normal envia normal (era o
  // bug relatado no iPhone). Estilo casual e idioma de destino "en"
  // iguais aos padrões da extensão (casualLowercase, sem ponto final).
  // Formato bundle do Vendetta: exports.default = Plugin. As versões
  // anteriores só retornavam o objeto de uma IIFE e o loader atual
  // do Kettu não ligava o plugin (toggle voltava desligado, sem toast).
  const patcher = (vendetta && vendetta.patcher) || {};
  const commands = (vendetta && vendetta.commands) || {};
  const logger = (vendetta && vendetta.logger) || {};
  const pluginStorage =
    storage && typeof storage === "object"
      ? storage
      : (plugin && plugin.storage) || {};

  const VERSION = "v0.6.0";
  const DEFAULT_TARGET_LANGUAGE = "en";
  const GOOGLE_TRANSLATE_URL = "https://clients5.google.com/translate_a/t";

  let unpatches = [];

  function toast(message) {
    try {
      ui.toasts.showToast(message);
    } catch (e) {}
  }

  function targetLanguage() {
    try {
      const value = String(pluginStorage.targetLanguage || "").trim().toLowerCase();
      return value || DEFAULT_TARGET_LANGUAGE;
    } catch (e) {
      return DEFAULT_TARGET_LANGUAGE;
    }
  }

  // Gírias/abreviações PT-BR expandidas antes de traduzir.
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
    mds: "meu deus",
    sla: "sei lá",
    ngm: "ninguém",
    td: "tudo",
    mt: "muito",
    mto: "muito",
    fml: "família",
    cr: "cara",
    mn: "mano",
    "véi": "cara",
    oxe: "nossa",
    eita: "nossa",
  };

  function expandSlang(text) {
    let out = text;
    for (const slang of Object.keys(SLANG)) {
      const escaped = slang.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp("(^|[^A-Za-zÀ-ÿ])" + escaped + "(?=$|[^A-Za-zÀ-ÿ])", "gi");
      out = out.replace(re, (match, prefix) => prefix + SLANG[slang]);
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
          result = result.replace(new RegExp("ZXQ" + i + "QXZ", "gi"), original);
        });
        return result;
      },
    };
  }

  function parseGoogleResponse(data) {
    // Formato do endpoint: [["texto traduzido","en"]] — o segundo item
    // é o idioma detectado do texto original.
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

  async function translateWithDetect(text, target) {
    const params =
      "?client=dict-chrome-ex" +
      "&sl=auto" +
      "&tl=" + encodeURIComponent(target || "pt") +
      "&q=" + encodeURIComponent(text);
    const response = await fetch(GOOGLE_TRANSLATE_URL + params);
    if (!response.ok) throw new Error("Google Translate respondeu " + response.status);
    const parsed = parseGoogleResponse(await response.json());
    const translated = parsed.text.trim();
    if (!translated) throw new Error("tradução vazia");
    return { text: translated, detected: parsed.detected };
  }

  // Estilo casual da extensão: minúsculas e sem ponto final.
  function casualStyle(text) {
    let out = text.trim().toLowerCase();
    if (out.endsWith(".") && !out.endsWith("..")) out = out.slice(0, -1);
    return out;
  }

  // PT -> idioma de destino (en por padrão), para o /traduzir enviar.
  async function translateOutgoing(content, targetOverride) {
    const target = String(targetOverride || targetLanguage()).trim().toLowerCase() || "en";
    const guarded = protect(content);
    const query = expandSlang(guarded.text);
    const result = await translateWithDetect(query, target);
    return guarded.restore(casualStyle(result.text));
  }

  // Botão do menu: outro idioma -> PT; se já está em PT, -> EN.
  async function translateForDisplay(content) {
    const original = String(content || "").split("\n\uD83C\uDF10 ")[0];
    const guarded = protect(original);
    const result = await translateWithDetect(guarded.text, "pt");
    if (result.detected && result.detected.split("-")[0] === "pt") {
      return translateOutgoing(original, targetLanguage());
    }
    return guarded.restore(result.text);
  }

  function shouldOfferTranslate(content) {
    if (!content || typeof content !== "string" || content.length > 1500) return false;
    const letters = content
      .replace(/https?:\/\/\S+/g, "")
      .replace(/<[^>]+>/g, "")
      .replace(/[^A-Za-zÀ-ÿ]/g, "");
    return letters.length >= 2;
  }

  // Mostra a tradução como mensagem efêmera do Clyde ("Só você pode
  // ver isso • Dismiss message"), como na versão aprovada.
  function showEphemeral(channelId, text) {
    try {
      const bot = metro.findByProps("sendBotMessage");
      if (bot && typeof bot.sendBotMessage === "function" && channelId) {
        bot.sendBotMessage(channelId, text);
        return;
      }
    } catch (e) {}
    try {
      if (ui.alerts && ui.alerts.showConfirmationAlert) {
        ui.alerts.showConfirmationAlert({
          title: "Tradução",
          content: text,
          confirmText: "Fechar",
        });
        return;
      }
    } catch (e) {}
    toast(text);
  }

  // ---- Função 1: botão "Traduzir mensagem" no menu de long-press ----
  function setupContextMenu() {
    const LazyActionSheet = metro.findByProps("openLazy", "hideActionSheet");
    if (!LazyActionSheet) return false;
    const ReactEl = React || (metroCommon && metroCommon.React);
    let icon = null;
    try {
      const names = ["ic_locale_24px", "LanguageIcon", "GlobeEarthIcon", "ic_globe_24px"];
      for (const name of names) {
        icon = (assets && assets.getAssetIDByName && assets.getAssetIDByName(name)) || (ui && ui.assets && ui.assets.getAssetIDByName && ui.assets.getAssetIDByName(name));
        if (icon) break;
      }
    } catch (e) {}

    // Acha a lista de botões do menu: array com itens label + onPress.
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
        for (const candidate of [props.children, node.children]) {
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
        if (!shouldOfferTranslate(message.content.split("\n\uD83C\uDF10 ")[0])) return;
        if (!component || typeof component.then !== "function") return;

        component.then((instance) => {
          const target =
            instance && typeof instance.default === "function"
              ? instance
              : { default: instance };
          if (typeof target.default !== "function") return;
          const unpatch = patcher.after("default", target, (a, res) => {
            try {
              ReactEl.useEffect(() => () => unpatch(), []);
            } catch (e) {}
            try {
              const buttons = findButtons(res, new Set(), 0);
              if (!buttons) return;
              // Idempotente: nunca duas cópias do botão no mesmo menu.
              const already = buttons.some(
                (c) => c && c.props && c.props.label === "Traduzir mensagem"
              );
              if (already) return;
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
                  iconElement = ReactEl.createElement(ActionSheetRow.Icon, { source: icon });
                }
              } catch (e) {}
              buttons.unshift(
                ReactEl.createElement(RowType, {
                  label: "Traduzir mensagem",
                  icon: iconElement,
                  onPress: async () => {
                    try { LazyActionSheet.hideActionSheet(); } catch (e) {}
                    toast("Traduzindo...");
                    try {
                      const translated = await translateForDisplay(message.content);
                      const channelId =
                        message.channel_id || (msg.channel && msg.channel.id);
                      showEphemeral(channelId, "\uD83C\uDF10 " + translated);
                    } catch (e) {
                      if (logger && logger.error) logger.error("DiscordTranslate botão falhou", e);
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

  // ---- Função 2: comando /traduzir texto [idioma] ----
  // Retornar { content } faz o cliente enviar como mensagem normal
  // dele. Nenhum patch no envio: só este comando traduz.
  function setupCommand() {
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
        const texto = String((args.find((a) => a.name === "texto") || {}).value || "").trim();
        const idioma = String(
          (args.find((a) => a.name === "idioma") || {}).value || targetLanguage()
        ).trim();
        if (!texto) return;
        try {
          return { content: await translateOutgoing(texto, idioma) };
        } catch (e) {
          if (logger && logger.error) logger.error("DiscordTranslate /traduzir falhou", e);
          toast("Falha ao traduzir, nada foi enviado");
          return;
        }
      },
    });
    if (typeof unregister === "function") unpatches.push(unregister);
    return true;
  }

  // Configurações mínimas: só o idioma de destino do /traduzir.
  function Settings() {
    let ReactEl, RN;
    try {
      ReactEl = React || (metroCommon && metroCommon.React);
      RN = metroCommon && metroCommon.ReactNative;
      if (!ReactEl || !RN) return null;
    } catch (e) { return null; }
    const [, setTick] = ReactEl.useState(0);
    const refresh = () => setTick((t) => t + 1);
    return ReactEl.createElement(
      RN.ScrollView,
      { style: { flex: 1 } },
      ReactEl.createElement(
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
        ReactEl.createElement(
          RN.View,
          { style: { flex: 1, paddingRight: 12 } },
          ReactEl.createElement(RN.Text, { style: { color: "#fff", fontSize: 16 } }, "Idioma de destino"),
          ReactEl.createElement(
            RN.Text,
            { style: { color: "#b5bac1", fontSize: 13, marginTop: 2 } },
            "Do comando /traduzir. Código do idioma: en, es, pt, ja..."
          )
        ),
        ReactEl.createElement(RN.TextInput, {
          value: targetLanguage(),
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
            try {
              pluginStorage.targetLanguage = value.trim().toLowerCase() || DEFAULT_TARGET_LANGUAGE;
            } catch (e) {}
            refresh();
          },
        })
      ),
      ReactEl.createElement(
        RN.Text,
        { style: { color: "#b5bac1", fontSize: 13, padding: 16 } },
        "Segure uma mensagem e toque em Traduzir mensagem para ver a tradução só pra você. " +
          "Use /traduzir texto para enviar traduzido. Mensagem normal envia normal, sem traduzir."
      )
    );
  }

  const Plugin = {
    onLoad() {
      // Toast de versão PRIMEIRO: se ele aparecer, o onLoad rodou.
      toast("DiscordTranslate " + VERSION);
      try {
        // Limpa registro de uma cópia/ativação anterior, se houver.
        try {
          const prev = globalThis.__discordTranslateUnpatches;
          if (Array.isArray(prev)) for (const u of prev) { try { u(); } catch (e) {} }
        } catch (e) {}
        unpatches = [];
        try {
          if (!setupContextMenu()) {
            toast("DiscordTranslate: botão Traduzir indisponível neste cliente");
          }
        } catch (e) {
          try { logger.error("DiscordTranslate botão não ativou", e); } catch (e2) {}
          toast("DiscordTranslate erro (botão): " + (e && e.message ? e.message : e));
        }
        try {
          setupCommand();
        } catch (e) {
          try { logger.error("DiscordTranslate comando não registrou", e); } catch (e2) {}
          toast("DiscordTranslate erro (comando /traduzir): " + (e && e.message ? e.message : e));
        }
        try { globalThis.__discordTranslateUnpatches = unpatches; } catch (e) {}
      } catch (e) {
        toast("DiscordTranslate erro (onLoad): " + (e && e.message ? e.message : e));
      }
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

  return (
    (exports.default = Plugin),
    Object.defineProperty(exports, "__esModule", { value: true }),
    exports
  );
})(
  {},
  vendetta,
  vendetta.metro,
  vendetta.ui.components,
  vendetta.utils,
  window.React,
  vendetta.metro.common,
  vendetta.ui.assets,
  vendetta.ui,
  vendetta.plugin,
  vendetta.storage
);
