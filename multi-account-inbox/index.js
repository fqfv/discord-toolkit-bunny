(() => {
  "use strict";

  // Multi-account Inbox (Kettu/Vendetta) — port do plugin "inbox" da
  // extensão Discord Toolkit. Acompanha DMs e menções das outras contas
  // salvas no trocar de conta e avisa aqui, sem precisar trocar de conta.
  //
  // Segurança: os tokens das contas salvas são lidos da store do próprio
  // Discord e usados só no cabeçalho Authorization para discord.com.
  // Nunca são exibidos, salvos pelo plugin ou enviados a outro lugar.
  const { metro, plugin, ui, logger } = vendetta;
  const storage = (plugin && plugin.storage) || {};
  const API = "https://discord.com/api/v9";

  const DEFAULTS = {
    enabled: true,
    notifications: true,
    checkMentions: true,
    intervalMinutes: 2,
    seen: {},
    inbox: [],
    lastCheck: 0,
    accountStatus: {},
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

  function currentUserId() {
    try {
      const UserStore = metro.findByStoreName("UserStore");
      const me = UserStore && UserStore.getCurrentUser && UserStore.getCurrentUser();
      return me && me.id;
    } catch (e) {
      return null;
    }
  }

  // Contas salvas no Switch Accounts. O formato de getUsers() varia entre
  // versões: aceita array ou objeto, com token em campos conhecidos.
  function savedAccounts() {
    try {
      const store = metro.findByStoreName("MultiAccountStore");
      if (!store) return { accounts: [], error: "MultiAccountStore não encontrada" };
      const raw =
        (store.getUsers && store.getUsers()) ||
        (store.getAccounts && store.getAccounts()) ||
        [];
      const entries = Array.isArray(raw) ? raw : Object.values(raw || {});
      const accounts = [];
      for (const entry of entries) {
        if (!entry || typeof entry !== "object") continue;
        const id = entry.id || entry.userId;
        if (!id) continue;
        const token =
          entry.token || entry.accessToken || entry.authToken || null;
        accounts.push({
          id: String(id),
          username: entry.username || entry.name || String(id),
          hasToken: typeof token === "string" && token.length > 20,
          token: typeof token === "string" ? token : null,
        });
      }
      return { accounts, error: null };
    } catch (e) {
      return { accounts: [], error: e && e.message ? e.message : String(e) };
    }
  }

  async function apiGet(token, path) {
    const response = await fetch(API + path, {
      headers: { Authorization: token },
    });
    if (response.status === 429) {
      const data = await response.json().catch(() => ({}));
      const wait = Math.ceil((data.retry_after || 5) * 1000);
      const error = new Error("rate-limited");
      error.retryAfterMs = wait;
      throw error;
    }
    if (response.status === 401) throw new Error("invalid-token");
    if (!response.ok) throw new Error("HTTP " + response.status);
    return response.json();
  }

  function preview(text) {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    return clean.length > 90 ? clean.slice(0, 90) + "…" : clean;
  }

  function pushInbox(entry) {
    const inbox = [entry, ...(setting("inbox") || [])].slice(0, 50);
    try {
      storage.inbox = inbox;
    } catch (e) {}
    if (setting("notifications")) {
      toast(
        "📩 " + entry.account + " · " + entry.author + ": " + preview(entry.content)
      );
    }
  }

  let checking = false;
  let timer = null;

  async function checkAccount(account, seen, firstRun) {
    const status = { ...(setting("accountStatus") || {}) };
    if (!account.hasToken) {
      status[account.id] = "sem sessão salva (entre nela pelo Discord)";
      try { storage.accountStatus = status; } catch (e) {}
      return;
    }
    try {
      const channels = await apiGet(account.token, "/users/@me/channels");
      const dms = (Array.isArray(channels) ? channels : [])
        .filter((c) => c && c.last_message_id)
        .sort((a, b) =>
          BigInt(b.last_message_id) > BigInt(a.last_message_id) ? 1 : -1
        )
        .slice(0, 15);

      for (const channel of dms) {
        const key = account.id + ":" + channel.id;
        const lastSeen = seen[key];
        if (lastSeen === channel.last_message_id) continue;
        seen[key] = channel.last_message_id;
        if (firstRun || !lastSeen) continue;
        if (BigInt(channel.last_message_id) <= BigInt(lastSeen)) continue;

        const messages = await apiGet(
          account.token,
          "/channels/" + channel.id + "/messages?limit=1"
        ).catch(() => null);
        const message = Array.isArray(messages) && messages[0];
        if (!message || !message.author) continue;
        if (message.author.id === account.id) continue;
        pushInbox({
          account: account.username,
          author: message.author.global_name || message.author.username,
          content: message.content || "(anexo/figurinha)",
          at: Date.now(),
          kind: "dm",
        });
      }

      if (setting("checkMentions")) {
        const mentions = await apiGet(
          account.token,
          "/users/@me/mentions?limit=10&roles=false&everyone=false"
        ).catch(() => null);
        if (Array.isArray(mentions)) {
          for (const message of mentions) {
            if (!message || !message.id || !message.author) continue;
            const key = account.id + ":mention:" + message.id;
            if (seen[key]) continue;
            seen[key] = "1";
            if (firstRun) continue;
            pushInbox({
              account: account.username,
              author: message.author.global_name || message.author.username,
              content: message.content || "(menção)",
              at: Date.now(),
              kind: "mention",
            });
          }
        }
      }

      status[account.id] = "ok · " + new Date().toLocaleTimeString("pt-BR");
    } catch (e) {
      if (e && e.message === "invalid-token") {
        status[account.id] = "sessão expirada (entre nela pelo Discord)";
      } else if (e && e.message === "rate-limited") {
        status[account.id] = "limitado pelo Discord, tenta depois";
      } else {
        status[account.id] = "erro: " + (e && e.message ? e.message : e);
      }
      if (logger && logger.error) logger.error("MultiAccountInbox", account.username, e);
    }
    try { storage.accountStatus = status; } catch (e) {}
  }

  async function checkAll(manual) {
    if (checking || !setting("enabled")) return;
    checking = true;
    try {
      const me = currentUserId();
      const { accounts, error } = savedAccounts();
      const others = accounts.filter((a) => a.id !== me);
      const seen = { ...(setting("seen") || {}) };
      const firstRun = Object.keys(seen).length === 0;
      for (const account of others) {
        await checkAccount(account, seen, firstRun);
      }
      try {
        storage.seen = seen;
        storage.lastCheck = Date.now();
      } catch (e) {}
      if (manual) {
        if (error) toast("Inbox: " + error);
        else if (!others.length)
          toast("Inbox: nenhuma outra conta salva no trocar de conta");
        else
          toast(
            "Inbox: " +
              others.length +
              " conta(s) verificada(s)" +
              (firstRun ? " (primeira vez: só registrando)" : "")
          );
      }
    } finally {
      checking = false;
    }
  }

  function restartTimer() {
    if (timer) clearInterval(timer);
    const minutes = Math.max(1, Number(setting("intervalMinutes")) || 2);
    timer = setInterval(() => checkAll(false), minutes * 60 * 1000);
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

    const toggle = (key, after) =>
      React.createElement(RN.Switch, {
        value: !!setting(key),
        onValueChange: (value) => {
          storage[key] = value;
          refresh();
          if (after) after();
        },
      });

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

    const me = currentUserId();
    const { accounts, error } = savedAccounts();
    const others = accounts.filter((a) => a.id !== me);
    const status = setting("accountStatus") || {};
    const inbox = setting("inbox") || [];

    const children = [
      row("Acompanhar outras contas", "Verifica DMs das contas salvas sem trocar de conta.", toggle("enabled")),
      row("Notificações", "Aviso na tela quando chegar mensagem nova.", toggle("notifications")),
      row("Incluir menções", "Também avisa menções em servidores.", toggle("checkMentions")),
      row(
        "Intervalo (minutos)",
        "De quanto em quanto tempo verificar.",
        React.createElement(RN.TextInput, {
          value: String(setting("intervalMinutes") || 2),
          keyboardType: "numeric",
          style: {
            color: "#fff",
            backgroundColor: "#1e1f22",
            borderRadius: 8,
            paddingHorizontal: 12,
            paddingVertical: 8,
            minWidth: 64,
            textAlign: "center",
          },
          onChangeText: (value) => {
            const n = parseInt(value, 10);
            storage.intervalMinutes = Number.isFinite(n) && n > 0 ? n : 2;
            refresh();
            restartTimer();
          },
        })
      ),
      React.createElement(
        RN.TouchableOpacity,
        {
          onPress: async () => {
            await checkAll(true);
            refresh();
          },
          style: { padding: 16 },
        },
        React.createElement(RN.Text, { style: { color: "#5865f2", fontSize: 15 } }, "Verificar agora")
      ),
      sectionTitle("CONTAS SALVAS"),
    ];

    if (error) {
      children.push(
        React.createElement(
          RN.Text,
          { style: { color: "#f23f43", fontSize: 13, paddingHorizontal: 16 } },
          error
        )
      );
    } else if (!others.length) {
      children.push(
        React.createElement(
          RN.Text,
          { style: { color: "#b5bac1", fontSize: 13, paddingHorizontal: 16 } },
          "Nenhuma outra conta salva. Salve contas no trocar de conta do Discord pra acompanhar aqui."
        )
      );
    } else {
      for (const account of others) {
        children.push(
          row(
            account.username,
            (account.hasToken ? "sessão disponível" : "sem sessão salva") +
              (status[account.id] ? " · " + status[account.id] : ""),
            null
          )
        );
      }
    }

    children.push(sectionTitle("ÚLTIMAS MENSAGENS"));
    if (!inbox.length) {
      children.push(
        React.createElement(
          RN.Text,
          { style: { color: "#b5bac1", fontSize: 13, paddingHorizontal: 16, paddingBottom: 24 } },
          "Nada por aqui ainda. Mensagens novas das outras contas aparecem nesta lista."
        )
      );
    } else {
      for (const entry of inbox.slice(0, 20)) {
        children.push(
          row(
            (entry.kind === "mention" ? "@ " : "📩 ") + entry.account + " · " + entry.author,
            preview(entry.content) +
              " · " +
              new Date(entry.at).toLocaleTimeString("pt-BR"),
            null
          )
        );
      }
      children.push(
        React.createElement(
          RN.TouchableOpacity,
          {
            onPress: () => {
              storage.inbox = [];
              refresh();
            },
            style: { padding: 16 },
          },
          React.createElement(RN.Text, { style: { color: "#5865f2", fontSize: 15 } }, "Limpar lista")
        )
      );
    }

    return React.createElement(RN.ScrollView, { style: { flex: 1 } }, ...children);
  }

  return {
    onLoad() {
      setTimeout(() => checkAll(false), 3000);
      restartTimer();
      toast("Multi-account Inbox v0.1.0 ativado");
    },
    onUnload() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    settings: Settings,
  };
})()
