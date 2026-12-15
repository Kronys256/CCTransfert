"use strict";
// CCTransfert — interface locale. Aucune dépendance, aucun appel vers l'extérieur.
// Tout texte venant des sessions est inséré avec textContent (jamais en HTML).

// -- jeton d'accès (transmis dans le fragment #t=… de l'URL) -------------------------
// Fichier à ouvrir directement (CCTransfert gui fichier.CCTransfert, ou double-clic).
const OPEN_PATH = new URLSearchParams(location.hash.slice(1)).get("open");
// Identifiant de cette fenêtre : le serveur s'arrête quand la dernière fenêtre se ferme.
const PAGE_ID = Math.random().toString(36).slice(2) + Date.now().toString(36);

const TOKEN = (() => {
  const m = location.hash.match(/t=([\w-]+)/);
  if (m) {
    try { sessionStorage.setItem("cct-token", m[1]); } catch (e) { /* stockage indisponible */ }
    history.replaceState(null, "", location.pathname);
    return m[1];
  }
  try { return sessionStorage.getItem("cct-token"); } catch (e) { return null; }
})();

const state = {
  info: null,
  sessions: [],
  selected: null,
  details: {},
  project: null,
  search: "",
  forceRunning: false,
  multi: new Set(), // sessions cochées : dès qu'il y en a une, le panneau passe en sélection multiple
  queue: [], // fichiers à importer ensuite : {file} (déposé) ou {path} (sur le disque)
  bundle: null,
  imp: null,
  doctor: null,
};

const KIND = {
  transcript: ["transcript", "transcripts"], subagent: ["sous-agent", "sous-agents"],
  "session-dir": ["fichier de session", "fichiers de session"], "file-history": ["sauvegarde du rewind", "sauvegardes du rewind"],
  plan: ["plan", "plans"], task: ["tâche", "tâches"], todo: ["todo", "todos"],
  memory: ["fichier de mémoire", "fichiers de mémoire"], history: ["historique des prompts", "historique des prompts"],
};
const kindLabel = (k, n) => (KIND[k] ? KIND[k][n > 1 ? 1 : 0] : k);

// -- outils DOM -----------------------------------------------------------------
const $ = (s, root = document) => root.querySelector(s);

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (["value", "checked", "disabled", "title", "type", "placeholder", "spellcheck"].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

function fmtSize(n) {
  if (n == null) return "—";
  const u = ["o", "Ko", "Mo", "Go"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i === 0 ? String(n) : n.toFixed(1).replace(".", ",")) + " " + u[i];
}

function fmtDate(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  return isNaN(d) ? iso : d.toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" });
}

function relTime(iso) {
  if (!iso) return "";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "à l'instant";
  if (s < 3600) return `il y a ${Math.floor(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.floor(s / 3600)} h`;
  if (s < 172800) return "hier";
  if (s < 30 * 86400) return `il y a ${Math.floor(s / 86400)} j`;
  return new Date(iso).toLocaleDateString("fr-FR");
}

function basename(p) {
  if (!p) return "";
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : p;
}

function tilde(p) {
  const home = state.info && state.info.home;
  if (p && home && (p === home || p.startsWith(home + state.info.sep))) return "~" + p.slice(home.length);
  return p || "";
}

function toast(msg, error = false) {
  const t = h("div", { class: "toast" + (error ? " error" : "") }, msg);
  $("#toasts").append(t);
  setTimeout(() => t.remove(), error ? 7000 : 3200);
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copié dans le presse-papiers");
  } catch (e) {
    toast("Copie impossible : sélectionnez le texte à la main", true);
  }
}

function copyBtn(text, label = "copier") {
  return h("button", { class: "copy", type: "button", title: "Copier", onclick: () => copy(text) }, label);
}

async function busy(btn, fn) {
  const old = Array.from(btn.childNodes);
  btn.disabled = true;
  clear(btn).append(h("span", { class: "spinner" }), " ", old.map((n) => n.textContent).join(""));
  try {
    return await fn();
  } finally {
    btn.disabled = false;
    clear(btn).append(...old);
  }
}

// -- API ---------------------------------------------------------------------------
async function api(path, { method = "GET", body, raw, headers = {} } = {}) {
  const opt = { method, headers: Object.assign({ "X-CCT-Token": TOKEN }, headers) };
  if (raw !== undefined) opt.body = raw;
  else if (body !== undefined) {
    opt.body = JSON.stringify(body);
    opt.headers["Content-Type"] = "application/json";
  }
  let r;
  try {
    r = await fetch(path, opt);
  } catch (e) {
    $("#offline").hidden = false;
    throw new Error("serveur injoignable");
  }
  let data = {};
  try { data = await r.json(); } catch (e) { /* réponse vide */ }
  if (!r.ok) {
    const err = new Error(data.error || r.statusText);
    err.code = data.code;
    err.status = r.status;
    err.data = data;
    throw err;
  }
  return data;
}

// -- fenêtres modales -------------------------------------------------------------
function confirmModal({ title, body, ok = "Confirmer", cancel = "Annuler", danger = false }) {
  const dlg = $("#confirm");
  $("#confirm-title").textContent = title;
  const b = clear($("#confirm-body"));
  b.append(...(Array.isArray(body) ? body : [body]).map((x) => (x instanceof Node ? x : h("p", {}, x))));
  const yes = $("#confirm-yes");
  yes.textContent = ok;
  yes.className = "btn " + (danger ? "danger" : "primary");
  $("#confirm-no").textContent = cancel;
  dlg.returnValue = "";
  dlg.showModal();
  return new Promise((resolve) => {
    dlg.addEventListener("close", () => resolve(dlg.returnValue === "yes"), { once: true });
  });
}

const picker = { mode: "dir", path: "", resolve: null };

function pickPath({ mode = "dir", start = "", title } = {}) {
  picker.mode = mode;
  $("#picker-title").textContent = title || (mode === "dir" ? "Choisir un dossier" : "Choisir un fichier .CCTransfert");
  $("#picker-ok").hidden = mode !== "dir";
  $("#picker-hint").textContent = mode === "dir"
    ? "Vous pouvez aussi taper un chemin qui n'existe pas encore."
    : "Cliquez sur un fichier .CCTransfert.";
  const native = state.info && state.info.native_picker;
  const nb = $("#picker-native");
  nb.hidden = !native;
  nb.disabled = false;
  nb.textContent = native === "Explorateur Windows" ? "Ouvrir l'Explorateur Windows…" : "Ouvrir le sélecteur du système…";
  nb.title = native ? "Choisir avec la fenêtre habituelle du système (" + native + ")" : "";
  nb.onclick = async () => {
    nb.disabled = true;
    const label = nb.textContent;
    nb.textContent = "Fenêtre ouverte…";
    try {
      const r = await api("/api/native-pick", { method: "POST",
        body: { mode, start: $("#picker-path").value.trim() || picker.path, title: $("#picker-title").textContent } });
      if (r.path) { pickerDone(r.path); return; }
    } catch (e) {
      toast(e.message, true);
    }
    nb.textContent = label;
    nb.disabled = false;
  };
  const dlg = $("#picker");
  dlg.returnValue = "";
  dlg.showModal();
  browse(start);
  return new Promise((resolve) => {
    picker.resolve = resolve;
    dlg.addEventListener("close", () => {
      if (picker.resolve) { picker.resolve(null); picker.resolve = null; }
    }, { once: true });
  });
}

function pickerDone(value) {
  const r = picker.resolve;
  picker.resolve = null;
  $("#picker").close();
  if (r) r(value);
}

async function browse(path) {
  let data;
  try {
    data = await api("/api/fs?" + new URLSearchParams({ path: path || "", files: picker.mode === "file" ? "1" : "0" }));
  } catch (e) {
    toast(e.message, true);
    return;
  }
  picker.path = data.path;
  $("#picker-path").value = data.path;
  $("#picker-up").disabled = !data.parent;
  $("#picker-up").onclick = () => browse(data.parent);
  const sc = clear($("#picker-shortcuts"));
  for (const s of data.shortcuts) sc.append(h("button", { type: "button", onclick: () => browse(s.path), title: s.path }, s.label));
  const ul = clear($("#picker-entries"));
  if (!data.entries.length) ul.append(h("li", { class: "empty" }, picker.mode === "dir" ? "Aucun sous-dossier" : "Aucun dossier ni fichier .CCTransfert"));
  for (const e of data.entries) {
    if (e.dir) {
      ul.append(h("li", {}, h("button", { type: "button", ondblclick: () => browse(e.path), onclick: () => browse(e.path) },
        h("span", { class: "ico" }, "▸"), e.name)));
    } else {
      ul.append(h("li", {}, h("button", { type: "button", class: "file", onclick: () => pickerDone(e.path) },
        h("span", { class: "ico" }, "◆"), e.name, h("span", { class: "sz" }, fmtSize(e.size)))));
    }
  }
}

// -- onglets ------------------------------------------------------------------------
function showTab(name) {
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
  document.querySelectorAll(".tabpanel").forEach((p) => p.classList.toggle("active", p.id === "tab-" + name));
  if (name === "history") loadJournals();
  if (name === "doctor" && !state.doctor) loadDoctor();
  if (name === "settings") loadSettings();
}

// ===================================================================================
// Exporter
// ===================================================================================
async function loadSessions() {
  try {
    const d = await api("/api/sessions");
    state.sessions = d.sessions;
  } catch (e) {
    clear($("#session-list")).append(h("div", { class: "empty" }, "Erreur : " + e.message));
    return;
  }
  if (state.project === null) {
    // Par défaut : le projet du dossier où l'interface a été lancée, s'il a des sessions.
    const cwd = state.info && state.info.cwd;
    state.project = cwd && state.sessions.some((s) => s.root === cwd) ? cwd : "";
  }
  const ids = new Set(state.sessions.map((s) => s.id));
  const hadMulti = state.multi.size > 0;
  state.multi.forEach((id) => { if (!ids.has(id)) state.multi.delete(id); });  // sessions disparues
  renderProjectSelect();
  renderList();
  if (hadMulti && !state.multi.size) afterSelectionChange();
  if (state.selected && !state.sessions.some((s) => s.id === state.selected)) {
    state.selected = null;
    renderEmptyDetail();
  }
}

