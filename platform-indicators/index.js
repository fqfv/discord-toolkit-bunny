(() => {
  "use strict";

  // PlatformIndicators (Kettu/Vendetta) — mesma coisa que o plugin do
  // martinz64 (ícones de plataforma do lado do nome, na lista de membros
  // e DMs, no topo da DM e no perfil), refeito pra ligar no Kettu.
  const { metro, patcher, plugin, ui, logger } = vendetta;
  const storage = (plugin && plugin.storage) || {};
  const React = metro.common.React;
  const RN = metro.common.ReactNative;
  const FluxDispatcher = metro.common.FluxDispatcher;

  const DEFAULTS = {
    dmTopBar: true,
    userList: true,
    profileUsername: true,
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

  const COLORS = {
    online: "#23a55a",
    idle: "#f0b232",
    dnd: "#f23f43",
    offline: "#80848e",
  };

  // Mesmos ícones do plugin original.
  const ICONS = {
  "desktop": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEgAAABICAMAAABiM0N1AAAAVFBMVEUAAACvv7+3u7+5u7+2ub+4u726vL65u765vL65vMG5u723ub23v7+3t7+6vL+4ur+6u765u764vL+4ur23t7+7vb+3ur25ur64ur+7u766ur6vr7/+1nXbAAAAHHRSTlMAEEB/UHDv/99fgIAgQJ+f7++fnyB/YN9vTz8QSaZf3QAAAI1JREFUeAHt1tUBwkAURNEXHZzg1n+d2Fc8u4OTOQXcyKqJ3ARh5C22qiQFYTC0khFIYyuYgDYthGagzQuhDLRFIYS7yBPuakLmSaF2CimkkEIKKfT8I5un0MdCT7v6LUFbFUIhaGsr2IAUWcl2B0K2t6pDVKttGR5P3BJvpxCnfdTMHVo9NaRQ1MpKRC5jHSw3VFQzIwAAAABJRU5ErkJggg==",
  "web": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEgAAABICAQAAAD/5HvMAAADgklEQVR42u3a32vVdRzH8VdOv2NzGzM7bkp0E9F9RQSbOmK6groQpeugOzXJfnCW3YwgC4IyHCldrBmFELtQRxfK2MHp1sjVZRfBMSJFYu6cMUnOOZPz9Gb45uyc79fv5/tDvDiPv+DJh/fn8+HL56umpqbHFZsZ4hjjzJOnQJkyBfLMM87H7GWzHh16OcoVKgQpM8N79Cht7GaSVcJa5QK7lBZe5SpRzDCgpLGdH6gS3SRPKzm8xTJxFTmgJNDKtyRllFbFQxfTRLVCvSk6FR3b+J3onuRTlllvgUzk1YmVsyJJdPMN1bqkzmizM00cc1rDIP9SawpPrjhFPAf1AN1cotZJ940ezwKb1q33BLX2Kzx2sBwzZ7vWoYXvAVOkV2FxlqjuMMtBNqkBNpIDzI/h7ywnTsfIP5gquxUGV3EiB7zMPcxlPRwDOJITTgNmpx6GyZSDnqKAOa9g9LKKIzniA0yFbQrC+5B6UDf/Y44oCFdwdUPOGMfkgr8kyrg6Lmf0YUq0yw9DuLnBcTw5YwNFzB754RhmkYaUCH7BDMsPZzDDZFMM+gQzJj/8inlTYiS1oNcws/LD35jnJUtKPOgFzHX5YQmzdmCRTSXoGcyi/FDGtEqWlHhQG6YULsjTA4zg5iZf4CkAXrig25gtUowk+FwB2IpZDDfUz8pEWiUF4DnM9XDbfkiKl6QAvB5u248H38KMJBZ0FDMW7uo4qwbIJhQ0gcnKD3sxN3lCirNKgZfrf5hB+aGdEuYVNUQ2dtAuTIk2+WMG87V8MBIzaBQzrdDDVqBDPuIE0cUy5rCC0MMq5lAqQR9hKmRcPoNu0ZF0EN0sYs7JBAyc+UwNsUJYd7nGO2zUGr4CTL9MqMGu8KIaYB43C2yVJPq4h8kpDAaoYv6kS3U4jKvfaGELeUyVfoXDT4C5wAatg8cfuHqbS4A54/K8UgTMd/WnNjuckyqAKdCj8DhArdO0NFilQ8xxhyiq7JMbRqk1GXAEuDshV3hMUesvXkoo6CKe3NHJArUqfEln7KBrdCgaMnVJcIsPa6OcczKKjk6mqFfkFH20RAi6SIfiweMkjS0xwTBvEFaVE3hKAvspEleBfUoOvTGfOH+mJ40X6ctEkaNfaWEn56kQVoVz9CltZDhCjhJBSuR4l4weHdrZwzBjzJFniTJlbpNnljGyDNLW/BmlqelxdR++AoGbDB4jjAAAAABJRU5ErkJggg==",
  "mobile": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAMAAADVRocKAAAAXVBMVEUAAAAwMDgwMDUwMDUuMDYwMDYvMTcvMTYvMTYwMDYwMDUvMTYwMjUvMTUvMjYvMTUuMDUuMDQvMDUtMTUwMDgvMDUwMDAtMDYuMDYwMDAtMDUvMDYuMDUtMDcpMTo5aAq8AAAAH3RSTlMAIGBvf1C//89fMN9g75+/j3+fP0C/IFBfMGDPb08fcZ9WCgAAAMNJREFUeAHt2YWNxQAMg2EX/fiVud1/zBuhSaRjfwv8UsQx5J9L0iw/VySIyUoaXa7wu93pcE/g9KDTFS4F+amF5Em3ZwK7FwPeMEsYcoNVxZAaViX5uTd6MuQJKwY5A01u9goFWph1fyKggAIKKKCAAgoooIACCiiggAIKKKCAAgoooIACn/l9d/t3gU/fcEqG9LDKGVLB6saQAZ97owZ2w5NuzwEOKd1G4FMLE5wG36Y/w29ZadRviBn2/Nw2HfjTPgD3/UVA1TCAGgAAAABJRU5ErkJggg==",
  "embedded": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEgAAABICAMAAABiM0N1AAAAk1BMVEUAAAC3u7+4ur+5vL+5u765u7+6vL+2ub+3v7+6u7+5vL66v7+6vL65u761ur+4u765vL+3t7+6u765u7+9vb23t7+7vb+6u766ur+5ur6/v7+vv7+9vcW1tb+5u727u763ur25vL+6vL+3ub24ur+5u7+4vL+5ur66ur64ur25vL+6u764ur24u722uby5u76vr7/eehxsAAAAMXRSTlMAQJ/f/8+fUCC/3zDv7zC/UEDvfx8gf88w3xAQHzCAT2Bfb4Bvj5/PP6+vv59wUM8QEONx+AAAAWZJREFUeAHt1dWa6zAMBOA5PSqzs2Vmhvd/uWWcVFHqr5f+r+3JRqtJ8UhBEAT/Mv8lpWwuD02hKHcpFXBTuSJ3qtZwQ0HPUVULiCuJhzpiGuKlCZaTL3gnxEVPaLWdkAxYJznIdfGmy0k9MEkOivChLQSkbwS18KElZEBBLSMIX4QMuRxaEJ0vCBndCkJMbEZjIRO6MTWCqjWlRjO6MTeCpLoooDWuCFvSjcgK0pYzohsrM0hZzhXdWJtBynJyR4rGv19dzrp3EC3nhoJKZpCynNxalzqIlrPKU7WDlOXUym8H0XIOufy+htxZX9tHBU24/L5mXH5fSy6/r4jL/8sOidYJv2x7fu0k84SgIn/Qmb50dT2oB6YXk+tf4hElWuuPdeaIlCFx/fkLeM+Q1Ferw3RQZ9SmP8jQlR9H/NZ3tKmG08+sW/SMnrxzZ6Qy/TrfBWkdL+Lq0RUptaYHJyU+HwRB4O0FjTMnvIkvoBQAAAAASUVORK5CYII=",
  "vr": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEgAAABICAMAAABiM0N1AAAANlBMVEVMaXHv7/Hv7/Hv7/Hv7/Hv7/Hv7/Hv7/Hv7/Hs7PTu7vHv7/Hv7/Hv7/Hv7/Hv7/Hv7/Hv7/EEUZf/AAAAEXRSTlMAzGV4UNr78OcJFDufKb6ri3Gd0SEAAAHQSURBVFjD7VbHdsQgDDRNiOby/z+bjY0N2LRk95C8xxwNHo0KkqZpYGBg4PMwbBa4ZYFiZqaPRVGxNSCoavPwJs0ujLbk2K0TtipKz1s3Zl3RE/PILGKmsqbLL8JcwZ5y9LJmi3E+k8Ib1UH8xcI95Utnaeb2TAnmbzLP01NsnilfBEcBCW9FVXWpwzvxrGYiE785ASC1p2DO3M5xlWty5ZREyrEmKlQK0Tedweu1npUdNPxDVBrlHe5bIHQQue1m/YVIEKjIGKmGG7ZbPKYpqnsMnsGqqxUQNSzpP8WdJoSaNUop7nwFInZF600ijT0F3kE06dXS6RNEXfh7ROI/EMG7RPAM2++I8D48wqefZe0cJy74Bo+HaixBJPbRLXX0k5ueDenWgtzVYojLz670edNL55y2wSgPQPOtFhPbirPlKYlDPOyBPwUtjD8auzr6GwYXDKRrA4RAucMFmR0PvuXjeZ3K+wIiT++MD8Wa32n8KSxc67ArSOYcOzln6rTmi5eKhWbMIbMGyV2gkZkjKE4ZVr6cM1Lp6qxslN6ZoDodeLoVi6igTbqlYmOJ0muIBrIku4oFK7Ix9I7atAQ2SWym1F5HEjB3NDAwMPAuvgCPRUw2yKsaYwAAAABJRU5ErkJggg=="
};

  function getUserStatuses(userId) {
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
          const statuses = {};
          for (const session of Object.values(sessions)) {
            const client =
              session && session.clientInfo && session.clientInfo.client;
            if (client && client !== "unknown") statuses[client] = session.status;
          }
          const PresenceStore = metro.findByStoreName("PresenceStore");
          const state =
            PresenceStore && PresenceStore.getState && PresenceStore.getState();
          const fromPresence =
            state && state.clientStatuses && state.clientStatuses[userId];
          return { ...(fromPresence || {}), ...statuses };
        }
      }
      const PresenceStore = metro.findByStoreName("PresenceStore");
      const state =
        PresenceStore && PresenceStore.getState && PresenceStore.getState();
      if (state && state.clientStatuses) return state.clientStatuses[userId];
    } catch (e) {}
    return null;
  }

  function StatusIcons(props) {
    const [, setCounter] = React.useState(0);
    React.useEffect(() => {
      const update = () => setCounter((c) => c + 1);
      try {
        FluxDispatcher.subscribe("PRESENCE_UPDATES", update);
        FluxDispatcher.subscribe("PRESENCE_UPDATE", update);
      } catch (e) {}
      return () => {
        try {
          FluxDispatcher.unsubscribe("PRESENCE_UPDATES", update);
          FluxDispatcher.unsubscribe("PRESENCE_UPDATE", update);
        } catch (e) {}
      };
    }, []);
    const statuses = getUserStatuses(props.userId) || {};
    const size = props.size || 16;
    return React.createElement(
      RN.View,
      { style: { flexDirection: "row", alignItems: "center" } },
      ...Object.keys(statuses)
        .filter((platform) => ICONS[platform] && statuses[platform] !== "offline")
        .map((platform) =>
          React.createElement(RN.Image, {
            key: platform,
            source: { uri: ICONS[platform], width: size, height: size },
            style: {
              width: size,
              height: size,
              tintColor: COLORS[statuses[platform]] || COLORS.online,
            },
          })
        )
    );
  }

  function findInTree(node, predicate, depth) {
    if (!node || typeof node !== "object" || (depth || 0) > 14) return null;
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

  let unpatches = [];
  function addUnpatch(unpatch) {
    if (typeof unpatch === "function") unpatches.push(unpatch);
  }

  // Ícones do lado do nome (perfil e onde o nome aparece).
  // Sem mexer no elemento original: embrulha num View novo, pra não
  // acumular ícone a cada renderização.
  function patchDisplayName() {
    const DisplayName = metro.findByProps("DisplayName");
    if (!DisplayName) return false;
    addUnpatch(
      patcher.after("DisplayName", DisplayName, (args, res) => {
        try {
          if (!setting("profileUsername") || !res) return res;
          const user = args && args[0] && args[0].user;
          if (!user || !user.id) return res;
          return React.createElement(
            RN.View,
            { style: { flexDirection: "row", alignItems: "center" } },
            res,
            React.createElement(StatusIcons, { userId: user.id })
          );
        } catch (e) {
          return res;
        }
      })
    );
    return true;
  }

  // Ícones na lista de membros e DMs.
  function patchUserRows() {
    let patched = false;
    const rowPatch = (args, res) => {
      try {
        if (!setting("userList") || !res) return res;
        const user = args && args[0] && args[0].user;
        if (!user || !user.id) return res;
        if (res.props && res.props.label !== undefined) {
          return React.cloneElement(res, {
            label: React.createElement(
              RN.View,
              { style: { flexDirection: "row", alignItems: "center" } },
              res.props.label,
              React.createElement(StatusIcons, { userId: user.id })
            ),
          });
        }
        return res;
      } catch (e) {
        return res;
      }
    };
    try {
      const rows = metro.findByTypeNameAll("UserRow") || [];
      for (const UserRow of rows) {
        addUnpatch(patcher.after("type", UserRow, rowPatch));
        patched = true;
      }
    } catch (e) {}
    return patched;
  }

  // Ícones no topo da DM.
  function patchDmTopBar() {
    try {
      const ChannelHeader = metro.findByName("ChannelHeader", false);
      if (!ChannelHeader) return false;
      addUnpatch(
        patcher.after("default", ChannelHeader, (args, res) => {
          try {
            if (!setting("dmTopBar") || !res) return res;
            if (!res.type || !res.type.type || res.type.type.name !== "PrivateChannelHeader")
              return res;
            const userNode = findInTree(
              res,
              (m) => m.props && m.props.user && m.props.user.id
            );
            const userId = userNode && userNode.props.user.id;
            if (!userId) return res;
            return React.createElement(
              RN.View,
              { style: { flexDirection: "row", alignItems: "center" } },
              React.createElement(RN.View, { style: { flex: 1 } }, res),
              React.createElement(StatusIcons, { userId })
            );
          } catch (e) {
            return res;
          }
        })
      );
      return true;
    } catch (e) {
      return false;
    }
  }

  // Esconde o celularzinho padrão do indicador de presença.
  function patchStatus() {
    try {
      const Status = metro.findByName("Status", false);
      if (!Status) return false;
      addUnpatch(
        patcher.before("default", Status, (args) => {
          try {
            if (!setting("removeDefaultMobile")) return;
            if (args && args[0]) args[0].isMobileOnline = false;
          } catch (e) {}
        })
      );
      return true;
    } catch (e) {
      return false;
    }
  }

  function Settings() {
    const [, setTick] = React.useState(0);
    const refresh = () => setTick((t) => t + 1);
    const row = (label, key) =>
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
          RN.Text,
          { style: { color: "#fff", fontSize: 16, flex: 1, paddingRight: 12 } },
          label
        ),
        React.createElement(RN.Switch, {
          value: !!setting(key),
          onValueChange: (value) => {
            storage[key] = value;
            refresh();
          },
        })
      );
    return React.createElement(
      RN.ScrollView,
      { style: { flex: 1 } },
      row("Mostrar ícones no topo da DM", "dmTopBar"),
      row("Mostrar ícones na lista de membros e DMs", "userList"),
      row("Mostrar ícones no perfil", "profileUsername"),
      row("Esconder o celularzinho padrão", "removeDefaultMobile")
    );
  }

  return {
    onLoad() {
      // Se uma cópia antiga ainda estiver ativa (reinstalou sem remover),
      // desliga os patches dela antes, pra não somar ícone.
      try {
        const previous = globalThis.__platformIndicatorsUnpatches;
        if (Array.isArray(previous)) {
          for (const unpatch of previous) {
            try {
              unpatch();
            } catch (e) {}
          }
        }
      } catch (e) {}
      const parts = [
        ["nome", patchDisplayName],
        ["lista", patchUserRows],
        ["topo da DM", patchDmTopBar],
        ["status", patchStatus],
      ];
      const failed = [];
      for (const [name, fn] of parts) {
        try {
          if (!fn()) failed.push(name);
        } catch (e) {
          failed.push(name);
          if (logger && logger.error) logger.error("PlatformIndicators", name, e);
        }
      }
      try {
        globalThis.__platformIndicatorsUnpatches = unpatches;
      } catch (e) {}
      toast(
        failed.length
          ? "PlatformIndicators v0.4.2 ativado (sem: " + failed.join(", ") + ")"
          : "PlatformIndicators v0.4.2 ativado"
      );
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
