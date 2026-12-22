(() => {
  "use strict";

  // PlatformIndicators (Kettu/Vendetta) — port do plugin
  // "platformindicators" da extensão Discord Toolkit. Mostra as
  // plataformas reais da pessoa (desktop, celular, web, console, VR)
  // no perfil dela, a partir do status que o Discord anuncia.
  const { metro, patcher, plugin, ui, logger } = vendetta;
  const storage = (plugin && plugin.storage) || {};

  const PLATFORMS = {
    desktop: { icon: "🖥️", label: "Desktop" },
    mobile: { icon: "📱", label: "Celular" },
    web: { icon: "🌐", label: "Web" },
    embedded: { icon: "🎮", label: "Console" },
    vr: { icon: "🥽", label: "VR" },
  };
  const STATUS_LABELS = {
    online: "online",
    idle: "ausente",
    dnd: "não perturbe",
    offline: "offline",
    invisible: "invisível",
  };

  const DEFAULTS = { enabled: true };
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

  // Plataformas por usuário, aprendidas dos eventos de presença.
  const clientStatusByUser = new Map();

  function rememberPresence(presence) {
    try {
      if (!presence) return;
      const userId =
        (presence.user && presence.user.id) || presence.userId || presence.id;
      const clientStatus = presence.clientStatus || presence.client_status;
      if (!userId || !clientStatus || typeof clientStatus !== "object") return;
      clientStatusByUser.set(String(userId), { ...clientStatus });
    } catch (e) {}
  }

  function rememberMany(presences) {
    if (Array.isArray(presences)) presences.forEach(rememberPresence);
  }

  const handlers = {
    PRESENCE_UPDATE(action) {
      rememberPresence(action && (action.presence || action));
      rememberMany(action && action.presences);
    },
    PRESENCE_UPDATES(action) {
      rememberMany(action && action.presences);
      rememberMany(action && action.updates);
    },
    PRESENCES_REPLACE(action) {
      rememberMany(action && action.presences);
    },
    CONNECTION_OPEN(action) {
      rememberMany(action && action.presences);
      const guilds = (action && action.guilds) || [];
      for (const guild of guilds) rememberMany(guild && guild.presences);
    },
    GUILD_CREATE(action) {
      rememberMany(action && action.guild && action.guild.presences);
    },
  };

  function platformsOf(userId) {
    let clientStatus = clientStatusByUser.get(String(userId));
    if (!clientStatus) {
      // Tenta a store de presença do próprio Discord.
      try {
        const PresenceStore = metro.findByStoreName("PresenceStore");
        if (PresenceStore) {
          if (typeof PresenceStore.getClientStatus === "function") {
            clientStatus = PresenceStore.getClientStatus(userId);
          }
          if (!clientStatus && typeof PresenceStore.getState === "function") {
            const state = PresenceStore.getState() || {};
            const map =
              state.clientStatuses || state.clientStatus || state.presences;
            if (map) clientStatus = map[userId] && (map[userId].clientStatus || map[userId]);
          }
        }
      } catch (e) {}
    }
    if (!clientStatus || typeof clientStatus !== "object") return [];
    return Object.entries(clientStatus)
      .filter(([platform, status]) => PLATFORMS[platform] && status && status !== "offline")
      .map(([platform, status]) => ({
        platform,
        icon: PLATFORMS[platform].icon,
        label: PLATFORMS[platform].label,
        status: STATUS_LABELS[status] || status,
      }));
  }

  function summary(userId) {
    const platforms = platformsOf(userId);
    if (!platforms.length) return null;
    return platforms.map((p) => p.icon + " " + p.label).join(" · ");
  }

  let unpatches = [];

  function patchProfileSheet() {
    try {
      const LazyActionSheet = metro.findByProps("openLazy");
      if (!LazyActionSheet || !patcher || !patcher.before) return false;
      const unpatch = patcher.before("openLazy", LazyActionSheet, (args) => {
        try {
          if (!setting("enabled")) return;
          const [sheet, sheetArgs] = args;
          if (sheet !== "UserProfileActionSheet" || !sheetArgs) return;
          const user = sheetArgs.user;
          if (!user || !user.id || !Array.isArray(sheetArgs.buttons)) return;
          const text = summary(user.id);
          if (!text) return;
          if (sheetArgs.buttons.some((b) => b && b.__platformIndicators)) return;
          sheetArgs.buttons.unshift({
            __platformIndicators: true,
            text: "Plataformas: " + text,
            icon:
              ui.assets && ui.assets.getAssetIDByName
                ? ui.assets.getAssetIDByName("ic_devices_24px")
                : undefined,
            onPress: () => {
              const detail = platformsOf(user.id)
                .map((p) => p.icon + " " + p.label + " (" + p.status + ")")
                .join(" · ");
              toast(detail || "Sem plataforma ativa");
            },
          });
        } catch (e) {
          if (logger && logger.error) logger.error("PlatformIndicators", e);
        }
      });
      if (unpatch) unpatches.push(unpatch);
      return true;
    } catch (e) {
      return false;
    }
  }

  function subscribeAll() {
    try {
      const FluxDispatcher = metro.common && metro.common.FluxDispatcher;
      if (!FluxDispatcher || !FluxDispatcher.subscribe) return;
      for (const [type, handler] of Object.entries(handlers)) {
        FluxDispatcher.subscribe(type, handler);
      }
    } catch (e) {}
  }

  function unsubscribeAll() {
    try {
      const FluxDispatcher = metro.common && metro.common.FluxDispatcher;
      if (!FluxDispatcher || !FluxDispatcher.unsubscribe) return;
      for (const [type, handler] of Object.entries(handlers)) {
        FluxDispatcher.unsubscribe(type, handler);
      }
    } catch (e) {}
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

    return React.createElement(
      RN.ScrollView,
      { style: { flex: 1 } },
      row(
        "Mostrar plataformas no perfil",
        "Ao abrir o perfil de alguém, mostra 🖥️ desktop, 📱 celular, 🌐 web, 🎮 console e 🥽 VR.",
        React.createElement(RN.Switch, {
          value: !!setting("enabled"),
          onValueChange: (value) => {
            storage.enabled = value;
            refresh();
          },
        })
      ),
      row(
        "Usuários acompanhados",
        clientStatusByUser.size + " com plataforma conhecida nesta sessão.",
        null
      )
    );
  }

  return {
    onLoad() {
      subscribeAll();
      const ok = patchProfileSheet();
      toast(
        ok
          ? "PlatformIndicators v0.1.0 ativado"
          : "PlatformIndicators: não consegui preparar o perfil"
      );
    },
    onUnload() {
      unsubscribeAll();
      for (const unpatch of unpatches) {
        try {
          unpatch();
        } catch (e) {}
      }
      unpatches = [];
      clientStatusByUser.clear();
    },
    settings: Settings,
  };
})()