function projects() {
  const map = new Map();
  for (const s of state.sessions) {
    const k = s.root || "?";
    const p = map.get(k) || { root: k, count: 0, last: s.last };
    p.count++;
    if (s.last > p.last) p.last = s.last;
    map.set(k, p);
  }
  return Array.from(map.values()).sort((a, b) => (a.last < b.last ? 1 : -1));
}

function renderProjectSelect() {
  const sel = clear($("#project"));
  sel.append(h("option", { value: "" }, `Tous les projets (${state.sessions.length})`));
  for (const p of projects()) {
    sel.append(h("option", { value: p.root, title: p.root }, `${basename(p.root) || p.root} — ${p.count}`));
  }
  sel.value = state.project || "";
}

function filtered() {
  const q = state.search.trim().toLowerCase();
  return state.sessions.filter((s) => {
    if (state.project && s.root !== state.project) return false;
    if (!q) return true;
    return [s.title, s.first_prompt, s.id, s.root].some((x) => x && x.toLowerCase().includes(q));
  });
}

function sessionRow(s) {
  const badges = [];
  if (s.running) badges.push(h("span", { class: "badge run", title: "Session en cours d'exécution (PID " + s.pid + ")" }, "en cours"));
  if (s.sdk) badges.push(h("span", { class: "badge", title: "Créée par claude -p ou le SDK : absente du picker claude -r" }, "-p"));
  const meta = [relTime(s.last), fmtSize(s.size), s.short];
  if (!state.project) meta.unshift(basename(s.root) || "?");
  const multi = state.multi;
  const checked = multi.has(s.id);
  // La case coche ou décoche ; le reste de la ligne ouvre la session, ou la coche s'il y a déjà une sélection.
  return h("button", {
    class: "session-row" + ((multi.size ? checked : s.id === state.selected) ? " selected" : ""),
    type: "button",
    dataset: { id: s.id },
    onclick: () => (multi.size ? toggleMulti(s.id) : selectSession(s.id)),
    title: s.first_prompt || s.title,
  },
  h("span", { class: "tick" + (checked ? " on" : ""), role: "checkbox", "aria-checked": String(checked),
    title: checked ? "Décocher" : "Cocher pour exporter ou dupliquer plusieurs sessions",
    onclick: (e) => { e.stopPropagation(); toggleMulti(s.id); } }, checked ? "✓" : ""),
  h("span", { class: "row-body" },
    h("div", { class: "t" }, h("span", { class: "title" }, s.title), badges),
    h("div", { class: "m" }, meta.join(" · "))));
}

function renderList() {
  const list = clear($("#session-list"));
  const items = filtered();
  if (!items.length) {
    list.append(h("div", { class: "empty" }, state.sessions.length ? "Aucune session ne correspond." : "Aucune session sur cette machine."));
  } else if (!state.project && !state.search) {
    // Regroupement par projet, du plus récemment actif au plus ancien.
    for (const p of projects()) {
      const group = items.filter((s) => (s.root || "?") === p.root);
      if (!group.length) continue;
      list.append(h("div", { class: "group-head" }, h("span", {}, basename(p.root) || "?"), h("span", { class: "path" }, tilde(p.root))));
      group.forEach((s) => list.append(sessionRow(s)));
    }
  } else {
    items.forEach((s) => list.append(sessionRow(s)));
  }
  const foot = clear($("#list-foot"));
  const n = state.multi.size;
  const allChecked = items.length > 0 && items.every((s) => state.multi.has(s.id));
  foot.append(
    h("button", { class: "btn small", type: "button", disabled: !items.length || allChecked,
      onclick: () => { items.forEach((s) => state.multi.add(s.id)); afterSelectionChange(); } }, "Tout cocher"),
    h("button", { class: "btn small", type: "button", disabled: !n, onclick: () => { state.multi.clear(); afterSelectionChange(); } },
      n ? `Tout décocher (${n})` : "Tout décocher"),
    h("span", { class: "grow" }),
    h("span", {}, `${items.length} session${items.length > 1 ? "s" : ""}`),
    h("button", { class: "copy", type: "button", onclick: () => loadSessions().then(() => toast("Liste actualisée")) }, "actualiser"));
}

function afterSelectionChange() {
  state.forceRunning = false;
  renderList();
  if (state.multi.size) renderMulti();
  else if (state.selected) selectSession(state.selected);
  else renderEmptyDetail();
}

function toggleMulti(id) {
  if (state.multi.has(id)) state.multi.delete(id);
  else state.multi.add(id);
  afterSelectionChange();
}

function renderEmptyDetail() {
  clear($("#detail")).append(h("div", { class: "empty big" },
    h("div", { class: "empty-icon" }, "⇢"),
    h("p", {}, "Choisissez une session à exporter."),
    h("p", { class: "muted" }, "Elle sera enregistrée dans un fichier .CCTransfert à copier sur l'autre machine (clé USB, scp, cloud…)."),
    h("p", { class: "muted" }, "Pour en exporter ou en dupliquer plusieurs d'un coup, cochez leurs cases.")));
}

async function selectSession(id) {
  state.selected = id;
  state.forceRunning = false;
  document.querySelectorAll(".session-row").forEach((r) => r.classList.toggle("selected", r.dataset.id === id));
  const s = state.sessions.find((x) => x.id === id);
  if (!s) return;
  renderDetail(s, state.details[id]);
  if (!state.details[id]) {
    try {
      state.details[id] = await api("/api/session?" + new URLSearchParams({ id }));
    } catch (e) {
      toast(e.message, true);
      return;
    }
    if (state.selected === id) renderDetail(s, state.details[id]);
  }
}

function kindChips(kinds) {
  if (!kinds) return h("span", { class: "muted" }, "analyse…");
  return h("div", { class: "chips" }, Object.entries(kinds).map(([k, v]) =>
    h("span", { class: "chip" }, h("b", {}, v.count), " ", kindLabel(k, v.count), " · ", fmtSize(v.size))));
}

function renderDetail(s, det) {
  const pane = clear($("#detail"));
  const head = h("div", { class: "detail-head" }, h("h2", {}, s.title),
    s.running ? h("span", { class: "badge run" }, "en cours") : null,
    s.sdk ? h("span", { class: "badge" }, "claude -p") : null);
  pane.append(head);
  if (s.has_title && s.first_prompt) pane.append(h("div", { class: "prompt-quote" }, s.first_prompt));

  const git = det && det.git;
  const branch = (git && git.branch) || (s.branch && s.branch !== "HEAD" ? s.branch : null);
  pane.append(h("dl", { class: "kv" },
    h("dt", {}, "ID"), h("dd", {}, h("span", { class: "mono" }, s.id), " ", copyBtn(s.id)),
    h("dt", {}, "Projet"), h("dd", {}, h("span", { class: "mono" }, s.root || "?")),
    h("dt", {}, "Dernière activité"), h("dd", { class: "text" }, fmtDate(s.last), " ", h("span", { class: "muted" }, "(" + relTime(s.last) + ")")),
    h("dt", {}, "Créée"), h("dd", { class: "text" }, fmtDate((det && det.created) || s.created)),
    h("dt", {}, "Messages"), h("dd", { class: "text" }, det ? `${det.messages} (dont ${det.user_prompts} prompts)` : "…"),
    branch ? [h("dt", {}, "Branche git"), h("dd", { class: "text" }, branch,
      git && git.head ? h("span", { class: "muted mono" }, " " + git.head.slice(0, 10)) : null,
      git && git.dirty ? h("span", { class: "badge run" }, " modifs non commitées") : null)] : null,
    h("dt", {}, "Contenu"), h("dd", { class: "text" }, kindChips(det && det.kinds)),
  ));

  if (s.running) {
    pane.append(h("div", { class: "note warn" },
      h("strong", {}, "Session en cours (PID " + s.pid + "). "),
      "Faites /exit dedans avant d'exporter, sinon la fin de la conversation manquera.",
      h("label", { class: "check" }, h("input", { type: "checkbox", checked: state.forceRunning,
        onchange: (e) => { state.forceRunning = e.target.checked; } }), h("span", {}, "Exporter quand même"))));
  }
  if (s.sdk) {
    pane.append(h("div", { class: "note info" }, "Session créée par claude -p ou le SDK : Claude Code ne l'affiche pas dans le picker claude -r. Elle se reprend avec claude --resume <id>."));
  }

  const opts = exportOptions(det, false);
  pane.append(opts.node);
  const dest = destField("Dossier où enregistrer le fichier");
  pane.append(dest.node);

  const result = h("div", {});
  const exportBtn = h("button", { class: "btn primary big", type: "button" }, "Exporter");
  exportBtn.onclick = () => busy(exportBtn, async () => {
    if (s.running && !state.forceRunning) {
      toast("Session en cours : faites /exit, ou cochez « Exporter quand même ».", true);
      return;
    }
    let o;
    try { o = opts.read(); } catch (e) { toast(e.message, true); return; }
    try {
      const r = await api("/api/export", { method: "POST", body: Object.assign({
        id: s.id, out_dir: dest.input.value, force_running: state.forceRunning }, o) });
      rememberExport(dest.input.value, o);
      clear(result).append(h("div", { class: "note ok" },
        h("strong", {}, "Fichier créé : "), h("span", { class: "mono" }, r.name), " (", fmtSize(r.size), ")",
        r.encrypted ? h("div", { class: "small mt4" }, "🔒 Protégé par phrase de passe : elle sera demandée à l'import.") : null,
        h("div", { class: "mono small mt4 break" }, r.path),
        h("div", { class: "row mt8" },
          h("button", { class: "btn small", type: "button", onclick: () => api("/api/open", { method: "POST", body: { path: r.path } }).catch((e) => toast(e.message, true)) }, "Ouvrir le dossier"),
          h("button", { class: "btn small", type: "button", onclick: () => copy(r.path) }, "Copier le chemin")),
        h("p", { class: "small mt10 mb0" }, "Copiez ce fichier sur l'autre machine, puis ouvrez-y CCTransfert → onglet Importer.")));
    } catch (e) {
      clear(result).append(h("div", { class: "note danger" }, e.message));
    }
  });
  const dupBtn = h("button", { class: "btn", type: "button", title: "Créer une copie indépendante de cette session sur cette machine" }, "Dupliquer…");
  dupBtn.onclick = () => duplicateDialog(s);
  const moveBtn = h("button", { class: "btn ghost", type: "button", title: "Rattacher cette session à un autre dossier de cette machine" }, "Déplacer vers un autre dossier…");
  moveBtn.onclick = () => relocate(s, moveBtn);
  pane.append(h("div", { class: "actions" }, exportBtn, dupBtn, moveBtn,
    s.root && !s.running ? resumeButton(s.id, s.root, "btn ghost", "Reprendre dans Claude Code") : null));
  pane.append(h("p", { class: "muted small mt10" },
    "Le transcript contient tout ce qui est passé dans la session (sorties de commandes, fichiers lus…), y compris d'éventuels secrets : transférez-le par un canal de confiance."));
  pane.append(result);
}

