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
  const STATUS_COLORS = {
    online: "#23a55a",
    idle: "#f0b232",
    dnd: "#f23f43",
    offline: "#80848e",
    invisible: "#80848e",
  };
  const ASSET_NAMES = {
    desktop: "ic_monitor_24px",
    mobile: "ic_mobile_device",
    web: "ic_globe_24px",
    embedded: "ic_game_controller_24px",
    vr: "ic_vr_headset_24px",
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
      try {
        const UserStore = metro.findByStoreName("UserStore");
        const me =
          UserStore && UserStore.getCurrentUser && UserStore.getCurrentUser();
        if (me && String(me.id) === String(userId)) {
          const SessionsStore = metro.findByStoreName("SessionsStore");
          const sessions =
            SessionsStore &&
            SessionsStore.getSessions &&
            SessionsStore.getSessions();
          if (sessions) {
            clientStatus = {};
            for (const session of Object.values(sessions)) {
              const client =
                session && session.clientInfo && session.clientInfo.client;
              if (client && client !== "unknown") {
                clientStatus[client] = session.status;
              }
            }
          }
        }
        if (!clientStatus || !Object.keys(clientStatus).length) {
          const PresenceStore = metro.findByStoreName("PresenceStore");
          if (PresenceStore && typeof PresenceStore.getState === "function") {
            const state = PresenceStore.getState() || {};
            if (state.clientStatuses) clientStatus = state.clientStatuses[userId];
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

  function platformIconsElement(userId, size) {
    const React = metro.common.React;
    const RN = metro.common.ReactNative;
    const platforms = platformsOf(userId);
    if (!platforms.length) return null;
    const iconSize = Math.max(12, Math.min(20, Math.round((size || 40) * 0.42)));
    return React.createElement(
      RN.View,
      {
        key: "platform-indicators",
        style: {
          position: "absolute",
          right: -4,
          bottom: -4,
          flexDirection: "row",
          backgroundColor: "#1e1f22",
          borderRadius: 999,
          paddingHorizontal: 2,
          paddingVertical: 1,
        },
      },
      ...platforms.map((p) => {
        const assetId =
          ui.assets && ui.assets.getAssetIDByName
            ? ui.assets.getAssetIDByName(ASSET_NAMES[p.platform])
            : null;
        const color =
          STATUS_COLORS[
            Object.keys(STATUS_LABELS).find((k) => STATUS_LABELS[k] === p.status)
          ] || "#23a55a";
        return assetId
          ? React.createElement(RN.Image, {
              key: p.platform,
              source: assetId,
              style: { width: iconSize, height: iconSize, tintColor: color },
            })
          : React.createElement(
              RN.Text,
              { key: p.platform, style: { fontSize: iconSize - 2 } },
              p.icon
            );
      })
    );
  }

  function patchAvatar() {
    try {
      if (!patcher || !patcher.after) return false;
      const candidates = [];
      try {
        const byName = metro.findByName && metro.findByName("Avatar", false);
        if (byName) candidates.push(byName);
      } catch (e) {}
      try {
        const byProps = metro.findByProps && metro.findByProps("Avatar");
        if (byProps) candidates.push(byProps);
      } catch (e) {}
      let patched = false;
      for (const candidate of candidates) {
        const target =
          candidate && typeof candidate.default === "function"
            ? candidate
            : typeof candidate === "function"
              ? { default: candidate }
              : null;
        if (!target) continue;
        const unpatch = patcher.after("default", target, (args, res) => {
          try {
            if (!setting("enabled") || !res) return res;
            const props = (args && args[0]) || {};
            const userId =
              (props.user && props.user.id) || props.userId || props.id;
            if (!userId) return res;
            if (props.status === undefined && !props.showStatus && !props.isMobileOnline)
              return res;
            const icons = platformIconsElement(userId, props.size);
            if (!icons) return res;
            const React = metro.common.React;
            const RN = metro.common.ReactNative;
            return React.createElement(
              RN.View,
              { style: { position: "relative" } },
              res,
              icons
            );
          } catch (e) {
            return res;
          }
        });
        if (unpatch) {
          unpatches.push(unpatch);
          patched = true;
        }
      }
      return patched;
    } catch (e) {
      return false;
    }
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
      patchAvatar();
      toast(
        ok
          ? "PlatformIndicators v0.2.0 ativado"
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
