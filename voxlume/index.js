(() => {
  "use strict";

  // VoxLume (Kettu/Vendetta) — port parcial do plugin "voxlume" da
  // extensão Discord Toolkit.
  //
  // Na extensão, o VoxLume captura o áudio da call no navegador (ou num
  // servidor local) pra gerar legendas e injeta voz neural no microfone.
  // No Kettu não existe acesso ao áudio da call nem ao microfone, então
  // essa parte não porta. O que porta é a voz traduzida: você escreve em
  // português com /falar, ele traduz e manda como mensagem falada (TTS)
  // do Discord, que quem tá na call ouve.
  const { metro, plugin, ui, logger, commands } = vendetta;
  const storage = (plugin && plugin.storage) || {};
  const GOOGLE_TRANSLATE_URL = "https://clients5.google.com/translate_a/t";

  const LANGUAGES = [
    { id: "en", label: "Inglês" },
    { id: "es", label: "Espanhol" },
    { id: "fr", label: "Francês" },
    { id: "de", label: "Alemão" },
    { id: "it", label: "Italiano" },
    { id: "ja", label: "Japonês" },
    { id: "ko", label: "Coreano" },
    { id: "ru", label: "Russo" },
    { id: "pt", label: "Português" },
  ];

  const DEFAULTS = { enabled: true, language: "en" };
  try {
    for (const key of Object.keys(DEFAULTS)) {
      if (storage[key] === undefined) storage[key] = DEFAULTS[key];
    }
  } catch (e) {}
  function setting(key) {
    return storage[key] === undefined ? DEFAULTS[key] : storage[key];
  }

  function toast(message) {
    try {
      ui.toasts.showToast(message);
    } catch (e) {}
  }

  async function translateText(text, targetLanguage) {
    const params =
      "?client=dict-chrome-ex&sl=auto" +
      "&tl=" + encodeURIComponent(targetLanguage || "en") +
      "&q=" + encodeURIComponent(text);
    const response = await fetch(GOOGLE_TRANSLATE_URL + params);
    if (!response.ok) throw new Error("Google Translate respondeu " + response.status);
    const data = await response.json();
    let translated = "";
    if (Array.isArray(data) && Array.isArray(data[0])) {
      translated = String(data[0][0] || "");
    } else if (data && Array.isArray(data.sentences)) {
      translated = data.sentences.map((s) => (s && s.trans) || "").join("");
    }
    translated = translated.trim();
    if (!translated) throw new Error("tradução vazia");
    return translated;
  }

  function sendSpoken(channelId, content) {
    const MessageActions =
      metro.findByProps("sendMessage", "editMessage") ||
      metro.findByProps("sendMessage");
    if (!MessageActions || typeof MessageActions.sendMessage !== "function") {
      throw new Error("sendMessage indisponível");
    }
    return MessageActions.sendMessage(channelId, { content, tts: true });
  }

  let unregisterCommand = null;

  function registerFalarCommand() {
    if (!commands || typeof commands.registerCommand !== "function") return false;
    unregisterCommand = commands.registerCommand({
      name: "falar",
      displayName: "falar",
      description: "VoxLume: traduz e fala na call (TTS)",
      displayDescription: "VoxLume: traduz e fala na call (TTS)",
      applicationId: "-1",
      type: 1,
      inputType: 1,
      options: [
        {
          name: "texto",
          displayName: "texto",
          description: "O que você quer falar (em português)",
          displayDescription: "O que você quer falar (em português)",
          type: 3,
          required: true,
        },
        {
          name: "idioma",
          displayName: "idioma",
          description: "Idioma da voz (en, es, fr...)",
          displayDescription: "Idioma da voz (en, es, fr...)",
          type: 3,
          required: false,
        },
      ],
      execute: async (args, ctx) => {
        try {
          if (!setting("enabled")) {
            toast("VoxLume desligado nas configurações");
            return;
          }
          const texto = String(
            (args.find((a) => a.name === "texto") || {}).value || ""
          ).trim();
          const idioma = String(
            (args.find((a) => a.name === "idioma") || {}).value ||
              setting("language") ||
              "en"
          ).trim();
          if (!texto) return;
          const channelId =
            ctx && ctx.channel && ctx.channel.id ? String(ctx.channel.id) : null;
          const translated = await translateText(texto, idioma);
          if (channelId) {
            await sendSpoken(channelId, translated);
          } else {
            return { content: translated };
          }
        } catch (e) {
          if (logger && logger.error) logger.error("VoxLume", e);
          toast("VoxLume erro: " + (e && e.message ? e.message : e));
        }
      },
    });
    return true;
  }

  function Settings() {
    const React = metro.common.React;
    const RN = metro.common.ReactNative;
    const [, setTick] = React.useState(0);
    const refresh = () => setTick((t) => t + 1);

    const row = (label, hint, control, onPress) =>
      React.createElement(
        onPress ? RN.TouchableOpacity : RN.View,
        onPress ? { onPress } : {},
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
        )
      );

    const children = [
      row(
        "VoxLume",
        "Use /falar texto pra traduzir e falar na call. Ex.: /falar bora jogar uma?",
        React.createElement(RN.Switch, {
          value: !!setting("enabled"),
          onValueChange: (value) => {
            storage.enabled = value;
            refresh();
          },
        })
      ),
      React.createElement(
        RN.Text,
        {
          style: {
            color: "#b5bac1",
            fontSize: 12,
            fontWeight: "bold",
            paddingHorizontal: 16,
            paddingTop: 18,
            paddingBottom: 4,
          },
        },
        "IDIOMA DA VOZ"
      ),
      ...LANGUAGES.map((language) =>
        row(
          (setting("language") === language.id ? "● " : "○ ") + language.label,
          null,
          null,
          () => {
            storage.language = language.id;
            refresh();
          }
        )
      ),
      React.createElement(
        RN.Text,
        { style: { color: "#b5bac1", fontSize: 12, padding: 16 } },
        "A voz é o TTS do próprio Discord: quem tá na call ouve, e a mensagem traduzida aparece no chat. Legenda do áudio da call não dá no Kettu, porque plugin não tem acesso ao áudio da ligação."
      ),
    ];

    return React.createElement(RN.ScrollView, { style: { flex: 1 } }, ...children);
  }

  return {
    onLoad() {
      let ok = false;
      try {
        ok = registerFalarCommand();
      } catch (e) {
        if (logger && logger.error) logger.error("VoxLume", e);
      }
      toast(
        ok
          ? "VoxLume v0.1.0 ativado — usa /falar"
          : "VoxLume: comando /falar indisponível"
      );
    },
    onUnload() {
      if (typeof unregisterCommand === "function") {
        try {
          unregisterCommand();
        } catch (e) {}
      }
      unregisterCommand = null;
    },
    settings: Settings,
  };
})()