// Options d'export (cases « Inclure » et protection par phrase de passe), préremplies avec
// les derniers choix. multi : plusieurs sessions, sans le détail de chacune.
function exportOptions(det, multi) {
  const eo = (state.info && state.info.export_opts) || {};
  const k = (det && det.kinds) || {};
  const fh = k["file-history"], mem = k.memory;
  const hist = det ? det.history : null;
  const avail = (x) => multi || !det || !!x;
  const opts = {
    fh: h("input", { type: "checkbox", checked: eo.file_history !== false && avail(fh), disabled: !avail(fh) }),
    mem: h("input", { type: "checkbox", checked: !!eo.with_memory && avail(mem), disabled: !avail(mem) }),
    hist: h("input", { type: "checkbox", checked: !!eo.with_history && avail(hist), disabled: !avail(hist) }),
    enc: h("input", { type: "checkbox", checked: !!eo.encrypt }),
  };
  const hint = (some, none, count) => (multi ? some : !det ? "…" : count ? none[0] : none[1]);
  const pw1 = h("input", { type: "password", class: "path", placeholder: "Phrase de passe (8 caractères au moins)", autocomplete: "new-password" });
  const pw2 = h("input", { type: "password", class: "path", placeholder: "La même, pour confirmer", autocomplete: "new-password" });
  const pwBox = h("div", { class: "pw-box" }, pw1, pw2,
    h("p", { class: "muted small mb0" }, "Elle sera demandée à l'import. Transmettez-la par un autre canal que le fichier : elle n'est enregistrée nulle part, et sans elle le fichier est illisible."));
  pwBox.hidden = !opts.enc.checked;
  opts.enc.onchange = () => { pwBox.hidden = !opts.enc.checked; if (opts.enc.checked) pw1.focus(); };
  const node = h("div", {},
    h("fieldset", {}, h("legend", {}, "Inclure"),
      h("label", { class: "check" }, opts.fh, h("span", {}, h("span", { class: "lbl" }, "Sauvegardes du rewind"),
        h("span", { class: "hint" }, hint("pour les sessions qui en ont — pour revenir en arrière sur l'autre machine",
          [fh && `${fh.count} fichier(s), ${fmtSize(fh.size)} — pour pouvoir revenir en arrière sur l'autre machine`, "aucune pour cette session"], fh)))),
      h("label", { class: "check" }, opts.mem, h("span", {}, h("span", { class: "lbl" }, "Mémoire du projet"),
        h("span", { class: "hint" }, hint("fusionnée sans rien écraser à l'import",
          [mem && `${mem.count} fichier(s) — fusionnés sans rien écraser à l'import`, "pas de mémoire pour ce projet"], mem)))),
      h("label", { class: "check" }, opts.hist, h("span", {}, h("span", { class: "lbl" }, "Historique des prompts"),
        h("span", { class: "hint" }, hint("retrouvable avec la flèche ↑",
          [hist && `${hist} entrée(s) — retrouvables avec la flèche ↑`, "aucune entrée pour cette session"], hist))))),
    h("fieldset", {}, h("legend", {}, "Sécurité"),
      h("label", { class: "check" }, opts.enc, h("span", {}, h("span", { class: "lbl" }, "Protéger par une phrase de passe"),
        h("span", { class: "hint" }, "Le fichier est chiffré : utile s'il passe par un cloud ou une clé USB. Le transcript peut contenir des secrets."))),
      pwBox));
  return {
    node,
    read() {
      const o = { file_history: opts.fh.checked, with_memory: opts.mem.checked, with_history: opts.hist.checked };
      if (opts.enc.checked) {
        if (pw1.value.length < 8) { pw1.focus(); throw new Error("Phrase de passe trop courte : au moins 8 caractères."); }
        if (pw1.value !== pw2.value) { pw2.focus(); throw new Error("Les deux phrases de passe diffèrent."); }
        o.passphrase = pw1.value;
      }
      return o;
    },
  };
}

function destField(title) {
  const input = h("input", { type: "text", class: "path", value: (state.info && state.info.export_dir) || "", spellcheck: false });
  const node = h("div", {}, h("div", { class: "lbl" }, h("strong", {}, "Enregistrer dans")),
    h("div", { class: "dest" }, input, h("button", { class: "btn", type: "button", onclick: async () => {
      const p = await pickPath({ mode: "dir", start: input.value, title });
      if (p) input.value = p;
    } }, "Parcourir…")));
  return { node, input };
}

function rememberExport(dir, o) {
  state.info.export_dir = dir;
  state.info.export_opts = { file_history: o.file_history, with_memory: o.with_memory, with_history: o.with_history, encrypt: !!o.passphrase };
}

function renderMulti() {
  const pane = clear($("#detail"));
  const sel = state.sessions.filter((s) => state.multi.has(s.id));
  if (!sel.length) {
    pane.append(h("div", { class: "empty big" }, h("div", { class: "empty-icon" }, "☑"),
      h("p", {}, "Cochez les sessions à exporter."),
      h("p", { class: "muted" }, "Chacune est enregistrée dans son propre fichier .CCTransfert, dans le même dossier.")));
    return;
  }
  pane.append(h("div", { class: "detail-head" }, h("h2", {}, sel.length + (sel.length > 1 ? " sessions sélectionnées" : " session sélectionnée"))));
  pane.append(h("ul", { class: "multi-list" }, sel.map((s) => h("li", {}, h("span", {}, s.title),
    h("span", { class: "muted" }, " · " + (basename(s.root) || "?") + " · " + fmtSize(s.size)),
    s.running ? h("span", { class: "badge run" }, " en cours") : null))));
  const running = sel.filter((s) => s.running);
  if (running.length) {
    pane.append(h("div", { class: "note warn" },
      h("strong", {}, running.length > 1 ? running.length + " sessions sont en cours. " : "Une session est en cours. "),
      "Faites /exit dedans avant d'exporter, sinon la fin de la conversation manquera.",
      h("label", { class: "check" }, h("input", { type: "checkbox", checked: state.forceRunning,
        onchange: (e) => { state.forceRunning = e.target.checked; } }), h("span", {}, "Exporter quand même"))));
  }
  const opts = exportOptions(null, true);
  pane.append(opts.node);
  const dest = destField("Dossier où enregistrer les fichiers");
  pane.append(dest.node);
  const result = h("div", {});
  const btn = h("button", { class: "btn primary big", type: "button" }, sel.length > 1 ? `Exporter les ${sel.length} sessions` : "Exporter la session");
  btn.onclick = () => busy(btn, async () => {
    if (running.length && !state.forceRunning) {
      toast("Session en cours : faites /exit, ou cochez « Exporter quand même ».", true);
      return;
    }
    let o;
    try { o = opts.read(); } catch (e) { toast(e.message, true); return; }
    try {
      const r = await api("/api/export", { method: "POST", body: Object.assign({
        ids: sel.map((s) => s.id), out_dir: dest.input.value, force_running: state.forceRunning }, o) });
      rememberExport(dest.input.value, o);
      const total = r.files.reduce((a, f) => a + f.size, 0);
      clear(result).append(h("div", { class: "note ok" },
        h("strong", {}, `${r.files.length} fichier(s) créé(s)`), " (", fmtSize(total), ") dans ", h("span", { class: "mono break" }, r.dir),
        o.passphrase ? h("div", { class: "small mt4" }, "🔒 Tous protégés par la même phrase de passe.") : null,
        h("ul", { class: "multi-list mt8" }, r.files.map((f) => h("li", { class: "mono small" }, f.name))),
        h("div", { class: "row mt8" },
          h("button", { class: "btn small", type: "button", onclick: () => api("/api/open", { method: "POST", body: { path: r.dir } }).catch((e) => toast(e.message, true)) }, "Ouvrir le dossier")),
        h("p", { class: "small mt10 mb0" }, "Copiez ces fichiers sur l'autre machine ; l'onglet Importer accepte plusieurs fichiers à la fois.")));
    } catch (e) {
      clear(result).append(h("div", { class: "note danger" }, e.message));
    }
  });
  const dupBtn = h("button", { class: "btn", type: "button", title: "Créer une copie indépendante de chaque session sur cette machine" }, "Dupliquer…");
  dupBtn.onclick = () => duplicateDialog(sel);
  pane.append(h("div", { class: "actions" }, btn, dupBtn), result);
}

// Ouvre un terminal dans le dossier du projet avec `claude --resume <id>`.
function resumeButton(id, root, cls, label = "Ouvrir dans Claude Code") {
  const b = h("button", { class: cls, type: "button", title: "Ouvre un terminal dans " + root + " et reprend la session" }, label);
  b.onclick = () => busy(b, async () => {
    try {
      await api("/api/resume", { method: "POST", body: { id, path: root } });
      toast("Session ouverte dans un nouveau terminal");
    } catch (e) { toast(e.message, true); }
  });
  return b;
}

