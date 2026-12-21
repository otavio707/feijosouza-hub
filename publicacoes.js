// ============================================================================
// Hub Feijó Souza — aba Publicações (Diário de Justiça Eletrônico Nacional, DJEN).
// ============================================================================
// Carregado depois do processos.js. Usa as globais do app.js (sb, currentUser, currentProfile,
// escapeHtml, goToPanel, hubPush). Etapa 2: LEITURA — abas, filtros, texto completo, contador no menu
// e a aba "Publicações" dentro do processo. Tratar/descartar entram na Etapa 3.
// A trava de verdade é o RLS: toda a equipe lê as publicações; só o servidor grava (função publications-sync).

(function () {
  "use strict";

  const esc = (s) => escapeHtml(String(s ?? ""));
  const $ = (id) => document.getElementById(id);
  const PAGE = 50;
  const INPUT = "border border-slate-200 rounded-lg px-3 py-2 text-sm bg-white w-full";
  const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

  const STATUS = { nao_tratada: "Não tratadas", tratada: "Tratadas", descartada: "Descartadas" };
  const STATUS_ONE = { nao_tratada: "Não tratada", tratada: "Tratada", descartada: "Descartada", historico: "Histórico do processo" };

  const st = {
    tab: "nao_tratada",
    f: { lawyer: "", court: "", type: "", from: "", to: "", link: "", q: "" },
    view: "todos", // todos | or (Otávio e Ricardo) | fel (Felipe)
    sort: "data_desc",
    viewCounts: { todos: 0, or: 0, fel: 0 },
    rows: [],
    total: 0,
    counts: { nao_tratada: 0, tratada: 0, descartada: 0 },
    open: new Set(),
    bodies: new Map(),
    lawyers: [],
    courts: [],
    types: [],
    lastOk: null,
    health: null,
    loading: false,
    error: "",
    seq: 0,
  };

  // O estilo desta tela fica no style.css (a política de segurança do site não aceita <style> embutido).
  function injectStyle() {}

  // ---- grupos de advogados (pelo primeiro nome) e ordenação ---------------------
  const GROUPS = {
    or: { label: "Otávio e Ricardo", test: (n) => /^(otavio|ricardo)\b/.test(norm(n)) },
    fel: { label: "Felipe", test: (n) => /^felipe\b/.test(norm(n)) },
  };
  const groupIds = (g) => st.lawyers.filter((l) => GROUPS[g].test(l.name)).map((l) => l.id);
  const needsJoin = () => !!st.f.lawyer || st.view !== "todos";
  const SORTS = {
    data_desc: "Data: mais nova primeiro",
    data_asc: "Data: mais antiga primeiro",
    tribunal: "Tribunal",
    processo: "Número do processo",
  };
  function applySort(q) {
    switch (st.sort) {
      case "data_asc": return q.order("available_on", { ascending: true }).order("id", { ascending: true });
      case "tribunal": return q.order("court", { ascending: true }).order("available_on", { ascending: false }).order("id", { ascending: false });
      case "processo": return q.order("process_number", { ascending: true }).order("available_on", { ascending: false }).order("id", { ascending: false });
      default: return q.order("available_on", { ascending: false }).order("id", { ascending: false });
    }
  }
  async function ensureLawyers() {
    if (st.lawyers.length) return;
    const lw = await sb.from("pub_lawyers").select("id,name,oab_number,oab_uf,active").order("name");
    st.lawyers = lw.data || [];
  }
  // Quantas "não tratadas" cada visão tem (não depende dos outros filtros).
  async function countView(v) {
    let q;
    if (v === "todos") q = sb.from("publications").select("id", { count: "exact", head: true });
    else {
      const ids = groupIds(v);
      if (!ids.length) return 0;
      q = sb.from("publications").select("id,lawyers:publication_lawyers!inner(lawyer_id)", { count: "exact", head: true }).in("lawyers.lawyer_id", ids);
    }
    const r = await q.eq("status", "nao_tratada");
    return r.error ? 0 : r.count || 0;
  }

  // ---- formatadores -----------------------------------------------------------
  const digits = (s) => String(s || "").replace(/\D/g, "");
  function fmtCnj(n) {
    const d = digits(n);
    if (d.length !== 20) return String(n || "");
    return `${d.slice(0, 7)}-${d.slice(7, 9)}.${d.slice(9, 13)}.${d.slice(13, 14)}.${d.slice(14, 16)}.${d.slice(16)}`;
  }
  const fmtDate = (iso) => (iso ? iso.split("-").reverse().join("/") : "—");
  function fmtDateTime(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (isNaN(d)) return "—";
    return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  }
  const oneLine = (s) => String(s || "").replace(/\s+/g, " ").trim();
  // O texto do DJEN muitas vezes vem como HTML. Converte para texto puro (o DOMParser não executa nada).
  function htmlToText(s) {
    let t = String(s || "");
    if (!/<[a-z!\/]/i.test(t)) return t;
    t = t.replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|section|tr|li|h[1-6]|table)>/gi, "\n")
      .replace(/<\/t[dh]>/gi, " ");
    const doc = new DOMParser().parseFromString(t, "text/html");
    return (doc.body.textContent || "").replace(/[ \t\f\v\u00a0]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }
  const snippet = (s) => {
    const t = oneLine(htmlToText(s));
    return t.length > 320 ? t.slice(0, 320) + "…" : t;
  };
  function flash(text) {
    const el = document.createElement("div");
    el.textContent = text;
    el.style.cssText = "position:fixed;left:50%;bottom:1.5rem;transform:translateX(-50%);background:#222E40;color:#fff;padding:.5rem 1rem;border-radius:.6rem;font-size:.85rem;z-index:9999";
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2200);
  }

  // ---- consulta ---------------------------------------------------------------
  const COLS =
    "id,djen_id,process_number,court,organ,available_on,comm_type,doc_type,class_name,body,link,process_id,status,note,discard_reason,treated_by,treated_at,activity_id," +
    "processes(id,title,client_name,cnj_number),lawyers:publication_lawyers!inner(lawyer_id),all_lawyers:publication_lawyers(lawyer_id)";
  const COLS_NOLAW =
    "id,djen_id,process_number,court,organ,available_on,comm_type,doc_type,class_name,body,link,process_id,status,note,discard_reason,treated_by,treated_at,activity_id," +
    "processes(id,title,client_name,cnj_number),all_lawyers:publication_lawyers(lawyer_id)";

  function applyFilters(q, status) {
    const f = st.f;
    if (status) q = q.eq("status", status);
    if (f.lawyer) q = q.eq("lawyers.lawyer_id", Number(f.lawyer));
    else if (st.view !== "todos") {
      const ids = groupIds(st.view);
      q = q.in("lawyers.lawyer_id", ids.length ? ids : [-1]);
    }
    if (f.court) q = q.eq("court", f.court);
    if (f.type) q = q.eq("comm_type", f.type);
    if (f.from) q = q.gte("available_on", f.from);
    if (f.to) q = q.lte("available_on", f.to);
    if (f.link === "com") q = q.not("process_id", "is", null);
    if (f.link === "sem") q = q.is("process_id", null);
    const term = oneLine(f.q).replace(/[,()%*\\]/g, " ").trim();
    if (term) {
      const dg = digits(term);
      if (/^[\d.\-\/\s]+$/.test(term) && dg.length >= 6) q = q.ilike("process_number", `%${dg}%`);
      else q = q.or(`organ.ilike.%${term}%,class_name.ilike.%${term}%,comm_type.ilike.%${term}%,body.ilike.%${term}%`);
    }
    return q;
  }

  async function loadFilterOptions() {
    const [lw, ct, ok] = await Promise.all([
      sb.from("pub_lawyers").select("id,name,oab_number,oab_uf,active").order("name"),
      sb.from("publications").select("court,comm_type").limit(2000),
      sb.from("pub_runs").select("finished_at").eq("ok", true).order("finished_at", { ascending: false }).limit(1),
    ]);
    st.lawyers = lw.data || [];
    const courts = new Set(), types = new Set();
    (ct.data || []).forEach((r) => { if (r.court) courts.add(r.court); if (r.comm_type) types.add(r.comm_type); });
    st.courts = [...courts].sort();
    st.types = [...types].sort();
    st.lastOk = ok.data && ok.data[0] ? ok.data[0].finished_at : null;
  }

  async function fetchViewCounts() {
    const [t, o, f] = await Promise.all([countView("todos"), countView("or"), countView("fel")]);
    st.viewCounts = { todos: t, or: o, fel: f };
  }

  async function fetchCounts() {
    const one = async (status) => {
      let q = sb.from("publications").select(needsJoin() ? "id,lawyers:publication_lawyers!inner(lawyer_id)" : "id", { count: "exact", head: true });
      q = applyFilters(q, status);
      const r = await q;
      return r.error ? 0 : r.count || 0;
    };
    const [a, b, c] = await Promise.all([one("nao_tratada"), one("tratada"), one("descartada")]);
    st.counts = { nao_tratada: a, tratada: b, descartada: c };
  }

  async function fetchRows(append) {
    const from = append ? st.rows.length : 0;
    let q = sb.from("publications").select(needsJoin() ? COLS : COLS_NOLAW, { count: "exact" });
    q = applySort(applyFilters(q, st.tab)).range(from, from + PAGE - 1);
    const r = await q;
    if (r.error) throw r.error;
    st.rows = append ? st.rows.concat(r.data || []) : r.data || [];
    st.total = r.count || 0;
  }

  async function load(append) {
    const my = ++st.seq;
    st.loading = true;
    st.error = "";
    paint();
    try {
      await Promise.all([fetchRows(append), append ? Promise.resolve() : fetchCounts(), append ? Promise.resolve() : fetchViewCounts()]);
    } catch (e) {
      console.error("Publicações:", e);
      st.error = "Não consegui carregar as publicações. Tente de novo em instantes.";
    }
    if (my !== st.seq) return;
    st.loading = false;
    paint();
    refreshBadge();
  }

  // ---- saúde da busca (aviso na tela e bolinha vermelha no menu) -------------------
  function bizDaysSince(iso) {
    // dias úteis (seg-sex) entre a data e hoje, sem contar feriados
    if (!iso) return 999;
    const d = new Date(iso); const t = new Date();
    d.setHours(0, 0, 0, 0); t.setHours(0, 0, 0, 0);
    let n = 0;
    while (d < t) { d.setDate(d.getDate() + 1); const w = d.getDay(); if (w !== 0 && w !== 6) n++; }
    return n;
  }
  function ago(iso) {
    if (!iso) return "nunca";
    const h = Math.floor((Date.now() - new Date(iso).getTime()) / 3600000);
    if (h < 1) return "há menos de 1 hora";
    if (h < 48) return `há ${h} hora${h === 1 ? "" : "s"}`;
    return `há ${Math.floor(h / 24)} dias`;
  }
  async function loadHealth() {
    const [lw, rs, set, last] = await Promise.all([
      sb.from("pub_lawyers").select("id,name,active,last_run_at,last_ok_at"),
      sb.from("pub_runs").select("id,lawyer_id,ok,error,finished_at").order("id", { ascending: false }).limit(15),
      sb.from("pub_settings").select("alert_after_hours,silence_business_days").eq("id", 1).maybeSingle(),
      sb.from("publications").select("first_seen_at").neq("status", "historico").order("first_seen_at", { ascending: false }).limit(1),
    ]);
    if (lw.error) throw lw.error;
    const hours = (set.data && set.data.alert_after_hours) || 24;
    const silenceDays = (set.data && set.data.silence_business_days) || 3;
    const active = (lw.data || []).filter((l) => l.active);
    const late = active.filter((l) => !l.last_ok_at || Date.now() - new Date(l.last_ok_at).getTime() > hours * 3600000);
    const seen = new Set();
    const failing = [];
    (rs.data || []).forEach((r) => {
      if (seen.has(r.lawyer_id)) return;
      seen.add(r.lawyer_id);
      if (r.ok === false) { const l = active.find((x) => x.id === r.lawyer_id); if (l) failing.push(l); }
    });
    const lastSeen = last.data && last.data[0] ? last.data[0].first_seen_at : null;
    const silent = bizDaysSince(lastSeen) >= silenceDays;
    st.health = { hours, silenceDays, active, late, failing, lastSeen, silent, problem: late.length > 0 || failing.length > 0 };
    return st.health;
  }
  function healthHtml() {
    const h = st.health;
    if (!h) return "";
    const isAdm = typeof currentProfile !== "undefined" && currentProfile && currentProfile.is_admin;
    const btn = isAdm ? ` <button type="button" class="pub-health-btn" data-pub-sync-now>Buscar agora</button>` : "";
    const first = (l) => esc(l.name.split(" ")[0]);
    if (h.problem) {
      const names = [...new Set([...h.late, ...h.failing].map(first))].join(", ");
      const det = h.active.map((l) => `${first(l)}: ${ago(l.last_ok_at)}`).join(" · ");
      return `<div class="pub-health is-bad" role="alert"><strong>Atenção: a busca de publicações não está funcionando como deveria.</strong> Sem busca com sucesso há mais de ${h.hours} horas ou com erro para: ${names}. Enquanto isso, novas publicações podem não estar chegando. Avise a administração.${btn}<div class="pub-health-det">Última busca com sucesso: ${det}</div></div>`;
    }
    if (h.silent) {
      return `<div class="pub-health is-warn">Nenhuma publicação nova chegou há ${h.silenceDays} dias úteis ou mais (última chegada ${ago(h.lastSeen)}). A busca está rodando; pode ser só um período sem publicações.${btn}</div>`;
    }
    return `<div class="pub-health is-ok">Busca em dia. Última chegada de publicação ${ago(h.lastSeen)}.${btn}</div>`;
  }
  async function syncNow(btn) {
    btn.disabled = true; btn.textContent = "Buscando…";
    try {
      const r = await sb.functions.invoke("publications-sync", { body: { action: "sync" } });
      if (r.error) throw r.error;
      const d = r.data || {};
      if (d.ok === false) throw new Error(d.error || "a busca não retornou");
      const sy = d.sync || {};
      flash(`Busca concluída: ${sy.created ?? 0} nova(s) de ${sy.fetched ?? 0} encontrada(s)${sy.failed ? `, ${sy.failed} com erro` : ""}.`);
    } catch (e) {
      console.error("Buscar agora:", e);
      flash("A busca falhou. Tente de novo em instantes.");
    }
    await refreshHealth();
    await loadFilterOptions();
    await load(false);
  }
  async function refreshHealth() {
    try {
      if (typeof currentUser === "undefined" || !currentUser) return;
      const h = await loadHealth();
      document.querySelectorAll("#pub-health-dot").forEach((el) => {
        el.classList.toggle("hidden", !h.problem);
        el.title = "A busca de publicações precisa de atenção";
      });
    } catch (e) { /* o aviso é só um apoio */ }
  }
  const refreshBadge = refreshHealth;
  (function bootHealth() {
    let tries = 0;
    const t = setInterval(() => {
      tries++;
      if (typeof currentUser !== "undefined" && currentUser) { clearInterval(t); refreshHealth(); }
      else if (tries > 90) clearInterval(t);
    }, 1000);
    setInterval(refreshHealth, 5 * 60 * 1000);
  })();
  window.pubRefreshBadge = refreshBadge;

  // ---- tela -------------------------------------------------------------------
  function lawyerChips(r) {
    const ids = (r.all_lawyers || []).map((x) => x.lawyer_id);
    return ids
      .map((id) => st.lawyers.find((l) => l.id === id))
      .filter(Boolean)
      .map((l) => `<span class="pub-chip">${esc(l.name.split(" ")[0])}</span>`)
      .join(" ");
  }

  function whoWhen(r) {
    let who = "";
    try { who = (window.pubPersonName && r.treated_by && window.pubPersonName(r.treated_by)) || ""; } catch (e) { /* sem nome */ }
    return `${who ? "por " + esc(who) + " " : ""}${r.treated_at ? "em " + esc(fmtDateTime(r.treated_at)) : ""}`.trim();
  }

  function rowHtml(r, inProc) {
    const open = st.open.has(r.id);
    const p = r.processes;
    const cnj = fmtCnj(r.process_number);
    const stChip = r.status === "nao_tratada" ? "" : `<span class="pub-chip ${r.status === "tratada" ? "is-ok" : "is-mute"}">${STATUS_ONE[r.status]}</span>`;
    const link = inProc ? "" : p
      ? `<p class="pub-title">${esc(p.title)}</p><p class="pub-sub">Cliente: ${esc(p.client_name || "—")}</p>`
      : `<p class="pub-sub" style="margin-top:.3rem"><span class="pub-chip is-warn">Processo não cadastrado no Nemo</span></p>`;
    const body = st.bodies.get(r.id) ?? r.body;
    const hasProc = !!(r.process_id || p);
    const act = (k, label) => `<button type="button" data-pub-act="${k}" data-pub-id="${r.id}">${label}</button>`;
    let acts = "";
    if (r.status === "nao_tratada") {
      acts += act("tratar", "Tratar") + act("descartar", "Descartar");
      if (!hasProc) acts += act("cadastrar", "Cadastrar processo");
    } else if (r.status !== "historico") {
      acts += act("desfazer", "Desfazer");
      if (r.status === "tratada" && r.activity_id) acts += act("ver-ativ", "Ver atividade criada");
    }
    return `
      <article class="pub-row${open ? " is-open" : ""}" data-pub-id="${r.id}">
        <div class="pub-head">
          <span class="pub-court">${esc(r.court || "—")}</span>
          <span>${fmtDate(r.available_on)}</span>
          <button type="button" class="pub-cnj" data-pub-copy="${esc(cnj)}" title="Clique para copiar o número">${esc(cnj)}</button>
          ${r.comm_type ? `<span class="pub-chip">${esc(r.comm_type)}</span>` : ""}
          ${stChip}
          <span style="margin-left:auto">${lawyerChips(r)}</span>
        </div>
        ${link}
        <p class="pub-sub">${esc([r.organ, r.class_name].filter(Boolean).join(" · "))}</p>
        ${open ? `<div class="pub-full">${esc(htmlToText(body) || "(sem texto)")}</div>` : `<p class="pub-snip">${esc(snippet(r.body))}</p>`}
        ${r.status !== "nao_tratada" && r.status !== "historico" ? `<p class="pub-sub" style="margin-top:.35rem">${STATUS_ONE[r.status]} ${whoWhen(r)}${r.status === "descartada" && r.discard_reason ? ` · Motivo: ${esc(r.discard_reason)}` : ""}${r.status === "tratada" && r.note ? ` · Observação: ${esc(r.note)}` : ""}</p>` : ""}
        <div class="pub-actions">
          <button type="button" data-pub-toggle="${r.id}">${open ? "Recolher texto" : "Ver texto completo"}</button>
          ${p && !inProc ? `<button type="button" data-pub-open-proc="${p.id}">Abrir processo no Nemo</button>` : ""}
          ${r.link ? `<a href="${esc(r.link)}" target="_blank" rel="noopener noreferrer">Abrir no DJEN</a>` : ""}
          ${acts}
        </div>
      </article>`;
  }

  function filtersHtml() {
    const f = st.f;
    const opt = (v, l, cur) => `<option value="${esc(v)}"${String(cur) === String(v) ? " selected" : ""}>${esc(l)}</option>`;
    return `
      <div class="pub-filters">
        <div><label>Advogado</label><select class="${INPUT}" data-pub-f="lawyer">${opt("", "Todos", f.lawyer)}${st.lawyers.filter((l) => st.view === "todos" || GROUPS[st.view].test(l.name)).map((l) => opt(l.id, l.name, f.lawyer)).join("")}</select></div>
        <div><label>Tribunal</label><select class="${INPUT}" data-pub-f="court">${opt("", "Todos", f.court)}${st.courts.map((c) => opt(c, c, f.court)).join("")}</select></div>
        <div><label>Tipo</label><select class="${INPUT}" data-pub-f="type">${opt("", "Todos", f.type)}${st.types.map((c) => opt(c, c, f.type)).join("")}</select></div>
        <div><label>Processo no Nemo</label><select class="${INPUT}" data-pub-f="link">${opt("", "Todos", f.link)}${opt("com", "Já cadastrado", f.link)}${opt("sem", "Ainda não cadastrado", f.link)}</select></div>
        <div><label>De</label><input type="date" class="${INPUT}" data-pub-f="from" value="${esc(f.from)}" /></div>
        <div><label>Até</label><input type="date" class="${INPUT}" data-pub-f="to" value="${esc(f.to)}" /></div>
      </div>
      <div class="pub-bar">
        <input type="search" id="pub-q" class="${INPUT}" style="max-width:26rem" placeholder="Buscar por número do processo, órgão ou texto" value="${esc(f.q)}" />
        <button type="button" class="btn-primary" data-pub-search>Buscar</button>
        <select class="${INPUT}" style="max-width:15rem" data-pub-sort title="Ordem da lista">${Object.entries(SORTS).map(([k, l]) => opt(k, l, st.sort)).join("")}</select>
        <button type="button" class="text-sm underline text-brand-slate" data-pub-clear>Limpar filtros</button>
      </div>`;
  }

  function paint() {
    const root = $("pub-root");
    if (!root) return;
    const view = (k, label) => `<button type="button" class="pub-tab${st.view === k ? " is-on" : ""}" data-pub-view="${k}">${label}<small>${st.viewCounts[k]}</small></button>`;
    const tab = (k) => `<button type="button" class="pub-tab${st.tab === k ? " is-on" : ""}" data-pub-tab="${k}">${STATUS[k]}<small>${st.counts[k]}</small></button>`;
    let list;
    if (st.error) list = `<p class="text-sm text-red-700">${esc(st.error)}</p>`;
    else if (st.loading && !st.rows.length) list = `<p class="text-sm text-brand-slate">Carregando…</p>`;
    else if (!st.rows.length) list = `<p class="text-sm text-brand-slate">Nenhuma publicação nesta lista.</p>`;
    else list = st.rows.map((x) => rowHtml(x)).join("");
    const more = st.rows.length < st.total ? `<div style="text-align:center;margin:.75rem 0"><button type="button" class="btn-primary" data-pub-more>${st.loading ? "Carregando…" : `Ver mais (${st.total - st.rows.length})`}</button></div>` : "";
    const keepQ = document.activeElement && document.activeElement.id === "pub-q";
    const caret = keepQ ? document.activeElement.selectionStart : 0;
    root.innerHTML = `
      ${healthHtml()}
      <p class="text-xs text-brand-slate mb-3">Publicações do Diário de Justiça Eletrônico Nacional dos advogados do escritório. Última busca com sucesso: <strong>${fmtDateTime(st.lastOk)}</strong>.</p>
      <div class="flex gap-2 mb-2 overflow-x-auto" title="Não tratadas em cada grupo">${view("or", GROUPS.or.label)}${view("fel", GROUPS.fel.label)}${view("todos", "Todos")}</div>
      ${filtersHtml()}
      <div class="flex gap-2 mb-3 overflow-x-auto">${tab("nao_tratada")}${tab("tratada")}${tab("descartada")}</div>
      ${list}${more}`;
    if (keepQ) { const q = $("pub-q"); q.focus(); try { q.setSelectionRange(caret, caret); } catch (e) { /* ok */ } }
  }

  // ---- ações ------------------------------------------------------------------
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); flash("Número copiado."); }
    catch (e) {
      const ta = document.createElement("textarea");
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); flash("Número copiado."); } catch (e2) { flash("Não consegui copiar."); }
      ta.remove();
    }
  }

  async function openProcessInNemo(id) {
    if (typeof goToPanel !== "function" || !window.restoreProcesses) return;
    goToPanel("processos", { skipRender: true, noPush: true });
    await window.restoreProcesses({ view: "detail", openId: id, tab: "resumo", back: [] });
    if (typeof hubPush === "function") hubPush({ panel: "processos", ...(window.procSnapshot ? window.procSnapshot() : {}) });
  }

  async function toggleOpen(id) {
    if (st.open.has(id)) { st.open.delete(id); paint(); return; }
    st.open.add(id);
    paint();
    if (!st.bodies.has(id)) {
      const r = await sb.from("publications").select("body").eq("id", id).single();
      if (!r.error && r.data) { st.bodies.set(id, r.data.body); paint(); }
    }
  }

  // ---- ações: tratar, descartar, desfazer, cadastrar processo ------------------
  const WAYS = [
    ["atividade", "Criar atividade", "Abre uma tarefa na caixa Contencioso, com a publicação no texto. A controladora designa quem faz."],
    ["historico", "Só registrar no histórico", "Grava uma linha no histórico do processo com o resumo da publicação."],
    ["marcar", "Só marcar como tratada", "Apenas muda a situação. Use a observação para dizer o que foi feito."],
  ];
  const REASONS = ["Não é do escritório", "Duplicada", "Sem providência", "Outro"];

  function pubSummary(r) {
    return `${r.court || "—"} · ${fmtDate(r.available_on)} · ${fmtCnj(r.process_number)}`;
  }
  function openDialog(html) {
    const ov = document.createElement("div");
    ov.className = "fixed inset-0 bg-black/40 flex items-start justify-center p-4";
    ov.style.zIndex = "70";
    ov.innerHTML = `<div class="card w-full max-w-md mt-16" role="dialog" aria-modal="true">${html}</div>`;
    const close = () => ov.remove();
    ov.addEventListener("click", (e) => { if (e.target === ov) close(); });
    document.body.appendChild(ov);
    return { ov, close, $: (sel) => ov.querySelector(sel) };
  }
  const setErr = (d, msg) => { const e = d.$("#pub-err"); if (e) { e.textContent = msg || ""; e.classList.toggle("hidden", !msg); } };

  async function markTreated(row, note, activityId) {
    const patch = { status: "tratada", note: note || null };
    if (activityId) patch.activity_id = activityId;
    const r = await sb.from("publications").update(patch).eq("id", row.id).select("id").single();
    if (r.error) throw r.error;
  }

  function publicationNotes(r) {
    const txt = htmlToText(st.bodies.get(r.id) ?? r.body).slice(0, 4000);
    return [`Publicação do DJEN de ${fmtDate(r.available_on)} (${r.court || "—"}${r.comm_type ? ", " + r.comm_type : ""})`, r.organ ? `Órgão: ${r.organ}` : "", r.class_name ? `Classe: ${r.class_name}` : "", r.link ? `Link: ${r.link}` : "", "", txt].filter((x, i) => x || i === 4).join("\n");
  }

  async function doWay(way, row, note, refresh, dlg) {
    const procId = row.process_id || (row.processes && row.processes.id) || null;
    if (way === "marcar") {
      await markTreated(row, note);
      dlg.close(); flash("Publicação marcada como tratada."); await refresh();
    } else if (way === "historico") {
      const body = `Publicação no DJEN (${row.court || "—"}${row.comm_type ? ", " + row.comm_type : ""}): ${snippet(st.bodies.get(row.id) ?? row.body).slice(0, 700)}${note ? " | Obs.: " + note : ""}`;
      const ins = await sb.from("process_history").insert({ process_id: procId, occurred_on: row.available_on, kind: "publicacao", body });
      if (ins.error) throw ins.error;
      await markTreated(row, note);
      dlg.close(); flash("Registrado no histórico e marcado como tratada."); await refresh();
    } else {
      dlg.close();
      if (!window.pubOpenActivityForm) throw new Error("A janela de atividade não está disponível.");
      const title = `Publicação DJEN${row.comm_type ? " (" + row.comm_type + ")" : ""}: ${oneLine(row.organ || row.court || "")}`.slice(0, 140);
      await window.pubOpenActivityForm({
        processId: procId,
        procTitle: (row.processes && row.processes.title) || "",
        prefill: { kind: "tarefa", title, notes: publicationNotes(row), responsible_id: null, responsible_label: "contencioso" },
        onSaved: async (activityId) => { await markTreated(row, note, activityId); flash("Atividade salva e publicação marcada como tratada."); await refresh(); },
      });
    }
  }

  function openTratar(row, refresh) {
    const hasProc = !!(row.process_id || row.processes);
    const dlg = openDialog(`
      <h3 class="font-heading text-base font-semibold text-brand-navy mb-1">Tratar publicação</h3>
      <p class="text-xs text-brand-slate mb-3">${esc(pubSummary(row))}</p>
      <div class="space-y-2">
        ${WAYS.map(([k, t, d]) => {
          const off = !hasProc && k !== "marcar";
          return `<label class="flex items-start gap-2 text-sm${off ? " opacity-50" : ""}"><input type="radio" name="pub-way" value="${k}" ${k === (hasProc ? "atividade" : "marcar") ? "checked" : ""} ${off ? "disabled" : ""} style="margin-top:.25rem" /><span><b>${t}</b><br><span class="text-xs text-brand-slate">${off ? "Cadastre o processo no Nemo primeiro." : d}</span></span></label>`;
        }).join("")}
      </div>
      <label class="text-xs text-brand-slate block mt-3">Observação (opcional)<textarea id="pub-note" class="${INPUT} mt-1" rows="2" maxlength="2000"></textarea></label>
      <p id="pub-err" class="mt-2 text-sm text-rose-700 hidden"></p>
      <div class="mt-4 flex items-center gap-3"><button type="button" id="pub-ok" class="btn-primary">Continuar</button><button type="button" id="pub-no" class="text-sm text-brand-slate underline">Cancelar</button></div>`);
    const way = () => (dlg.ov.querySelector('input[name="pub-way"]:checked') || {}).value;
    const sync = () => { dlg.$("#pub-ok").textContent = way() === "atividade" ? "Continuar" : "Confirmar"; };
    dlg.ov.addEventListener("change", sync); sync();
    dlg.$("#pub-no").addEventListener("click", dlg.close);
    dlg.$("#pub-ok").addEventListener("click", async () => {
      const b = dlg.$("#pub-ok"); b.disabled = true; setErr(dlg, "");
      try { await doWay(way(), row, dlg.$("#pub-note").value.trim(), refresh, dlg); }
      catch (e) { console.error("Tratar publicação:", e); setErr(dlg, "Não foi possível concluir: " + (e.message || e)); b.disabled = false; }
    });
  }

  function openDescartar(row, refresh) {
    const dlg = openDialog(`
      <h3 class="font-heading text-base font-semibold text-brand-navy mb-1">Descartar publicação</h3>
      <p class="text-xs text-brand-slate mb-3">${esc(pubSummary(row))}</p>
      <label class="text-xs text-brand-slate block">Motivo<select id="pub-reason" class="${INPUT} mt-1">${REASONS.map((x) => `<option>${esc(x)}</option>`).join("")}</select></label>
      <label class="text-xs text-brand-slate block mt-3">Observação<textarea id="pub-note" class="${INPUT} mt-1" rows="2" maxlength="400"></textarea></label>
      <p id="pub-err" class="mt-2 text-sm text-rose-700 hidden"></p>
      <div class="mt-4 flex items-center gap-3"><button type="button" id="pub-ok" class="btn-primary">Descartar</button><button type="button" id="pub-no" class="text-sm text-brand-slate underline">Cancelar</button></div>`);
    dlg.$("#pub-no").addEventListener("click", dlg.close);
    dlg.$("#pub-ok").addEventListener("click", async () => {
      const motivo = dlg.$("#pub-reason").value, obs = dlg.$("#pub-note").value.trim();
      if (motivo === "Outro" && !obs) return setErr(dlg, "Explique o motivo na observação.");
      const reason = (motivo === "Outro" ? obs : obs ? `${motivo}: ${obs}` : motivo).slice(0, 500);
      const b = dlg.$("#pub-ok"); b.disabled = true; setErr(dlg, "");
      try {
        const r = await sb.from("publications").update({ status: "descartada", discard_reason: reason }).eq("id", row.id).select("id").single();
        if (r.error) throw r.error;
        dlg.close(); flash("Publicação descartada."); await refresh();
      } catch (e) { console.error("Descartar publicação:", e); setErr(dlg, "Não foi possível descartar: " + (e.message || e)); b.disabled = false; }
    });
  }

  async function desfazer(row, refresh) {
    const r = await sb.from("publications").update({ status: "nao_tratada", note: null, discard_reason: null, activity_id: null }).eq("id", row.id).select("id").single();
    if (r.error) { console.error("Desfazer:", r.error); return flash("Não foi possível desfazer."); }
    flash("Voltou para Não tratadas."); await refresh();
  }

  // Trata o clique num botão de ação. rows: onde achar a publicação; refresh: recarrega a lista.
  function handleAct(t, rows, refresh) {
    const b = t.closest("[data-pub-act]");
    if (!b) return false;
    const row = rows.find((x) => x.id === Number(b.dataset.pubId));
    if (!row) return true;
    const k = b.dataset.pubAct;
    if (k === "tratar") openTratar(row, refresh);
    else if (k === "descartar") openDescartar(row, refresh);
    else if (k === "desfazer") desfazer(row, refresh);
    else if (k === "ver-ativ" && window.openActivityById) window.openActivityById(row.activity_id);
    else if (k === "cadastrar" && window.pubNewProcess) window.pubNewProcess({ cnj_number: fmtCnj(row.process_number), court: row.court || "" });
    return true;
  }

  function readQ() { const q = $("pub-q"); if (q) st.f.q = q.value; }

  function onClick(e) {
    const t = e.target;
    const c = t.closest("[data-pub-copy]"); if (c) return void copyText(c.dataset.pubCopy);
    const tg = t.closest("[data-pub-toggle]"); if (tg) return void toggleOpen(Number(tg.dataset.pubToggle));
    if (handleAct(t, st.rows, () => load(false))) return;
    const op = t.closest("[data-pub-open-proc]"); if (op) return void openProcessInNemo(Number(op.dataset.pubOpenProc));
    const sn = t.closest("[data-pub-sync-now]"); if (sn) return void syncNow(sn);
    const vw = t.closest("[data-pub-view]");
    if (vw) { readQ(); st.view = vw.dataset.pubView; st.f.lawyer = ""; st.rows = []; return void load(false); }
    const tab = t.closest("[data-pub-tab]"); if (tab) { st.tab = tab.dataset.pubTab; st.rows = []; return void load(false); }
    if (t.closest("[data-pub-more]")) return void load(true);
    if (t.closest("[data-pub-search]")) { readQ(); st.rows = []; return void load(false); }
    if (t.closest("[data-pub-clear]")) { st.f = { lawyer: "", court: "", type: "", from: "", to: "", link: "", q: "" }; st.rows = []; return void load(false); }
  }
  function onChange(e) {
    const so = e.target.closest("[data-pub-sort]");
    if (so) { readQ(); st.sort = so.value; st.rows = []; return void load(false); }
    const f = e.target.closest("[data-pub-f]");
    if (!f) return;
    readQ();
    st.f[f.dataset.pubF] = f.value;
    st.rows = [];
    load(false);
  }
  function onKey(e) {
    if (e.key === "Enter" && e.target && e.target.id === "pub-q") { readQ(); st.rows = []; load(false); }
  }

  let bound = false;
  window.renderPublicacoes = async function () {
    injectStyle();
    const root = $("pub-root");
    if (!root) return;
    if (!bound) {
      bound = true;
      root.addEventListener("click", onClick);
      root.addEventListener("change", onChange);
      root.addEventListener("keydown", onKey);
    }
    st.open = new Set();
    paint();
    try { if (window.pubEnsurePeople) await window.pubEnsurePeople(); } catch (e) { /* nomes ficam de fora */ }
    await Promise.all([loadFilterOptions(), refreshHealth()]);
    await load(false);
  };

  // ---- aba "Publicações" dentro do processo -----------------------------------
  // processos.js chama pubProcessShell(p) ao montar a ficha e pubProcessLoad(p) em seguida.
  async function fetchForProcess(p, dg, btn) {
    const msg = $("pub-fetch-msg");
    btn.disabled = true;
    if (msg) msg.textContent = "Buscando…";
    try {
      const start = new Date(Date.now() - 5000).toISOString();
      const r = await sb.functions.invoke("publications-sync", { body: { action: "process", cnj: dg } });
      if (r.error) throw r.error;
      const d = r.data || {};
      if (d.ok === false) throw new Error(d.error || "a busca não retornou");
      const n = d.created ?? d.new_count ?? d.inserted ?? 0;
      // As encontradas sem advogado ligado e com mais de 3 dias viram "Histórico": ficam só dentro do processo, fora da fila.
      // As dos últimos 3 dias continuam na fila, porque a busca automática das 08h e das 17h as traria de qualquer jeito.
      const flt = dg.length >= 15 ? `process_id.eq.${p.id},process_number.eq.${dg}` : `process_id.eq.${p.id}`;
      const cut = new Date(); cut.setDate(cut.getDate() - 3);
      const cutISO = cut.toISOString().slice(0, 10);
      const fresh = await sb.from("publications").select("id,available_on,all_lawyers:publication_lawyers(lawyer_id)").eq("status", "nao_tratada").gte("first_seen_at", start).or(flt);
      if (fresh.error) throw fresh.error;
      const old = (fresh.data || []).filter((x) => x.available_on < cutISO && !(x.all_lawyers || []).length).map((x) => x.id);
      let kept = 0;
      if (old.length) {
        const up = await sb.from("publications").update({ status: "historico" }).in("id", old).select("id");
        if (up.error) throw up.error;
        kept = (up.data || []).length;
      }
      const recent = (fresh.data || []).length - old.length;
      flash(n ? `${n} publicação(ões) encontrada(s): ${kept} no histórico do processo e ${recent} recente(s) na fila.` : "Nenhuma publicação nova encontrada.");
      await window.pubProcessLoad(p);
      refreshBadge();
    } catch (e) {
      console.error("Buscar publicações do processo:", e);
      if (msg) msg.textContent = "Não foi possível buscar agora. Tente de novo em instantes.";
      btn.disabled = false;
    }
  }

  window.pubProcessShell = function (p) {
    injectStyle();
    return `<div id="pub-proc-box" data-pub-proc="${esc(p.id)}"><p class="text-sm text-brand-slate">Carregando…</p></div>`;
  };
  window.pubProcessLoad = async function (p) {
    const box = $("pub-proc-box");
    if (!box || String(box.dataset.pubProc) !== String(p.id)) return;
    try {
      if (!st.lawyers.length) { const lw = await sb.from("pub_lawyers").select("id,name,oab_number,oab_uf,active"); st.lawyers = lw.data || []; }
      const dg = digits(p.cnj_number);
      const flt = dg.length >= 15 ? `process_id.eq.${p.id},process_number.eq.${dg}` : `process_id.eq.${p.id}`;
      const r = await sb.from("publications").select(COLS_NOLAW).or(flt).order("available_on", { ascending: false }).order("id", { ascending: false }).limit(200);
      if (r.error) throw r.error;
      const rows = r.data || [];
      const cur = $("pub-proc-box");
      if (!cur || String(cur.dataset.pubProc) !== String(p.id)) return;
      const SHOW_FETCH = false; // botão de busca escondido por ora (decisão do escritório)
      const fetchBar = SHOW_FETCH && dg.length >= 15 ? `<div style="margin-bottom:.6rem"><button type="button" class="btn-primary" data-pub-fetch>Buscar publicações deste processo no DJEN</button> <span id="pub-fetch-msg" class="text-xs text-brand-slate"></span></div>` : "";
      const bindFetch = () => {
        const fb = cur.querySelector("[data-pub-fetch]");
        if (fb) fb.onclick = () => fetchForProcess(p, dg, fb);
      };
      if (!rows.length) {
        cur.innerHTML = `${fetchBar}<p class="text-sm text-brand-slate">Nenhuma publicação deste processo foi encontrada até agora nos Diários de Justiça.</p>`;
        bindFetch();
        return;
      }
      // reaproveita a mesma lista e os mesmos cliques da tela principal
      rows.forEach((x) => { if (!x.processes) x.processes = null; });
      cur.innerHTML = `${fetchBar}<div id="pub-proc-list">${rows.map((x) => rowHtml(x, true)).join("")}</div>`;
      bindFetch();
      const list = $("pub-proc-list");
      list.onclick = (e) => {
        const t = e.target;
        if (handleAct(t, rows, () => window.pubProcessLoad(p))) return;
        const c = t.closest("[data-pub-copy]"); if (c) return void copyText(c.dataset.pubCopy);
        const tg = t.closest("[data-pub-toggle]");
        if (tg) {
          const id = Number(tg.dataset.pubToggle);
          const row = rows.find((x) => x.id === id);
          const art = tg.closest("article");
          const wasOpen = st.open.has(id);
          if (wasOpen) st.open.delete(id); else st.open.add(id);
          const nodeRow = document.createElement("div");
          nodeRow.innerHTML = rowHtml(row, true);
          art.replaceWith(nodeRow.firstElementChild);
          if (!wasOpen && !st.bodies.has(id)) {
            sb.from("publications").select("body").eq("id", id).single().then((b) => {
              if (b.data) { st.bodies.set(id, b.data.body); const a2 = list.querySelector(`[data-pub-id="${id}"]`); if (a2 && st.open.has(id)) { const n2 = document.createElement("div"); n2.innerHTML = rowHtml(row, true); a2.replaceWith(n2.firstElementChild); } }
            });
          }
        }
      };
    } catch (e) {
      console.error("Publicações do processo:", e);
      const cur = $("pub-proc-box");
      if (cur) cur.innerHTML = `<p class="text-sm text-red-700">Não consegui carregar as publicações deste processo.</p>`;
    }
  };
  // Quantas publicações não tratadas o processo tem (para o selo da aba).
  window.pubProcessOpenCount = async function (p) {
    try {
      const dg = digits(p.cnj_number);
      const flt = dg.length >= 15 ? `process_id.eq.${p.id},process_number.eq.${dg}` : `process_id.eq.${p.id}`;
      const r = await sb.from("publications").select("id", { count: "exact", head: true }).eq("status", "nao_tratada").or(flt);
      return r.error ? 0 : r.count || 0;
    } catch (e) { return 0; }
  };
})();
