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
  const ICON_PATHS = {
    desktop:
      "M4 2.5c-1.103 0-2 .897-2 2v11c0 1.104.897 2 2 2h7v2H7v2h10v-2h-4v-2h7c1.103 0 2-.896 2-2v-11c0-1.103-.897-2-2-2H4Zm16 2v9H4v-9h16Z",
    web: "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2Zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93Zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39Z",
    mobile:
      "M15.5 1h-8A2.5 2.5 0 0 0 5 3.5v17A2.5 2.5 0 0 0 7.5 23h8a2.5 2.5 0 0 0 2.5-2.5v-17A2.5 2.5 0 0 0 15.5 1zm-4 21c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm4.5-4H7V4h9v14z",
    embedded:
      "M5.79335761,5 L18.2066424,5 C19.7805584,5 21.0868816,6.21634264 21.1990185,7.78625885 L21.8575059,17.0050826 C21.9307825,18.0309548 21.1585512,18.9219909 20.132679,18.9952675 C20.088523,18.9984215 20.0442685,19 20,19 C18.8245863,19 17.8000084,18.2000338 17.5149287,17.059715 L17,15 L7,15 L6.48507125,17.059715 C6.19999155,18.2000338 5.1754137,19 4,19 C2.97151413,19 2.13776159,18.1662475 2.13776159,17.1377616 C2.13776159,17.0934931 2.1393401,17.0492386 2.1424941,17.0050826 L2.80098151,7.78625885 C2.91311838,6.21634264 4.21944161,5 5.79335761,5 Z M14.5,10 C15.3284271,10 16,9.32842712 16,8.5 C16,7.67157288 15.3284271,7 14.5,7 C13.6715729,7 13,7.67157288 13,8.5 C13,9.32842712 13.6715729,10 14.5,10 Z M18.5,13 C19.3284271,13 20,12.3284271 20,11.5 C20,10.6715729 19.3284271,10 18.5,10 C17.6715729,10 17,10.6715729 17,11.5 C17,12.3284271 17.6715729,13 18.5,13 Z M6,9 L4,9 L4,11 L6,11 L6,13 L8,13 L8,11 L10,11 L10,9 L8,9 L8,7 L6,7 L6,9 Z",
    vr: "M15.55 5a5.5 5.5 0 0 1 5.15 3.67h.3a2 2 0 0 1 2 2v3.18a2 2 0 0 1-2 1.99h-.2A4.54 4.54 0 0 1 16.55 19a4.45 4.45 0 0 1-3.6-1.83 1.2 1.2 0 0 0-1.9 0 4.44 4.44 0 0 1-3.9 1.82 4.54 4.54 0 0 1-3.94-3.15H3a2 2 0 0 1-2-2v-3.18c0-1.1.9-1.99 2-1.99h.3A5.5 5.5 0 0 1 8.46 5h7.09Zm-7.1 2C6.6 7 5.06 8.5 4.97 10.41l-.02.66v3.18c0 1.43 1.05 2.66 2.34 2.74.85.06 1.63-.32 2.14-1.01a3.2 3.2 0 0 1 2.57-1.3c1 0 1.97.48 2.57 1.3.5.69 1.3 1.08 2.14 1.01 1.3-.08 2.34-1.31 2.34-2.74l-.02-3.84a3.54 3.54 0 0 0-3.49-3.43H8.45Z",
  };
  const STATUS_LABELS = {
    online: "online",
    idle: "ausente",
    dnd: "não perturbe",
    offline: "offline",
    invisible: "invisível",
  };

  const DEFAULTS = {
    enabled: true,
    profileUsername: true,
    userList: true,
    avatarIcons: true,
    removeDefaultMobile: true,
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

  let svgComponents = null;
  function platformIcon(platform, color, size) {
    const React = metro.common.React;
    const RN = metro.common.ReactNative;
    if (svgComponents === null) {
      try {
        const SvgModule = metro.findByName && metro.findByName("Svg", false);
        svgComponents =
          SvgModule && SvgModule.default && SvgModule.Path
            ? { Svg: SvgModule.default, Path: SvgModule.Path }
            : false;
      } catch (e) {
        svgComponents = false;
      }
    }
    if (svgComponents && ICON_PATHS[platform]) {
      return React.createElement(
        svgComponents.Svg,
        { key: platform, width: size, height: size, viewBox: "0 0 24 24" },
        React.createElement(svgComponents.Path, {
          d: ICON_PATHS[platform],
          fill: color,
        })
      );
    }
    const assetId =
      ui.assets && ui.assets.getAssetIDByName
        ? ui.assets.getAssetIDByName(ASSET_NAMES[platform])
        : null;
    return assetId
      ? React.createElement(RN.Image, {
          key: platform,
          source: assetId,
          style: { width: size, height: size, tintColor: color },
        })
      : React.createElement(
          RN.Text,
          { key: platform, style: { fontSize: size - 3, color } },
          PLATFORMS[platform].icon
        );
  }

  function iconColor(p) {
    return (
      STATUS_COLORS[
        Object.keys(STATUS_LABELS).find((k) => STATUS_LABELS[k] === p.status)
      ] || "#23a55a"
    );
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
      ...platforms.map((p) => platformIcon(p.platform, iconColor(p), iconSize))
    );
  }

  function inlineIconsElement(userId) {
    const React = metro.common.React;
    const RN = metro.common.ReactNative;
    const platforms = platformsOf(userId);
    if (!platforms.length) return null;
    return React.createElement(
      RN.View,
      {
        key: "platform-indicators-inline",
        __platformIndicatorsIcons: true,
        style: { flexDirection: "row", alignItems: "center", marginLeft: 4 },
      },
      ...platforms.map((p) => platformIcon(p.platform, iconColor(p), 16))
    );
  }

  function findInTree(node, predicate, depth) {
    if (!node || typeof node !== "object" || (depth || 0) > 12) return null;
    try {
      if (predicate(node)) return node;
    } catch (e) {}
    const children =
      node.props && node.props.children !== undefined
        ? node.props.children
        : node.children;
    if (Array.isArray(children)) {
      for (const child of children) {
        const found = findInTree(child, predicate, (depth || 0) + 1);
        if (found) return found;
      }
    } else if (children && typeof children === "object") {
      return findInTree(children, predicate, (depth || 0) + 1);
    }
    return null;
  }

  const patchedNodes = new WeakSet();
  function alreadyHasIcons(res) {
    if (!res || typeof res !== "object") return true;
    if (patchedNodes.has(res)) return true;
    return !!findInTree(
      res,
      (m) =>
        m.key === "platform-indicators-inline" ||
        (m.props && m.props.__platformIndicatorsIcons)
    );
  }

  // Igual ao PlatformIndicators original: ícones do lado do nome no perfil.
  function patchDisplayName() {
    try {
      const DisplayName = metro.findByProps && metro.findByProps("DisplayName");
      if (!DisplayName || !patcher.after) return false;
      const unpatch = patcher.after("DisplayName", DisplayName, (args, res) => {
        try {
          if (!setting("enabled") || !setting("profileUsername") || !res) return res;
          const user = args && args[0] && args[0].user;
          if (!user || !user.id) return res;
          if (alreadyHasIcons(res)) return res;
          const icons = inlineIconsElement(user.id);
          if (!icons) return res;
          patchedNodes.add(res);
          const row = findInTree(
            res,
            (m) => m.props && m.props.style && m.props.style.flexDirection === "row"
          );
          if (row && Array.isArray(row.props.children)) {
            row.props.children.push(icons);
          }
          return res;
        } catch (e) {
          return res;
        }
      });
      if (unpatch) unpatches.push(unpatch);
      return true;
    } catch (e) {
      return false;
    }
  }

  // Esconde o celularzinho padrão do indicador de presença.
  function patchStatus() {
    try {
      const Status = metro.findByName && metro.findByName("Status", false);
      if (!Status || !patcher.before) return false;
      const unpatch = patcher.before("default", Status, (args) => {
        try {
          if (!setting("enabled") || !setting("removeDefaultMobile")) return;
          if (args && args[0]) args[0].isMobileOnline = false;
        } catch (e) {}
      });
      if (unpatch) unpatches.push(unpatch);
      return true;
    } catch (e) {
      return false;
    }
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
            if (!setting("enabled") || !setting("avatarIcons") || !res) return res;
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
        "Ícones do lado do nome no perfil",
        "Igual ao PlatformIndicators original.",
        React.createElement(RN.Switch, {
          value: !!setting("profileUsername"),
          onValueChange: (value) => {
            storage.profileUsername = value;
            refresh();
          },
        })
      ),
      row(
        "Ícones na lista de membros e DMs",
        null,
        React.createElement(RN.Switch, {
          value: !!setting("userList"),
          onValueChange: (value) => {
            storage.userList = value;
            refresh();
          },
        })
      ),
      row(
        "Símbolo no cantinho do avatar",
        "No lugar da bolinha de presença.",
        React.createElement(RN.Switch, {
          value: !!setting("avatarIcons"),
          onValueChange: (value) => {
            storage.avatarIcons = value;
            refresh();
          },
        })
      ),
      row(
        "Esconder o celularzinho padrão",
        "O indicador normal de celular some, porque o ícone já mostra.",
        React.createElement(RN.Switch, {
          value: !!setting("removeDefaultMobile"),
          onValueChange: (value) => {
            storage.removeDefaultMobile = value;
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
      patchDisplayName();
      patchStatus();
      toast(
        ok
          ? "PlatformIndicators v0.3.1 ativado"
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