function defaultCopyTitle(t) {
  return (t.length > 60 ? t.slice(0, 59) + "…" : t) + " (copie)";
}

// Une session (s) ou plusieurs (tableau, depuis la sélection multiple).
function duplicateDialog(arg) {
  const list = Array.isArray(arg) ? arg : [arg];
  const multi = list.length > 1;
  const s = list[0];
  const dlg = $("#dup");
  $("#dup-head").textContent = multi ? `Dupliquer ${list.length} sessions` : "Dupliquer la session";
  $("#dup-source").textContent = multi
    ? `Les ${list.length} originaux ne sont pas modifiés ; chaque copie reçoit un nouvel ID, garde l'historique et le rewind, et prend l'intitulé de l'original suivi de « (copie) ».`
    : `Copie de « ${s.title} ». L'original n'est pas modifié ; la copie reçoit un nouvel ID et garde l'historique et le rewind.`;
  $("#dup-title-field").hidden = multi;
  $("#dup-title").value = defaultCopyTitle(s.title);
  const roots = [...new Set(list.map((x) => x.root || "?"))];
  $("#dup-same").textContent = multi ? (roots.length > 1 ? "Chaque copie à côté de son original (" + roots.length + " dossiers)" : roots[0]) : s.root || "?";
  const target = $("#dup-target"), browseBtn = $("#dup-browse"), note = clear($("#dup-note"));
  target.value = s.root ? s.root + "-copie" : "";
  const radios = dlg.querySelectorAll("input[name=dup-where]");
  radios[0].checked = true;
  const sync = () => {
    const other = radios[1].checked;
    target.disabled = browseBtn.disabled = !other;
    if (other) target.focus();
  };
  radios.forEach((r) => { r.onchange = sync; });
  sync();
  browseBtn.onclick = async () => {
    const p = await pickPath({ mode: "dir", start: target.value || s.root, title: "Dossier du projet pour la copie" });
    if (p) target.value = p;
  };
  if (list.some((x) => x.running)) note.append(h("div", { class: "note warn" }, multi
    ? "Certaines sessions sont en cours : leur copie s'arrêtera au dernier message enregistré."
    : "Session en cours : la copie s'arrêtera au dernier message enregistré."));
  const ok = $("#dup-ok");
  ok.onclick = () => busy(ok, multi ? () => duplicateMany(list, radios, target, note, dlg) : async () => {
    const title = $("#dup-title").value.trim();
    if (!title) { clear(note).append(h("div", { class: "note danger" }, "Donnez un intitulé à la copie.")); return; }
    const body = { id: s.id, title, target: radios[1].checked ? target.value.trim() : "" };
    if (radios[1].checked && !body.target) { clear(note).append(h("div", { class: "note danger" }, "Indiquez le dossier de la copie.")); return; }
    try {
      const r = await api("/api/duplicate", { method: "POST", body });
      dlg.close();
      toast(`Copie créée : « ${title} »`);
      state.details = {};
      await loadSessions();
      state.project = r.target_root;
      renderProjectSelect();
      renderList();
      selectSession(r.new_id);
    } catch (e) {
      clear(note).append(h("div", { class: "note danger" }, e.message));
    }
  });
  dlg.showModal();
  $("#dup-title").select();
}

async function duplicateMany(list, radios, target, note, dlg) {
  const body = { items: list.map((x) => ({ id: x.id, title: defaultCopyTitle(x.title) })),
    target: radios[1].checked ? target.value.trim() : "" };
  if (radios[1].checked && !body.target) { clear(note).append(h("div", { class: "note danger" }, "Indiquez le dossier des copies.")); return; }
  try {
    const r = await api("/api/duplicate", { method: "POST", body });
    dlg.close();
    toast(`${r.results.length} copies créées`);
    state.details = {};
    await loadSessions();
    state.multi = new Set(r.results.map((x) => x.new_id));  // les copies restent cochées
    if (body.target) { state.project = r.results[0].target_root; renderProjectSelect(); }
    renderList();
    renderMulti();
  } catch (e) {
    clear(note).append(h("div", { class: "note danger" }, e.message));
  }
}

async function relocate(s, btn) {
  if (s.running) { toast("Session en cours : quittez-la (/exit) avant de la déplacer.", true); return; }
  const target = await pickPath({ mode: "dir", start: s.root, title: "Nouveau dossier du projet pour cette session" });
  if (!target) return;
  await busy(btn, async () => {
    let pre;
    try {
      pre = await api("/api/relocate", { method: "POST", body: { id: s.id, target, dry_run: true } });
    } catch (e) { toast(e.message, true); return; }
    const counts = pre.report.counts.map(([k, v]) => `${k} ${v}`).join(", ") || "aucun";
    const ok = await confirmModal({
      title: "Déplacer la session ?",
      body: [
        h("p", {}, "« ", s.title, " »"),
        h("dl", { class: "kv" }, h("dt", {}, "De"), h("dd", { class: "mono" }, s.root),
          h("dt", {}, "Vers"), h("dd", { class: "mono" }, pre.target_root),
          h("dt", {}, "Remplacements"), h("dd", { class: "text" }, counts)),
        h("p", { class: "muted small" }, "L'ancienne copie est sauvegardée puis retirée (un seul exemplaire de l'ID sur la machine). Annulable dans l'onglet Historique."),
      ],
      ok: "Déplacer",
    });
    if (!ok) return;
    try {
      const r = await api("/api/relocate", { method: "POST", body: { id: s.id, target } });
      toast("Session déplacée vers " + r.target_root);
      state.details = {};
      await loadSessions();
      state.project = r.target_root;
      renderProjectSelect();
      renderList();
      selectSession(s.id);
    } catch (e) { toast(e.message, true); }
  });
}

// ===================================================================================
// Importer
// ===================================================================================
function initImport() {
  const dz = $("#dropzone");
  ["dragenter", "dragover"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("over"); }));
  ["dragleave", "dragend"].forEach((ev) => dz.addEventListener(ev, () => dz.classList.remove("over")));
  dz.addEventListener("drop", (e) => {
    e.preventDefault();
    dz.classList.remove("over");
    openFiles(e.dataTransfer.files);
  });
  // Déposer un fichier n'importe où dans la fenêtre ouvre l'onglet Importer.
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", (e) => {
    e.preventDefault();
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) { showTab("import"); openFiles(e.dataTransfer.files); }
  });
  $("#pick-upload").onclick = () => $("#file-input").click();
  $("#file-input").onchange = (e) => { openFiles(e.target.files); e.target.value = ""; };
  $("#pick-disk").onclick = async () => {
    const p = await pickPath({ mode: "file", start: (state.info && state.info.export_dir) || "" });
    if (p) openBundle(p);
  };
}

// Plusieurs fichiers : le premier s'ouvre, les autres attendent leur tour (un import à la fois,
// chacun avec son dossier cible et ses options).
function openFiles(list) {
  const files = Array.from(list || []);
  if (!files.length) return;
  state.queue = files.slice(1).map((file) => ({ file }));
  renderQueue();
  uploadFile(files[0]);
}

function renderQueue() {
  const q = clear($("#import-queue"));
  q.hidden = !state.queue.length;
  if (!state.queue.length) return;
  const names = state.queue.map((x) => (x.file ? x.file.name : basename(x.path)));
  q.append(h("span", { class: "grow" }, h("strong", {}, `${names.length} autre(s) fichier(s) en attente : `), names.join(", ")),
    h("button", { class: "btn small primary", type: "button", onclick: nextInQueue }, "Fichier suivant"),
    h("button", { class: "btn small ghost", type: "button", onclick: () => { state.queue = []; renderQueue(); } }, "Vider la liste"));
}

function nextInQueue() {
  const x = state.queue.shift();
  renderQueue();
  if (!x) return;
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (x.file) uploadFile(x.file);
  else openBundle(x.path);
}

// Fichier protégé : demander la phrase de passe, puis le rouvrir déchiffré.
function askPassphrase(e) {
  const d = e.data || {};
  const input = h("input", { type: "password", class: "path", placeholder: "Phrase de passe", autocomplete: "off" });
  const go = async () => {
    if (!input.value) { input.focus(); return; }
    const pw = input.value;
    setLoading("Déchiffrement de " + d.name + "…");
    try {
      setBundle(await api("/api/bundle", { method: "POST", body: { path: d.path, passphrase: pw } }));
    } catch (err) {
      if (err.code === "bad_passphrase" || err.code === "passphrase") askPassphrase(err);
      else showOpenError(err);
    }
  };
  input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); go(); } });
  clear($("#import-flow")).append(h("div", { class: "panel card" },
    h("h3", { class: "mt0" }, "🔒 " + d.name + " est protégé"),
    h("p", {}, "Saisissez la phrase de passe choisie à l'export."),
    e.code === "bad_passphrase" ? h("div", { class: "note danger" }, "Phrase de passe incorrecte, ou fichier modifié depuis l'export.") : null,
    h("div", { class: "dest" }, input, h("button", { class: "btn primary", type: "button", onclick: go }, "Ouvrir"))));
  input.focus();
}

function showOpenError(e) {
  if (e.code === "passphrase" || e.code === "bad_passphrase") { askPassphrase(e); return; }
  clear($("#import-flow")).append(h("div", { class: "note danger" }, "Fichier refusé : " + e.message));
}

function setLoading(msg) {
  clear($("#import-flow")).append(h("div", { class: "panel card" }, h("div", { class: "row" }, h("span", { class: "spinner" }), msg)));
}

async function uploadFile(f) {
  setLoading(`Lecture de ${f.name} (${fmtSize(f.size)})…`);
  try {
    const b = await api("/api/upload", { method: "POST", raw: f, headers: { "X-Filename": encodeURIComponent(f.name) } });
    setBundle(b);
  } catch (e) {
    showOpenError(e);
  }
}

