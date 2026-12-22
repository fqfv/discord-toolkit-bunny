(() => {
  "use strict";

  // ValidUsers (Kettu/Vendetta) — port do plugin "validusers" da extensão
  // Discord Toolkit. Menções de usuários fora do cache aparecem quebradas
  // ("@usuário-inválido" / só o ID); aqui a gente busca o usuário na API
  // do Discord e injeta no cache, então a menção mostra o nome certo.
  const { metro, plugin, ui, logger } = vendetta;
  const storage = (plugin && plugin.storage) || {};
  const API = "https://discord.com/api/v9";
  const RAW_MENTION = /<@!?(\d{15,22})>/g;
  const MAX_CONCURRENCY = 3;

  const DEFAULTS = { enabled: true, resolved: 0 };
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

  function userStore() {
    try {
      return metro.findByStoreName("UserStore");
    } catch (e) {
      return null;
    }
  }

  function isKnown(id) {
    try {
      const store = userStore();
      const user = store && store.getUser && store.getUser(id);
      return !!(user && user.username && user.username !== "invalid-user");
    } catch (e) {
      return false;
    }
  }

  function currentToken() {
    try {
      const store = metro.findByStoreName("AuthenticationStore");
      if (store && store.getToken && store.getToken()) return store.getToken();
      const manager = metro.findByProps("getToken", "setToken");
      if (manager && manager.getToken && manager.getToken()) return manager.getToken();
    } catch (e) {}
    return null;
  }

  const queue = [];
  const pending = new Set();
  const failedAt = new Map();
  let active = 0;

  async function fetchUser(id) {
    // Primeiro tenta o módulo do próprio Discord.
    try {
      const mod = metro.findByProps("fetchUser");
      if (mod && typeof mod.fetchUser === "function") {
        const result = await mod.fetchUser(id);
        if (result && result.username) return result;
        if (isKnown(id)) return userStore().getUser(id);
      }
    } catch (e) {}
    // Senão, API do Discord com a sua sessão atual.
    const token = currentToken();
    if (!token) throw new Error("sem sessão");
    const response = await fetch(API + "/users/" + id, {
      headers: { Authorization: token },
    });
    if (response.status === 429) {
      const data = await response.json().catch(() => ({}));
      await new Promise((r) =>
        setTimeout(r, Math.ceil((data.retry_after || 2) * 1000))
      );
      return fetchUser(id);
    }
    if (!response.ok) throw new Error("HTTP " + response.status);
    return response.json();
  }

  function injectUser(user) {
    try {
      const FluxDispatcher = metro.common && metro.common.FluxDispatcher;
      if (FluxDispatcher && FluxDispatcher.dispatch) {
        FluxDispatcher.dispatch({ type: "USER_UPDATE", user });
      }
    } catch (e) {}
  }

  function pump() {
    while (active < MAX_CONCURRENCY && queue.length) {
      const id = queue.shift();
      active++;
      fetchUser(id)
        .then((user) => {
          if (user && user.id) {
            injectUser(user);
            try {
              storage.resolved = (setting("resolved") || 0) + 1;
            } catch (e) {}
          }
        })
        .catch((e) => {
          failedAt.set(id, Date.now());
          if (logger && logger.error) logger.error("ValidUsers", id, e);
        })
        .finally(() => {
          active--;
          pending.delete(id);
          pump();
        });
    }
  }

  function consider(id) {
    if (!setting("enabled") || !id) return;
    id = String(id);
    if (!/^\d{15,22}$/.test(id)) return;
    if (pending.has(id) || isKnown(id)) return;
    const failed = failedAt.get(id);
    if (failed && Date.now() - failed < 10 * 60 * 1000) return;
    pending.add(id);
    queue.push(id);
    pump();
  }

  function scanMessage(message) {
    if (!message) return;
    const content = typeof message.content === "string" ? message.content : "";
    let match;
    RAW_MENTION.lastIndex = 0;
    while ((match = RAW_MENTION.exec(content)) !== null) {
      consider(match[1]);
    }
    if (Array.isArray(message.mentions)) {
      for (const mention of message.mentions) {
        if (mention && mention.id && !mention.username) consider(mention.id);
      }
    }
    if (message.referenced_message) scanMessage(message.referenced_message);
  }

  const handlers = {
    LOAD_MESSAGES_SUCCESS(action) {
      const messages = (action && action.messages) || [];
      for (const message of messages) scanMessage(message);
    },
    MESSAGE_CREATE(action) {
      scanMessage(action && action.message);
    },
    MESSAGE_UPDATE(action) {
      scanMessage(action && action.message);
    },
  };

  function subscribeAll() {
    try {
      const FluxDispatcher = metro.common && metro.common.FluxDispatcher;
      if (!FluxDispatcher || !FluxDispatcher.subscribe) return false;
      for (const [type, handler] of Object.entries(handlers)) {
        FluxDispatcher.subscribe(type, handler);
      }
      return true;
    } catch (e) {
      return false;
    }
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
        "Corrigir menções quebradas",
        "Busca o usuário fora do cache e mostra o nome certo na menção.",
        React.createElement(RN.Switch, {
          value: !!setting("enabled"),
          onValueChange: (value) => {
            storage.enabled = value;
            refresh();
          },
        })
      ),
      row(
        "Usuários corrigidos",
        String(setting("resolved") || 0) + " desde que o plugin foi instalado.",
        null
      )
    );
  }

  return {
    onLoad() {
      subscribeAll();
      toast("ValidUsers v0.1.0 ativado");
    },
    onUnload() {
      unsubscribeAll();
      queue.length = 0;
      pending.clear();
    },
    settings: Settings,
  };
})()
