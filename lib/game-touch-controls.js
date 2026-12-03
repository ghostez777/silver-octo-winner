/*
 * GameHub touch support
 * ---------------------
 * 1. Touch -> mouse shim for same-origin games whose canvas only listens to
 *    mouse events (drag, hold and release now work with a finger).
 * 2. Optional on-screen controls (D-pad + buttons) that send keyboard events
 *    into the game, for keyboard-only games. Shown automatically on touch
 *    devices for games with "touchControls" in games.json, and available for
 *    every other game through the "Controls" button in the player bar.
 *
 * Cross-origin games (hosted on other websites) cannot receive injected
 * input; their own touch support is used instead.
 */
(function () {
  "use strict";

  const KEYS = {
    ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
    ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
    ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
    ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
    KeyW: { key: "w", code: "KeyW", keyCode: 87 },
    KeyA: { key: "a", code: "KeyA", keyCode: 65 },
    KeyS: { key: "s", code: "KeyS", keyCode: 83 },
    KeyD: { key: "d", code: "KeyD", keyCode: 68 },
    Space: { key: " ", code: "Space", keyCode: 32 },
    Enter: { key: "Enter", code: "Enter", keyCode: 13 },
    Escape: { key: "Escape", code: "Escape", keyCode: 27 },
    ShiftLeft: { key: "Shift", code: "ShiftLeft", keyCode: 16 },
    ControlLeft: { key: "Control", code: "ControlLeft", keyCode: 17 },
    KeyZ: { key: "z", code: "KeyZ", keyCode: 90 },
    KeyX: { key: "x", code: "KeyX", keyCode: 88 },
    KeyC: { key: "c", code: "KeyC", keyCode: 67 },
    KeyE: { key: "e", code: "KeyE", keyCode: 69 },
    KeyQ: { key: "q", code: "KeyQ", keyCode: 81 },
    KeyR: { key: "r", code: "KeyR", keyCode: 82 },
    KeyF: { key: "f", code: "KeyF", keyCode: 70 },
    KeyP: { key: "p", code: "KeyP", keyCode: 80 }
  };

  const LABELS = {
    Space: "Space", Enter: "Enter", Escape: "Esc", ShiftLeft: "Shift",
    ControlLeft: "Ctrl", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left",
    ArrowRight: "Right"
  };

  const PADS = {
    arrows: ["ArrowUp", "ArrowRight", "ArrowDown", "ArrowLeft"],
    wasd: ["KeyW", "KeyD", "KeyS", "KeyA"]
  };

  const DEFAULT_BUTTONS = ["Space", "KeyZ", "KeyX", "ShiftLeft", "Enter", "Escape"];

  const isTouchDevice = () =>
    (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) ||
    navigator.maxTouchPoints > 0 ||
    "ontouchstart" in window;

  let current = null; // { game, mode, getTarget, cleanup[] }
  let overlay = null;
  let toggleButton = null;

  /* ----------------------------- key events ----------------------------- */

  function keyTarget() {
    if (!current) return null;
    return current.getTarget();
  }

  function sendKey(name, type) {
    const info = KEYS[name];
    const target = keyTarget();
    if (!info || !target) return;

    const win = (target.ownerDocument && target.ownerDocument.defaultView) || window;
    const Ctor = win.KeyboardEvent || KeyboardEvent;
    const event = new Ctor(type, {
      key: info.key,
      code: info.code,
      keyCode: info.keyCode,
      which: info.keyCode,
      bubbles: true,
      cancelable: true,
      composed: true,
      shiftKey: name === "ShiftLeft" && type === "keydown"
    });
    // Older engines read keyCode/which, which are not always set from the init dictionary.
    try {
      Object.defineProperty(event, "keyCode", { get: () => info.keyCode });
      Object.defineProperty(event, "which", { get: () => info.keyCode });
      Object.defineProperty(event, "charCode", {
        get: () => (type === "keypress" ? info.key.length === 1 ? info.key.charCodeAt(0) : info.keyCode : 0)
      });
    } catch (_) {}
    target.dispatchEvent(event);

    if (type === "keydown" && (info.key.length === 1 || name === "Enter")) {
      sendRaw(target, win, Ctor, "keypress", info, name);
    }
  }

  function sendRaw(target, win, Ctor, type, info) {
    const event = new Ctor(type, {
      key: info.key, code: info.code, bubbles: true, cancelable: true, composed: true
    });
    const charCode = info.key.length === 1 ? info.key.charCodeAt(0) : info.keyCode;
    try {
      Object.defineProperty(event, "keyCode", { get: () => charCode });
      Object.defineProperty(event, "which", { get: () => charCode });
      Object.defineProperty(event, "charCode", { get: () => charCode });
    } catch (_) {}
    target.dispatchEvent(event);
  }

  /* ---------------------------- overlay UI ------------------------------ */

  function injectStyles() {
    if (document.getElementById("gamehub-touch-style")) return;
    const style = document.createElement("style");
    style.id = "gamehub-touch-style";
    style.textContent = `
#gameFrame, #ruffleFrame, #ruffleFrame ruffle-player { touch-action: none; }
.gh-touch { position: absolute; inset: 0; pointer-events: none; z-index: 30; opacity: .8;
  user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
.gh-touch[hidden] { display: none; }
.gh-pad { position: absolute; left: max(14px, env(safe-area-inset-left)); bottom: max(16px, env(safe-area-inset-bottom));
  width: 150px; height: 150px; border-radius: 50%; pointer-events: auto; touch-action: none;
  background: rgba(20, 24, 34, .35); border: 2px solid rgba(255,255,255,.35); }
.gh-pad span { position: absolute; width: 48px; height: 48px; border-radius: 12px;
  background: rgba(255,255,255,.22); color: #fff; font: 700 18px/48px system-ui, sans-serif; text-align: center; }
.gh-pad span.on, .gh-btn.on { background: rgba(255,255,255,.6); color: #111; }
.gh-pad .u { left: 51px; top: 4px; } .gh-pad .d { left: 51px; bottom: 4px; }
.gh-pad .l { left: 4px; top: 51px; } .gh-pad .r { right: 4px; top: 51px; }
.gh-btns { position: absolute; right: max(14px, env(safe-area-inset-right)); bottom: max(16px, env(safe-area-inset-bottom));
  display: grid; grid-template-columns: repeat(3, 58px); gap: 10px; pointer-events: none; direction: rtl; }
.gh-btn { pointer-events: auto; touch-action: none; width: 58px; height: 58px; border-radius: 50%;
  border: 2px solid rgba(255,255,255,.4); background: rgba(20,24,34,.45); color: #fff;
  font: 700 13px system-ui, sans-serif; display: flex; align-items: center; justify-content: center; direction: ltr; }
.gh-mode { position: absolute; left: max(14px, env(safe-area-inset-left)); bottom: calc(max(16px, env(safe-area-inset-bottom)) + 160px);
  pointer-events: auto; border: 1px solid rgba(255,255,255,.4); background: rgba(20,24,34,.55); color: #fff;
  border-radius: 999px; padding: 5px 11px; font: 600 12px system-ui, sans-serif; }
#touchControlsToggle[aria-pressed="true"] { background: rgba(255,255,255,.25); }
@media (max-height: 420px) { .gh-pad { transform: scale(.85); transform-origin: left bottom; }
  .gh-btns { transform: scale(.85); transform-origin: right bottom; } }
`;
    document.head.appendChild(style);
  }

  function buildOverlay() {
    injectStyles();
    const host = document.getElementById("playerWindow") || document.body;
    overlay = document.createElement("div");
    overlay.className = "gh-touch";
    overlay.hidden = true;
    overlay.innerHTML =
      '<button class="gh-mode" type="button"></button>' +
      '<div class="gh-pad"><span class="u">▲</span><span class="r">▶</span><span class="d">▼</span><span class="l">◀</span></div>' +
      '<div class="gh-btns"></div>';
    host.appendChild(overlay);

    setupPad(overlay.querySelector(".gh-pad"));
    overlay.querySelector(".gh-mode").addEventListener("click", () => {
      if (!current) return;
      const next = current.pad === "arrows" ? "wasd" : "arrows";
      releaseAll();
      current.pad = next;
      try { localStorage.setItem("gamehub-touchpad-" + current.game.id, next); } catch (_) {}
      renderMode();
    });
    // Stop taps on the controls from reaching the game or closing anything.
    overlay.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  function renderMode() {
    if (!overlay || !current) return;
    overlay.querySelector(".gh-mode").textContent =
      current.pad === "arrows" ? "D-pad: Arrows (tap for WASD)" : "D-pad: WASD (tap for Arrows)";
  }

  function renderButtons(names) {
    const wrap = overlay.querySelector(".gh-btns");
    wrap.replaceChildren();
    names.forEach((name) => {
      if (!KEYS[name]) return;
      const b = document.createElement("button");
      b.type = "button";
      b.className = "gh-btn";
      b.textContent = LABELS[name] || KEYS[name].key.toUpperCase();
      setupHoldButton(b, () => [name]);
      wrap.appendChild(b);
    });
  }

  const held = new Map(); // key name -> count

  function press(name) {
    const n = held.get(name) || 0;
    held.set(name, n + 1);
    if (n === 0) sendKey(name, "keydown");
  }

  function release(name) {
    const n = held.get(name) || 0;
    if (n <= 1) {
      held.delete(name);
      if (n === 1) sendKey(name, "keyup");
    } else held.set(name, n - 1);
  }

  function releaseAll() {
    for (const name of [...held.keys()]) {
      held.set(name, 1);
      release(name);
    }
    overlay && overlay.querySelectorAll(".on").forEach((el) => el.classList.remove("on"));
  }

  function setupHoldButton(el, getKeys) {
    let active = null;
    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (active) return;
      active = getKeys();
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
      el.classList.add("on");
      active.forEach(press);
      if (navigator.vibrate) try { navigator.vibrate(8); } catch (_) {}
    });
    const end = (e) => {
      if (!active) return;
      e && e.preventDefault();
      active.forEach(release);
      active = null;
      el.classList.remove("on");
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
    el.addEventListener("lostpointercapture", end);
  }

  function setupPad(pad) {
    const spans = [".u", ".r", ".d", ".l"].map((s) => pad.querySelector(s));
    let pointer = null;
    let dirs = [false, false, false, false];

    const apply = (next) => {
      const keys = PADS[(current && current.pad) || "arrows"];
      next.forEach((on, i) => {
        if (on === dirs[i]) return;
        on ? press(keys[i]) : release(keys[i]);
        spans[i].classList.toggle("on", on);
      });
      dirs = next;
    };

    const update = (e) => {
      const r = pad.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2);
      const dy = e.clientY - (r.top + r.height / 2);
      const dead = r.width * 0.14;
      if (Math.hypot(dx, dy) < dead) return apply([false, false, false, false]);
      const a = Math.atan2(dy, dx) * 180 / Math.PI; // 0 = right, 90 = down
      const within = (center) => {
        let d = Math.abs(a - center) % 360;
        if (d > 180) d = 360 - d;
        return d < 67.5;
      };
      apply([within(-90), within(0), within(90), within(180)]);
    };

    pad.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (pointer !== null) return;
      pointer = e.pointerId;
      try { pad.setPointerCapture(e.pointerId); } catch (_) {}
      update(e);
    });
    pad.addEventListener("pointermove", (e) => {
      if (e.pointerId !== pointer) return;
      e.preventDefault();
      update(e);
    });
    const end = (e) => {
      if (e.pointerId !== pointer) return;
      pointer = null;
      apply([false, false, false, false]);
    };
    pad.addEventListener("pointerup", end);
    pad.addEventListener("pointercancel", end);
    pad.addEventListener("lostpointercapture", end);
  }

  function setVisible(visible) {
    if (!overlay) return;
    if (!visible) releaseAll();
    overlay.hidden = !visible;
    if (toggleButton) toggleButton.setAttribute("aria-pressed", String(visible));
    if (current) {
      try { localStorage.setItem("gamehub-touchvis-" + current.game.id, visible ? "1" : "0"); } catch (_) {}
    }
  }

  function ensureToggle() {
    if (toggleButton) return toggleButton;
    const actions = document.querySelector("#playerModal .player-actions");
    if (!actions) return null;
    toggleButton = document.createElement("button");
    toggleButton.id = "touchControlsToggle";
    toggleButton.className = "player-button";
    toggleButton.type = "button";
    toggleButton.title = "On-screen controls";
    toggleButton.setAttribute("aria-label", "Show or hide on-screen controls");
    toggleButton.textContent = "🎮";
    toggleButton.hidden = true;
    toggleButton.addEventListener("click", () => setVisible(overlay.hidden));
    actions.insertBefore(toggleButton, actions.firstChild);
    return toggleButton;
  }

  /* ------------------------- touch -> mouse shim ------------------------ */

  function installMouseShim(doc) {
    if (!doc || doc.__gamehubTouchShim) return;
    doc.__gamehubTouchShim = true;
    const win = doc.defaultView;
    if (!win) return;

    try {
      const style = doc.createElement("style");
      style.textContent = "canvas{touch-action:none;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}";
      (doc.head || doc.documentElement).appendChild(style);
    } catch (_) {}

    let gesture = null;

    const mouse = (type, target, t, buttons, button) => {
      const ev = new win.MouseEvent(type, {
        bubbles: true, cancelable: true, composed: true, view: win,
        clientX: t.clientX, clientY: t.clientY, screenX: t.screenX, screenY: t.screenY,
        button: button || 0, buttons
      });
      target.dispatchEvent(ev);
    };

    // Bubble phase on window: runs after the game's own touch listeners.
    win.addEventListener("touchstart", (e) => {
      if (gesture || e.touches.length !== 1) return;
      if (e.defaultPrevented) return; // the game handles touch already
      const t = e.changedTouches[0];
      const target = e.target;
      if (!target || target.tagName !== "CANVAS") return;
      gesture = { id: t.identifier, target, x: t.clientX, y: t.clientY, moved: false, start: Date.now() };
      e.preventDefault(); // stop scrolling, zooming and the late compatibility mouse events
      mouse("mousemove", target, t, 0);
      mouse("mousedown", target, t, 1);
    }, { passive: false });

    win.addEventListener("touchmove", (e) => {
      if (!gesture) return;
      const t = [...e.changedTouches].find((x) => x.identifier === gesture.id);
      if (!t) return;
      e.preventDefault();
      if (Math.hypot(t.clientX - gesture.x, t.clientY - gesture.y) > 10) gesture.moved = true;
      mouse("mousemove", gesture.target, t, 1);
    }, { passive: false });

    const end = (e) => {
      if (!gesture) return;
      const t = [...e.changedTouches].find((x) => x.identifier === gesture.id);
      if (!t) return;
      e.preventDefault();
      const g = gesture;
      gesture = null;
      mouse("mouseup", g.target, t, 0);
      if (e.type === "touchend" && !g.moved) mouse("click", g.target, t, 0);
    };
    win.addEventListener("touchend", end, { passive: false });
    win.addEventListener("touchcancel", end, { passive: false });
  }

  /* ------------------------------ public API ---------------------------- */

  function parseConfig(game) {
    const cfg = game && game.touchControls;
    if (!cfg) return null;
    if (cfg === true) return { pad: "arrows", buttons: DEFAULT_BUTTONS };
    if (typeof cfg === "string") return { pad: cfg === "wasd" ? "wasd" : "arrows", buttons: DEFAULT_BUTTONS };
    return {
      pad: cfg.pad === "wasd" ? "wasd" : "arrows",
      buttons: Array.isArray(cfg.buttons) && cfg.buttons.length ? cfg.buttons.slice(0, 6) : DEFAULT_BUTTONS
    };
  }

  function attach(game, kind, element) {
    detach();
    if (!isTouchDevice()) return;
    if (!overlay) buildOverlay();
    const toggle = ensureToggle();

    const cfg = parseConfig(game);
    let savedPad = null;
    let savedVis = null;
    try {
      savedPad = localStorage.getItem("gamehub-touchpad-" + game.id);
      savedVis = localStorage.getItem("gamehub-touchvis-" + game.id);
    } catch (_) {}

    current = {
      game,
      kind,
      element,
      pad: savedPad || (cfg && cfg.pad) || "arrows",
      getTarget: () => {
        if (kind === "ruffle") {
          return element.isConnected ? element : null;
        }
        try {
          const doc = element.contentDocument;
          if (!doc || !doc.body) return null;
          const active = doc.activeElement;
          if (active && active !== doc.body && active !== doc.documentElement) return active;
          return doc.querySelector("canvas") || doc.body;
        } catch (_) {
          return null; // cross-origin
        }
      }
    };

    renderButtons((cfg && cfg.buttons) || DEFAULT_BUTTONS);
    renderMode();

    const sameOrigin = kind === "ruffle" || canAccess(element);
    if (toggle) toggle.hidden = !sameOrigin;
    setVisible(sameOrigin && (savedVis ? savedVis === "1" : Boolean(cfg)));

    if (kind === "iframe") {
      const onLoad = () => {
        const ok = canAccess(element);
        if (toggle) toggle.hidden = !ok;
        if (!ok) { overlay.hidden = true; return; }
        if (savedVis === null && cfg) setVisible(true);
        try { installMouseShim(element.contentDocument); } catch (_) {}
        // Some games build their canvas after load.
        setTimeout(() => { try { installMouseShim(element.contentDocument); } catch (_) {} }, 1500);
      };
      element.addEventListener("load", onLoad);
      current.cleanup = () => element.removeEventListener("load", onLoad);
      if (element.contentDocument && element.contentDocument.readyState === "complete" &&
          element.contentDocument.URL !== "about:blank") onLoad();
    }
  }

  function canAccess(frame) {
    try {
      return Boolean(frame.contentDocument && frame.contentDocument.documentElement);
    } catch (_) {
      return false;
    }
  }

  function detach() {
    releaseAll();
    if (current && current.cleanup) current.cleanup();
    current = null;
    if (overlay) overlay.hidden = true;
    if (toggleButton) toggleButton.hidden = true;
  }

  window.GameHubTouch = { attach, detach, isTouchDevice, installMouseShim };
})();
