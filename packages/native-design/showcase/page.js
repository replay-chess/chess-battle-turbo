/* The page works without this file; it adds the board, the switches, the search and the demos. */
{
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const make = (tag, props = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k in el && k !== "style") el[k] = v;
      else el.setAttribute(k, v);
    }
    el.append(...kids);
    return el;
  };
  const data = JSON.parse($("#data").textContent);
  const root = document.documentElement;
  const memory = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* The page may not keep data here. */ } },
  };
  const osDark = matchMedia("(prefers-color-scheme: dark)");
  const osStill = matchMedia("(prefers-reduced-motion: reduce)");
  const isDark = () => (root.dataset.theme ? root.dataset.theme === "dark" : osDark.matches);

  let sayTimer;
  const say = (text) => {
    const el = $("#say");
    el.textContent = text;
    el.dataset.on = "";
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => delete el.dataset.on, 2200);
  };
  const copy = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      say(text.length > 60 ? "Copied" : `Copied ${text}`);
    } catch {
      say("Copying is blocked here. Select the text instead.");
    }
  };

  /* One choice out of a group: arrow keys move, a tap on the chosen one does nothing. */
  const choose = (group, attr, onPick) => {
    const items = $$(`[${attr}]`, group);
    const set = (el, tell = true) => {
      if (el.getAttribute(attr) === "true" && tell) return;
      for (const i of items) {
        i.setAttribute(attr, String(i === el));
        i.tabIndex = i === el ? 0 : -1;
      }
      if (tell) onPick?.(el.dataset.v, el);
    };
    for (const i of items) {
      i.tabIndex = i.getAttribute(attr) === "true" ? 0 : -1;
      i.addEventListener("click", () => set(i));
    }
    if (!items.some((i) => i.tabIndex === 0) && items[0]) items[0].tabIndex = 0;
    group.addEventListener("keydown", (e) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const next = items[(items.indexOf(document.activeElement) + step + items.length) % items.length];
      next.focus();
      set(next);
    });
    return (v) => { const el = items.find((i) => i.dataset.v === v); if (el) set(el, false); };
  };

  /* ---------- Theme ---------- */
  const showTheme = choose($("#theme"), "aria-checked", (v) => { root.dataset.theme = v; memory.set("rc-theme", v); });
  const syncTheme = () => showTheme(isDark() ? "dark" : "light");
  const kept = memory.get("rc-theme");
  if (kept === "light" || kept === "dark") root.dataset.theme = kept;
  syncTheme();
  new MutationObserver(syncTheme).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  osDark.addEventListener("change", syncTheme);

  /* ---------- Sounds ---------- */
  const turns = {};
  /** The next take of a cue. */
  const soundFile = (id) => {
    const files = data.sounds[id];
    turns[id] = ((turns[id] ?? -1) + 1) % files.length;
    return files[turns[id]];
  };
  const playFile = (file, volume = 1) => {
    const a = new Audio(`sounds/${file}.wav`);
    a.volume = volume;
    const started = a.play();
    started?.catch(() => { /* The browser may forbid sound. */ });
    return a;
  };

  /* ---------- Pieces: scaled once from the master to whole device pixels ---------- */
  const masters = {};
  const scaled = new Map();
  const master = (p) => (masters[p] ??= new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = fail;
    img.src = `pieces/${p.toLowerCase()}.png`;
  }));
  const bitmap = (p, px) => {
    const key = `${p}${px}`;
    if (!scaled.has(key)) scaled.set(key, master(p).then((img) => createImageBitmap(img, { resizeWidth: px, resizeHeight: px, resizeQuality: "high" }).catch(() => img)));
    return scaled.get(key);
  };
  const drawPiece = async (canvas, p, css) => {
    const px = Math.max(1, Math.round(css * devicePixelRatio));
    if (canvas.dataset.k === `${p}${px}`) return;
    canvas.dataset.k = `${p}${px}`;
    const b = await bitmap(p, px);
    if (canvas.dataset.k !== `${p}${px}`) return;
    canvas.width = canvas.height = px;
    canvas.getContext("2d").drawImage(b, 0, 0, px, px);
  };
  const fitCell = (el, scale) => {
    const side = el.offsetWidth;
    if (!side) return;
    let c = $("canvas", el);
    if (!c) el.prepend((c = make("canvas")));
    drawPiece(c, el.dataset.piece, side * scale);
  };

  /* ---------- Board ---------- */
  const FILES = "abcdefgh";
  const g = data.geometry;
  const readFen = (fen) => {
    const men = {};
    fen.split(" ")[0].split("/").forEach((row, r) => {
      let f = 0;
      for (const ch of row) {
        if (/\d/.test(ch)) f += Number(ch);
        else men[FILES[f++] + (8 - r)] = (ch === ch.toUpperCase() ? "w" : "b") + ch.toUpperCase();
      }
    });
    return men;
  };
  const badgeEl = (grade) => {
    const b = data.grades[grade];
    if (b?.file) return make("img", { src: `badges/${b.file}.svg`, alt: "" });
    if (b) { const s = make("span", { className: "glyphdisc" }, make("span", { textContent: b.glyph })); s.style.background = `var(--rc-grade-${grade})`; return s; }
    return make("img", { src: `badges/${grade}.svg`, alt: "" });
  };

  class Board {
    constructor(el, onTap) {
      this.el = el;
      this.flip = false;
      this.men = {};
      this.nodes = {};
      el.dataset.boardTheme ||= "graphite";
      this.squares = make("div", { className: "squares" });
      for (let i = 0; i < 64; i++) this.squares.append((((i >> 3) + i) % 2 ? make("i", { "data-dark": "" }) : make("i")));
      this.marks = make("div", { className: "marks" });
      this.coords = make("div");
      this.menLayer = make("div", { className: "men" });
      this.arrows = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      this.arrows.setAttribute("viewBox", "0 0 800 800");
      this.arrows.setAttribute("class", "arrows");
      this.badges = make("div");
      this.hits = make("div", { className: "hits", role: "group", ariaLabel: "Chess board" });
      el.append(this.squares, this.marks, this.coords, this.menLayer, this.arrows, this.badges, this.hits);
      this.cursor = "e4";
      for (const sq of FILES.split("").flatMap((f) => [1, 2, 3, 4, 5, 6, 7, 8].map((r) => f + r))) {
        const b = make("button", { type: "button", "data-sq": sq, tabIndex: -1 });
        this.hits.append(b);
      }
      this.hits.addEventListener("keydown", (e) => {
        const d = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
        if (!d) return;
        e.preventDefault();
        const s = this.flip ? -1 : 1;
        const f = FILES.indexOf(this.cursor[0]) + d[0] * s;
        const r = Number(this.cursor[1]) + d[1] * s;
        if (f < 0 || f > 7 || r < 1 || r > 8) return;
        this.focus(FILES[f] + r);
        this.hit(this.cursor).focus();
      });
      this.hits.addEventListener("focusin", (e) => this.focus(e.target.dataset.sq));
      this.dragging(onTap);
      this.place();
      this.focus("e4");
      new ResizeObserver(() => this.fit()).observe(el.parentElement);
      this.fit();
    }
    hit(sq) { return $(`[data-sq="${sq}"]`, this.hits); }
    focus(sq) { this.hit(this.cursor).tabIndex = -1; this.cursor = sq; this.hit(sq).tabIndex = 0; }
    at(sq) {
      const f = FILES.indexOf(sq[0]);
      const r = 8 - Number(sq[1]);
      return this.flip ? [7 - f, 7 - r] : [f, r];
    }
    put(el, sq) { const [x, y] = this.at(sq); el.style.left = `${x * 12.5}%`; el.style.top = `${y * 12.5}%`; return el; }
    dark(sq) { return (FILES.indexOf(sq[0]) + Number(sq[1])) % 2 === 1; }
    /** Squares end on whole device pixels. */
    fit() {
      this.el.style.width = this.el.style.margin = "";
      const wide = this.el.getBoundingClientRect().width;
      if (!wide) return;
      const side = Math.floor((wide * devicePixelRatio) / 8) / devicePixelRatio;
      const left = parseFloat(getComputedStyle(this.el).marginLeft) + Math.round(((wide - side * 8) / 2) * devicePixelRatio) / devicePixelRatio;
      this.el.style.width = `${side * 8}px`;
      this.el.style.margin = `0 0 0 ${left}px`;
      this.side = side;
      for (const n of Object.values(this.nodes)) this.paint(n);
    }
    paint(n) { if (this.side) drawPiece($("canvas", n), n.dataset.piece, this.side * (this.el.dataset.size === "large" ? g.pieceScaleLarge : g.pieceScale)); }
    place() {
      for (const b of this.hits.children) this.put(b, b.dataset.sq);
      this.coords.replaceChildren();
      for (let i = 0; i < 8; i++) {
        const rank = this.flip ? i + 1 : 8 - i;
        const file = FILES[this.flip ? 7 - i : i];
        const a = make("span", { className: "coord", textContent: String(rank) });
        a.style.cssText = `left:.6%;top:${i * 12.5 + 0.6}%`;
        const b = make("span", { className: "coord", textContent: file });
        b.style.cssText = `right:${(7 - i) * 12.5 + 0.6}%;bottom:.6%`;
        if (i % 2) a.dataset.dark = "";
        if (i % 2 === 0) b.dataset.dark = "";
        this.coords.append(a, b);
      }
    }
    turn() { this.flip = !this.flip; this.place(); this.show({ ...this.state, slide: false }); }
    man(p, sq) {
      const n = make("div", { className: "man", "data-piece": p, "data-side": p[0] }, make("canvas"));
      this.menLayer.append(this.put(n, sq));
      this.paint(n);
      return n;
    }
    /** state: fen, last [from, to], sel, dots, premove, check, high {sq: colour}, arrows, badge [sq, grade], ends, ghost, slide ms */
    show(state) {
      this.state = state;
      const { fen, last, slide = 0 } = state;
      const next = readFen(fen);
      const had = this.nodes;
      const nodes = {};
      const free = { ...had };
      for (const [sq, p] of Object.entries(next)) if (this.men[sq] === p && had[sq]) { nodes[sq] = had[sq]; delete free[sq]; this.put(had[sq], sq); }
      for (const [sq, p] of Object.entries(next)) {
        if (nodes[sq]) continue;
        const from = Object.keys(free).filter((s) => this.men[s] === p || (last && s === last[0] && sq === last[1])).sort((a, b) => (a === last?.[0] ? -1 : b === last?.[0] ? 1 : 0))[0];
        if (!from) { nodes[sq] = this.man(p, sq); continue; }
        const n = free[from];
        delete free[from];
        nodes[sq] = n;
        if (n.dataset.piece !== p) { n.dataset.piece = p; n.dataset.side = p[0]; this.paint(n); }
        const [x0, y0] = this.at(from);
        const [x1, y1] = this.at(sq);
        this.put(n, sq);
        if (slide && !osStill.matches) {
          n.style.zIndex = 2;
          n.animate([{ transform: `translate(${(x0 - x1) * 100}%, ${(y0 - y1) * 100}%)` }, { transform: "none" }], { duration: slide, easing: data.curves.easeOut }).finished.finally(() => { n.style.zIndex = ""; });
        }
      }
      for (const n of Object.values(free)) {
        if (slide && !osStill.matches) n.animate({ opacity: [1, 0] }, { duration: data.motion.captureFade.ms, easing: data.curves.easeOut, fill: "forwards" }).finished.finally(() => n.remove());
        else n.remove();
      }
      this.men = next;
      this.nodes = nodes;

      this.marks.replaceChildren();
      const mark = (sq, cls, style) => { const m = this.put(make("div", { className: cls }), sq); if (this.dark(sq)) m.dataset.dark = ""; if (style) m.style.background = style; this.marks.append(m); return m; };
      if (last) for (const sq of last) mark(sq, "last");
      for (const [sq, c] of Object.entries(state.high ?? {})) mark(sq, "high", `var(--rc-highlight-${c})`);
      if (state.sel) mark(state.sel, "sel");
      for (const sq of state.premove ?? []) mark(sq, "pre");
      if (state.check) {
        const m = mark(state.check, "chk");
        if (slide && !osStill.matches) m.animate({ opacity: [0.4, 1, 0.85] }, { duration: data.motion.checkGlow.ms, easing: data.curves.easeOut });
        m.style.opacity = 0.85;
      }
      for (const sq of state.dots ?? []) mark(sq, next[sq] || sq === state.passant ? "cap" : "dot");
      if (state.ghost) { const n = this.man(state.ghost[0], state.ghost[1]); n.dataset.ghost = ""; this.nodes[`ghost${state.ghost[1]}`] = n; }
      this.drawArrows(state.arrows ?? []);
      this.badges.replaceChildren();
      for (const [sq, name] of [...(state.badge ? [state.badge] : []), ...(state.ends ?? [])]) {
        const [x, y] = this.at(sq);
        const b = make("div", { className: "bdg" }, badgeEl(name));
        const edge = 12.5 * g.badge;
        const over = 12.5 * g.badgeOffset;
        b.style.left = `${Math.min((x + 1) * 12.5 - edge + over, 100 - edge)}%`;
        b.style.top = `${Math.max(y * 12.5 - over, 0)}%`;
        this.badges.append(b);
      }
      const word = { P: "pawn", N: "knight", B: "bishop", R: "rook", Q: "queen", K: "king" };
      for (const b of this.hits.children) { const p = next[b.dataset.sq]; b.setAttribute("aria-label", `${b.dataset.sq}${p ? `, ${p[0] === "w" ? "white" : "black"} ${word[p[1]]}` : ", empty"}`); }
    }
    drawArrows(list) {
      const a = data.arrows;
      const centre = (sq) => { const [x, y] = this.at(sq); return [x * 100 + 50, y * 100 + 50]; };
      this.arrows.innerHTML = list.map(([from, to, colour]) => {
        const [ax, ay] = centre(from);
        const [bx, by] = centre(to);
        const dx = Math.abs(bx - ax);
        const dy = Math.abs(by - ay);
        const bend = (dx === 100 && dy === 200) || (dx === 200 && dy === 100) ? (dx > dy ? [bx, ay] : [ax, by]) : null;
        const [cx, cy] = bend ?? [ax, ay];
        const len = Math.hypot(bx - cx, by - cy);
        const [ux, uy] = [(bx - cx) / len, (by - cy) / len];
        const tip = [bx - ux * a.tipInset, by - uy * a.tipInset];
        const base = [tip[0] - ux * a.headLength, tip[1] - uy * a.headLength];
        const [fx, fy] = [(bend ?? [bx, by])[0] - ax, (bend ?? [bx, by])[1] - ay];
        const fl = Math.hypot(fx, fy);
        const start = [ax + (fx / fl) * a.startInset, ay + (fy / fl) * a.startInset];
        const line = [start, ...(bend ? [bend] : []), base].map((p) => p.join(" ")).join("L");
        const head = [tip, [base[0] - uy * a.headHalfWidth, base[1] + ux * a.headHalfWidth], [base[0] + uy * a.headHalfWidth, base[1] - ux * a.headHalfWidth]].map((p) => p.join(",")).join(" ");
        const pv = colour ? `var(--rc-arrow-${colour})` : null;
        return `<path d="M${line}" fill="none" stroke-width="${a.shaft}" stroke-linecap="round" stroke-linejoin="round" style="stroke:${pv ?? "var(--rc-board-arrow)"};stroke-opacity:${pv ? a.shaftOpacity : 1}"/><polygon points="${head}" style="fill:${pv ?? "var(--rc-board-arrow-head)"};fill-opacity:${pv ? a.headOpacity : 1}"/>`;
      }).join("");
    }
    shake(sq) {
      const n = this.nodes[sq];
      if (!n || osStill.matches) return;
      n.animate({ transform: ["none", "translateX(-4px)", "translateX(4px)", "translateX(-4px)", "translateX(4px)", "none"] }, { duration: data.motion.illegalShake.ms, iterations: 2, easing: data.curves.easeInOut });
    }
    /** A tap on both; a mouse can also drag. */
    dragging(onTap) {
      let from = null;
      let start = null;
      let node = null;
      let moved = false;
      this.hits.addEventListener("pointerdown", (e) => {
        const sq = e.target.closest?.("[data-sq]")?.dataset.sq;
        if (!sq || e.button || e.pointerType !== "mouse") return;
        [from, start, node, moved] = [sq, [e.clientX, e.clientY], this.nodes[sq], false];
      });
      addEventListener("pointermove", (e) => {
        if (!node || !from) return;
        const [dx, dy] = [e.clientX - start[0], e.clientY - start[1]];
        if (!moved && Math.hypot(dx, dy) < g.dragSlop) return;
        if (!moved) { moved = true; onTap?.(from, "lift"); node = this.nodes[from]; if (!node) return; node.dataset.lift = ""; }
        node.style.transform = `translate(${dx}px, ${dy}px) scale(${g.dragScale})`;
      });
      addEventListener("pointerup", (e) => {
        if (moved && node) {
          delete node.dataset.lift;
          node.style.transform = "";
          const sq = document.elementsFromPoint(e.clientX, e.clientY).find((x) => x.dataset?.sq && this.hits.contains(x))?.dataset.sq;
          this.skipClick = true;
          setTimeout(() => { this.skipClick = false; });
          if (sq && sq !== from) onTap?.(sq, "drop");
        }
        from = node = null;
        moved = false;
      });
      this.hits.addEventListener("click", (e) => {
        const sq = e.target.closest("[data-sq]")?.dataset.sq;
        if (!sq || this.skipClick) return;
        this.focus(sq);
        onTap?.(sq, "tap");
      });
    }
    promote(side, sq, done) {
      const [x, y] = this.at(sq);
      const box = make("div", { className: "promo", role: "menu", ariaLabel: "Promote to" });
      const back = make("div", { className: "promo-back" });
      const close = (p) => { box.remove(); back.remove(); done(p); };
      const row = ["Q", "N", "R", "B"].map((p) => {
        const c = make("canvas");
        drawPiece(c, side + p, this.side * g.promotionPieceScale);
        const b = make("button", { type: "button", role: "menuitem", ariaLabel: { Q: "Queen", N: "Knight", R: "Rook", B: "Bishop" }[p] }, c);
        b.onclick = () => close(p.toLowerCase());
        return b;
      });
      const x2 = make("button", { type: "button", className: "x", ariaLabel: "Cancel" });
      x2.innerHTML = '<svg class="i" viewBox="0 0 24 24" stroke-width="2"><use href="#i-x"/></svg>';
      x2.onclick = () => close(null);
      box.append(...(y > 3 ? [x2, ...row.reverse()] : [...row, x2]));
      box.style.left = `${x * 12.5}%`;
      if (y > 3) box.style.bottom = "0"; else box.style.top = "0";
      back.onclick = () => close(null);
      this.el.append(back, box);
      return () => { box.remove(); back.remove(); };
    }
  }

  const cueOf = (m, chess) => (chess.inCheck() ? "check" : m.promotion ? "promote" : /[kq]/.test(m.flags) ? "castle" : /[ce]/.test(m.flags) ? "capture" : "move");
  const kingOf = (chess, side) => chess.board().flat().find((p) => p?.type === "k" && p.color === side)?.square;

  /* ---------- The game on the first screen ---------- */
  {
    const { moves, evals, win, notes } = data.game;
    const fens = [];
    const c = new Chess();
    fens.push(c.fen());
    const info = moves.map(([san]) => { const m = c.move(san); fens.push(c.fen()); return { ...m, cue: cueOf(m, c), check: c.inCheck() ? kingOf(c, c.turn()) : null, mate: c.isCheckmate() }; });
    let ply = 31;
    let own = null;
    let sel = null;
    let sound = true;
    const cue = (id, mine = true) => { if (sound) playFile(soundFile(id), mine ? 0.9 : 0.9 * data.gain); };
    const strip = $("#strip");
    const board = new Board($("#game"), (sq, how) => tap(sq, how));

    moves.forEach(([san, , grade], i) => {
      if (i % 2 === 0) strip.append(make("i", { textContent: `${i / 2 + 1}.` }));
      const b = make("button", { type: "button", ariaLabel: `${san}, ${data.grades[grade].label}` }, make("span", { textContent: san }));
      if (!["book", "good", "excellent", "forced", "best"].includes(grade)) b.append(badgeEl(grade));
      b.onclick = () => go(i + 1);
      strip.append(b);
    });
    const score = (e) => (e.mate !== undefined ? (e.mate === 0 ? "1-0" : `M${Math.abs(e.mate)}`) : `${e.cp > 0 ? "+" : e.cp < 0 ? "−" : ""}${(Math.abs(e.cp) / 100).toFixed(1)}`);
    const draw = (slide = 0) => {
      const chess = own ?? new Chess(fens[ply]);
      const legal = sel ? chess.moves({ square: sel, verbose: true }) : [];
      const pick = sel ? { sel, dots: legal.map((m) => m.to), passant: legal.find((m) => m.flags.includes("e"))?.to } : {};
      const check = chess.inCheck() ? kingOf(chess, chess.turn()) : null;
      if (own) {
        const m = own.history({ verbose: true }).at(-1);
        board.show({ fen: own.fen(), last: m && [m.from, m.to], check, slide, ...pick });
        $("#eval").parentElement.style.opacity = 0.35;
        $("#score").textContent = "";
        $("#grade").replaceChildren();
        $("#note").textContent = own.isCheckmate() ? "Checkmate in your own line." : own.isDraw() ? "A draw in your own line." : "Your own line. Both sides are yours to move.";
        $("#g-next").textContent = "Back to the Game";
        $("#g-next").disabled = false;
      } else {
        const m = info[ply - 1];
        const grade = moves[ply - 1]?.[2];
        const over = m?.mate;
        board.show({ fen: fens[ply], last: m && [m.from, m.to], check: over ? null : check, slide, badge: m && !over && !sel ? [m.to, grade] : null, ends: over ? [[kingOf(chess, "w"), "winner"], [kingOf(chess, "b"), "checkmate_black"]] : null, ...pick });
        $("#eval").parentElement.style.opacity = "";
        $("#eval").style.width = `${over ? 100 : win[ply]}%`;
        $("#score").textContent = score(evals[ply]);
        $("#grade").replaceChildren(...(m ? [badgeEl(grade), make("span", { textContent: `${m.san} · ${data.grades[grade].label}` })] : []));
        $("#note").textContent = over ? "Mate with the last two pieces. Morphy has given up almost everything else." : (notes[ply] ?? (ply === 0 ? "The Opera Game, Paris 1858. Step through it, or play your own moves on the board." : "Play your own move at any point to leave the game."));
        $("#g-next").textContent = ply === moves.length ? "Play It Again" : "Next Move";
      }
      $("#g-back").disabled = !own && ply === 0;
      const chessNow = own ?? chess;
      $("#own-sub").textContent = `${chessNow.turn() === "w" ? "To move" : "White"}`;
      $("#opp-sub").textContent = chessNow.isCheckmate() ? "Checkmate" : chessNow.turn() === "b" ? (chessNow.inCheck() ? "In check, to move" : "To move") : "with Count Isouard";
      const buttons = $$("button", strip);
      buttons.forEach((b, i) => b.setAttribute("aria-current", String(!own && i === ply - 1)));
      const now = buttons[ply - 1];
      strip.scrollTo({ left: now ? now.offsetLeft - strip.offsetLeft - strip.clientWidth / 2 + now.offsetWidth / 2 : 0, behavior: slide && !osStill.matches ? "smooth" : "instant" });
    };
    const go = (to) => {
      const step = to - ply;
      const was = own;
      own = null;
      sel = null;
      ply = to;
      if (step === 1 && !was) { cue(info[ply - 1].cue, ply % 2 === 1); if (info[ply - 1].mate) setTimeout(() => cue("gameEnd"), 380); }
      draw(Math.abs(step) <= 1 || was ? data.motion.pieceSlideReview.ms : 0);
    };
    const move = (from, to, promotion) => {
      const chess = own ?? new Chess(fens[ply]);
      const legal = chess.moves({ square: from, verbose: true }).filter((m) => m.to === to);
      if (!legal.length) return false;
      if (legal[0].promotion && !promotion) { board.promote(legal[0].color, to, (p) => { if (p) move(from, to, p); else { sel = null; draw(); } }); return true; }
      const m = chess.move({ from, to, promotion });
      sel = null;
      if (!own && info[ply]?.san === m.san) { go(ply + 1); return true; }
      own = chess;
      cue(cueOf(m, chess), true);
      draw(data.motion.pieceSlide.ms);
      return true;
    };
    const tap = (sq, how) => {
      const chess = own ?? new Chess(fens[ply]);
      const man = chess.get(sq);
      if (sel && sq !== sel && move(sel, sq)) return;
      if (man && man.color === chess.turn()) { sel = sel === sq && how === "tap" ? null : sq; draw(); return; }
      if (sel && how !== "lift") { board.shake(sel); cue("illegal"); if (how === "drop") return; }
      if (!sel && man && how === "tap") { board.shake(sq); return; }
      sel = null;
      setTimeout(() => draw(), how === "tap" ? 380 : 0);
    };
    $("#g-next").onclick = () => (own ? go(ply) : go(ply === moves.length ? 0 : ply + 1));
    $("#g-back").onclick = () => { if (own) { own.undo(); sel = null; if (!own.history().length) own = null; draw(data.motion.pieceSlideReview.ms); } else go(ply - 1); };
    $("#g-flip").onclick = () => { sel = null; board.turn(); swapPlayers(); draw(); };
    /** The player at the bottom of the board stands under it; the eval bar and the grade stay where they are. */
    const swapPlayers = () => {
      const top = [...$("#opp").children].slice(0, 2);
      const low = [...$("#own").children].slice(0, 2);
      $("#opp").prepend(...low);
      $("#own").prepend(...top);
    };
    $("#g-sound").onclick = (e) => { sound = !sound; const b = e.currentTarget; b.setAttribute("aria-pressed", String(sound)); $("use", b).setAttribute("href", sound ? "#i-volume-2" : "#i-volume-x"); };
    draw();
  }

  /* ---------- Board lab ---------- */
  {
    const el = $("#lab");
    let chess = null;
    let sel = null;
    let scene = "moves";
    let unpick = null;
    const scenes = {
      moves: { fen: "r2q1rk1/pp2bppp/2n1bn2/3p4/3N4/1BN1B3/PPP2PPP/R2Q1RK1 w - - 4 12", sel: "d4", note: "A picked-up piece shows a dot on a free square and four corners on a capture. Try another piece." },
      premove: { fen: "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQK2R b KQkq - 0 5", last: ["d2", "d3"], premove: ["e1", "g1"], ghost: ["wK", "g1"], note: "Both squares turn amber and the piece waits as a ghost with a dashed edge until the opponent has moved." },
      check: { fen: "rnbqk1nr/pppp1ppp/8/4p3/1b1PP3/8/PPP2PPP/RNBQKBNR w KQkq - 1 3", last: ["f8", "b4"], check: "e1", note: "A red glow under the king that fades in once, together with the check sound." },
      explain: { fen: "r1bqk2r/pppp1ppp/2n2n2/4p1N1/2B1P3/8/PPPP1PPP/RNBQK2R b KQkq - 5 4", last: ["f3", "g5"], high: { f7: "red", c4: "green", g5: "green" }, arrows: [["c4", "f7", "pv1"], ["g5", "f7", "pv1"]], badge: ["g5", "book"], note: "The coach colours squares and draws arrows. A knight's arrow bends, long leg first. Grades appear only after a game." },
      lines: { fen: "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3", last: ["b8", "c6"], arrows: [["f1", "b5", "pv1"], ["f1", "c4", "pv2"], ["d2", "d4", "pv3"]], note: "Each engine line has a colour of its own: half transparent shafts, stronger heads." },
      promote: { fen: "6k1/1P3ppp/8/8/8/8/5PPP/6K1 w - - 0 1", promote: ["b7", "b8"], note: "The picker opens over the file, with the queen first. The board behind it dims." },
      over: { fen: "4kb1r/p2rqppp/5n2/1B2p1B1/4P3/1Q6/PPP2PPP/2K4R b k - 1 0", mate: true, note: "Badges on both kings tell the result at a glance: the winner, and how it ended." },
    };
    const board = new Board(el, (sq, how) => tap(sq, how));
    const draw = (slide = 0) => {
      const s = scenes[scene];
      if (chess) {
        const legal = sel ? chess.moves({ square: sel, verbose: true }) : [];
        const m = chess.history({ verbose: true }).at(-1);
        board.show({ fen: chess.fen(), last: m && [m.from, m.to], sel, dots: legal.map((x) => x.to), check: chess.inCheck() ? kingOf(chess, chess.turn()) : null, slide });
      } else if (s.mate) board.show({ fen: "1n1Rkb1r/p4ppp/4q3/4p1B1/4P3/8/PPP2PPP/2K5 b k - 1 17", last: ["d1", "d8"], ends: [["c1", "winner"], ["e8", "checkmate_black"]] });
      else board.show(s);
    };
    const open = (id) => {
      unpick?.();
      unpick = null;
      scene = id;
      const s = scenes[id];
      chess = id === "moves" ? new Chess(s.fen) : null;
      sel = id === "moves" ? s.sel : null;
      $("#scene-note").textContent = s.note;
      draw();
      if (s.promote) unpick = board.promote("w", s.promote[1], (p) => { unpick = null; if (p) { playFile(soundFile("promote"), 0.9); board.show({ fen: `1${p.toUpperCase()}4k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1`, last: s.promote, check: p === "q" || p === "r" ? "g8" : null, slide: data.motion.pieceSlide.ms }); } });
    };
    const tap = (sq, how) => {
      if (!chess) return;
      const legal = sel ? chess.moves({ square: sel, verbose: true }).filter((m) => m.to === sq) : [];
      if (legal.length) { const m = chess.move({ from: sel, to: sq, promotion: "q" }); sel = null; playFile(soundFile(cueOf(m, chess)), 0.9); draw(data.motion.pieceSlide.ms); return; }
      const man = chess.get(sq);
      sel = man && man.color === chess.turn() && !(sel === sq && how === "tap") ? sq : null;
      draw();
    };
    choose($("#scenes"), "aria-checked", open);
    choose($("#themes"), "aria-checked", (v) => { el.dataset.boardTheme = v; });
    for (const group of $$("[data-opt]")) choose(group, "aria-checked", (v) => { el.dataset[group.dataset.opt] = v; board.fit(); });
    open("moves");
  }

  /* ---------- Pieces outside the boards ---------- */
  const singles = () => {
    for (const c of $$(".cell[data-piece]")) {
      c.dataset.side = c.dataset.piece[0];
      fitCell(c, g.pieceScale);
      if (c.dataset.badge && !$(".sq", c)) c.append(make("img", { className: "sq", src: `badges/${c.dataset.badge}.svg`, alt: "" }));
    }
    for (const c of $$(".cellpiece")) { c.dataset.side = c.dataset.piece[0]; fitCell(c, g.pieceScale); }
    for (const m of $$(".mini")) mini(m);
  };
  const mini = async (el) => {
    const css = Number(el.dataset.size);
    const side = Math.floor((css * devicePixelRatio) / 8);
    const c = $("canvas", el) ?? el.appendChild(make("canvas", { role: "img", ariaLabel: "Small board" }));
    if (!el.offsetWidth) return;
    const style = getComputedStyle(el);
    const colour = (n) => style.getPropertyValue(n);
    const px = Math.round(side * g.pieceScaleMini);
    const men = readFen(el.dataset.fen);
    const maps = Object.fromEntries(await Promise.all([...new Set(Object.values(men))].map(async (p) => [p, await bitmap(p, px)])));
    c.width = c.height = side * 8;
    c.style.width = c.style.height = `${(side * 8) / devicePixelRatio}px`;
    const x = c.getContext("2d");
    for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
      const sq = FILES[f] + (8 - r);
      x.fillStyle = colour((r + f) % 2 ? "--rc-board-mini-dark" : "--rc-board-mini-light");
      x.fillRect(f * side, r * side, side, side);
      if (el.dataset.last.includes(sq)) { x.fillStyle = colour("--rc-board-mini-last-move"); x.fillRect(f * side, r * side, side, side); }
      if (men[sq]) x.drawImage(maps[men[sq]], f * side + Math.round((side - px) / 2), r * side + Math.round((side - px) / 2), px, px);
    }
  };
  singles();
  let sizing;
  addEventListener("resize", () => { clearTimeout(sizing); sizing = setTimeout(singles, 120); });
  new MutationObserver(singles).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  osDark.addEventListener("change", singles);

  /* ---------- Icons ---------- */
  {
    const grid = $("#icon-grid");
    const tiles = $$(".ic", grid);
    const zoom = $("#icon-zoom");
    const calls = Object.fromEntries(data.calls.filter((c) => c[0] === "Icons").map((c) => [c[1], c]));
    const strokes = { light: 1.5, row: 1.75, regular: 2, bold: 2.5 };
    const svg = (file, size, w) => `<svg class="i" width="${size}" height="${size}" stroke-width="${w}" aria-hidden="true"><use href="#i-${file}"/></svg>`;
    const lines = Array.from({ length: 25 }, (_, i) => `M${i} 0V24M0 ${i}H24`).join("");
    let name = "puzzles";
    const show = (weight) => {
      const [file, area, usage, weights] = data.icons[name];
      const w = weights.includes(weight) ? weight : weights[0];
      zoom.innerHTML = `<div class="zoombox"><svg class="i" viewBox="0 0 24 24" stroke-width="${strokes[w]}" aria-hidden="true"><path class="gridlines" d="${lines}"/><use href="#i-${file}"/></svg></div><h3>${name}</h3><p></p><div class="atsizes">${[16, 20, 24].map((s) => `<span>${svg(file, s, strokes[w])}${s}</span>`).join("")}</div>${weights.length > 1 ? `<div class="c-seg" role="radiogroup" aria-label="Weight">${weights.map((x) => `<button type="button" role="radio" aria-checked="${x === w}" data-v="${x}" class="rc-type-ui">${x} ${strokes[x]}</button>`).join("")}</div>` : ""}<div class="copies atcopies"></div>`;
      $("p", zoom).textContent = `${usage.replace(/\.$/, "")}. Area: ${area}. Picture: ${file}.`;
      const seg = $(".c-seg", zoom);
      if (seg) choose(seg, "aria-checked", show);
      const [, , , , swift, kotlin] = calls[name];
      $(".copies", zoom).append(...[["Swift", swift], ["Kotlin", kotlin]].map(([l, code]) => { const b = make("button", { type: "button", className: "copy" }, make("small", { textContent: l }), code); b.onclick = () => copy(code); return b; }));
      for (const t of tiles) t.setAttribute("aria-pressed", String(t.dataset.n === name));
    };
    grid.addEventListener("click", (e) => { const t = e.target.closest(".ic"); if (t) { name = t.dataset.n; show(); } });
    const filter = () => {
      const q = $("#icon-q").value.trim().toLowerCase();
      let n = 0;
      for (const t of tiles) { t.hidden = q !== "" && !q.split(/\s+/).every((w) => t.dataset.s.includes(w)); n += t.hidden ? 0 : 1; }
      $("#icon-count").textContent = n ? `${n} of ${tiles.length}` : "No icon has that name or use.";
    };
    $("#icon-q").addEventListener("input", filter);
    filter();
    show();
  }

  /* ---------- Components answer to a press ---------- */
  for (const p of $$(".phone")) {
    for (const group of $$("[data-single]", p)) choose(group, "aria-pressed");
    for (const group of $$('[role="radiogroup"]', p)) choose(group, "aria-checked");
    for (const group of $$('[role="tablist"]', p)) choose(group, "aria-selected", (_, el) => el.scrollIntoView({ block: "nearest", inline: "nearest" }));
    for (const s of $$('[role="switch"]', p)) s.onclick = () => s.setAttribute("aria-checked", String(s.getAttribute("aria-checked") !== "true"));
    for (const s of $$(".c-slider input", p)) s.oninput = () => { s.style.setProperty("--v", `${s.value}%`); s.previousElementSibling.textContent = s.value; };
    for (const s of $$("[data-sheet]", p)) s.onclick = (e) => { const b = e.target.closest("button, .c-scrim"); if (b) s.dataset.sheet = b.classList.contains("c-stage-open") ? "open" : "closed"; };
  }

  /* ---------- 3D art ---------- */
  const viewer = $("#viewer");
  for (const a of $$(".pairart > div")) a.addEventListener("click", () => {
    const close = make("button", { type: "button", className: "c-icon", ariaLabel: "Close" });
    close.innerHTML = '<svg class="i" width="20" height="20" stroke-width="2"><use href="#i-x"/></svg>';
    close.onclick = () => viewer.close();
    viewer.replaceChildren(make("div", { className: a.className }, make("img", { src: $("img", a).src, alt: $("img", a).alt }), close));
    viewer.showModal();
  });
  viewer.addEventListener("click", (e) => { if (e.target === viewer) viewer.close(); });

  /* ---------- Motion ---------- */
  {
    let speed = 1;
    let reduced = osStill.matches;
    const reduce = $("#m-reduce");
    reduce.setAttribute("aria-checked", String(reduced));
    reduce.onclick = () => { reduced = !reduced; reduce.setAttribute("aria-checked", String(reduced)); };
    choose($("#m-speed"), "aria-checked", (v) => { speed = Number(v); });
    const from = (m) => { const f = m.from ?? {}; const move = `translate(${f.x ?? 0}px, ${f.y ?? 0}px) scale(${f.scale ?? 1})`; return [{ opacity: f.opacity ?? 1, transform: move }, { opacity: 1, transform: "none" }]; };
    const glow = "var(--rc-accent-glow)";
    const special = {
      press: (el, m) => [[el, [{ background: "var(--rc-accent)" }, { background: "var(--rc-accent-pressed)" }]], [el, [{ background: "var(--rc-accent-pressed)" }, { background: "var(--rc-accent)" }], { delay: m.ms + 350 }]],
      sheet: (el) => [[el, { translate: ["0 100%", "0 0"] }]],
      spin: (el) => [[el, { rotate: ["0deg", "360deg"] }, { iterations: 3 }]],
      shimmer: (el) => $$("i", el).map((i) => [i, { translate: ["-100% 0", "100% 0"] }, { iterations: 2, pseudoElement: "::after" }]),
      pulse: (el) => [[el, { opacity: [1, 0.25, 1] }, { iterations: 3 }]],
      glow: (el) => [[el, { boxShadow: [`0 0 0 0 ${glow}`, `0 0 0 6px ${glow}`, `0 0 0 0 ${glow}`] }, { iterations: 2 }]],
      routeProgress: (el) => [[el, [{ width: "0%", offset: 0 }, { width: "82%", offset: 0.7 }, { width: "100%", offset: 1 }]]],
      progress: (el) => [[el, { width: ["28%", "64%"] }]],
      disclosure: (el) => [[el, { rotate: ["0deg", "180deg"] }]],
      countdownBeat: (el) => [[el, { scale: [1, 1.08, 1] }, { iterations: 5 }]],
      countdownRing: (el) => [1, 2, 3, 4, 5].map((i) => [el, { strokeDashoffset: [(i - 1) * 20, i * 20] }, { delay: (i - 1) * 1000, fill: "forwards" }]),
      evalBar: (el) => [[el, { width: ["38%", "81%"] }]],
      star: (el, m) => $$("svg", el).map((s, i) => [s, from(m), { delay: i * m.staggerMs, fill: "backwards" }]),
      toastTimer: (el) => [[el, { transform: ["scaleX(1)", "scaleX(0)"] }]],
      captureFade: (el) => [[el, { opacity: [1, 0] }]],
      checkGlow: (el) => [[el, { opacity: [0.4, 1, 0.85] }]],
      illegalShake: (el) => [[el, { transform: ["none", "translateX(-4px)", "translateX(4px)", "translateX(-4px)", "translateX(4px)", "none"] }, { iterations: 2 }]],
      dragLift: (el) => [[el, { scale: [1, 1.06] }]],
    };
    for (const n of ["pieceSlide", "pieceSlideFast", "pieceSlideReview"]) special[n] = (el) => [[el, { transform: ["none", "translateX(300%)"] }]];
    const play = (tile) => {
      const name = tile.dataset.m;
      const m = data.motion[name];
      const el = $(".actor", tile);
      for (const a of tile.getAnimations({ subtree: true })) a.cancel();
      const hold = 900;
      if (reduced && (m.reduced === "still" || m.reduced === "hidden")) { if (m.reduced === "hidden") el.animate({ opacity: [0, 0] }, { duration: hold }); return; }
      if (name === "switchThumb") {
        el.style.transition = "";
        el.classList.remove("solo");
        el.style.setProperty("--rc-motion-switch-thumb", reduced ? "0ms" : `${m.ms / speed}ms`);
        el.dataset.on = String(el.dataset.on !== "true");
        return;
      }
      if (name === "clockColor") {
        const states = ["running", "warn", "bad"];
        el.style.transition = reduced ? "none" : `background-color ${m.ms / speed}ms ${data.curves[m.curve]}, color ${m.ms / speed}ms, border-color ${m.ms / speed}ms`;
        states.concat("running").forEach((s, i) => setTimeout(() => { el.dataset.state = s; el.textContent = { running: "1:00", warn: "0:59", bad: "0:19" }[s]; }, i * 900));
        return;
      }
      const plain = [[el, from(m)]];
      const list = reduced && m.reduced === "fade" ? [[el, { opacity: [0, 1] }, {}, 150]] : (special[name]?.(el, m) ?? plain);
      for (const [node, frames, options = {}, ms] of list) {
        const base = reduced && m.reduced === "instant" ? 1 : (ms ?? m.ms) / speed;
        const a = node.animate(frames, { duration: base, easing: ms ? "linear" : data.curves[m.curve], fill: "forwards", ...options, delay: (options.delay ?? 0) / speed });
        a.finished.then(() => setTimeout(() => a.cancel(), hold)).catch(() => { /* Played again. */ });
      }
    };
    $("#moves").addEventListener("click", (e) => { const t = e.target.closest(".mo"); if (t) play(t); });
    $("#m-all").onclick = () => $$(".mo").forEach((t, i) => setTimeout(() => play(t), i * 90));
  }

  /* ---------- Sound list ---------- */
  {
    const soft = $("#s-gain");
    soft.onclick = () => soft.setAttribute("aria-checked", String(soft.getAttribute("aria-checked") !== "true"));
    let now = null;
    for (const b of $$(".snd")) {
      const files = b.dataset.files.split(" ");
      let turn = -1;
      b.onclick = () => {
        now?.pause();
        for (const o of $$(".snd[data-on]")) delete o.dataset.on;
        turn = (turn + 1) % files.length;
        const a = (now = playFile(files[turn], soft.getAttribute("aria-checked") === "true" ? data.gain : 1));
        b.dataset.on = "";
        a.onended = () => delete b.dataset.on;
        a.onerror = () => { delete b.dataset.on; say("This sound could not be played."); };
      };
    }
  }

  /* ---------- Calls ---------- */
  {
    const box = $("#calls");
    const input = $("#call-q");
    let group = data.calls[0][0];
    const draw = () => {
      const q = input.value.trim().toLowerCase();
      const words = q.split(/\s+/);
      const list = data.calls.filter((c) => (q ? words.every((w) => c.join(" ").toLowerCase().includes(w)) : c[0] === group));
      $("#call-count").textContent = q ? `${list.length} in all kinds` : `${list.length} of ${data.calls.length}`;
      $("#call-groups").style.opacity = q ? 0.5 : "";
      box.replaceChildren(...list.map(([, name, value, use, swift, kotlin]) => make("div", { className: "call" }, make("div", {}, make("b", { textContent: name }), make("span", { className: "val", textContent: value }), make("br"), use), ...[["Swift", swift], ["Kotlin", kotlin]].map(([l, code]) => { const b = make("button", { type: "button", title: "Copy" }, make("small", { textContent: l }), code); b.onclick = () => copy(code); return b; }))));
      if (!list.length) box.append(make("p", { className: "none", textContent: "No token has that name or use." }));
    };
    choose($("#call-groups"), "aria-checked", (v) => { group = v; input.value = ""; draw(); });
    input.addEventListener("input", draw);
    draw();
    for (const b of $$("[data-copy-block]")) b.onclick = () => copy($("code", b.closest(".code")).textContent);
  }

  /* ---------- Where am I ---------- */
  {
    const links = $$("#nav a");
    const seen = new Map();
    const watch = new IntersectionObserver((list) => {
      for (const e of list) seen.set(e.target.id, e.isIntersecting);
      const now = links.find((a) => seen.get(a.hash.slice(1)));
      for (const a of links) a.setAttribute("aria-current", String(a === now));
      if (now && innerWidth > 899) now.parentElement.scrollTo({ left: now.offsetLeft - now.parentElement.clientWidth / 2, behavior: "smooth" });
    }, { root: document, rootMargin: "-20% 0px -70% 0px" }); // Without a root the margin is ignored in a frame of another site.
    for (const a of links) watch.observe($(a.hash));
  }
}