async function openBundle(path) {
  setLoading("Vérification de " + basename(path) + "…");
  try {
    setBundle(await api("/api/bundle", { method: "POST", body: { path } }));
  } catch (e) {
    showOpenError(e);
  }
}

function setBundle(b) {
  state.bundle = b;
  state.imp = {
    target: (b.suggestions[0] && b.suggestions[0].path) || "",
    new_id: false, replace: false, keep_mtime: false, maps: [],
  };
  $("#dropzone").classList.add("compact");
  $(".dz-title").textContent = "Déposez un autre fichier .CCTransfert pour le remplacer";
  renderImport();
}

function renderImport() {
  const b = state.bundle, m = b.manifest, s = m.session || {}, src = m.source || {}, imp = state.imp;
  const flow = clear($("#import-flow"));

  // 1. Fichier
  const g = s.git || {};
  flow.append(h("div", { class: "panel card" },
    h("div", { class: "card-head" }, h("span", { class: "step" }, "1"), h("h3", {}, s.title || s.first_prompt || "Session " + (s.id || "").slice(0, 8)),
      b.verified ? h("span", { class: "badge ok", title: "Tous les sha256 correspondent" }, "intègre ✓") : h("span", { class: "badge danger" }, "non vérifié")),
    s.title && s.first_prompt ? h("div", { class: "prompt-quote" }, s.first_prompt) : null,
    h("dl", { class: "kv" },
      h("dt", {}, "Fichier"), h("dd", {}, h("span", { class: "mono" }, b.name), h("span", { class: "muted" }, " · " + fmtSize(b.size))),
      h("dt", {}, "Machine source"), h("dd", { class: "text" }, `${src.user}@${src.hostname} (${src.os}${src.wsl ? ", WSL" : ""})`,
        src.claude_version || s.claude_version ? h("span", { class: "muted" }, " · Claude Code " + (src.claude_version || s.claude_version)) : null),
      h("dt", {}, "Projet source"), h("dd", {}, h("span", { class: "mono" }, src.project_root || "?")),
      h("dt", {}, "Activité"), h("dd", { class: "text" }, `${fmtDate(s.created)} → ${fmtDate(s.last_activity)}`, h("span", { class: "muted" }, ` · ${s.messages} messages`)),
      (g.branch || (s.git_branch && s.git_branch !== "HEAD")) ? [h("dt", {}, "Git"), h("dd", { class: "text" }, "branche ", g.branch || s.git_branch,
        g.head ? h("span", { class: "mono muted" }, " " + g.head.slice(0, 10)) : null,
        g.remote ? h("span", { class: "muted" }, " · " + g.remote) : null)] : null,
      h("dt", {}, "Contenu"), h("dd", { class: "text" }, kindChips(b.kinds)),
    ),
    s.entrypoint && s.entrypoint.startsWith("sdk") ? h("div", { class: "note info" }, "Session créée par claude -p : elle n'apparaîtra pas dans le picker claude -r, reprenez-la par son ID.") : null,
  ));

  // 2. Destination
  const status = h("div", { class: "target-status muted" });
  const input = h("input", { type: "text", class: "path grow", value: imp.target, spellcheck: false,
    placeholder: src.style === "windows" || (state.info && state.info.style === "windows") ? "C:\\Users\\…\\Projets\\" + basename(src.project_root) : "/home/…/Projets/" + basename(src.project_root) });
  let t = null;
  const check = async () => {
    imp.target = input.value.trim();
    if (!imp.target) { status.textContent = "Indiquez le dossier où se trouve (ou se trouvera) le code du projet."; return; }
    try {
      const st = await api("/api/stat?" + new URLSearchParams({ path: imp.target }));
      clear(status);
      if (st.is_dir) status.append(h("span", { class: "badge ok" }, "dossier existant"));
      else if (st.exists) status.append(h("span", { class: "badge danger" }, "ce n'est pas un dossier"));
      else status.append(h("span", { class: "badge run" }, "n'existe pas"), " il sera créé à l'import");
    } catch (e) { /* ignoré */ }
  };
  input.addEventListener("input", () => { clearTimeout(t); t = setTimeout(check, 250); invalidatePreview(); });
  const sugg = h("div", { class: "suggestions" }, b.suggestions.map((sg) =>
    h("button", { class: "suggestion", type: "button", title: sg.path, onclick: () => { input.value = sg.path; check(); invalidatePreview(); } },
      h("span", { class: "lbl" }, sg.label), h("span", { class: "p" }, tilde(sg.path)))));
  flow.append(h("div", { class: "panel card" },
    h("div", { class: "card-head" }, h("span", { class: "step" }, "2"), h("h3", {}, "Dossier du projet sur cette machine")),
    h("div", { class: "row" }, input, h("button", { class: "btn", type: "button", onclick: async () => {
      const p = await pickPath({ mode: "dir", start: input.value || (state.info && state.info.home), title: "Dossier du projet (là où est le code)" });
      if (p) { input.value = p; check(); invalidatePreview(); }
    } }, "Parcourir…")),
    b.suggestions.length ? sugg : null,
    status,
    h("p", { class: "muted small mt8 mb0" }, "Le code n'est pas dans le fichier : synchronisez-le à part (git) dans ce dossier.")));
  check();

  // 3. Options
  const opt = (key, label, hint) => h("label", { class: "check" },
    h("input", { type: "checkbox", checked: imp[key], onchange: (e) => { imp[key] = e.target.checked; invalidatePreview(); } }),
    h("span", {}, h("span", { class: "lbl" }, label), h("span", { class: "hint" }, hint)));
  const mapsBox = h("div", {});
  const renderMaps = () => {
    clear(mapsBox);
    imp.maps.forEach((pair, i) => {
      const a = h("input", { type: "text", class: "path", value: pair[0], placeholder: "chemin sur la machine source", oninput: (e) => { pair[0] = e.target.value; invalidatePreview(); } });
      const c = h("input", { type: "text", class: "path", value: pair[1], placeholder: "chemin sur cette machine", oninput: (e) => { pair[1] = e.target.value; invalidatePreview(); } });
      mapsBox.append(h("div", { class: "maps-row" }, a, h("span", { class: "muted" }, "→"), c,
        h("button", { class: "icon-btn", type: "button", title: "Retirer", onclick: () => { imp.maps.splice(i, 1); renderMaps(); invalidatePreview(); } }, "✕")));
    });
    mapsBox.append(h("button", { class: "btn small", type: "button", onclick: () => { imp.maps.push(["", ""]); renderMaps(); } }, "+ Ajouter une correspondance"));
  };
  renderMaps();
  flow.append(h("div", { class: "panel card" },
    h("div", { class: "card-head" }, h("span", { class: "step" }, "3"), h("h3", {}, "Options")),
    opt("new_id", "Copie indépendante (nouvel ID)", "À cocher pour importer sur une machine où la session existe déjà, sans toucher à l'original."),
    opt("replace", "Remplacer si elle existe déjà", "Aller-retour A → B → A : l'ancienne version est sauvegardée (annulable)."),
    opt("keep_mtime", "Garder les dates d'origine", "Par défaut la date du jour, pour échapper au nettoyage automatique des sessions de plus de 30 jours."),
    h("label", { class: "field" }, h("span", { class: "lbl" }, "Nouvel intitulé (facultatif)"),
      h("input", { type: "text", value: imp.title || "", placeholder: s.title || "garder l'intitulé d'origine",
        oninput: (e) => { imp.title = e.target.value; invalidatePreview(); } })),
    h("details", { open: imp.maps.length > 0 }, h("summary", {}, "Correspondances de chemins supplémentaires"),
      h("p", { class: "muted small" }, "Pour un autre dépôt cité dans la session, par exemple ~/Projets/MonProjet2 → ~/Travail/MonProjet2."), mapsBox)));

  // 4. Aperçu / import
  const previewBox = h("div", { id: "preview" });
  const prevBtn = h("button", { class: "btn big", type: "button" }, "Aperçu");
  const impBtn = h("button", { class: "btn primary big", type: "button" }, "Importer");
  prevBtn.onclick = () => busy(prevBtn, () => runImport(true, previewBox));
  impBtn.onclick = () => busy(impBtn, () => runImport(false, previewBox));
  flow.append(h("div", { class: "actions" }, prevBtn, impBtn, h("span", { class: "muted small" }, "L'aperçu montre tout ce qui serait écrit, sans rien toucher.")));
  flow.append(previewBox);
}

function invalidatePreview() {
  if (state.imp) delete state.imp.preview_sid;
  const p = $("#preview");
  if (p && p.firstChild && !p.dataset.result) clear(p);
}

function importBody() {
  const imp = state.imp;
  return { path: state.bundle.path, target: imp.target, new_id: imp.new_id, replace: imp.replace,
    keep_mtime: imp.keep_mtime, maps: imp.maps.filter((p) => p[0].trim() && p[1].trim()),
    title: (imp.title || "").trim() || undefined,
    new_sid: imp.new_id ? imp.preview_sid : undefined };
}

