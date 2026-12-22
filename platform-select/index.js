(() => {
  "use strict";

  // PlatformSelect (Kettu/Vendetta) — port do plugin "platform" da
  // extensão Discord Toolkit. Escolhe a plataforma anunciada pela sessão:
  // web, desktop, celular, console ou VR. A plataforma é definida na
  // conexão com o gateway (identify), então vale a partir da próxima
  // reconexão (fechar e abrir o app, por exemplo).
  const { metro, plugin, ui, logger } = vendetta;
  const storage = (plugin && plugin.storage) || {};

  const PLATFORMS = [
    { id: "desktop", label: "Desktop (PC)", profile: { os: "Linux", browser: "Discord Client", device: "Discord Client" } },
    { id: "mobile", label: "Celular", profile: { os: "Android", browser: "Discord Android", device: "Discord Android" } },
    { id: "web", label: "Web (navegador)", profile: { os: "Windows", browser: "Chrome", device: "" } },
    { id: "console", label: "Console", profile: { os: "Xbox", browser: "Discord Embedded", device: "Discord Embedded" } },
    { id: "vr", label: "VR", profile: { os: "Android", browser: "Discord VR", device: "Meta Quest" } },
  ];

  const DEFAULTS = { enabled: true, platform: "desktop" };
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

  function selectedProfile() {
    const found = PLATFORMS.find((p) => p.id === setting("platform"));
    return found ? found.profile : PLATFORMS[0].profile;
  }

  // Reescreve as properties do identify (op 2) com o perfil escolhido,
  // igual à extensão. Qualquer outro payload passa intacto.
  function rewritePayload(data) {
    if (!setting("enabled") || typeof data !== "string") return data;
    if (!data.includes('"op":2') && !data.includes('"op": 2')) return data;
    try {
      const payload = JSON.parse(data);
      if (!payload || payload.op !== 2 || !payload.d) return data;
      const properties = payload.d.properties || {};
      const profile = selectedProfile();
      const prefix =
        "$browser" in properties || "$device" in properties || "$os" in properties
          ? "$"
          : "";
      payload.d.properties = {
        ...properties,
        [prefix + "os"]: profile.os,
        [prefix + "browser"]: profile.browser,
        [prefix + "device"]: profile.device,
      };
      return JSON.stringify(payload);
    } catch (e) {
      return data;
    }
  }

  let originalSend = null;

  function hookWebSocket() {
    try {
      if (typeof WebSocket === "undefined" || !WebSocket.prototype) return false;
      if (originalSend) return true;
      originalSend = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        return originalSend.call(this, rewritePayload(data));
      };
      return true;
    } catch (e) {
      if (logger && logger.error) logger.error("PlatformSelect", e);
      return false;
    }
  }

  function unhookWebSocket() {
    try {
      if (originalSend && typeof WebSocket !== "undefined") {
        WebSocket.prototype.send = originalSend;
      }
    } catch (e) {}
    originalSend = null;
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
        "PlatformSelect",
        "Plataforma que aparece no seu status pros outros.",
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
        "PLATAFORMA"
      ),
      ...PLATFORMS.map((platform) =>
        row(
          (setting("platform") === platform.id ? "● " : "○ ") + platform.label,
          null,
          null,
          () => {
            storage.platform = platform.id;
            refresh();
            toast(
              "Plataforma: " +
                platform.label +
                " — vale na próxima reconexão (fecha e abre o app)"
            );
          }
        )
      ),
      React.createElement(
        RN.Text,
        { style: { color: "#b5bac1", fontSize: 12, padding: 16 } },
        "A troca vale quando o Discord reconecta. O jeito mais rápido: fecha o app por completo e abre de novo."
      ),
    ];

    return React.createElement(RN.ScrollView, { style: { flex: 1 } }, ...children);
  }

  return {
    onLoad() {
      const ok = hookWebSocket();
      toast(
        ok
          ? "PlatformSelect v0.1.0 ativado (" +
              (PLATFORMS.find((p) => p.id === setting("platform")) || PLATFORMS[0]).label +
              ")"
          : "PlatformSelect: não consegui preparar a troca"
      );
    },
    onUnload() {
      unhookWebSocket();
    },
    settings: Settings,
  };
})()
