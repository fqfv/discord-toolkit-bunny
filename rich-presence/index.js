(() => {
  "use strict";

  // RichPresence (Kettu/Vendetta) — port do plugin "richpresence" da
  // extensão Discord Toolkit. Publica uma atividade (jogando/ouvindo/etc.)
  // no seu status via LOCAL_ACTIVITY_UPDATE, igual à extensão.
  const { metro, plugin, ui, logger } = vendetta;
  const storage = (plugin && plugin.storage) || {};
  const SOCKET_ID = "DiscordToolkitRichPresence";

  const PRESETS = [
    { id: "roblox", name: "Roblox", appId: "363445589247131668" },
    { id: "lol", name: "League of Legends", appId: "401518684763586560" },
    { id: "valorant", name: "VALORANT", appId: "700136079562375258" },
    { id: "minecraft", name: "Minecraft", appId: "1402418491272986635" },
    { id: "cs2", name: "Counter-Strike 2", appId: "1158877933042143272" },
    { id: "marvel", name: "Marvel Rivals", appId: "1314395942253756416" },
    { id: "vrchat", name: "VRChat", appId: "398632010442211348" },
    { id: "ffxiv", name: "FINAL FANTASY XIV ONLINE", appId: "356889262362329098" },
    { id: "pubg", name: "PUBG: BATTLEGROUNDS", appId: "1402418717781921935" },
    { id: "dota", name: "Dota 2", appId: "356875988589740042" },
    { id: "overwatch", name: "Overwatch", appId: "356875221078245376" },
    { id: "rust", name: "Rust", appId: "1402418594532298837" },
    { id: "custom", name: "Personalizado", appId: "" },
  ];

  const TYPES = [
    { value: 0, label: "Jogando" },
    { value: 1, label: "Transmitindo" },
    { value: 2, label: "Ouvindo" },
    { value: 3, label: "Assistindo" },
    { value: 5, label: "Competindo" },
  ];

  const DEFAULTS = {
    enabled: true,
    preset: "roblox",
    customName: "",
    customAppId: "",
    details: "",
    state: "",
    type: 0,
    streamUrl: "",
    largeImage: "",
    largeText: "",
    partySize: "",
    partyMax: "",
    showElapsed: true,
    startedAt: 0,
  };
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

  function getDispatcher() {
    try {
      return (
        (metro.common && metro.common.FluxDispatcher) ||
        metro.findByProps("dispatch", "subscribe") ||
        null
      );
    } catch (e) {
      return null;
    }
  }

  function currentPreset() {
    return PRESETS.find((p) => p.id === setting("preset")) || PRESETS[0];
  }

  function buildActivity() {
    const preset = currentPreset();
    const isCustom = preset.id === "custom";
    const name = (isCustom && setting("customName").trim()) || preset.name;
    const appId = (isCustom && setting("customAppId").trim()) || preset.appId;
    const activity = {
      name,
      type: Number(setting("type")) || 0,
      flags: 0,
    };
    if (appId) activity.application_id = appId;
    const details = setting("details").trim();
    const state = setting("state").trim();
    if (details) activity.details = details;
    if (state) activity.state = state;
    if (activity.type === 1 && setting("streamUrl").trim()) {
      activity.url = setting("streamUrl").trim();
    }
    if (setting("showElapsed")) {
      if (!setting("startedAt")) {
        try { storage.startedAt = Date.now(); } catch (e) {}
      }
      activity.timestamps = { start: setting("startedAt") || Date.now() };
    }
    const size = parseInt(setting("partySize"), 10);
    const max = parseInt(setting("partyMax"), 10);
    if (Number.isFinite(size) && Number.isFinite(max) && max > 0) {
      activity.party = { size: [Math.max(0, size), max] };
    }
    const largeImage = setting("largeImage").trim();
    if (largeImage) {
      activity.assets = { large_image: largeImage };
      if (setting("largeText").trim()) activity.assets.large_text = setting("largeText").trim();
    }
    return activity;
  }

  let applyTimer = null;
  function applyActivity(showToast) {
    const dispatcher = getDispatcher();
    if (!dispatcher || !dispatcher.dispatch) {
      if (showToast) toast("RichPresence: não achei o FluxDispatcher");
      return false;
    }
    try {
      dispatcher.dispatch({
        type: "LOCAL_ACTIVITY_UPDATE",
        activity: setting("enabled") ? buildActivity() : null,
        socketId: SOCKET_ID,
      });
      if (showToast) {
        toast(
          setting("enabled")
            ? "RichPresence: " + buildActivity().name + " no seu status"
            : "RichPresence desligado"
        );
      }
      return true;
    } catch (e) {
      if (logger && logger.error) logger.error("RichPresence falhou", e);
      if (showToast) toast("RichPresence erro: " + (e && e.message ? e.message : e));
      return false;
    }
  }

  function scheduleApply() {
    if (applyTimer) clearTimeout(applyTimer);
    applyTimer = setTimeout(() => applyActivity(false), 600);
  }

  function clearActivity() {
    const dispatcher = getDispatcher();
    if (!dispatcher || !dispatcher.dispatch) return;
    try {
      dispatcher.dispatch({
        type: "LOCAL_ACTIVITY_UPDATE",
        activity: null,
        socketId: SOCKET_ID,
      });
    } catch (e) {}
  }

  let onConnectionOpen = null;

  function Settings() {
    const React = metro.common.React;
    const RN = metro.common.ReactNative;
    const [, setTick] = React.useState(0);
    const refresh = () => setTick((t) => t + 1);

    const set = (key, value, applyNow) => {
      storage[key] = value;
      refresh();
      if (applyNow) applyActivity(false);
      else scheduleApply();
    };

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
        onValueChange: (value) => set(key, value, true),
      });

    const input = (key, placeholder, keyboardType) =>
      React.createElement(RN.TextInput, {
        value: String(setting(key) || ""),
        placeholder,
        placeholderTextColor: "#6d6f78",
        autoCapitalize: "none",
        autoCorrect: false,
        keyboardType: keyboardType || "default",
        style: {
          color: "#fff",
          backgroundColor: "#1e1f22",
          borderRadius: 8,
          paddingHorizontal: 12,
          paddingVertical: 8,
          minWidth: 150,
          maxWidth: 200,
        },
        onChangeText: (value) => set(key, value, false),
      });

    const choiceRow = (label, selected, onPress) =>
      React.createElement(
        RN.TouchableOpacity,
        {
          onPress,
          style: {
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingVertical: 10,
            paddingHorizontal: 16,
          },
        },
        React.createElement(
          RN.Text,
          { style: { color: selected ? "#fff" : "#b5bac1", fontSize: 15 } },
          label
        ),
        selected
          ? React.createElement(RN.Text, { style: { color: "#5865f2", fontSize: 16 } }, "●")
          : null
      );

    const sectionTitle = (text) =>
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
        text
      );

    const children = [
      row("Atividade ligada", "Mostra o jogo/atividade no seu status.", toggle("enabled")),
      sectionTitle("JOGO"),
      ...PRESETS.map((preset) =>
        choiceRow(preset.name, setting("preset") === preset.id, () =>
          set("preset", preset.id, true)
        )
      ),
    ];

    if (setting("preset") === "custom") {
      children.push(
        row("Nome personalizado", "Nome que aparece no status.", input("customName", "Meu jogo")),
        row("Application ID", "ID do app no Discord (opcional, pra ícone).", input("customAppId", "1234567890", "numeric"))
      );
    }

    children.push(
      sectionTitle("DETALHES"),
      row("Detalhes", "Linha de cima, ex.: Em partida ranqueada.", input("details", "Detalhes")),
      row("Estado", "Linha de baixo, ex.: Com os amigos.", input("state", "Estado")),
      sectionTitle("TIPO"),
      ...TYPES.map((t) =>
        choiceRow(t.label, Number(setting("type")) === t.value, () => set("type", t.value, true))
      )
    );

    if (Number(setting("type")) === 1) {
      children.push(
        row("URL da transmissão", "Link da live (Twitch/YouTube).", input("streamUrl", "https://twitch.tv/..."))
      );
    }

    children.push(
      sectionTitle("EXTRAS"),
      row("Mostrar tempo", "Contador de tempo decorrido no status.", toggle("showElapsed")),
      row("Grupo: atual", "Quantas pessoas no grupo (opcional).", input("partySize", "1", "numeric")),
      row("Grupo: máximo", "Capacidade do grupo (opcional).", input("partyMax", "5", "numeric")),
      row("Imagem grande", "Asset ID ou mp:... (opcional).", input("largeImage", "asset id")),
      row("Texto da imagem", "Texto ao passar o mouse/tocar.", input("largeText", "Texto")),
      React.createElement(
        RN.TouchableOpacity,
        {
          onPress: () => {
            storage.startedAt = Date.now();
            refresh();
            applyActivity(true);
          },
          style: { padding: 16 },
        },
        React.createElement(
          RN.Text,
          { style: { color: "#5865f2", fontSize: 15 } },
          "Reiniciar contador de tempo"
        )
      ),
      React.createElement(
        RN.TouchableOpacity,
        {
          onPress: () => applyActivity(true),
          style: { paddingHorizontal: 16, paddingBottom: 24 },
        },
        React.createElement(
          RN.Text,
          { style: { color: "#5865f2", fontSize: 15 } },
          "Aplicar agora"
        )
      )
    );

    return React.createElement(RN.ScrollView, { style: { flex: 1 } }, ...children);
  }

  return {
    onLoad() {
      try {
        if (!setting("startedAt")) storage.startedAt = Date.now();
      } catch (e) {}
      // Espera a conexão assentar e publica; republica ao reconectar.
      setTimeout(() => applyActivity(false), 2000);
      try {
        const dispatcher = getDispatcher();
        if (dispatcher && dispatcher.subscribe) {
          onConnectionOpen = () => setTimeout(() => applyActivity(false), 1500);
          dispatcher.subscribe("CONNECTION_OPEN", onConnectionOpen);
        }
      } catch (e) {}
      toast("RichPresence v0.1.0 ativado");
    },
    onUnload() {
      if (applyTimer) clearTimeout(applyTimer);
      try {
        const dispatcher = getDispatcher();
        if (dispatcher && dispatcher.unsubscribe && onConnectionOpen) {
          dispatcher.unsubscribe("CONNECTION_OPEN", onConnectionOpen);
        }
      } catch (e) {}
      clearActivity();
    },
    settings: Settings,
  };
})()