async function runImport(dry, box) {
  if (!state.imp.target) { toast("Indiquez le dossier du projet sur cette machine.", true); return; }
  delete box.dataset.result;
  try {
    const r = await api(dry ? "/api/preview" : "/api/import", { method: "POST", body: importBody() });
    if (dry) renderPreview(r, box);
    else renderResult(r, box);
  } catch (e) {
    renderImportError(e, box, dry);
  }
  // Le résultat apparaît sous le formulaire : on l'amène à l'écran.
  box.scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderImportError(e, box, dry) {
  const actions = [];
  const redo = (patch) => { Object.assign(state.imp, patch); renderImport(); runImport(dry, $("#preview")); };
  if (e.code === "conflict_same") {
    actions.push(h("button", { class: "btn primary small", type: "button", onclick: () => redo({ replace: true }) }, "Remplacer (avec sauvegarde)"));
    actions.push(h("button", { class: "btn small", type: "button", onclick: () => redo({ new_id: true }) }, "Importer une copie (nouvel ID)"));
  } else if (e.code === "conflict_other") {
    actions.push(h("button", { class: "btn primary small", type: "button", onclick: () => redo({ replace: true }) }, "Déplacer ici (avec sauvegarde)"));
    actions.push(h("button", { class: "btn small", type: "button", onclick: () => redo({ new_id: true }) }, "Importer une copie (nouvel ID)"));
  }
  const titles = {
    conflict_same: "Cette session existe déjà dans ce dossier.",
    conflict_other: "Cette session existe déjà ailleurs sur cette machine.",
    running: "Session en cours.",
  };
  const texts = {
    conflict_same: "C'est le cas d'un aller-retour : remplacez-la (l'ancienne version est sauvegardée), ou importez une copie à part.",
    conflict_other: "Deux copies du même ID rendraient « claude --resume » inutilisable : déplacez-la ici (l'ancienne est sauvegardée puis retirée), ou importez une copie indépendante.",
  };
  clear(box).append(h("div", { class: "note " + (e.code && e.code.startsWith("conflict") ? "warn" : "danger") },
    h("strong", {}, titles[e.code] || "Import impossible."), " ", texts[e.code] || e.message,
    actions.length ? h("div", { class: "row mt10" }, actions) : null));
}

function reportBlocks(r) {
  const rep = r.report;
  const out = [];
  out.push(h("dl", { class: "kv" },
    h("dt", {}, "Dossier projet"), h("dd", {}, h("span", { class: "mono" }, r.target_root),
      r.target_exists === false ? h("span", { class: "badge run" }, " sera créé") : null),
    h("dt", {}, "Dossier Claude"), h("dd", {}, h("span", { class: "mono" }, "…/projects/" + r.slug), h("span", { class: "muted" }, " (" + r.slug_reason + ")")),
    h("dt", {}, "ID de session"), h("dd", {}, h("span", { class: "mono" }, r.new_id), r.new_id !== r.old_id ? h("span", { class: "badge accent" }, " nouvel ID") : null),
    h("dt", {}, "Lignes"), h("dd", { class: "text" }, `${rep.lines_total} lues, ${rep.lines_changed} réécrites`, rep.lines_bad ? `, ${rep.lines_bad} illisible(s) recopiée(s) telles quelles` : ""),
  ));
  if (rep.counts.length) {
    out.push(h("h4", {}, "Remplacements"));
    out.push(h("div", { class: "chips" }, rep.counts.map(([k, v]) => h("span", { class: "chip" }, k, " ", h("b", {}, v)))));
  }
  if (r.rules.length) {
    out.push(h("h4", {}, "Correspondances"));
    out.push(h("div", { class: "rules" }, r.rules.map((x) => h("div", {}, h("span", { class: "n" }, x.name), x.src, "  →  ", x.dst))));
  }
  if (rep.examples.length) {
    out.push(h("h4", {}, "Exemples avant / après"));
    for (const ex of rep.examples) {
      for (const [b, a] of ex.pairs.slice(0, 2)) {
        out.push(h("div", { class: "ex" }, h("div", { class: "rule" }, ex.rule), h("div", { class: "b" }, b), h("div", { class: "a" }, a)));
      }
    }
  }
  if (rep.unmapped.length) {
    out.push(h("details", {}, h("summary", {}, `Chemins absolus restés tels quels (${rep.unmapped.length}, pour information)`),
      h("ul", { class: "list" }, rep.unmapped.map(([p, n]) => h("li", {}, h("span", { class: "op" }, n + " ×"), h("span", { class: "p" }, p)))),
      h("p", { class: "muted small" }, "Si l'un d'eux doit changer, ajoutez une correspondance dans les options.")));
  }
  for (const w of rep.warnings.slice(0, 6).concat(r.warnings)) out.push(h("div", { class: "note warn" }, w));
  return out;
}

function renderPreview(r, box) {
  // L'import réel réutilisera le même nouvel ID que celui affiché ici.
  if (r.new_id !== r.old_id) state.imp.preview_sid = r.new_id;
  const files = r.actions;
  clear(box).append(h("div", { class: "panel card preview" },
    h("div", { class: "card-head" }, h("span", { class: "step" }, "✓"), h("h3", {}, "Aperçu"), h("span", { class: "badge" }, "rien n'a été écrit")),
    reportBlocks(r),
    h("h4", {}, `Fichiers (${files.length})`),
    h(files.length > 8 ? "details" : "div", {}, files.length > 8 ? h("summary", {}, "Afficher la liste") : null,
      h("ul", { class: "list" }, files.map((a) => h("li", {}, h("span", { class: "op" }, a.op), h("span", { class: "p" }, a.path))))),
    h("div", { class: "actions" }, h("span", { class: "muted small" }, "Tout est correct ? Cliquez sur Importer."))));
}

function renderResult(r, box) {
  box.dataset.result = "1";
  const cmds = [r.commands.resume, r.commands.by_id];
  clear(box).append(h("div", { class: "panel card" },
    h("div", { class: "success" },
      h("div", { class: "big-ok" }, "✓"),
      h("h2", {}, "Session importée"),
      h("p", { class: "muted" }, "dans ", h("span", { class: "mono" }, r.target_root)),
      cmds.map((c) => h("div", { class: "cmd" }, h("code", {}, c), copyBtn(c))),
      r.sdk ? h("div", { class: "note info" }, "Session créée par claude -p : elle n'apparaît pas dans le picker, utilisez la commande --resume.") : null,
      r.git_warnings.map((w) => h("div", { class: "note warn" }, w)),
      h("ul", { class: "reminders muted" },
        h("li", {}, "Le code n'est pas transféré : synchronisez-le à part (git)."),
        h("li", {}, "Au premier lancement, Claude Code demandera de faire confiance au dossier."),
        h("li", {}, "Les serveurs MCP, settings et identifiants ne sont pas transférés.")),
      h("div", { class: "row center mt14" },
        resumeButton(r.new_id, r.target_root, "btn primary"),
        h("button", { class: "btn", type: "button", onclick: () => api("/api/open", { method: "POST", body: { path: r.target_root } }).catch((e) => toast(e.message, true)) }, "Ouvrir le dossier"),
        h("button", { class: "btn danger", type: "button", onclick: () => undoLast() }, "Annuler cet import"))),
    h("details", {}, h("summary", {}, "Détails de la réécriture"), reportBlocks(r))));
  state.details = {};
  loadSessions();
}

// ===================================================================================
// Historique
// ===================================================================================
async function loadJournals() {
  const box = clear($("#journals"));
  let d;
  try { d = await api("/api/journals"); } catch (e) { box.append(h("div", { class: "empty" }, e.message)); return; }
  if (!d.journals.length) {
    box.append(h("div", { class: "empty" }, "Aucun import pour l'instant."));
    $("#undo-last").disabled = true;
    return;
  }
  const lastActive = d.journals.find((j) => !j.undone);
  $("#undo-last").disabled = !lastActive;
  box.append(h("table", {},
    h("thead", {}, h("tr", {}, ["Date", "Session", "Dossier du projet", "Contenu", "État"].map((x) => h("th", {}, x)))),
    h("tbody", {}, d.journals.map((j) => {
      const ids = j.session_ids;
      const st = j.aborted ? h("span", { class: "badge danger" }, "interrompu") : j.undone
        ? h("span", { class: "badge" }, "annulé") : h("span", { class: "badge ok" }, j === lastActive ? "actif · annulable" : "actif");
      return h("tr", {},
        h("td", {}, fmtDate(j.created_at)),
        h("td", {}, h("span", { class: "mono nowrap" }, ids.length > 1 ? `${ids[0].slice(0, 8)} → ${ids[1].slice(0, 8)}` : ids[0].slice(0, 8))),
        h("td", {}, h("span", { class: "mono" }, tilde(j.target_root))),
        h("td", {}, `${j.created} fichier(s)`, j.backups ? `, ${j.backups} sauvegarde(s)` : "", j.history ? `, ${j.history} ligne(s) d'historique` : ""),
        h("td", {}, st));
    }))));
}

async function undoLast(force = false) {
  if (!force) {
    const ok = await confirmModal({
      title: "Annuler le dernier import ?",
      body: ["Les fichiers créés par l'import seront supprimés et ceux qu'il avait remplacés seront restaurés depuis la sauvegarde."],
      ok: "Annuler l'import", cancel: "Garder", danger: true,
    });
    if (!ok) return;
  }
  try {
    const r = await api("/api/undo", { method: "POST", body: { force } });
    toast(r.errors.length ? "Annulation terminée avec des erreurs" : "Import annulé", r.errors.length > 0);
    state.details = {};
    loadJournals();
    loadSessions();
    const p = $("#preview");
    if (p && p.dataset.result) clear(p).append(h("div", { class: "note info" }, "Cet import a été annulé."));
  } catch (e) {
    if (e.code === "modified") {
      const ok = await confirmModal({
        title: "La session a été modifiée depuis l'import",
        body: [e.message, h("ul", { class: "list" }, (e.data.files || []).slice(0, 5).map((f) => h("li", {}, h("span", { class: "p" }, f))))],
        ok: "Annuler quand même", cancel: "Garder", danger: true,
      });
      if (ok) undoLast(true);
    } else toast(e.message, true);
  }
}

// ===================================================================================
// Diagnostic
// ===================================================================================
async function loadDoctor() {
  const box = clear($("#doctor"));
  box.append(h("div", { class: "empty" }, h("span", { class: "spinner" }), " Analyse de la machine…"));
  let d;
  try { d = await api("/api/doctor"); } catch (e) { clear(box).append(h("div", { class: "note danger" }, e.message)); return; }
  state.doctor = d;
  const kv = (pairs) => h("dl", { class: "kv" }, pairs.filter(Boolean).map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));
  const mono = (s) => h("span", { class: "mono" }, s == null ? "—" : String(s));
  const c = d.lettre_lecteur || {};
  clear(box).append(
    h("div", { class: "section-head" }, h("div", {}, h("h2", {}, "Diagnostic de la machine"),
      h("p", { class: "muted" }, "À lancer sur chaque machine. Sous Windows, envoyez le JSON : il sert à valider le format.")),
    h("button", { class: "btn", type: "button", onclick: () => copy(JSON.stringify(d, null, 2)) }, "Copier le diagnostic (JSON)"),
    h("button", { class: "btn ghost", type: "button", onclick: () => { state.doctor = null; loadDoctor(); } }, "Actualiser")),
    ...d.conseils.map((x) => h("div", { class: "note warn" }, x)),
    h("div", { class: "doc-grid" },
      h("div", { class: "panel" }, h("h3", {}, "Machine"), kv([
        ["Système", d.os + (d.wsl ? " (WSL)" : "")], ["Plateforme", d.plateforme], ["Hôte", d.hote], ["Utilisateur", d.utilisateur],
        ["Home", mono(d.home)], ["Python", d.python + " · " + d.python_exe]])),
      h("div", { class: "panel" }, h("h3", {}, "Claude Code"), kv([
        ["Version", h("span", {}, d.claude_version || "introuvable",
          d.claude_version_source === "sessions" ? h("span", { class: "muted" }, " (vue dans les sessions récentes)") : null)],
        ["Exécutable", h("span", {}, mono(d.claude_exe),
          d.claude_exe && d.claude_exe_source !== "PATH" ? h("span", { class: "badge" }, " hors du PATH") : null)],
        ["Config", h("span", {}, mono(d.config_dir), d.config_existe ? "" : h("span", { class: "badge danger" }, " introuvable"))],
        ["Temp", mono(d.temp_root)], ["Dossiers temp", (d.temp_dossiers_claude || []).join(", ") || "aucun"],
        ["Nettoyage", (d.cleanup_period_days != null ? d.cleanup_period_days : 30) + " jours"]])),
      h("div", { class: "panel" }, h("h3", {}, "Projets et slugs"), kv([
        ["Dossiers", d.projets], ["Sessions", `${d.sessions} (dont ${d.sessions_en_cours} en cours)`],
        ["Slugs", h("span", {}, h("span", { class: "badge ok" }, d.slugs_conformes + " conformes"), " ",
          d.slugs_differents.length ? h("span", { class: "badge danger" }, d.slugs_differents.length + " différents") : null)],
        (c.upper || c.lower) ? ["Lettre lecteur", `${c.upper} en C--, ${c.lower} en c--`] : null]),
      d.slugs_differents.length ? h("ul", { class: "list" }, d.slugs_differents.map((x) => h("li", {}, h("span", { class: "p" }, x.dossier + " ≠ " + x.calcule)))) : null),
      h("div", { class: "panel" }, h("h3", {}, "Dossier de lancement"), kv([
        ["Dossier", mono(d.cwd_realpath)], ["Slug calculé", mono(d.slug_calcule)],
        ["Dossier projet", d.slug_existe ? "existe" : "pas encore créé"]])),
    ));
}

// ===================================================================================
// Réglages : apparence, raccourcis, fichiers, sauvegardes, mises à jour
// ===================================================================================
function applyTheme(theme) {
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}

function settingSelect(label, hint, value, choices, onchange) {
  const sel = h("select", { onchange: (e) => onchange(e.target.value, e.target) },
    choices.map(([v, t]) => h("option", { value: v, selected: String(v) === String(value) }, t)));
  return h("div", { class: "setting-row" }, h("span", {}, h("span", { class: "lbl" }, label), h("span", { class: "hint" }, hint)), sel);
}

async function loadSettings() {
  const box = $("#settings");
  let sc, upd, bk;
  try {
    [sc, upd, bk] = await Promise.all([api("/api/shortcuts"), api("/api/update"), api("/api/backups")]);
  } catch (e) { clear(box).append(h("div", { class: "note danger" }, e.message)); return; }
  clear(box).append(h("h2", {}, "Réglages"), h("p", { class: "muted" }, "Apparence, raccourcis, sauvegardes et mises à jour. Les options d'export reprennent automatiquement vos derniers choix."));

  // Apparence
  box.append(h("div", { class: "panel settings-card" }, h("h3", {}, "Apparence"),
    settingSelect("Thème", "« Système » suit le réglage clair ou sombre de l'ordinateur.", (state.info && state.info.theme) || "system",
      [["system", "Système"], ["light", "Clair"], ["dark", "Sombre"]], async (v) => {
        applyTheme(v);
        state.info.theme = v;
        try { await api("/api/prefs", { method: "POST", body: { theme: v } }); } catch (e) { toast(e.message, true); }
      })));

  // Raccourcis
  const card = h("div", { class: "panel settings-card" }, h("h3", {}, "Raccourcis"));
  if (!sc.supported) {
    card.append(h("p", { class: "muted" }, "Non pris en charge sur ce système : lancez « CCTransfert gui »."));
  } else {
    const toggle = (key, label, hint, disabled) => h("label", { class: "check" },
      h("input", { type: "checkbox", checked: sc[key], disabled, onchange: async (e) => {
        e.target.disabled = true;
        try {
          const r = await api("/api/shortcuts", { method: "POST", body: { [key]: e.target.checked } });
          toast(key === "assoc" ? (e.target.checked ? "Fichiers .CCTransfert associés" : "Association retirée")
            : e.target.checked ? "Raccourci ajouté" : "Raccourci retiré");
          Object.assign(sc, r);
        } catch (err) { toast(err.message, true); e.target.checked = !e.target.checked; }
        e.target.disabled = false;
      } }),
      h("span", {}, h("span", { class: "lbl" }, label), h("span", { class: "hint" }, hint)));
    card.append(
      toggle("desktop", "Icône sur le bureau", sc.desktop_available ? "Double-clic pour ouvrir CCTransfert." : "Dossier du bureau introuvable.", !sc.desktop_available),
      toggle("menu", "Raccourci dans le " + sc.menu_label, "Retrouvez CCTransfert en tapant son nom dans le " + sc.menu_label + ".", false),
      toggle("assoc", "Ouvrir les fichiers .CCTransfert avec CCTransfert", "Un double-clic sur un fichier reçu l'ouvre directement dans l'onglet Importer.", false));
    if (sc.frozen) card.append(h("p", { class: "muted small" }, "CCTransfert est copié dans ", h("span", { class: "mono" }, sc.install_dir), " pour que les raccourcis restent valides même si le fichier téléchargé est supprimé."));
  }
  box.append(card);

  // Sauvegardes des imports
  const bkInfo = h("p", {});
  const showBk = (b) => {
    clear(bkInfo).append(b.count ? `${b.count} import(s) gardé(s), ${fmtSize(b.size)} — ` : "Aucune sauvegarde pour l'instant — ",
      h("span", { class: "mono small" }, b.dir));
  };
  showBk(bk);
  const clearBtn = h("button", { class: "btn danger", type: "button", disabled: !bk.count }, "Vider l'historique et les sauvegardes…");
  clearBtn.onclick = async () => {
    const ok = await confirmModal({
      title: "Vider l'historique et les sauvegardes ?",
      body: [`Les ${bk.count} import(s) de l'onglet Historique et leurs sauvegardes (${fmtSize(bk.size)}) seront supprimés définitivement.`,
        "Le dernier import ne pourra plus être annulé. Les sessions importées restent en place."],
      ok: "Vider", danger: true,
    });
    if (!ok) return;
    try {
      bk = await api("/api/backups/clear", { method: "POST", body: {} });
      showBk(bk);
      clearBtn.disabled = true;
      toast(`${bk.removed} import(s) supprimé(s) de l'historique`);
    } catch (e) { toast(e.message, true); }
  };
  box.append(h("div", { class: "panel settings-card" }, h("h3", {}, "Historique et sauvegardes"),
    h("p", { class: "muted small" }, "Avant de remplacer une session, l'import en garde une copie pour pouvoir l'annuler."),
    bkInfo,
    settingSelect("Garder", "Les imports plus anciens et leurs sauvegardes sont supprimés automatiquement.", bk.keep || "all",
      [["all", "tous les imports"], [50, "les 50 derniers"], [20, "les 20 derniers"], [10, "les 10 derniers"], [5, "les 5 derniers"]],
      async (v) => {
        try {
          bk = await api("/api/backups", { method: "POST", body: { keep: v === "all" ? null : Number(v) } });
          showBk(bk);
          clearBtn.disabled = !bk.count;
          if (bk.removed) toast(`${bk.removed} ancien(s) import(s) supprimé(s)`);
        } catch (e) { toast(e.message, true); }
      }),
    h("div", { class: "actions" }, clearBtn)));

  // Mises à jour
  const status = h("div", {});
  const showStatus = (r) => {
    clear(status);
    if (r.error) status.append(h("div", { class: "note warn" }, r.error));
    else if (r.available) {
      status.append(updateNotice(r, true));
      if ($("#update-banner").hidden) showUpdatePill(r);
    }
    else if (r.latest) status.append(h("div", { class: "note ok" }, "✓ CCTransfert est à jour (dernière version : " + r.latest.version + ")."));
  };
  const checkBtn = h("button", { class: "btn", type: "button" }, "Vérifier maintenant");
  checkBtn.onclick = () => busy(checkBtn, async () => {
    try { showStatus(await api("/api/update?force=1")); } catch (e) { toast(e.message, true); }
  });
  box.append(h("div", { class: "panel settings-card" }, h("h3", {}, "Mises à jour"),
    h("p", {}, "Version installée : ", h("strong", {}, upd.current), h("span", { class: "muted" }, " · " + upd.kind_label)),
    h("label", { class: "check" },
      h("input", { type: "checkbox", checked: upd.auto_check, onchange: (e) =>
        api("/api/update/settings", { method: "POST", body: { auto_check: e.target.checked } }).catch((err) => toast(err.message, true)) }),
      h("span", {}, h("span", { class: "lbl" }, "Vérifier automatiquement au démarrage"),
        h("span", { class: "hint" }, "Au plus une fois par jour, auprès de GitHub ; rien d'autre n'est envoyé."))),
    h("label", { class: "check" },
      h("input", { type: "checkbox", checked: upd.channel === "beta", onchange: async (e) => {
        try {
          await api("/api/update/settings", { method: "POST", body: { channel: e.target.checked ? "beta" : "stable" } });
          showStatus(await api("/api/update?force=1"));
        } catch (err) { toast(err.message, true); }
      } }),
      h("span", {}, h("span", { class: "lbl" }, "Recevoir les versions de test"),
        h("span", { class: "hint" }, "Les pré-versions (bêta) arrivent avant la version finale ; elles peuvent contenir des défauts."))),
    h("div", { class: "actions" }, checkBtn), status));
  if (upd.latest) showStatus(upd);
}

// Premier lancement : proposer une fois l'icône sur le bureau et le raccourci dans le menu.
// Quelle que soit la réponse (même Échap), on ne redemande plus : tout reste dans Réglages.
async function offerShortcuts() {
  let sc;
  try { sc = await api("/api/shortcuts"); } catch (e) { return; }
  if (!sc.first_run_offer) return;
  const box = (label, hint, checked, disabled) => {
    const input = h("input", { type: "checkbox", checked, disabled });
    return [input, h("label", { class: "check" }, input, h("span", {}, h("span", { class: "lbl" }, label), h("span", { class: "hint" }, hint)))];
  };
  const [desk, deskRow] = box("Icône sur le bureau", sc.desktop_available ? "Double-clic pour ouvrir CCTransfert." : "Dossier du bureau introuvable.", sc.desktop_available, !sc.desktop_available);
  const [menu, menuRow] = box("Raccourci dans le " + sc.menu_label, "Retrouvez CCTransfert en tapant son nom dans le " + sc.menu_label + ".", true, false);
  const [assoc, assocRow] = box("Ouvrir les fichiers .CCTransfert avec CCTransfert", "Un double-clic sur un fichier reçu l'ouvre dans l'onglet Importer.", true, false);
  const ok = await confirmModal({
    title: "Ajouter CCTransfert à votre ordinateur ?",
    body: ["Pour le lancer plus facilement la prochaine fois :", deskRow, menuRow, assocRow,
      h("p", { class: "muted small" }, "Vous pourrez les ajouter ou les retirer à tout moment dans l'onglet Réglages.")],
    ok: "Ajouter", cancel: "Non merci",
  });
  const want = { desktop: ok && desk.checked && !desk.disabled, menu: ok && menu.checked, assoc: ok && assoc.checked };
  if (!want.desktop && !want.menu && !want.assoc) {
    api("/api/shortcuts/offered", { method: "POST", body: {} }).catch(() => {});
    if (ok) toast("Aucun raccourci ajouté ; ils restent disponibles dans Réglages.");
    return;
  }
  try {
    await api("/api/shortcuts", { method: "POST", body: want });
    const done = [want.desktop && "icône sur le bureau", want.menu && "raccourci dans le " + sc.menu_label, want.assoc && "fichiers .CCTransfert associés"].filter(Boolean);
    toast("Ajouté : " + done.join(", "));
  } catch (e) { toast(e.message, true); }
}

function notesBlock(latest) {
  return latest.notes ? h("div", { class: "notes" }, latest.notes) : null;
}

function updateNotice(r, withNotes) {
  const v = r.latest.version;
  const box = h("div", { class: "note info" }, h("strong", {}, "Version " + v + " disponible"), " (vous avez " + r.current + ").");
  if (r.skipped) box.append(h("div", { class: "muted small" }, "Vous aviez choisi d'ignorer cette version ; vous pouvez l'installer quand vous voulez."));
  if (r.can_auto) {
    box.append(h("div", { class: "row mt8" }, h("button", { class: "btn primary small", type: "button", onclick: () => startUpdate(r) }, "Mettre à jour")));
  } else if (r.instructions) {
    box.append(h("div", { class: "cmd" }, h("code", {}, r.instructions), copyBtn(r.instructions)));
  }
  if (withNotes && r.latest.notes) box.append(h("details", {}, h("summary", {}, "Nouveautés"), notesBlock(r.latest)));
  return box;
}

async function autoCheckUpdate() {
  let r;
  try { r = await api("/api/update"); } catch (e) { return; }
  if (!r.available) return;
  if (r.skipped) showUpdatePill(r);  // version ignorée : pas de bandeau, mais on peut encore l'accepter
  else showUpdateBanner(r);
}

// Petit bouton à côté du numéro de version : reste visible quand le bandeau est refermé
// (« Plus tard » ou « Ignorer cette version »), pour accepter la mise à jour plus tard.
function showUpdatePill(r) {
  const p = $("#update-pill");
  p.textContent = "Mise à jour " + r.latest.version + " disponible";
  p.title = "Afficher la mise à jour proposée";
  p.onclick = () => showUpdateBanner(r);
  p.hidden = false;
}

function showUpdateBanner(r) {
  $("#update-pill").hidden = true;
  const b = clear($("#update-banner"));
  const v = r.latest.version;
  const close = () => { b.hidden = true; showUpdatePill(r); };
  b.append(h("span", { class: "grow" }, h("strong", {}, "Une nouvelle version de CCTransfert est disponible : " + v), " (vous avez " + r.current + ")."),
    h("button", { class: "btn small ghost", type: "button", onclick: () => confirmModal({
      title: "Nouveautés de la version " + v, body: [notesBlock(r.latest) || "Aucune note de version."], ok: "Fermer", cancel: "Fermer" }) }, "Nouveautés"),
    r.can_auto
      ? h("button", { class: "btn small primary", type: "button", onclick: () => startUpdate(r) }, "Mettre à jour")
      : h("button", { class: "btn small", type: "button", onclick: () => { showTab("settings"); } }, "Comment mettre à jour"),
    h("button", { class: "btn small ghost", type: "button", onclick: close }, "Plus tard"),
    ...(r.skipped ? [] : [h("button", { class: "btn small ghost", type: "button", title: "Ne plus afficher ce bandeau pour cette version ; elle reste proposée en haut, à côté du numéro de version.", onclick: () => {
      api("/api/update/skip", { method: "POST", body: { version: v } }).catch(() => {});
      r.skipped = true;
      close();
    } }, "Ignorer cette version")]));
  b.hidden = false;
}

async function startUpdate(r) {
  const v = r.latest.version;
  const ok = await confirmModal({
    title: "Mettre à jour vers la version " + v + " ?",
    body: ["CCTransfert va télécharger la version " + v + ", vérifier son empreinte (sha256), puis redémarrer. Vos sessions et vos réglages ne sont pas touchés.", notesBlock(r.latest)].filter(Boolean),
    ok: "Mettre à jour",
  });
  if (!ok) return;
  $("#update-pill").hidden = true;
  const b = clear($("#update-banner"));
  b.append(h("span", { class: "spinner" }), " Téléchargement et installation de la version " + v + "…");
  b.hidden = false;
  try {
    await api("/api/update/apply", { method: "POST", body: { open: (state.bundle && state.bundle.path) || OPEN_PATH || (state.info && state.info.preload) || "" } });
    document.body.textContent = "";
    document.body.append(h("div", { class: "empty big" }, h("div", { class: "empty-icon" }, "✓"),
      h("p", {}, "Version " + v + " installée."), h("p", { class: "muted" }, "CCTransfert redémarre dans une nouvelle fenêtre ; celle-ci va se fermer.")));
    setTimeout(() => window.close(), 5000);
  } catch (e) {
    clear(b).append(h("span", { class: "grow" }, "Mise à jour impossible : " + e.message),
      h("button", { class: "btn small ghost", type: "button", onclick: () => { b.hidden = true; showUpdatePill(r); } }, "Fermer"));
  }
}

// ===================================================================================
// Démarrage
// ===================================================================================
function heartbeat() {
  api("/api/ping", { method: "POST", body: { page: PAGE_ID } }).catch(() => {});
}

async function init() {
  if (!TOKEN) {
    document.body.textContent = "Jeton manquant : ouvrez l'interface avec la commande CCTransfert gui.";
    return;
  }
  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => showTab(t.dataset.tab)));
  $("#search").addEventListener("input", (e) => { state.search = e.target.value; renderList(); });
  $("#project").addEventListener("change", (e) => { state.project = e.target.value; renderList(); });
  $("#picker-ok").onclick = () => pickerDone($("#picker-path").value.trim() || picker.path);
  $("#picker-path").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); browse(e.target.value); } });
  $("#undo-last").onclick = () => undoLast();
  $("#quit").onclick = async () => {
    try { await api("/api/quit", { method: "POST" }); } catch (e) { /* déjà arrêté */ }
    document.body.textContent = "";
    document.body.append(h("div", { class: "empty big" }, h("div", { class: "empty-icon" }, "✓"), h("p", {}, "CCTransfert est arrêté."), h("p", { class: "muted" }, "Vous pouvez fermer cette fenêtre.")));
    window.close();
  };
  initImport();

  heartbeat();
  setInterval(heartbeat, 20000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) heartbeat(); });
  window.addEventListener("pagehide", () => navigator.sendBeacon(
    "/api/bye?" + new URLSearchParams({ t: TOKEN, page: PAGE_ID })));

  try {
    state.info = await api("/api/state");
  } catch (e) {
    toast(e.message, true);
    return;
  }
  const i = state.info;
  $("#ver").textContent = "v" + i.version;
  $("#machine").textContent = `${i.user}@${i.hostname} · ${i.os}${i.wsl ? " (WSL)" : ""} · Claude Code ${i.claude_version || "?"}`;
  $("#machine").title = "Config : " + i.config_dir;
  await loadSessions();
  autoCheckUpdate();
  offerShortcuts();
  const toOpen = OPEN_PATH || i.preload;
  if (toOpen) {
    showTab("import");
    openBundle(toOpen);
  }
}

init();
