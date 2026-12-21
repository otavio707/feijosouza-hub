// ============================================================================
// Hub Feijó Souza — aba Processos e casos. Toda a equipe vê e edita.
// ============================================================================
// Carregado depois do app.js. Usa as globais dele (sb, currentProfile,
// currentUser, escapeHtml, formatDateBR, toISODate, goToPanel) e expõe só
// window.renderProcesses, window.renderMeuDia (tela inicial) e window.renderTimesheet. As travas de verdade são as políticas de RLS e o
// gatilho da seção 38 do _db/schema.sql: só administradores apagam processo ou
// trocam o responsável. Nenhum dado de processo fica neste arquivo.

(function () {
  "use strict";

  // Área de dados: "teste" enquanto estamos testando; null quando for para produção (schema public).
  const DB_SCHEMA = null;
  const db = DB_SCHEMA ? sb.schema(DB_SCHEMA) : sb;

  const STATUS = {
    ativo: "Ativo",
    suspenso: "Suspenso",
    arquivado: "Arquivado",
    encerrado: "Encerrado",
  };
  const KINDS = { processo: "Processo", caso: "Caso" };
  const PARTY_ROLES = [
    "Autor", "Réu", "Interessado", "Parte", "Advogado do autor", "Advogado do réu", "Advogado",
    "Impetrante", "Impetrado", "Exequente", "Executado", "Recorrente", "Recorrido", "Agravante", "Agravado",
    "Embargante", "Embargado", "Suscitante", "Suscitado", "Inventariante", "Inventariado",
    "Representante", "Representado", "Curador", "Fiscal", "Gestor", "Autoridade", "Envolvido",
  ];
  // Lados do processo, usados para montar o título "Autor X Réu".
  const POLO_ATIVO = ["Autor", "Impetrante", "Exequente"];
  const POLO_PASSIVO = ["Réu", "Impetrado", "Executado"];
  const INPUT = "border border-slate-200 rounded-lg px-3 py-2 text-sm bg-white w-full";
  const PAGE_SIZE = 50;

  // --------------------------------------------------------------------------
  // Padronização de nomes: só a inicial maiúscula, preposições em minúsculas,
  // siglas sem vogal mantidas. Se já existir um nome igual (ignorando acento e
  // caixa), usa a grafia que já está cadastrada.
  // --------------------------------------------------------------------------
  const PARTICLES = new Set(["de", "da", "do", "das", "dos", "e", "em", "na", "no", "nas", "nos", "para", "por", "ao", "com", "di", "du", "del", "van", "von"]);
  const ACTION_PARTICLES = new Set(["a", "o", "as", "os", "ou", "à", "sobre"]);
  const KEEP_UPPER = new Set(["AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA", "MT", "MG", "PA", "PB", "PE", "PI", "RO", "RR", "SE", "TO", "ADM", "APF", "PIX", "SPE", "CEF", "DNIT", "FNDE", "FIPE", "CREA", "DER", "IGT", "DETRAN", "SA", "S/A", "ME", "EPP", "MEI", "CNPJ", "CPF", "INSS", "FGTS", "ISS", "ICMS", "IPTU", "IPVA", "II", "III", "IV", "VI", "VII", "VIII", "IX", "XI", "ACC", "SPA", "CNJ", "OAB", "UFPR", "MPGO", "TJPR", "SP", "RJ", "RN", "MS", "PR", "SC", "RS", "AF", "AMM", "BAZK", "DLOG", "EA", "EB", "EFX", "IP", "ITX", "PIXS", "ZAMP", "ZBET"]);
  const SPECIAL_WORDS = { LTDA: "Ltda", EIRELI: "Eireli" };
  const ACCENT_FIX = { acao: "ação", civel: "cível", seguranca: "segurança", execucao: "execução", titulo: "título", publica: "pública", vicio: "vício" };
  const LETTER = /[A-Za-zÀ-ÿ]/;
  const VOWEL = /[AEIOUÁÀÂÃÉÈÊÍÓÔÕÚ]/;
  const cap1 = (p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();

  function fixPiece(p, mode, first, isAction) {
    if (!/[A-Za-zÀ-ÿº°]/.test(p) || /\d/.test(p)) return p;
    const lower = p.toLowerCase();
    if (lower === "nº" || lower === "n°") return "nº";
    const isUp = p === p.toUpperCase();
    const isLow = p === p.toLowerCase();
    const alpha = /^[A-Za-zÀ-ÿ]+$/.test(p);
    if (PARTICLES.has(lower) && !first) return lower;
    if (isAction && ACTION_PARTICLES.has(lower) && !first) return lower;
    if (isUp && KEEP_UPPER.has(p)) return p;
    if (isUp && SPECIAL_WORDS[p]) return SPECIAL_WORDS[p];
    if (isLow || (isUp && mode === "caps")) {
      if (isUp && p.length >= 2 && !VOWEL.test(p) && alpha) return p;
      if (isUp && p.length === 1) return p;
      return cap1(p);
    }
    if (isUp && mode === "mixed") {
      if (p.length === 1) return p;
      if (p.length >= 4 && VOWEL.test(p) && alpha) return cap1(p);
      return p;
    }
    return p;
  }

  function stdText(raw, isAction) {
    let s = String(raw == null ? "" : raw).replace(/\s+/g, " ").trim().replace(/[\s\-–]+$/, "");
    if (!s) return s;
    const toks = s.split(" ");
    if (!isAction && toks.length === 1 && s === s.toUpperCase() && /^[A-Za-zÀ-ÿ]{1,6}$/.test(s)) return s;
    const letters = [...s].filter((c) => LETTER.test(c));
    const upShare = letters.length ? letters.filter((c) => c === c.toUpperCase() && c !== c.toLowerCase()).length / letters.length : 0;
    const mode = !letters.length ? "mixed" : upShare >= 0.7 ? "caps" : upShare === 0 ? "low" : "mixed";
    let out = toks.map((t, i) => {
      let seenAlpha = false;
      return t
        .split(/([\-/.(),:;«»]+)/)
        .filter((x) => x !== "")
        .map((pc) => {
          if (/^[\-/.(),:;«»]+$/.test(pc)) return pc;
          const r = fixPiece(pc, mode, i === 0 && !seenAlpha, isAction);
          seenAlpha = true;
          return r;
        })
        .join("");
    }).join(" ");
    if (isAction) {
      out = out.replace(/C\/C/g, "c/c").replace(/[A-Za-zÀ-ÿ]+/g, (w) => {
        const fix = ACCENT_FIX[w.toLowerCase()];
        return fix ? (w[0] === w[0].toUpperCase() ? fix.charAt(0).toUpperCase() + fix.slice(1) : fix) : w;
      });
    }
    return out;
  }

  const nameKey = (s) => norm(s).replace(/[^a-z0-9]+/g, " ").trim();
  // Devolve a grafia já cadastrada (se houver) ou o nome padronizado.
  function canonName(raw, known, isAction) {
    const text = String(raw == null ? "" : raw).trim();
    if (!text) return "";
    const k = nameKey(text);
    const hit = known.find((n) => nameKey(n) === k);
    return hit || stdText(text, isAction);
  }

  const st = {
    wired: false,
    token: 0,
    list: [],
    parties: [],
    people: [],
    peopleAll: [],
    folders: [],
    actions: [],
    subjects: [],
    openActs: [],
    links: [], // vínculos entre processos (árvore processual)
    lmodal: null, // janela "Vincular processo existente"
    lrm: null, // vínculo aguardando confirmação para ser desfeito
    listView: "lista", // "lista" | "pastas"
    actFilter: "abertas",
    hKind: "",
    hQ: "",
    hShown: 50,
    amodal: null,
    loaded: false,
    q: "",
    fStatus: "ativo",
    fKind: "",
    fFolder: "",
    fResp: "",
    page: 0,
    view: "list", // "list" | "folder" | "detail"
    folderId: null,
    back: [], // pilha de telas anteriores: { view, folderId, page, scroll }
    openId: null,
    detail: null, // { process, parties, history }
    tab: "resumo",
    modal: null, // { id|null, draft, parties, error }
    flashTimer: null,
  };

  const $ = (id) => document.getElementById(id);
  const esc = (v) => escapeHtml(v == null ? "" : String(v));
  const isAdmin = () => !!currentProfile?.is_admin;
  const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const personName = (id) => (st.peopleAll.length ? st.peopleAll : st.people).find((p) => p.id === id)?.full_name || "";
  // Quem já saiu do escritório (left_at) não aparece nas listas de escolha, mas o nome continua valendo no histórico.
  const isActivePerson = (p) => !p.left_at || p.left_at > todayISO();
  function setPeople(rows) {
    st.peopleAll = rows || [];
    st.people = st.peopleAll.filter(isActivePerson);
  }
  const folderName = (r) => st.folders.find((f) => f.id === r.folder_id)?.name || r.folder || "";
  const initials = (name) => String(name || "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
  const money = (v) => (v == null || v === "" ? "—" : Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));

  async function fetchAll(makeQuery) {
    const PAGE = 1000;
    const out = [];
    for (let from = 0; from < 20000; from += PAGE) {
      const { data, error } = await makeQuery().range(from, from + PAGE - 1);
      if (error) throw error;
      const rows = data || [];
      out.push(...rows);
      if (rows.length < PAGE) break;
    }
    return out;
  }

  function flash(text, kind) {
    const el = $("proc-flash");
    if (!el) return;
    el.textContent = text;
    el.className =
      "mb-3 rounded-lg px-3 py-2 text-sm sticky top-2 z-40 shadow border " +
      (kind === "error" ? "bg-rose-50 text-rose-800 border-rose-200" : "bg-emerald-50 text-emerald-800 border-emerald-200");
    clearTimeout(st.flashTimer);
    st.flashTimer = setTimeout(() => el.classList.add("hidden"), 8000);
  }

  // --------------------------------------------------------------------------
  // Dados
  // --------------------------------------------------------------------------

  function fetchOpenActs() {
    return fetchAll(() => db.from("process_activities").select("id,process_id,kind,title,due_date,status,responsible_id").in("status", ["a_fazer", "em_andamento"]).order("due_date").order("id"));
  }

  async function loadOpenActs() {
    st.openActs = await fetchOpenActs();
  }

  async function loadList() {
    const [list, parties, people, folders, actions, subjects, openActs, links] = await Promise.all([
      fetchAll(() =>
        db.from("processes")
          .select("id,cnj_number,title,client_name,folder,folder_id,kind,action_type,subject,court,instance,status,responsible_id,last_movement_on")
          .order("id")
      ),
      fetchAll(() => db.from("process_parties").select("id,process_id,name,is_client").order("id")),
      sb.from("profiles").select("id,full_name,left_at").order("full_name").then(({ data, error }) => {
        if (error) throw error;
        return data || [];
      }),
      fetchAll(() => db.from("folders").select("id,name").order("id")),
      fetchAll(() => db.from("action_types").select("id,name").order("id")),
      fetchAll(() => db.from("subject_types").select("id,name").order("id")),
      fetchOpenActs(),
      fetchAll(() => db.from("process_links").select("id,process_id,related_id,kind").order("id")).catch(() => []),
    ]);
    st.list = list;
    st.links = links;
    linkCache.idx = null;
    st.parties = parties;
    setPeople(people);
    st.folders = folders.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
    st.actions = actions.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
    st.openActs = openActs;
    st.subjects = subjects.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
    st.loaded = true;
  }

  // O Supabase devolve no máximo 1000 linhas por consulta; processos com histórico longo vêm em blocos.
  async function fetchHistory(id) {
    const all = [];
    for (let from = 0; ; from += 1000) {
      const r = await db.from("process_history").select("*").eq("process_id", id)
        .order("occurred_on", { ascending: false }).order("id", { ascending: false }).range(from, from + 999);
      if (r.error) return { data: null, error: r.error };
      all.push(...(r.data || []));
      if (!r.data || r.data.length < 1000) break;
    }
    return { data: all, error: null };
  }

  async function loadDetail(id) {
    await tsEnsureRef();
    const [p, parties, history, acts, sheets] = await Promise.all([
      db.from("processes").select("*").eq("id", id).single(),
      db.from("process_parties").select("*").eq("process_id", id).order("id"),
      fetchHistory(id),
      db.from("process_activities").select("*").eq("process_id", id).order("due_date").order("id"),
      db.from("process_timesheets").select("*").eq("process_id", id).order("work_date", { ascending: false }).order("id", { ascending: false }),
    ]);
    if (p.error) throw p.error;
    if (parties.error) throw parties.error;
    if (history.error) throw history.error;
    if (acts.error) throw acts.error;
    if (sheets.error) throw sheets.error;
    st.detail = { process: p.data, parties: parties.data || [], history: history.data || [], activities: acts.data || [], timesheets: sheets.data || [] };
    st.detail.pubOpen = window.pubProcessOpenCount ? await window.pubProcessOpenCount(p.data) : 0;
  }

  // --------------------------------------------------------------------------
  // Lista
  // --------------------------------------------------------------------------

  function filtered() {
    const q = norm(st.q).trim();
    const partyByProc = new Map();
    for (const p of st.parties) {
      if (!partyByProc.has(p.process_id)) partyByProc.set(p.process_id, []);
      partyByProc.get(p.process_id).push(p);
    }
    return st.list
      .filter((r) => {
        if (st.fStatus === "ativo" ? r.status !== "ativo" : st.fStatus && st.fStatus !== "todos" && r.status !== st.fStatus) return false;
        if (st.fKind && r.kind !== st.fKind) return false;
        if (st.fFolder === "__none") {
          if (r.folder_id) return false;
        } else if (st.fFolder && String(r.folder_id) !== st.fFolder) return false;
        if (st.fResp === "__mine") {
          if (r.responsible_id !== currentUser?.id) return false;
        } else if (st.fResp === "__none") {
          if (r.responsible_id) return false;
        } else if (st.fResp && r.responsible_id !== st.fResp) return false;
        if (!q) return true;
        const hay = norm([r.title, r.cnj_number, r.client_name, folderName(r), r.action_type, r.subject, r.court, ...(partyByProc.get(r.id) || []).map((x) => x.name)].join(" | "));
        return q.split(/\s+/).every((w) => hay.includes(w));
      })
      .sort((a, b) => String(b.last_movement_on || "").localeCompare(String(a.last_movement_on || "")) || b.id - a.id);
  }


  // --------------------------------------------------------------------------
  // Árvore processual: principal, derivados (recursos, incidentes), apensos e conexos
  // --------------------------------------------------------------------------

  const LINK_KIND = { derivado: "Derivado", apenso: "Apenso", conexo: "Conexo" };
  const LINK_CHIP = { derivado: "border-sky-200 bg-sky-50 text-sky-800", apenso: "border-amber-200 bg-amber-50 text-amber-800", conexo: "border-slate-200 bg-slate-50 text-slate-700" };
  const linkCache = { idx: null, listRef: null, map: null };

  function procMap() {
    if (linkCache.listRef !== st.list) {
      linkCache.listRef = st.list;
      linkCache.map = new Map(st.list.map((r) => [r.id, r]));
    }
    return linkCache.map;
  }

  // parentOf: filho → { linkId, id (principal), kind }; kids: principal → [{ linkId, id, kind }]; conexos: processo → [{ linkId, id }]
  function linkIdx() {
    if (linkCache.idx) return linkCache.idx;
    const parentOf = new Map(), kids = new Map(), conexos = new Map();
    for (const l of st.links) {
      if (l.kind === "conexo") {
        for (const [a, b] of [[l.process_id, l.related_id], [l.related_id, l.process_id]]) {
          if (!conexos.has(a)) conexos.set(a, []);
          conexos.get(a).push({ linkId: l.id, id: b });
        }
      } else {
        parentOf.set(l.related_id, { linkId: l.id, id: l.process_id, kind: l.kind });
        if (!kids.has(l.process_id)) kids.set(l.process_id, []);
        kids.get(l.process_id).push({ linkId: l.id, id: l.related_id, kind: l.kind });
      }
    }
    return (linkCache.idx = { parentOf, kids, conexos });
  }

  function linkRoot(id) {
    const { parentOf } = linkIdx();
    const seen = new Set([id]);
    let cur = id;
    while (parentOf.has(cur) && !seen.has(parentOf.get(cur).id)) {
      cur = parentOf.get(cur).id;
      seen.add(cur);
    }
    return cur;
  }

  const procTitleOf = (id) => procMap().get(id)?.title || "Processo " + id;
  const linkChip = (kind) => `<span class="${TS_CHIP} ${LINK_CHIP[kind] || LINK_CHIP.conexo}">${esc(LINK_KIND[kind] || kind)}</span>`;

  // Cartão "Processos relacionados" do resumo do processo.
  function linksCardHtml(p) {
    const { kids, conexos } = linkIdx();
    const pm = procMap();
    const rm = (linkId) => `<button type="button" data-link-rm="${linkId}" class="text-xs underline ${st.lrm === linkId ? "text-rose-700" : "text-brand-slate"} whitespace-nowrap">${st.lrm === linkId ? "Confirmar: desvincular" : "Desvincular"}</button>`;
    const node = (id, depth, kind, linkId) => {
      const r = pm.get(id);
      const here = id === p.id;
      const sub = r ? [r.action_type, r.kind === "caso" ? "Caso" + (r.cnj_number ? " · " + r.cnj_number : "") : r.cnj_number || "Sem número", r.status !== "ativo" ? STATUS[r.status] || r.status : ""].filter(Boolean).join(" · ") : "";
      return `<li class="flex items-start gap-2 py-1.5" style="padding-left:${depth * 20}px">
        <span class="text-brand-slate text-sm leading-5">${depth ? "↳" : "•"}</span>
        <div class="min-w-0 flex-1">
          <p class="text-sm leading-5 ${here ? "font-semibold text-brand-navy" : "text-brand-navy"}">${here ? esc(r?.title || p.title) : `<button type="button" data-proc-open="${id}" class="underline text-left">${esc(r?.title || "Processo " + id)}</button>`}${here ? ` <span class="text-xs font-normal text-brand-slate">(este)</span>` : ""} ${kind ? linkChip(kind) : depth === 0 && (kids.get(id) || []).length ? `<span class="${TS_CHIP} border-violet-200 bg-violet-50 text-violet-800">Principal</span>` : ""}</p>
          <p class="text-xs text-brand-slate">${esc(sub)}</p>
        </div>
        ${linkId ? rm(linkId) : ""}
      </li>`;
    };
    const seen = new Set();
    const walk = (id, depth, kind, linkId) => {
      if (seen.has(id)) return "";
      seen.add(id);
      return node(id, depth, kind, linkId) + (kids.get(id) || []).map((k) => walk(k.id, depth + 1, k.kind, k.linkId)).join("");
    };
    const root = linkRoot(p.id);
    const hasTree = (kids.get(root) || []).length > 0;
    const treeHtml = hasTree ? `<ul class="divide-y divide-slate-100">${walk(root, 0, null, null)}</ul>` : "";
    const cx = conexos.get(p.id) || [];
    const cxHtml = cx.length
      ? `<div class="${hasTree ? "border-t border-slate-100 mt-3 pt-3" : ""}"><p class="text-xs text-brand-slate mb-1">Conexos / relacionados</p><ul class="divide-y divide-slate-100">${cx.map((c) => node(c.id, 0, "conexo", c.linkId).replace("•", "↔")).join("")}</ul></div>`
      : "";
    const empty = !hasTree && !cx.length ? `<p class="text-sm text-brand-slate">Este ${p.kind === "caso" ? "caso" : "processo"} não está ligado a nenhum outro. Use os botões abaixo para ligar um recurso (como Agravo de Instrumento), um apenso ou um processo conexo.</p>` : "";
    return `
      <div class="card" id="proc-links-card">
        <h3 class="font-heading text-base font-semibold text-brand-navy mb-2">Processos relacionados</h3>
        ${empty}${treeHtml}${cxHtml}
        <div class="mt-3 flex flex-wrap gap-x-4 gap-y-1">
          <button type="button" data-proc="link-open" class="text-sm underline text-brand-navy">Vincular processo existente</button>
          <button type="button" data-proc="link-new" class="text-sm underline text-brand-navy">Novo processo derivado</button>
        </div>
      </div>`;
  }

  // Linha "↳ Derivado de …" no cabeçalho do processo.
  function parentLineHtml(p) {
    const pr = linkIdx().parentOf.get(p.id);
    if (!pr) return "";
    const act = p.action_type ? `${esc(p.action_type)}, ${esc((LINK_KIND[pr.kind] || "Derivado").toLowerCase())}` : esc(LINK_KIND[pr.kind] || "Derivado");
    return `<p class="text-sm text-brand-slate">↳ ${act} de <button type="button" data-proc-open="${pr.id}" class="underline">${esc(procTitleOf(pr.id))}</button></p>`;
  }

  // Ordena as linhas da lista para que derivados e apensos fiquem logo abaixo do principal.
  function treeOrder(rows) {
    const { parentOf, kids } = linkIdx();
    if (!st.links.length) return rows.map((r) => ({ r, depth: 0 }));
    const inRows = new Set(rows.map((r) => r.id));
    const pos = new Map(rows.map((r, i) => [r.id, i]));
    const out = [];
    const seen = new Set();
    const add = (r, depth, kind) => {
      if (seen.has(r.id)) return;
      seen.add(r.id);
      out.push({ r, depth, kind });
      const ch = (kids.get(r.id) || []).filter((k) => inRows.has(k.id)).sort((a, b) => pos.get(a.id) - pos.get(b.id));
      for (const k of ch) add(rows[pos.get(k.id)], depth + 1, k.kind);
    };
    for (const r of rows) {
      const pr = parentOf.get(r.id);
      if (pr && inRows.has(pr.id)) continue; // entra embaixo do principal
      add(r, 0, null);
    }
    for (const r of rows) add(r, 0, null); // proteção contra ciclos
    return out;
  }

  // Texto de apoio abaixo do título, na lista: de quem é derivado e com quem é conexo.
  function listLinkNotes(row, depth) {
    const { parentOf, kids, conexos } = linkIdx();
    const bits = [];
    const pr = parentOf.get(row.id);
    if (pr && depth === 0) bits.push(`↳ ${(LINK_KIND[pr.kind] || "Derivado").toLowerCase()} de ${esc(clip(procTitleOf(pr.id), 70))}`);
    const nk = (kids.get(row.id) || []).length;
    if (nk) bits.push(`${nk} vinculado${nk > 1 ? "s" : ""} (derivados/apensos)`);
    const cx = conexos.get(row.id) || [];
    if (cx.length) bits.push(`conexo a ${cx.slice(0, 2).map((c) => esc(clip(procTitleOf(c.id), 50))).join("; ")}${cx.length > 2 ? ` e mais ${cx.length - 2}` : ""}`);
    return bits.length ? `<p class="text-xs text-violet-700">${bits.join(" · ")}</p>` : "";
  }

  // ---- Janela "Vincular processo existente" ----

  const LINK_RELS = [
    ["tem_derivado", "O outro é derivado deste (recurso, incidente, cumprimento…)"],
    ["derivado_de", "Este é derivado do outro (o outro é o principal)"],
    ["tem_apenso", "O outro é apenso a este"],
    ["apenso_de", "Este é apenso ao outro"],
    ["conexo", "Conexo / relacionado (mesmo nível, sem principal)"],
  ];

  function linkedWith(id) {
    const out = new Set();
    for (const l of st.links) {
      if (l.process_id === id) out.add(l.related_id);
      if (l.related_id === id) out.add(l.process_id);
    }
    return out;
  }

  function linkCandidates(lm) {
    const cur = st.detail?.process;
    if (!cur) return [];
    const skip = linkedWith(cur.id);
    skip.add(cur.id);
    const q = norm(lm.q).trim();
    if (!q) {
      if (!cur.client_name) return [];
      return st.list.filter((r) => !skip.has(r.id) && r.client_name === cur.client_name).slice(0, 8);
    }
    const partyByProc = new Map();
    for (const x of st.parties) {
      if (!partyByProc.has(x.process_id)) partyByProc.set(x.process_id, []);
      partyByProc.get(x.process_id).push(x.name);
    }
    const words = q.split(/\s+/);
    return st.list
      .filter((r) => {
        if (skip.has(r.id)) return false;
        const hay = norm([r.title, r.cnj_number, r.client_name, ...(partyByProc.get(r.id) || [])].join(" | "));
        return words.every((w) => hay.includes(w));
      })
      .slice(0, 8);
  }

  function linkResultsHtml() {
    const lm = st.lmodal;
    if (!lm) return "";
    const list = linkCandidates(lm);
    if (!list.length) return `<p class="text-sm text-brand-slate py-2">${lm.q.trim() ? "Nenhum processo encontrado." : "Digite o nome, o número do processo ou o cliente."}</p>`;
    return `<p class="text-xs text-brand-slate mb-1">${lm.q.trim() ? "Resultados" : "Outros processos do mesmo cliente"}</p><ul class="divide-y divide-slate-100 border border-slate-200 rounded-lg">${list.map((r) => `
      <li><button type="button" data-link-pick="${r.id}" class="w-full text-left px-3 py-2 hover:bg-slate-50 ${lm.picked === r.id ? "bg-slate-100" : ""}">
        <p class="text-sm text-brand-navy">${esc(r.title)}</p>
        <p class="text-xs text-brand-slate">${esc(r.cnj_number || "Sem número")}${r.client_name ? " · " + esc(r.client_name) : ""}${r.status !== "ativo" ? " · " + esc(STATUS[r.status] || r.status) : ""}</p>
      </button></li>`).join("")}</ul>`;
  }

  function linkModalHtml() {
    const lm = st.lmodal;
    const cur = st.detail.process;
    const picked = lm.picked != null ? procMap().get(lm.picked) : null;
    return `
      <div class="fixed inset-0 z-50 bg-black/40 flex items-start justify-center overflow-y-auto p-4" data-proc="lmodal-backdrop">
        <div class="card w-full max-w-xl mt-10" role="dialog" aria-modal="true">
          <h3 class="font-heading text-base font-semibold text-brand-navy mb-1">Vincular processo existente</h3>
          <p class="text-sm text-brand-slate mb-4">A partir de: <span class="text-brand-navy">${esc(cur.title)}</span></p>
          <label class="text-xs text-brand-slate block">Como os dois se relacionam
            <select id="plk-rel" class="${INPUT} mt-1">${LINK_RELS.map(([k, l]) => `<option value="${k}" ${lm.rel === k ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>
          </label>
          <label class="text-xs text-brand-slate block mt-3">Buscar o outro processo
            <input id="plk-q" type="search" value="${esc(lm.q)}" placeholder="Nome, número CNJ, cliente ou parte" class="${INPUT} mt-1" autocomplete="off" />
          </label>
          ${picked ? `<p class="mt-3 text-sm text-brand-navy">Selecionado: <b>${esc(picked.title)}</b> <span class="text-xs text-brand-slate">${esc(picked.cnj_number || "")}</span></p>` : ""}
          <div id="plk-results" class="mt-3">${linkResultsHtml()}</div>
          <p id="plk-error" class="mt-3 text-sm text-rose-700 ${lm.error ? "" : "hidden"}">${esc(lm.error || "")}</p>
          <div class="mt-5 flex flex-wrap items-center gap-3">
            <button type="button" data-proc="link-save" class="btn-primary">Vincular</button>
            <button type="button" data-proc="link-cancel" class="text-sm text-brand-slate underline">Cancelar</button>
          </div>
        </div>
      </div>`;
  }

  function renderLinkModal() {
    const host = $("proc-lmodal");
    if (!host) return;
    host.innerHTML = st.lmodal ? linkModalHtml() : "";
    if (st.lmodal) {
      const q = $("plk-q");
      if (q) { q.focus(); const n = q.value.length; q.setSelectionRange(n, n); }
    }
  }

  function setLinkError(text) {
    if (st.lmodal) st.lmodal.error = text;
    const el = $("plk-error");
    if (el) { el.textContent = text || ""; el.classList.toggle("hidden", !text); }
  }

  function openLinkModal() {
    if (!st.detail) return;
    st.lmodal = { rel: "tem_derivado", q: "", picked: null, error: null };
    renderLinkModal();
  }

  // Vincula p (processo aberto) com o processo escolhido, conforme a relação marcada.
  // Devolve { process_id, related_id, kind } ou { error }.
  function planLink(curId, otherId, rel) {
    if (otherId == null) return { error: "Escolha o outro processo na lista." };
    if (linkedWith(curId).has(otherId)) return { error: "Esses dois processos já estão vinculados." };
    if (rel === "conexo") return { process_id: Math.min(curId, otherId), related_id: Math.max(curId, otherId), kind: "conexo" };
    const principalIsCur = rel === "tem_derivado" || rel === "tem_apenso";
    const kind = rel === "tem_apenso" || rel === "apenso_de" ? "apenso" : "derivado";
    const parent = principalIsCur ? curId : otherId;
    const child = principalIsCur ? otherId : curId;
    const { parentOf } = linkIdx();
    if (parentOf.has(child)) {
      return { error: `“${procTitleOf(child)}” já é derivado ou apenso de “${procTitleOf(parentOf.get(child).id)}”. Cada processo só pode ter um principal: desvincule o anterior antes.` };
    }
    if (linkRoot(parent) === child) {
      return { error: "Esse vínculo criaria um ciclo entre os processos (o principal acabaria sendo derivado dele mesmo)." };
    }
    return { process_id: parent, related_id: child, kind };
  }

  function linkFriendly(e) {
    const msg = e?.message || String(e);
    if (/ciclo/i.test(msg)) return "Esse vínculo criaria um ciclo entre os processos.";
    if (/one_parent|pair_uidx|duplicate key/i.test(msg)) return "Esses processos já estão vinculados, ou o processo já tem um principal.";
    if (/relation .*process_links|does not exist/i.test(msg)) return "A árvore processual ainda não está disponível neste ambiente.";
    return "Não foi possível vincular: " + msg;
  }

  async function reloadLinks() {
    try {
      st.links = await fetchAll(() => db.from("process_links").select("id,process_id,related_id,kind").order("id"));
    } catch (e) {
      st.links = [];
    }
    linkCache.idx = null;
  }

  async function saveLink() {
    const lm = st.lmodal;
    const cur = st.detail?.process;
    if (!lm || !cur) return;
    const plan = planLink(cur.id, lm.picked, lm.rel);
    if (plan.error) return setLinkError(plan.error);
    const btn = document.querySelector('[data-proc="link-save"]');
    if (btn) btn.disabled = true;
    try {
      const { error } = await db.from("process_links").insert({ process_id: plan.process_id, related_id: plan.related_id, kind: plan.kind });
      if (error) throw error;
      st.lmodal = null;
      renderLinkModal();
      await reloadLinks();
      render();
      flash("Processos vinculados.");
    } catch (e) {
      if (btn) btn.disabled = false;
      setLinkError(linkFriendly(e));
    }
  }

  async function removeLink(linkId) {
    if (st.lrm !== linkId) { st.lrm = linkId; return render(); }
    st.lrm = null;
    try {
      const { error } = await db.from("process_links").delete().eq("id", linkId);
      if (error) throw error;
      await reloadLinks();
      render();
      flash("Vínculo desfeito. Os dois processos continuam cadastrados.");
    } catch (e) {
      render();
      flash("Não foi possível desfazer o vínculo: " + (e.message || e), "error");
    }
  }

  // --------------------------------------------------------------------------
  // Apoio: atividades, prazos e horas
  // --------------------------------------------------------------------------

  const ACT_KINDS = {
    prazo: { label: "Prazo", done: "Prazo concluído", badge: "bg-rose-50 text-rose-700 border-rose-200" },
    audiencia: { label: "Audiência", done: "Audiência concluída", badge: "bg-violet-50 text-violet-700 border-violet-200" },
    evento: { label: "Evento", done: "Evento concluído", badge: "act-badge-evento" },
    tarefa: { label: "Tarefa", done: "Tarefa concluída", badge: "act-badge-tarefa" },
  };
  const ACT_STATUS = { a_fazer: "A fazer", em_andamento: "Em andamento", concluida: "Concluída", cancelada: "Cancelada" };
  const PRIORITIES = { alta: "Alta", media: "Média", baixa: "Baixa" };
  const HIST_KINDS = { andamento: "Andamento", nota: "Anotação", publicacao: "Publicação", atividade: "Atividade" };
  const TS_SUGGESTIONS = ["Petição", "Análise do processo", "Pesquisa", "Reunião com o cliente", "Audiência", "Diligência", "Contato com a parte contrária", "Estudo / parecer", "Outros"];

  // Tipos de lançamento (com valor por hora) e metas diárias de horas, vindos do banco.
  const tsRef = { types: [], goals: { advogado: 360, estagiario: 270 }, exempt: new Set(), loaded: false };
  const TS_STATUS = { lancado: "Lançado", faturado: "Faturado", faturado_recebido: "Faturado e recebido" };
  async function tsEnsureRef() {
    if (tsRef.loaded) return;
    const [t, g, x] = await Promise.all([
      db.from("timesheet_types").select("id,name,hourly_rate,billable,active,position,folder_id").order("position"),
      db.from("timesheet_goals").select("role,daily_minutes"),
      db.from("timesheet_exempt").select("user_id"),
    ]);
    if (!t.error) tsRef.types = t.data || [];
    if (!g.error) for (const r of g.data || []) tsRef.goals[r.role] = r.daily_minutes;
    if (!x.error) tsRef.exempt = new Set((x.data || []).map((r) => r.user_id));
    tsRef.loaded = !t.error && !g.error && !x.error;
  }
  const tsType = (id) => tsRef.types.find((x) => x.id === id);
  const TS_CHIP = "inline-block text-[11px] font-medium border rounded px-1.5 py-0.5 whitespace-nowrap";
  const TS_STATUS_CLS = { lancado: "border-slate-200 bg-slate-50 text-slate-700", faturado: "border-amber-200 bg-amber-50 text-amber-800", faturado_recebido: "border-emerald-200 bg-emerald-50 text-emerald-700" };
  const tsTypeChip = (id) => (tsType(id) ? `<span class="${TS_CHIP} border-sky-200 bg-sky-50 text-sky-800">${esc(tsType(id).name)}</span>` : "—");
  const tsStatusChip = (s) => `<span class="${TS_CHIP} ${TS_STATUS_CLS[s] || TS_STATUS_CLS.lancado}">${esc(TS_STATUS[s] || "Lançado")}</span>`;
  // Quem está na lista de isentos (sócios, controladoria) não tem meta diária.
  const tsGoalFor = (isIntern, userId) => (userId && tsRef.exempt.has(userId) ? 0 : Number((isIntern ? tsRef.goals.estagiario : tsRef.goals.advogado) || 0));

  const todayISO = () => toISODate(new Date());
  // Em cada dia, o prazo vem primeiro; depois as demais por horário.
  const kindRank = (k) => (k === "prazo" ? 0 : 1);
  const timeKey = (a) => (a.due_time ? String(a.due_time).slice(0, 5) : "");
  // Concluída (ou cancelada) desce para o fim da fila: abertas primeiro, depois as já resolvidas.
  const closedRank = (a) => (a.status === "a_fazer" || a.status === "em_andamento" ? 0 : 1);
  const dayCmp = (a, b) => closedRank(a) - closedRank(b) || kindRank(a.kind) - kindRank(b.kind) || (timeKey(a) < timeKey(b) ? -1 : timeKey(a) > timeKey(b) ? 1 : a.id - b.id);
  const actCmp = (a, b) => (a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : dayCmp(a, b));
  const actCmpDoneLast = (a, b) => closedRank(a) - closedRank(b) || actCmp(a, b);
  const OPEN_ST = ["a_fazer", "em_andamento"];
  const isOpenSt = (a) => OPEN_ST.includes(a.status);
  const midnightDate = () => new Date(todayISO() + "T00:00:00");
  // Concluída hoje: continua visível, riscada, até o fim do dia.
  const doneToday = (a) => a.status === "concluida" && !!a.completed_at && new Date(a.completed_at) >= midnightDate();
  const OPEN_OR_DONE_TODAY = () => `status.in.(a_fazer,em_andamento),and(status.eq.concluida,completed_at.gte.${midnightDate().toISOString()})`;
  const clip = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n).trimEnd() + "…" : t; };
  function daysUntil(iso) {
    return Math.round((new Date(iso + "T00:00:00") - new Date(todayISO() + "T00:00:00")) / 86400000);
  }
  function dueClass(iso) {
    const d = daysUntil(iso);
    return d < 0 ? "text-rose-700 font-medium" : d <= 7 ? "text-amber-700 font-medium" : "text-brand-slate";
  }
  const dueText = (a) => formatDateBR(a.due_date) + (a.due_time ? " " + String(a.due_time).slice(0, 5) : "");
  const actBadge = (k) => {
    const c = ACT_KINDS[k] || ACT_KINDS.tarefa;
    return `<span class="inline-block text-[11px] font-medium border rounded px-1.5 py-0.5 ${c.badge}">${c.label}</span>`;
  };
  function fmtMin(m) {
    m = Number(m) || 0;
    const h = Math.floor(m / 60);
    const r = m % 60;
    return h ? (r ? `${h}h${String(r).padStart(2, "0")}` : `${h}h`) : `${r}min`;
  }
  // Máscara da duração: só números viram H:MM ou HH:MM (os dois pontos entram sozinhos; 130 vira 1:30).
  // Se a pessoa digita letras (1h30, 45min), o texto fica como ela escreveu.
  function maskDur(text) {
    const d = String(text || "").replace(/\D/g, "").replace(/^0+/, "").slice(0, 4);
    if (!d) return /\d/.test(String(text || "")) ? "0:00" : "";
    const pd = d.padStart(3, "0");
    return pd.slice(0, -2) + ":" + pd.slice(-2);
  }
  // Aceita "1:30", "01:30", "1h30", "2h" e "45min".
  function parseDuration(text) {
    const s = String(text || "").trim().toLowerCase().replace(/\s+/g, "");
    let m;
    if ((m = s.match(/^(\d{1,2}):([0-5]\d)$/))) return Number(m[1]) * 60 + Number(m[2]);
    if ((m = s.match(/^(\d{1,2})h([0-5]?\d)?(?:min)?$/))) return Number(m[1]) * 60 + Number(m[2] || 0);
    if ((m = s.match(/^(\d{1,4})(?:min|m)$/))) return Number(m[1]);
    return null;
  }
  function openActsByProc() {
    const map = new Map();
    for (const a of st.openActs) {
      if (!map.has(a.process_id)) map.set(a.process_id, []);
      map.get(a.process_id).push(a);
    }
    return map;
  }
  function nextActCell(list) {
    if (!list || !list.length) return `<span class="text-brand-slate">—</span>`;
    const a = list[0];
    return `${actBadge(a.kind)} <span class="text-xs ${dueClass(a.due_date)}">${esc(formatDateBR(a.due_date))}</span>${list.length > 1 ? `<p class="text-xs text-brand-slate">+${list.length - 1} em aberto</p>` : ""}`;
  }
  const canTouch = (createdBy) => isAdmin() || createdBy === currentUser?.id;

  // --------------------------------------------------------------------------
  // Lista
  // --------------------------------------------------------------------------

  function listHtml() {
    if (st.listView === "pastas") return foldersGridHtml();
    const rows = filtered();
    const acts = openActsByProc();
    const ordered = treeOrder(rows);
    const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    if (st.page >= pages) st.page = pages - 1;
    const slice = ordered.slice(st.page * PAGE_SIZE, (st.page + 1) * PAGE_SIZE);
    const respOpts =
      `<option value="">Todos os responsáveis</option><option value="__mine" ${st.fResp === "__mine" ? "selected" : ""}>Meus processos</option>` +
      st.people.map((p) => `<option value="${esc(p.id)}" ${st.fResp === p.id ? "selected" : ""}>${esc(p.full_name || "—")}</option>`).join("") +
      `<option value="__none" ${st.fResp === "__none" ? "selected" : ""}>Sem responsável</option>`;
    const statusOpts = [["ativo", "Ativos"], ["todos", "Todas as situações"], ["suspenso", "Suspensos"], ["arquivado", "Arquivados"], ["encerrado", "Encerrados"]]
      .map(([k, l]) => `<option value="${k}" ${st.fStatus === k ? "selected" : ""}>${l}</option>`).join("");
    const kindOpts = [["", "Processos e casos"], ["processo", "Só processos"], ["caso", "Só casos"]]
      .map(([k, l]) => `<option value="${k}" ${st.fKind === k ? "selected" : ""}>${l}</option>`).join("");
    const folderOpts =
      `<option value="">Todas as pastas</option><option value="__none" ${st.fFolder === "__none" ? "selected" : ""}>Sem pasta</option>` +
      st.folders.map((f) => `<option value="${esc(f.id)}" ${st.fFolder === String(f.id) ? "selected" : ""}>${esc(f.name)}</option>`).join("");
    const body = slice.length
      ? slice.map(({ r, depth, kind }) => `
          <tr class="border-t border-slate-100 hover:bg-slate-50 cursor-pointer ${depth ? "bg-slate-50/60" : ""}" data-proc-open="${r.id}">
            <td class="px-3 py-2 align-top" ${depth ? `style="padding-left:${12 + depth * 22}px"` : ""}>
              <p class="text-sm font-medium text-brand-navy">${depth ? `<span class="text-brand-slate font-normal">↳</span> ` : ""}${esc(r.title)}${depth && kind ? ` ${linkChip(kind)}` : ""}</p>
              <p class="text-xs text-brand-slate">${r.kind === "caso" ? "Caso" + (r.cnj_number ? " · " + esc(r.cnj_number) : "") : esc(r.cnj_number || "Sem número")}${r.status !== "ativo" ? ` · ${esc(STATUS[r.status])}` : ""}</p>
              ${listLinkNotes(r, depth)}
            </td>
            <td class="px-3 py-2 align-top text-sm">${esc(r.client_name || "—")}${folderLink(r)}</td>
            <td class="px-3 py-2 align-top text-sm">${esc(r.action_type || "—")}${r.subject ? `<p class="text-xs text-brand-slate">${esc(r.subject)}</p>` : ""}${r.court ? `<p class="text-xs text-brand-slate">${esc(r.court)}</p>` : ""}</td>
            <td class="px-3 py-2 align-top text-sm">${nextActCell(acts.get(r.id))}</td>
            <td class="px-3 py-2 align-top text-sm whitespace-nowrap" title="${esc(personName(r.responsible_id))}">${esc(initials(personName(r.responsible_id)) || "—")}</td>
            <td class="px-3 py-2 align-top text-sm whitespace-nowrap">${r.last_movement_on ? esc(formatDateBR(r.last_movement_on)) : "—"}</td>
          </tr>`).join("")
      : `<tr><td colspan="6" class="px-3 py-6 text-sm text-brand-slate text-center">${st.list.length ? "Nenhum registro com esses filtros." : "Ainda não há processos cadastrados."}</td></tr>`;
    return `
      ${toolbarHtml()}
      <div class="flex flex-wrap items-center gap-2 mb-3">
        <select id="proc-fkind" class="${INPUT} sm:w-auto">${kindOpts}</select>
        <select id="proc-ffolder" class="${INPUT} sm:w-auto sm:max-w-[14rem]">${folderOpts}</select>
        <select id="proc-fstatus" class="${INPUT} sm:w-auto">${statusOpts}</select>
        <select id="proc-fresp" class="${INPUT} sm:w-auto">${respOpts}</select>
      </div>
      <div class="card !p-0 overflow-x-auto">
        <table class="w-full min-w-[820px]">
          <thead><tr class="text-left text-xs font-medium text-brand-slate">
            <th class="px-3 py-2">Processo ou caso</th><th class="px-3 py-2">Cliente e pasta</th><th class="px-3 py-2">Ação, assunto e foro</th><th class="px-3 py-2">Próxima atividade</th><th class="px-3 py-2">Resp.</th><th class="px-3 py-2">Últ. mov.</th>
          </tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>
      <div class="flex items-center justify-between mt-3 text-sm text-brand-slate">
        <span>${rows.length} ${rows.length === 1 ? "registro" : "registros"}</span>
        ${pages > 1 ? `<span class="flex items-center gap-3">
          <button type="button" data-proc="prev" class="underline ${st.page === 0 ? "opacity-40 pointer-events-none" : ""}">Anterior</button>
          <span>Página ${st.page + 1} de ${pages}</span>
          <button type="button" data-proc="next" class="underline ${st.page >= pages - 1 ? "opacity-40 pointer-events-none" : ""}">Próxima</button></span>` : ""}
      </div>`;
  }

  // Resumo do topo, alternância Lista/Pastas, busca e botão de novo registro.
  function toolbarHtml() {
    const today = todayISO();
    const ativos = st.list.filter((r) => r.status === "ativo");
    const nProc = ativos.filter((r) => r.kind !== "caso").length;
    const nCaso = ativos.length - nProc;
    const late = st.openActs.filter((a) => a.due_date < today).length;
    const week = st.openActs.filter((a) => a.due_date >= today && daysUntil(a.due_date) <= 7).length;
    const tile = (n, label, cls = "text-brand-navy") => `<div class="card !py-3"><p class="text-2xl font-heading font-semibold ${cls}">${n}</p><p class="text-xs text-brand-slate">${label}</p></div>`;
    const seg = (k, l) => `<button type="button" data-proc-view="${k}" class="px-3 py-1.5 text-sm rounded-full ${st.listView === k ? "bg-brand-navy text-white" : "text-brand-slate hover:bg-slate-100"}">${l}</button>`;
    return `
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
        ${tile(nProc, "processos ativos")}
        ${tile(nCaso, "casos ativos")}
        ${tile(week, "atividades nos próximos 7 dias")}
        ${tile(late, "atividades atrasadas", late ? "text-rose-700" : "text-brand-navy")}
      </div>
      <div class="flex flex-wrap items-center gap-2 mb-3">
        <div class="flex gap-1 mr-1">${seg("lista", "Lista")}${seg("pastas", `Pastas (${st.folders.length})`)}</div>
        <input id="proc-q" type="search" value="${esc(st.q)}" placeholder="${st.listView === "pastas" ? "Buscar pasta ou cliente" : "Buscar por nome, número, cliente ou parte"}" class="${INPUT} sm:max-w-sm" />
        <button type="button" data-proc="new" class="btn-primary sm:ml-auto">Novo processo ou caso</button>
      </div>`;
  }

  // Visão em cartões: uma pasta por cartão.
  function foldersGridHtml() {
    const q = norm(st.q).trim();
    const byFolder = new Map();
    for (const r of st.list) {
      if (!r.folder_id) continue;
      const k = String(r.folder_id);
      if (!byFolder.has(k)) byFolder.set(k, []);
      byFolder.get(k).push(r);
    }
    const acts = openActsByProc();
    const cards = st.folders
      .map((f) => {
        const rows = byFolder.get(String(f.id)) || [];
        const clients = [...new Set(rows.map((r) => r.client_name).filter(Boolean))];
        const nCaso = rows.filter((r) => r.kind === "caso").length;
        const open = rows.flatMap((r) => acts.get(r.id) || []).sort((a, b) => a.due_date.localeCompare(b.due_date));
        return { f, rows, clients, nCaso, nProc: rows.length - nCaso, open };
      })
      .filter((c) => !q || norm([c.f.name, ...c.clients].join(" ")).includes(q))
      .sort((a, b) => b.rows.length - a.rows.length || a.f.name.localeCompare(b.f.name, "pt-BR"));
    const loose = st.list.filter((r) => !r.folder_id).length;
    const html = cards.length
      ? cards.map((c) => `
        <button type="button" data-proc-folder="${esc(c.f.id)}" class="card text-left hover:shadow-md transition-shadow">
          <p class="font-heading text-base font-semibold text-brand-navy">${esc(c.f.name)}</p>
          <p class="text-xs text-brand-slate mt-0.5">${esc(clip(c.clients.join(", "), 90) || "Sem cliente")}</p>
          <p class="text-sm text-brand-navy mt-3">${c.nProc} ${c.nProc === 1 ? "processo" : "processos"}${c.nCaso ? ` · ${c.nCaso} ${c.nCaso === 1 ? "caso" : "casos"}` : ""}</p>
          <p class="text-xs mt-1 ${c.open.length ? dueClass(c.open[0].due_date) : "text-brand-slate"}">${c.open.length ? `${c.open.length} em aberto · próxima ${esc(formatDateBR(c.open[0].due_date))}` : "Nenhuma atividade em aberto"}</p>
        </button>`).join("")
      : `<p class="text-sm text-brand-slate">Nenhuma pasta encontrada.</p>`;
    return `
      ${toolbarHtml()}
      <p class="text-sm text-brand-slate mb-3">Pasta reúne os processos e casos de um mesmo cliente (a partir de 3 registros). ${loose} ${loose === 1 ? "registro está" : "registros estão"} sem pasta; use a Lista com o filtro "Sem pasta" para vê-los.</p>
      <div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">${html}</div>`;
  }

  // Nome da pasta como link: abre a página da pasta (sem abrir o processo).
  function folderLink(r) {
    const n = folderName(r);
    if (!n) return "";
    return r.folder_id
      ? `<p class="text-xs"><button type="button" data-proc-folder="${esc(r.folder_id)}" class="underline text-brand-slate hover:text-brand-navy">Pasta: ${esc(n)}</button></p>`
      : `<p class="text-xs text-brand-slate">${esc(n)}</p>`;
  }

  // --------------------------------------------------------------------------
  // Página da pasta: tudo o que está dentro dela
  // --------------------------------------------------------------------------

  function folderHtml() {
    const f = st.folders.find((x) => String(x.id) === st.folderId);
    if (!f) return `<p class="text-sm text-brand-slate">Pasta não encontrada.</p>`;
    const acts = openActsByProc();
    const rows = st.list
      .filter((r) => String(r.folder_id) === String(f.id))
      .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "processo" ? -1 : 1) || String(b.last_movement_on || "").localeCompare(String(a.last_movement_on || "")) || b.id - a.id);
    const clients = [...new Set(rows.map((r) => r.client_name).filter(Boolean))];
    const nProc = rows.filter((r) => r.kind !== "caso").length;
    const nCaso = rows.length - nProc;
    const body = rows.map((r) => `
      <tr class="border-t border-slate-100 hover:bg-slate-50 cursor-pointer" data-proc-open="${r.id}">
        <td class="px-3 py-2 align-top">
          <p class="text-sm font-medium text-brand-navy">${esc(r.title)}</p>
          <p class="text-xs text-brand-slate">${r.kind === "caso" ? "Caso" + (r.cnj_number ? " · " + esc(r.cnj_number) : "") : esc(r.cnj_number || "Sem número")}${r.status !== "ativo" ? ` · ${esc(STATUS[r.status])}` : ""}</p>
        </td>
        <td class="px-3 py-2 align-top text-sm">${esc(r.action_type || "—")}${r.subject ? `<p class="text-xs text-brand-slate">${esc(r.subject)}</p>` : ""}${r.court ? `<p class="text-xs text-brand-slate">${esc(r.court)}</p>` : ""}</td>
        <td class="px-3 py-2 align-top text-sm">${nextActCell(acts.get(r.id))}</td>
        <td class="px-3 py-2 align-top text-sm whitespace-nowrap" title="${esc(personName(r.responsible_id))}">${esc(initials(personName(r.responsible_id)) || "—")}</td>
        <td class="px-3 py-2 align-top text-sm whitespace-nowrap">${r.last_movement_on ? esc(formatDateBR(r.last_movement_on)) : "—"}</td>
      </tr>`).join("");
    return `
      <div class="flex flex-wrap items-start gap-3 mb-4">
        <div class="min-w-0">
          <p class="text-xs text-brand-slate">Pasta</p>
          <h2 class="font-heading text-lg font-semibold text-brand-navy">${esc(f.name)}</h2>
          <p class="text-sm text-brand-slate">${esc(clip(clients.join(", "), 200) || "Sem cliente")} · ${nProc} ${nProc === 1 ? "processo" : "processos"}${nCaso ? ` e ${nCaso} ${nCaso === 1 ? "caso" : "casos"}` : ""}</p>
        </div>
        <div class="flex gap-2 sm:ml-auto">
          <button type="button" data-proc="new-in-folder" class="btn-primary">Novo nesta pasta</button>
        </div>
      </div>
      <div class="card !p-0 overflow-x-auto">
        <table class="w-full min-w-[720px]">
          <thead><tr class="text-left text-xs font-medium text-brand-slate">
            <th class="px-3 py-2">Processo ou caso</th><th class="px-3 py-2">Ação, assunto e foro</th><th class="px-3 py-2">Próxima atividade</th><th class="px-3 py-2">Resp.</th><th class="px-3 py-2">Últ. mov.</th>
          </tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>`;
  }

  // --------------------------------------------------------------------------
  // Processo ou caso: Resumo / Atividades / Histórico / Timesheet
  // --------------------------------------------------------------------------

  function dl(label, value) {
    return `<div><dt class="text-xs text-brand-slate">${esc(label)}</dt><dd class="text-sm text-brand-navy">${value || "—"}</dd></div>`;
  }

  function detailHtml() {
    const d = st.detail;
    if (!d) return `<p class="text-sm text-brand-slate">Carregando…</p>`;
    const p = d.process;
    const open = d.activities.filter((a) => a.status !== "concluida");
    const totalMin = d.timesheets.reduce((s, x) => s + x.minutes, 0);
    const tabBtn = (k, l, badge) => `<button type="button" data-proc-tab="${k}" class="px-3 py-1.5 text-sm rounded-full whitespace-nowrap ${st.tab === k ? "bg-brand-navy text-white" : "text-brand-slate hover:bg-slate-100"}">${l}${badge ? ` <span class="ml-1 text-[11px] rounded-full px-1.5 ${st.tab === k ? "bg-white/20" : "bg-slate-100"}">${badge}</span>` : ""}</button>`;
    const addItem = (k, l) => `<button type="button" data-act-add="${k}" class="block w-full text-left px-3 py-1.5 text-sm hover:bg-slate-50">${l}</button>`;
    const header = `
      <div class="flex flex-wrap items-start gap-3 mb-4">
        <div class="min-w-0">
          <h2 class="font-heading text-lg font-semibold text-brand-navy">${esc(p.title)}</h2>
          ${parentLineHtml(p)}
          <p class="text-sm text-brand-slate">${esc(KINDS[p.kind] || "Processo")}${p.cnj_number ? ` · <button type="button" data-copy-cnj="${esc(p.cnj_number)}" title="Clique para copiar o número" class="underline decoration-dotted hover:text-brand-navy select-all">${esc(p.cnj_number)}</button>` : (p.kind === "caso" ? "" : " · Sem número")} · ${esc(STATUS[p.status] || p.status)}${p.instance ? ` · ${esc(p.instance)}` : ""}</p>
          <p class="text-sm text-brand-slate">Cliente: ${p.client_name && p.folder_id ? `<button type="button" data-proc-folder="${esc(p.folder_id)}" title="Abrir a pasta do cliente" class="underline hover:text-brand-navy">${esc(p.client_name)}</button>` : esc(p.client_name || "—")}${p.folder_id ? ` · Pasta: <button type="button" data-proc-folder="${esc(p.folder_id)}" class="underline">${esc(folderName(p))}</button>` : ""} · Responsável: ${esc(personName(p.responsible_id) || "—")}</p>
        </div>
        <div class="flex items-center gap-2 sm:ml-auto">
          <details class="relative" data-proc-menu>
            <summary class="btn-primary cursor-pointer list-none select-none">+ Adicionar</summary>
            <div class="absolute right-0 mt-1 w-44 rounded-lg border border-slate-200 bg-white shadow-lg z-30 py-1">
              ${addItem("prazo", "Prazo")}${addItem("audiencia", "Audiência")}${addItem("tarefa", "Tarefa")}${addItem("evento", "Evento")}
              <div class="border-t border-slate-100 my-1"></div>
              <button type="button" data-proc="add-hist-menu" class="block w-full text-left px-3 py-1.5 text-sm hover:bg-slate-50">Histórico manual</button>
              <button type="button" data-proc="add-ts-menu" class="block w-full text-left px-3 py-1.5 text-sm hover:bg-slate-50">Horas (timesheet)</button>
            </div>
          </details>
          <button type="button" data-proc="edit" class="text-sm underline text-brand-navy">Editar</button>
        </div>
      </div>
      <div class="flex gap-2 mb-4 overflow-x-auto">${tabBtn("resumo", "Resumo")}${tabBtn("atividades", "Atividades", open.length || "")}${tabBtn("historico", "Histórico", d.history.length || "")}${tabBtn("timesheet", "Timesheet", totalMin ? fmtMin(totalMin) : "")}${window.pubProcessShell ? tabBtn("publicacoes", "Publicações", d.pubOpen || "") : ""}</div>`;
    let body;
    if (st.tab === "atividades") body = activitiesHtml(d);
    else if (st.tab === "historico") body = historyHtml(d);
    else if (st.tab === "timesheet") body = timesheetHtml(d);
    else if (st.tab === "publicacoes" && window.pubProcessShell) { body = window.pubProcessShell(p); setTimeout(() => window.pubProcessLoad && window.pubProcessLoad(p), 0); }
    else body = summaryHtml(d);
    return header + body;
  }

  function summaryHtml(d) {
    const p = d.process;
    const open = d.activities.filter((a) => a.status !== "concluida");
    const parties = d.parties.length
      ? `<ul class="text-sm space-y-1">${d.parties.map((x) => `<li><span class="text-xs text-brand-slate inline-block w-32">${esc(x.role || "Parte")}</span> <span class="text-brand-navy">${esc(x.name)}</span>${x.is_client ? ` <span class="text-[11px] rounded bg-slate-100 px-1.5 py-0.5 text-brand-slate">cliente</span>` : ""}</li>`).join("")}</ul>`
      : `<p class="text-sm text-brand-slate">Nenhuma parte cadastrada.</p>`;
    const nextList = open.length
      ? `<ul class="divide-y divide-slate-100">${open.slice(0, 5).map((a) => `
          <li class="py-2 flex items-start gap-2">
            <input type="checkbox" data-act-toggle="${a.id}" class="mt-1" title="Marcar como concluída" />
            <button type="button" data-act-edit="${a.id}" class="text-left min-w-0">
              <p class="text-sm text-brand-navy">${actBadge(a.kind)} ${esc(a.title)}</p>
              <p class="text-xs ${dueClass(a.due_date)}">${esc(dueText(a))}${a.responsible_id ? ` · ${esc(personName(a.responsible_id))}` : ""}</p>
            </button>
          </li>`).join("")}</ul>${open.length > 5 ? `<button type="button" data-proc-tab="atividades" class="mt-2 text-xs underline text-brand-slate">Ver as ${open.length} atividades em aberto</button>` : ""}`
      : `<p class="text-sm text-brand-slate">Nenhuma atividade em aberto.</p>`;
    const lastHist = d.history.length
      ? `<ul class="divide-y divide-slate-100">${d.history.slice(0, 4).map((h) => `
          <li class="py-2">
            <p class="text-xs text-brand-slate">${esc(formatDateBR(h.occurred_on))} · ${esc(HIST_KINDS[h.kind] || "Andamento")}</p>
            <p class="text-sm text-brand-navy">${esc(clip(h.body, 260))}</p>
          </li>`).join("")}</ul><button type="button" data-proc-tab="historico" class="mt-2 text-xs underline text-brand-slate">Ver histórico completo (${d.history.length})</button>`
      : `<p class="text-sm text-brand-slate">Nenhum lançamento no histórico.</p>`;
    const total = d.timesheets.reduce((s, x) => s + x.minutes, 0);
    const monthKey = todayISO().slice(0, 7);
    const month = d.timesheets.filter((x) => String(x.work_date).startsWith(monthKey)).reduce((s, x) => s + x.minutes, 0);
    return `
      <div class="grid lg:grid-cols-3 gap-4">
        <div class="lg:col-span-2 space-y-4">
          <div class="card">
            <h3 class="font-heading text-base font-semibold text-brand-navy mb-3">${p.kind === "caso" ? "Dados do caso" : "Dados do processo"}</h3>
            <dl class="grid sm:grid-cols-2 gap-3">
              ${dl("Ação", esc(p.action_type))}
              ${dl("Assunto", esc(p.subject))}
              ${dl("Número", esc(p.cnj_number))}
              ${dl("Foro / juízo", esc(p.court))}
              ${dl("Valor da causa", p.cause_value != null ? esc(money(p.cause_value)) : "")}
              ${dl("Distribuído em", p.distributed_on ? esc(formatDateBR(p.distributed_on)) : "")}
              ${dl("Última movimentação", p.last_movement_on ? esc(formatDateBR(p.last_movement_on)) : "")}
              ${dl("Pasta", p.folder_id ? `<button type="button" data-proc-folder="${esc(p.folder_id)}" class="underline">${esc(folderName(p))}</button>` : esc(folderName(p)))}
            </dl>
            ${p.notes ? `<div class="mt-4"><p class="text-xs text-brand-slate">Observações</p><p class="text-sm text-brand-navy whitespace-pre-wrap">${esc(p.notes)}</p></div>` : ""}
            <div class="border-t border-slate-100 mt-4 pt-4">
              <p class="text-xs text-brand-slate mb-2">Partes</p>
              ${parties}
            </div>
          </div>
          ${linksCardHtml(p)}
        </div>
        <div class="space-y-4">
          <div class="card">
            <h3 class="font-heading text-base font-semibold text-brand-navy mb-2">Próximas atividades</h3>
            ${nextList}
          </div>
          <div class="card">
            <h3 class="font-heading text-base font-semibold text-brand-navy mb-2">Últimos históricos</h3>
            ${lastHist}
          </div>
          <div class="card">
            <h3 class="font-heading text-base font-semibold text-brand-navy mb-2">Timesheet</h3>
            <dl class="grid grid-cols-2 gap-3">${dl("Total lançado", esc(fmtMin(total)))}${dl("Neste mês", esc(fmtMin(month)))}</dl>
            <button type="button" data-proc="add-ts-menu" class="mt-3 text-xs underline text-brand-slate">Lançar horas</button>
          </div>
        </div>
      </div>`;
  }

  function activitiesHtml(d) {
    const byDue = actCmp;
    const open = d.activities.filter(isOpenSt).sort(byDue);
    const done = d.activities.filter((a) => !isOpenSt(a)).sort((a, b) => b.due_date.localeCompare(a.due_date));
    // Quem acabou de concluir continua vendo a atividade (riscada) em "Em aberto" até o fim do dia.
    const openShown = d.activities.filter((a) => isOpenSt(a) || doneToday(a)).sort(actCmpDoneLast);
    const list = st.actFilter === "concluidas" ? done : openShown;
    const seg = (k, l) => `<button type="button" data-act-filter="${k}" class="px-3 py-1.5 text-sm rounded-full ${st.actFilter === k ? "bg-brand-navy text-white" : "text-brand-slate hover:bg-slate-100"}">${l}</button>`;
    const rows = list.length
      ? list.map((a) => `
        <li class="flex items-start gap-3 px-3 py-2.5 border-t border-slate-100 first:border-t-0 hover:bg-slate-50">
          <input type="checkbox" data-act-toggle="${a.id}" class="mt-1" ${a.status === "concluida" ? "checked" : ""} title="${a.status === "concluida" ? "Reabrir" : "Marcar como concluída"}" />
          <button type="button" data-act-edit="${a.id}" class="flex-1 min-w-0 text-left">
            <p class="text-sm ${a.status === "concluida" ? "line-through text-brand-slate" : "text-brand-navy"}">${actBadge(a.kind)} ${esc(a.title)}</p>
            <p class="text-xs text-brand-slate">${a.location ? esc(a.location) + " · " : ""}${a.status === "em_andamento" ? "Em andamento" : ""}${a.notes ? ` ${esc(clip(a.notes, 120))}` : ""}</p>
          </button>
          <div class="text-right text-xs whitespace-nowrap">
            <p class="${a.status === "concluida" ? "text-brand-slate" : dueClass(a.due_date)}">${esc(a.status === "concluida" && Array.isArray(a.tags) && a.tags.includes("historico-astrea") ? "concluída em " + formatDateBR(a.due_date) : dueText(a))}</p>
            <p class="text-brand-slate">${esc(personName(a.responsible_id) || "Sem responsável")}</p>
          </div>
        </li>`).join("")
      : `<li class="px-3 py-6 text-sm text-brand-slate text-center">${st.actFilter === "concluidas" ? "Nenhuma atividade concluída." : "Nenhuma atividade em aberto. Use + Adicionar para criar um prazo, audiência, tarefa ou evento."}</li>`;
    return `
      <div class="flex flex-wrap items-center gap-2 mb-3">
        ${seg("abertas", `Em aberto (${open.length})`)}${seg("concluidas", `Concluídas (${done.length})`)}
        <span class="ml-auto flex flex-wrap gap-2">
          <button type="button" data-act-add="prazo" class="btn-primary">Prazo</button>
          <button type="button" data-act-add="audiencia" class="text-sm underline text-brand-navy">Audiência</button>
          <button type="button" data-act-add="tarefa" class="text-sm underline text-brand-navy">Tarefa</button>
          <button type="button" data-act-add="evento" class="text-sm underline text-brand-navy">Evento</button>
        </span>
      </div>
      <div class="card !p-0"><ul>${rows}</ul></div>`;
  }

  function timesheetHtml(d) {
    const total = d.timesheets.reduce((s, x) => s + x.minutes, 0);
    const byPerson = new Map();
    for (const x of d.timesheets) byPerson.set(x.user_id, (byPerson.get(x.user_id) || 0) + x.minutes);
    const showMoney = isAdmin();
    const form = `<div class="mb-4"><button type="button" data-proc="ts-add" class="btn-primary">+ Lançar horas</button></div>`;
    const rows = d.timesheets.length
      ? d.timesheets.map((x) => `
        <tr class="border-t border-slate-100 align-top cursor-pointer hover:bg-slate-50" data-ts-edit="${x.id}" title="Abrir este lançamento">
          <td class="px-3 py-2 text-sm whitespace-nowrap">${esc(formatDateBR(x.work_date))}</td>
          <td class="px-3 py-2 text-sm">${esc(personName(x.user_id) || "—")}</td>
          <td class="px-3 py-2 text-sm">${x.kind ? `<span class="block text-xs text-brand-slate">${esc(x.kind)}</span>` : ""}${esc(x.description)}</td>
          <td class="px-3 py-2 text-sm">${tsTypeChip(x.type_id)}</td>
          <td class="px-3 py-2 text-sm">${tsStatusChip(x.status)}</td>
          <td class="px-3 py-2 text-sm whitespace-nowrap font-medium text-right">${esc(fmtMin(x.minutes))}</td>
          ${showMoney ? `<td class="px-3 py-2 text-sm whitespace-nowrap text-right">${esc(money(x.amount))}</td>` : ""}
          <td class="px-3 py-2 text-sm text-right">${canTouch(x.created_by) ? `<button type="button" data-ts-del="${x.id}" class="text-xs underline text-brand-slate">Apagar</button>` : ""}</td>
        </tr>`).join("")
      : `<tr><td colspan="${showMoney ? 8 : 7}" class="px-3 py-6 text-sm text-brand-slate text-center">Nenhuma hora lançada neste ${d.process.kind === "caso" ? "caso" : "processo"}.</td></tr>`;
    const people = [...byPerson.entries()].map(([id, m]) => `${esc(personName(id) || "—")}: ${esc(fmtMin(m))}`).join(" · ");
    return `
      ${form}
      <div class="card !p-0 overflow-x-auto">
        <table class="w-full min-w-[760px]">
          <thead><tr class="text-left text-xs font-medium text-brand-slate"><th class="px-3 py-2">Data</th><th class="px-3 py-2">Responsável</th><th class="px-3 py-2">Descrição</th><th class="px-3 py-2">Tipo</th><th class="px-3 py-2">Situação</th><th class="px-3 py-2 text-right">Tempo</th>${showMoney ? `<th class="px-3 py-2 text-right">Valor</th>` : ""}<th class="px-3 py-2"></th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <p class="mt-3 text-sm text-brand-slate">Total: <span class="font-medium text-brand-navy">${esc(fmtMin(total))}</span>${people ? ` · ${people}` : ""}</p>`;
  }

  function historyHtml(d) {
    const form = `
      <div class="card mb-4">
        <div class="grid sm:grid-cols-[160px_160px_1fr] gap-3">
          <label class="text-xs text-brand-slate">Data<input id="proc-h-date" type="date" value="${esc(todayISO())}" class="${INPUT} mt-1" /></label>
          <label class="text-xs text-brand-slate">Tipo<select id="proc-h-kind" class="${INPUT} mt-1"><option value="andamento">Andamento</option><option value="nota">Anotação da equipe</option></select></label>
          <label class="text-xs text-brand-slate">Texto<textarea id="proc-h-body" rows="2" maxlength="10000" class="${INPUT} mt-1"></textarea></label>
        </div>
        <div class="mt-3"><button type="button" data-proc="add-history" class="btn-primary">Adicionar ao histórico</button></div>
      </div>`;
    const kinds = [["", "Todos"], ["andamento", "Andamentos"], ["atividade", "Atividades"], ["publicacao", "Publicações"], ["nota", "Anotações"]];
    const count = (k) => (k ? d.history.filter((h) => h.kind === k).length : d.history.length);
    const seg = (k, l) => `<button type="button" data-hist-kind="${k}" class="px-3 py-1.5 text-sm rounded-full ${st.hKind === k ? "bg-brand-navy text-white" : "text-brand-slate hover:bg-slate-100"}">${l} <span class="opacity-70">${count(k)}</span></button>`;
    const bar = `
      <div class="flex flex-wrap items-center gap-2 mb-3">
        ${kinds.filter(([k]) => !k || count(k)).map(([k, l]) => seg(k, l)).join("")}
        <input id="proc-hq" type="search" value="${esc(st.hQ)}" placeholder="Buscar no histórico" class="${INPUT} sm:max-w-xs sm:ml-auto" />
      </div>`;
    return form + bar + `<div id="proc-h-list">${historyListHtml(d)}</div>`;
  }

  function historyListHtml(d) {
    const q = st.hQ.trim().toLowerCase();
    const filt = d.history.filter((h) => (!st.hKind || h.kind === st.hKind) && (!q || `${h.body || ""} ${h.degree || ""}`.toLowerCase().includes(q)));
    // Lançamentos idênticos (mesma data, tipo, grau e texto) aparecem uma vez só, com "×N".
    const seen = new Map();
    const all = [];
    for (const h of filt) {
      const key = [h.occurred_on, h.kind, h.degree || "", (h.body || "").trim()].join("\u0001");
      const g = seen.get(key);
      if (g) g.n += 1;
      else { const e = { ...h, n: 1 }; seen.set(key, e); all.push(e); }
    }
    const shown = all.slice(0, st.hShown);
    const items = shown.length
      ? shown.map((h) => {
          const mine = h.created_by === currentUser?.id || isAdmin();
          return `<li class="border-t border-slate-100 py-3 first:border-t-0">
            <p class="text-xs text-brand-slate">${esc(formatDateBR(h.occurred_on))} · ${esc(HIST_KINDS[h.kind] || "Andamento")}${h.created_by ? ` · ${esc(personName(h.created_by))}` : ""}${h.degree ? ` · ${esc(h.degree)}` : ""}${h.n > 1 ? ` · <span class="font-medium text-brand-navy" title="Lançamento repetido ${h.n} vezes no Astrea">×${h.n}</span>` : ""}
              ${mine ? `<button type="button" data-proc-del-h="${h.id}" class="ml-2 underline">Apagar</button>` : ""}</p>
            <p class="text-sm text-brand-navy whitespace-pre-wrap">${esc(h.body)}</p></li>`;
        }).join("")
      : `<li class="text-sm text-brand-slate">${d.history.length ? "Nada encontrado com esse filtro." : "Nenhum lançamento no histórico. O histórico guarda andamentos e anotações; prazos, tarefas e audiências ficam em Atividades."}</li>`;
    const more = all.length > shown.length
      ? `<div class="pt-3 text-center"><button type="button" data-proc="hist-more" class="px-4 py-2 text-sm rounded-full border border-slate-200 text-brand-navy hover:bg-slate-100">Mostrar mais (${all.length - shown.length} restantes)</button></div>`
      : "";
    return `<div class="card"><ul>${items}</ul>${more}</div>`;
  }

  function renderHistList() {
    const el = $("proc-h-list");
    if (el && st.detail) el.innerHTML = historyListHtml(st.detail);
  }

  // --------------------------------------------------------------------------
  // Atividade: formulário (criar / editar)
  // --------------------------------------------------------------------------

  // ctx (opcional): { ctx: "agenda", processId, act, date } quando aberto fora da tela do processo.
  function openActForm(id, kind, ctx) {
    if (kb.colsLoaded) return openActFormNow(id, kind, ctx);
    return kbEnsureCols().catch(() => {}).then(() => openActFormNow(id, kind, ctx));
  }

  function openActFormNow(id, kind, ctx) {
    const where = ctx?.ctx || "detail";
    const pid = ctx && "processId" in ctx ? ctx.processId : st.openId;
    const extra = { after: ctx?.after || null, procTitle: ctx?.procTitle || "", backTo: ctx?.backTo || null, parentId: ctx?.parentId || null, parentTitle: ctx?.parentTitle || "", parentBack: ctx?.parentBack || null, onSaved: ctx?.onSaved || null };
    if (id == null) {
      st.amodal = { id: null, ctx: where, process_id: pid, ...extra, draft: { kind: kind || "tarefa", title: "", due_date: ctx?.date || todayISO(), due_time: "", end_time: "", end_date: "", priority: "", alert_days: 0, location: "", status: "a_fazer", responsible_id: currentUser?.id || null, reviewer_id: null, series_id: null, participants: [], notes: "", kanban_column_id: ctx?.kbColumn || kbDefaultCol() }, error: null };
      if (ctx?.prefill) Object.assign(st.amodal.draft, ctx.prefill);
    } else {
      let a = ctx?.act || st.detail?.activities.find((x) => x.id === id);
      if (!a) return;
      if (a.reviewer_id === undefined || a.series_id === undefined) {
        // linha veio de uma lista que não traz o revisor nem a série: busca antes de abrir, para o campo aparecer e não apagar o valor ao salvar
        return db.from("process_activities").select("reviewer_id,series_id").eq("id", id).single()
          .then(({ data }) => openActFormNow(id, kind, { ...(ctx || {}), act: { ...a, reviewer_id: data?.reviewer_id || null, series_id: data?.series_id || null } }))
          .catch(() => {});
      }
      st.amodal = { id, ctx: where, process_id: a.process_id, prev: a, ...extra, draft: { ...a, due_time: a.due_time ? String(a.due_time).slice(0, 5) : "", end_time: a.end_time ? String(a.end_time).slice(0, 5) : "", end_date: a.end_date || "", priority: a.priority || "", participants: a.participants || [] }, created_by: a.created_by, error: null };
    }
    renderActModal();
  }

  function actModalHtml() {
    const m = st.amodal;
    const d = m.draft;
    const k = ACT_KINDS[d.kind] || ACT_KINDS.tarefa;
    const fld = (label, inner, cls = "") => `<label class="text-xs text-brand-slate block ${cls}">${label}${inner}</label>`;
    const isShared = !d.responsible_id && String(d.responsible_label || "").trim().toLowerCase() === "contencioso";
    const respOpts = `<option value=""></option><option value="@contencioso" ${isShared ? "selected" : ""}>Contencioso (caixa compartilhada)</option>` + st.people.map((p) => `<option value="${esc(p.id)}" ${d.responsible_id === p.id ? "selected" : ""}>${esc(p.full_name || "—")}</option>`).join("");
    const parts = st.people.map((p) => `<label class="flex items-center gap-2 text-sm text-brand-navy"><input type="checkbox" data-af-part="${esc(p.id)}" ${d.participants.includes(p.id) ? "checked" : ""} />${esc(p.full_name || "—")}</label>`).join("");
    const extra = d.kind === "prazo" ? "hidden" : "";
    const recurHtml = m.id == null
      ? `<div data-af-recur class="sm:col-span-2 ${d.kind === "tarefa" ? "" : "hidden"}">
          <div class="grid sm:grid-cols-2 gap-3">
            ${fld("Repetir", `<select id="af-recur" class="${INPUT} mt-1"><option value="">Não repetir</option>${Object.entries(RECUR_RULES).map(([key, l]) => `<option value="${key}">${l}</option>`).join("")}</select>`)}
            <div data-af-recur-end class="hidden">${fld("Repetir até", `<input id="af-recur-end" type="date" class="${INPUT} mt-1" />`)}</div>
          </div>
          <p id="af-recur-info" class="text-xs text-brand-slate mt-1"></p>
        </div>`
      : d.series_id ? `<p class="sm:col-span-2 text-xs text-brand-slate">Esta tarefa faz parte de uma série que se repete. Ao salvar ou apagar, você escolhe se vale só para esta, para esta e as futuras, ou para todas.</p>` : "";
    return `
      <div class="fixed inset-0 z-50 bg-black/40 flex items-start justify-center overflow-y-auto p-4" data-proc="amodal-backdrop">
        <div class="card w-full max-w-xl mt-6" role="dialog" aria-modal="true">
          <h3 class="font-heading text-base font-semibold text-brand-navy mb-4">${m.id == null ? "Adicionar" : "Editar"} <span id="af-heading">${esc(k.label.toLowerCase())}</span></h3>
          ${m.parentId ? `<p class="mb-3 text-sm rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-brand-slate">Tarefa ligada a: <b class="text-brand-navy">${esc(m.parentTitle || "prazo")}</b></p>` : ""}
          <div class="grid sm:grid-cols-2 gap-3">
            ${fld("Tipo", `<select id="af-kind" class="${INPUT} mt-1" ${m.parentId ? "disabled" : ""}>${Object.entries(ACT_KINDS).map(([key, v]) => `<option value="${key}" ${d.kind === key ? "selected" : ""}>${v.label}</option>`).join("")}</select>`)}
            ${fld(m.id == null ? "Situação" : "Situação", `<select id="af-status" class="${INPUT} mt-1">${Object.entries(ACT_STATUS).map(([key, l]) => `<option value="${key}" ${d.status === key ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
            ${m.ctx !== "detail" ? `<p class="sm:col-span-2 text-sm text-brand-slate">${m.process_id ? `Processo ou caso: <span class="font-medium text-brand-navy">${esc(m.procTitle || "—")}</span> <button type="button" data-proc="act-open-proc" class="underline ml-1">Abrir</button>` : "Atividade avulsa (sem processo)."}</p>` : ""}
            ${fld("Título", `<input id="af-title" type="text" maxlength="1000" value="${esc(d.title)}" placeholder="Ex.: Decisão — prazo para recurso" class="${INPUT} mt-1" />`, "sm:col-span-2")}
            ${fld("Data", `<input id="af-date" type="date" value="${esc(d.due_date || "")}" class="${INPUT} mt-1" />`)}
            <div data-af-extra class="${extra}">${fld("Hora (opcional)", `<input id="af-time" type="time" value="${esc(d.due_time || "")}" class="${INPUT} mt-1" />`)}</div>
            <div data-af-extra class="${extra}">${fld("Hora final (opcional)", `<input id="af-etime" type="time" value="${esc(d.end_time || "")}" class="${INPUT} mt-1" />`)}</div>
            <div data-af-extra class="${extra}">${fld("Termina em (vários dias)", `<input id="af-end" type="date" value="${esc(d.end_date || "")}" class="${INPUT} mt-1" />`)}</div>
            ${recurHtml}
            ${fld("Prioridade", `<select id="af-prio" class="${INPUT} mt-1"><option value=""></option>${Object.entries(PRIORITIES).map(([key, l]) => `<option value="${key}" ${d.priority === key ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
            ${fld("Alerta (dias antes)", `<input id="af-alert" type="number" min="0" max="365" value="${esc(d.alert_days || 0)}" class="${INPUT} mt-1" />`)}
            ${fld("Responsável", `<select id="af-resp" class="${INPUT} mt-1">${respOpts}</select>`)}
            ${"reviewer_id" in d ? fld("Revisor (opcional)", `<select id="af-rev" class="${INPUT} mt-1"><option value=""></option>${st.people.map((p) => `<option value="${esc(p.id)}" ${d.reviewer_id === p.id ? "selected" : ""}>${esc(p.full_name || "—")}</option>`).join("")}</select>`) : ""}
            ${d.kanban_column_id !== undefined && kb.cols.length ? fld("Quadro Kanban", kbSelectHtml(d.kanban_column_id || null, "af-kb", INPUT + " mt-1")) : ""}
            <div data-af-extra class="sm:col-span-2 ${extra}">${fld("Local ou link (opcional)", `<input id="af-loc" type="text" maxlength="300" value="${esc(d.location || "")}" class="${INPUT} mt-1" />`)}</div>
            <details class="sm:col-span-2"><summary class="text-xs text-brand-slate cursor-pointer select-none">Envolver mais pessoas${d.participants.length ? ` (${d.participants.length})` : ""}</summary><div class="grid sm:grid-cols-2 gap-1 mt-2">${parts}</div></details>
            ${fld("Observações", `<textarea id="af-notes" rows="3" maxlength="5000" class="${INPUT} mt-1">${esc(d.notes || "")}</textarea>`, "sm:col-span-2")}
          </div>
          <p id="af-error" class="mt-3 text-sm text-rose-700 ${m.error ? "" : "hidden"}">${esc(m.error || "")}</p>
          <div class="mt-5 flex flex-wrap items-center gap-3">
            <button type="button" data-proc="act-save" class="btn-primary">Salvar</button>
            <button type="button" data-proc="act-cancel" class="text-sm text-brand-slate underline">Cancelar</button>
            ${m.id != null && canTouch(m.created_by) ? `<button type="button" data-proc="act-delete" class="text-sm text-rose-700 underline sm:ml-auto">${m.confirmDelete ? "Confirmar: apagar esta atividade" : "Apagar"}</button>` : ""}
          </div>
        </div>
      </div>`;
  }

  // O formulário de atividade vive num contêiner global, para abrir tanto no processo quanto na Agenda e no Meu dia.
  function wireActModal(host) {
    if (host.dataset.wired) return;
    host.dataset.wired = "1";
    host.addEventListener("input", (e) => {
      if (e.target.id !== "cm-text") return;
      if (st.amodal) st.amodal.cmDraft = e.target.value;
      cmUpdateSuggest();
    });
    host.addEventListener("keydown", (e) => {
      if (e.target.id === "cm-text" && e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendComment(); }
      else if (e.target.id === "cm-text" && e.key === "Escape" && !$("cm-suggest")?.classList.contains("hidden")) { e.stopPropagation(); $("cm-suggest").classList.add("hidden"); }
    });
    host.addEventListener("change", (e) => {
      if (e.target.id === "kb-move" && st.amodal?.onMove) return void st.amodal.onMove(e.target.value);
      if (e.target.id === "af-kind") {
        const k = ACT_KINDS[e.target.value] || ACT_KINDS.tarefa;
        const h = $("af-heading");
        if (h) h.textContent = k.label.toLowerCase();
        host.querySelectorAll("[data-af-extra]").forEach((x) => x.classList.toggle("hidden", e.target.value === "prazo"));
        host.querySelectorAll("[data-af-recur]").forEach((x) => x.classList.toggle("hidden", e.target.value !== "tarefa"));
      }
      if (e.target.id === "af-recur" || e.target.id === "af-recur-end" || e.target.id === "af-date" || e.target.id === "af-kind") updateRecurInfo(host);
    });
    host.addEventListener("click", (e) => {
      const t = e.target;
      const act = t.closest("[data-proc]");
      if (!act) return;
      switch (act.dataset.proc) {
        case "cm-send": return void sendComment();
        case "cm-pick": return cmPick(act.dataset.id);
        case "cm-del": return void deleteComment(Number(act.dataset.id));
        case "act-save": return void saveActivity();
        case "act-cancel": { const pb = st.amodal?.parentBack; st.amodal = null; renderActModal(); if (pb) pb(); return; }
        case "kid-add": {
          const m = st.amodal;
          const a = (m.getAct && m.getAct()) || m.act;
          const opts = m.opts || {};
          return openActForm(null, "tarefa", { ctx: m.ctx, processId: a.process_id, procTitle: m.procTitle, backTo: m.backTo, date: a.due_date, after: m.after, parentId: a.id, parentTitle: a.title, parentBack: () => openActDetails((opts.getAct && opts.getAct()) || a, opts) });
        }
        case "kid-open": {
          const m = st.amodal;
          const kid = Number(act.dataset.id);
          return void (async () => {
            const { data, error } = await db.from("process_activities").select("*").eq("id", kid).single();
            if (error || !data) return;
            openActDetails(data, { ctx: m.ctx, after: m.after, backTo: m.backTo, procTitle: m.procTitle, toggle: null, getAct: null });
          })();
        }
        case "amodal-backdrop": if (t === act) { st.amodal = null; renderActModal(); } return;
        case "act-delete": return void deleteActivity();
        case "act-close": st.amodal = null; return renderActModal();
        case "act-edit": {
          const m = st.amodal;
          const a = (m.getAct && m.getAct()) || m.act;
          return openActForm(a.id, null, { ctx: m.ctx, act: a, after: m.after, backTo: m.backTo, procTitle: m.procTitle });
        }
        case "act-toggle": {
          const m = st.amodal;
          if (!m?.toggle) return;
          act.disabled = true;
          return void (async () => { try { await m.toggle(m.id); } finally { if (st.amodal === m) renderActModal(); } })();
        }
        case "act-open-proc": {
          const m = st.amodal;
          if (!m || !m.process_id) return;
          const pid = m.process_id;
          const back = m.backTo;
          st.amodal = null;
          renderActModal();
          return void openFromHome(pid, null, null, back || "home");
        }
      }
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && st.amodal) { st.amodal = null; renderActModal(); } });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && st.lmodal) { st.lmodal = null; renderLinkModal(); } });
  }

  // ---- Comentários da atividade (com @menção de colegas) ----
  const fmtWhen = (iso) => new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
  const reEsc = (x) => String(x).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  function commentBodyHtml(c) {
    let html = esc(c.body);
    for (const id of c.mentions || []) {
      const name = personName(id);
      if (!name) continue;
      html = html.replace(new RegExp("@" + reEsc(esc(name)), "gi"), (m0) => `<span class="font-medium bg-sky-50 text-brand-navy rounded px-1">${m0}</span>`);
    }
    return html;
  }

  function commentItemHtml(m, c) {
    const who = c.author_id ? personName(c.author_id) || "—" : "Alguém";
    const mine = c.author_id && c.author_id === currentUser?.id;
    const armed = m.cmDelArm === c.id;
    return `<div class="flex gap-2">
      <span class="shrink-0 w-7 h-7 rounded-full bg-slate-200 text-brand-navy text-[11px] font-semibold flex items-center justify-center">${esc(initials(who))}</span>
      <div class="min-w-0 flex-1">
        <p class="text-xs text-brand-slate"><b class="text-brand-navy">${esc(who)}</b> · ${esc(fmtWhen(c.created_at))}${mine ? ` · <button type="button" data-proc="cm-del" data-id="${esc(c.id)}" class="underline">${armed ? "Confirmar exclusão" : "Excluir"}</button>` : ""}</p>
        <p class="text-sm text-brand-navy whitespace-pre-wrap break-words">${commentBodyHtml(c)}</p>
      </div>
    </div>`;
  }

  function commentsListHtml(m) {
    if (m.comments === undefined || m.comments === null) return `<p class="text-xs text-brand-slate">Carregando comentários…</p>`;
    if (m.comments === false) return `<p class="text-xs text-brand-slate">Comentários indisponíveis no momento.</p>`;
    if (!m.comments.length) return `<p class="text-xs text-brand-slate">Nenhum comentário ainda.</p>`;
    return m.comments.map((c) => commentItemHtml(m, c)).join("");
  }

  // Tarefas ligadas a um prazo ou evento (ex.: o advogado tem o prazo e delega uma tarefa ao estagiário).
  const PARENT_KINDS = ["prazo", "evento", "audiencia"];

  function kidsListHtml(m) {
    if (m.kids === false) return `<p class="text-sm text-brand-slate">Não foi possível carregar as tarefas deste item.</p>`;
    if (!m.kids || !m.kids.length) return "";
    const done = m.kids.filter((x) => x.status === "concluida").length;
    return `<p class="text-xs text-brand-slate mb-1">${done} de ${m.kids.length} ${m.kids.length === 1 ? "tarefa concluída" : "tarefas concluídas"}</p>
      <ul class="divide-y divide-slate-100 border border-slate-200 rounded-lg">${m.kids.map((x) => {
        const fin = x.status === "concluida" || x.status === "cancelada";
        return `<li><button type="button" data-proc="kid-open" data-id="${x.id}" class="w-full text-left px-3 py-2 hover:bg-slate-50">
          <p class="text-sm ${fin ? "line-through text-brand-slate" : "text-brand-navy"}">${esc(x.title)}</p>
          <p class="text-xs text-brand-slate">${esc(formatDateBR(x.due_date))} · ${esc(x.responsible_id ? personName(x.responsible_id) || "—" : "Sem responsável")} · ${esc(ACT_STATUS[x.status] || x.status)}</p>
        </button></li>`;
      }).join("")}</ul>`;
  }

  function kidsSectionHtml(m, a) {
    if (!m.id || !PARENT_KINDS.includes(a.kind)) return "";
    const lbl = (ACT_KINDS[a.kind]?.label || "item").toLowerCase();
    const fem = a.kind === "audiencia";
    return `<div class="mt-5 border-t border-slate-200 pt-4" id="kids-section">
      ${m.kids && m.kids.length ? `<h4 class="text-sm font-semibold text-brand-navy mb-2">Tarefas ${fem ? "desta" : "deste"} ${esc(lbl)}</h4>` : ""}
      <div id="kids-list">${kidsListHtml(m)}</div>
      <button type="button" data-proc="kid-add" class="${m.kids && m.kids.length ? "mt-3 " : ""}text-sm underline text-brand-navy">+ Tarefa para ${fem ? "esta" : "este"} ${esc(lbl)}</button>
    </div>`;
  }

  function renderKids() {
    const m = st.amodal;
    const el = $("kids-section");
    if (m && m.view === "detail" && el) el.outerHTML = kidsSectionHtml(m, (m.getAct && m.getAct()) || m.act);
  }

  async function loadKids(m) {
    if (!m || !m.id) return;
    try {
      const { data, error } = await db.from("process_activities").select("id,title,due_date,status,responsible_id").eq("parent_id", m.id).order("due_date").order("id");
      if (error) throw error;
      m.kids = data || [];
    } catch (e) {
      console.warn("Tarefas do prazo:", e);
      m.kids = false;
    }
    if (st.amodal === m) renderKids();
  }

  function commentsSectionHtml(m) {
    if (!m.id) return "";
    return `<div class="mt-5 border-t border-slate-200 pt-4" id="cm-section">
      <h4 class="text-sm font-semibold text-brand-navy mb-2">Comentários</h4>
      <div id="cm-list" class="space-y-3 mb-3">${commentsListHtml(m)}</div>
      <div class="relative">
        <textarea id="cm-text" rows="2" maxlength="4000" class="${INPUT}" placeholder="Escreva um comentário. Digite @ para citar um colega.">${esc(m.cmDraft || "")}</textarea>
        <div id="cm-suggest" class="hidden absolute left-0 right-0 z-10 mt-1 bg-white border border-slate-200 rounded-lg shadow max-h-48 overflow-auto"></div>
      </div>
      <div class="mt-2 flex items-center gap-3"><button type="button" data-proc="cm-send" class="btn-primary">Comentar</button><span id="cm-hint" class="text-xs text-brand-slate"></span></div>
    </div>`;
  }

  function renderComments() {
    const m = st.amodal;
    const el = $("cm-list");
    if (m && m.view === "detail" && el) el.innerHTML = commentsListHtml(m);
  }

  async function loadComments(m) {
    if (!m || !m.id) return;
    try {
      const { data, error } = await db.from("activity_comments").select("id,activity_id,author_id,body,mentions,created_at").eq("activity_id", m.id).order("created_at").order("id");
      if (error) throw error;
      m.comments = data || [];
    } catch (e) {
      console.warn("Comentários:", e);
      m.comments = false;
    }
    if (st.amodal === m) renderComments();
  }

  function cmHint(text, bad) {
    const el = $("cm-hint");
    if (!el) return;
    el.textContent = text || "";
    el.className = "text-xs " + (bad ? "text-rose-700" : "text-brand-slate");
  }

  // Sugestão de colegas ao digitar "@" (busca pelo começo do nome, sem acento).
  function cmUpdateSuggest() {
    const ta = $("cm-text"), box = $("cm-suggest");
    if (!ta || !box) return;
    const before = ta.value.slice(0, ta.selectionStart);
    const mm = before.match(/(?:^|\s)@([^\s@]{0,30})$/);
    if (!mm) { box.classList.add("hidden"); return; }
    const q = norm(mm[1]);
    const opts = st.people.filter((p) => p.id !== currentUser?.id && p.full_name && norm(p.full_name).split(/\s+/).some((w) => w.startsWith(q)) ).slice(0, 6);
    if (!opts.length) { box.classList.add("hidden"); return; }
    box.innerHTML = opts.map((p) => `<button type="button" data-proc="cm-pick" data-id="${esc(p.id)}" class="block w-full text-left px-3 py-1.5 text-sm text-brand-navy hover:bg-slate-100">${esc(p.full_name)}</button>`).join("");
    box.classList.remove("hidden");
  }

  function cmPick(id) {
    const ta = $("cm-text");
    const p = st.people.find((x) => x.id === id);
    if (!ta || !p) return;
    const pos = ta.selectionStart;
    const before = ta.value.slice(0, pos).replace(/@[^\s@]{0,30}$/, "@" + p.full_name + " ");
    ta.value = before + ta.value.slice(pos);
    ta.focus();
    ta.setSelectionRange(before.length, before.length);
    $("cm-suggest")?.classList.add("hidden");
    if (st.amodal) st.amodal.cmDraft = ta.value;
  }

  async function sendComment() {
    const m = st.amodal;
    const ta = $("cm-text");
    if (!m || m.view !== "detail" || !m.id || !ta) return;
    const body = ta.value.trim();
    if (!body) return cmHint("Escreva algo antes de comentar.", true);
    const btn = document.querySelector('[data-proc="cm-send"]');
    if (btn) btn.disabled = true;
    cmHint("Enviando…");
    try {
      const nb = norm(body);
      const mentions = st.people.filter((p) => p.id !== currentUser?.id && p.full_name && nb.includes("@" + norm(p.full_name))).map((p) => p.id);
      const { data, error } = await db.from("activity_comments").insert({ activity_id: m.id, body, mentions }).select("id,activity_id,author_id,body,mentions,created_at").single();
      if (error) throw error;
      m.comments = [...(Array.isArray(m.comments) ? m.comments : []), data];
      m.cmDraft = "";
      ta.value = "";
      m.cmDelArm = null;
      renderComments();
      cmHint(mentions.length ? "Comentário publicado. Avisando por e-mail…" : "Comentário publicado.");
      if (mentions.length) {
        try {
          const { data: r, error: fe } = await sb.functions.invoke("activity-comment-email", { body: { comment_id: data.id, schema: DB_SCHEMA || "public" } });
          if (fe || (r && r.ok === false)) cmHint("Comentário publicado, mas o aviso por e-mail não foi enviado.", true);
          else if (r?.sent) cmHint(r.test ? "Comentário publicado. Aviso por e-mail enviado (teste: chegou só para você)." : "Comentário publicado. Aviso por e-mail enviado.");
          else cmHint("Comentário publicado.");
        } catch (e) {
          console.warn("Aviso de citação:", e);
          cmHint("Comentário publicado, mas o aviso por e-mail não foi enviado.", true);
        }
      }
    } catch (e) {
      cmHint("Não foi possível comentar: " + (e.message || e), true);
    } finally {
      const b2 = document.querySelector('[data-proc="cm-send"]');
      if (b2) b2.disabled = false;
    }
  }

  async function deleteComment(id) {
    const m = st.amodal;
    if (!m || !Array.isArray(m.comments)) return;
    if (m.cmDelArm !== id) { m.cmDelArm = id; return renderComments(); }
    try {
      const { error } = await db.from("activity_comments").delete().eq("id", id);
      if (error) throw error;
      m.comments = m.comments.filter((c) => c.id !== id);
      m.cmDelArm = null;
      renderComments();
      cmHint("Comentário excluído.");
    } catch (e) {
      cmHint("Não foi possível excluir: " + (e.message || e), true);
    }
  }

  // Detalhes (somente leitura): é o que abre ao clicar numa atividade; "Editar" leva ao formulário.
  function actDetailHtml() {
    const m = st.amodal;
    const a = (m.getAct && m.getAct()) || m.act;
    const k = ACT_KINDS[a.kind] || ACT_KINDS.tarefa;
    const hm = (x) => (x ? String(x).slice(0, 5) : "");
    const dd = (label, val) => (val ? `<div><dt class="text-xs text-brand-slate">${label}</dt><dd class="text-sm text-brand-navy mt-0.5">${val}</dd></div>` : "");
    let when = esc(formatDateBR(a.due_date));
    if (a.end_date && a.end_date > a.due_date) when += ` a ${esc(formatDateBR(a.end_date))}`;
    const hours = a.due_time ? esc(hm(a.due_time)) + (a.end_time ? ` às ${esc(hm(a.end_time))}` : "") : "";
    const done = a.status === "concluida";
    const canc = a.status === "cancelada";
    const stTone = done ? "bg-emerald-50 text-emerald-700" : canc ? "bg-slate-100 text-slate-600" : "bg-amber-50 text-amber-700";
    let stTxt = ACT_STATUS[a.status] || a.status;
    if (done && a.completed_at) stTxt += ` em ${new Date(a.completed_at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}${a.completed_by && personName(a.completed_by) ? " por " + personName(a.completed_by) : ""}`;
    const resp = a.responsible_id ? personName(a.responsible_id) || "—" : a.responsible_label || "Sem responsável";
    const others = (a.participants || []).filter((id) => id !== a.responsible_id).map((id) => personName(id) || "—");
    const loc = a.location ? (/^https?:\/\//i.test(a.location) ? `<a href="${esc(a.location)}" target="_blank" rel="noopener noreferrer" class="underline break-all">${esc(a.location)}</a>` : esc(a.location)) : "";
    const proc = a.process_id
      ? `${esc(m.procTitle || "—")}${m.ctx !== "detail" ? ` <button type="button" data-proc="act-open-proc" class="underline ml-1 text-xs">Abrir processo</button>` : ""}`
      : `${a.context_label ? esc(a.context_label) + " · " : ""}Sem processo (atividade avulsa)`;
    const tags = (a.tags || []).map((x) => `<span class="ag-tag">${esc(x)}</span>`).join(" ");
    return `
      <div class="fixed inset-0 z-50 bg-black/40 flex items-start justify-center overflow-y-auto p-4" data-proc="amodal-backdrop">
        <div class="card w-full max-w-xl mt-6" role="dialog" aria-modal="true" aria-label="Detalhes da atividade">
          <div class="flex items-start gap-2 mb-1">${actBadge(a.kind)}<span class="text-[11px] font-medium rounded px-1.5 py-0.5 ${stTone}">${esc(stTxt)}</span></div>
          <h3 class="font-heading text-lg font-semibold text-brand-navy mb-4 break-words ${done || canc ? "line-through" : ""}">${esc(a.title)}</h3>
          <dl class="grid sm:grid-cols-2 gap-x-4 gap-y-3">
            ${dd("Data", when)}
            ${dd("Horário", hours)}
            ${dd("Responsável", esc(resp))}
            ${dd("Revisor", a.reviewer_id ? esc(personName(a.reviewer_id) || "—") : "")}
            ${dd("Executado por", a.executor_id && a.executor_id !== a.responsible_id ? esc(personName(a.executor_id) || "—") : "")}
            ${dd("Envolvidos", others.length ? esc(others.join(", ")) : "")}
            ${dd("Prioridade", a.priority ? esc(PRIORITIES[a.priority] || a.priority) : "")}
            ${dd("Alerta", a.alert_days ? `${esc(a.alert_days)} ${a.alert_days === 1 ? "dia" : "dias"} antes` : "")}
            <div class="sm:col-span-2">${dd("Processo ou caso", proc)}</div>
            ${loc ? `<div class="sm:col-span-2">${dd("Local ou link", loc)}</div>` : ""}
            ${tags ? `<div class="sm:col-span-2">${dd("Etiquetas", tags)}</div>` : ""}
            ${a.notes ? `<div class="sm:col-span-2"><dt class="text-xs text-brand-slate">Observações</dt><dd class="text-sm text-brand-navy mt-0.5 whitespace-pre-wrap break-words">${esc(a.notes)}</dd></div>` : ""}
          </dl>
          ${m.extra ? m.extra() : ""}
          ${kidsSectionHtml(m, a)}
          ${commentsSectionHtml(m)}
          <div class="mt-5 flex flex-wrap items-center gap-3">
            <button type="button" data-proc="act-edit" class="btn-primary">Editar</button>
            ${canc || !m.toggle ? "" : `<button type="button" data-proc="act-toggle" class="px-4 py-2 text-sm rounded-full border border-slate-200 text-brand-navy hover:bg-slate-100 bg-white">${done ? "Reabrir" : "Marcar como concluída"}</button>`}
            <button type="button" data-proc="act-close" class="text-sm text-brand-slate underline sm:ml-auto">Fechar</button>
          </div>
        </div>
      </div>`;
  }

  // ctx: { ctx: "detail"|"agenda", after, backTo, procTitle, toggle(id), getAct() }
  function openActDetails(a, ctx) {
    const own = !!ctx?.extra; // o Kanban traz o próprio seletor de coluna; nos demais, o padrão
    st.amodal = { view: "detail", id: a.id, act: a, ctx: ctx?.ctx || "detail", process_id: a.process_id, after: ctx?.after || null, backTo: ctx?.backTo || null, procTitle: ctx?.procTitle || "", toggle: ctx?.toggle || null, getAct: ctx?.getAct || null, extra: ctx?.extra || actColExtra, onMove: ctx?.onMove || actColMove, comments: null, cmDraft: "", cmDelArm: null, kids: null, opts: ctx || {} };
    renderActModal();
    loadComments(st.amodal);
    if (PARENT_KINDS.includes(a.kind)) loadKids(st.amodal);
    if (!own) actColLoad(a.id);
  }

  function renderActModal() {
    let host = $("act-modal-host");
    if (!host) {
      host = document.createElement("div");
      host.id = "act-modal-host";
      document.body.appendChild(host);
    }
    wireActModal(host);
    host.innerHTML = !st.amodal ? "" : st.amodal.view === "detail" ? actDetailHtml() : actModalHtml();
    if (st.amodal && st.amodal.view !== "detail") $("af-title")?.focus();
  }

  // ---- Recorrência de tarefa (como no Astrea): cria uma tarefa em cada data, até o dia final ----
  const RECUR_RULES = {
    daily: "Repetir todos os dias",
    weekdays: "Repetir de segunda a sexta",
    weekly: "Repetir toda semana",
    monthly: "Repetir todo mês",
    yearly: "Repetir todo ano",
    biweekly: "Repetir a cada 2 semanas",
    quarterly: "Repetir a cada 3 meses",
    semiannual: "Repetir a cada 6 meses",
  };
  const RECUR_MAX = 400;

  // Datas (AAAA-MM-DD) da série, começando na data da tarefa. Mês sem o dia (ex.: 31) usa o último dia do mês.
  function recurDates(start, rule, end) {
    const out = [];
    const [y, m, d] = start.split("-").map(Number);
    if (["daily", "weekdays", "weekly", "biweekly"].includes(rule)) {
      const step = rule === "weekly" ? 7 : rule === "biweekly" ? 14 : 1;
      for (let i = 0; i < 4000; i++) {
        const dt = new Date(y, m - 1, d + i * step);
        const iso = toISODate(dt);
        if (iso > end) break;
        if (rule === "weekdays" && i > 0 && (dt.getDay() === 0 || dt.getDay() === 6)) continue;
        out.push(iso);
        if (out.length > RECUR_MAX) break;
      }
      return out;
    }
    const months = rule === "monthly" ? 1 : rule === "quarterly" ? 3 : rule === "semiannual" ? 6 : 12;
    for (let i = 0; i < 4000; i++) {
      const first = new Date(y, m - 1 + i * months, 1);
      const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
      const iso = toISODate(new Date(first.getFullYear(), first.getMonth(), Math.min(d, last)));
      if (iso > end) break;
      out.push(iso);
      if (out.length > RECUR_MAX) break;
    }
    return out;
  }

  function updateRecurInfo(host) {
    const rule = $("af-recur")?.value || "";
    host.querySelectorAll("[data-af-recur-end]").forEach((x) => x.classList.toggle("hidden", !rule));
    const info = $("af-recur-info");
    if (!info) return;
    const start = $("af-date")?.value;
    const end = $("af-recur-end")?.value;
    if (!rule || !start || !end || end < start) { info.textContent = ""; return; }
    const dates = recurDates(start, rule, end);
    info.textContent = dates.length > RECUR_MAX ? `Muitas repetições (máximo de ${RECUR_MAX}). Escolha uma data final mais próxima.` : dates.length < 2 ? "Com essa data final só haveria uma tarefa. Escolha uma data final mais adiante." : `Serão criadas ${dates.length} tarefas, de ${formatDateBR(dates[0])} até ${formatDateBR(dates[dates.length - 1])}.`;
  }

  function readActForm() {
    const v = (id) => ($(id)?.value ?? "").trim();
    const nul = (s) => (s === "" ? null : s);
    const kind = v("af-kind") || "tarefa";
    const title = v("af-title");
    if (!title) return { error: "Informe o título." };
    if (!v("af-date")) return { error: "Informe a data." };
    const respRaw = v("af-resp") || null;
    const toShared = respRaw === "@contencioso"; // caixa compartilhada: sem pessoa, só o rótulo
    const resp = toShared ? null : respRaw;
    const participants = [...document.querySelectorAll("[data-af-part]")].filter((c) => c.checked).map((c) => c.dataset.afPart).filter((id) => id !== resp);
    const alert = Math.max(0, Math.min(365, parseInt(v("af-alert"), 10) || 0));
    const endDate = kind === "prazo" ? "" : v("af-end");
    if (endDate && endDate < v("af-date")) return { error: "A data final não pode ser antes da data inicial." };
    const recurRule = kind === "tarefa" && $("af-recur") ? v("af-recur") : "";
    if (recurRule) {
      if (!v("af-recur-end")) return { error: "Informe até quando a tarefa se repete." };
      if (v("af-recur-end") < v("af-date")) return { error: "A data final da repetição não pode ser antes da data da tarefa." };
    }
    return {
      recur: recurRule ? { rule: recurRule, end: v("af-recur-end") } : null,
      row: {
        kind, title, due_date: v("af-date"),
        priority: nul(v("af-prio")),
        end_date: nul(endDate),
        end_time: kind === "prazo" ? null : nul(v("af-etime")),
        due_time: kind === "prazo" ? null : nul(v("af-time")),
        location: kind === "prazo" ? null : nul(v("af-loc")),
        alert_days: alert, status: v("af-status") || "a_fazer",
        responsible_id: resp, responsible_label: toShared ? "contencioso" : null, participants, notes: nul(v("af-notes")),
        ...($("af-kb") ? { kanban_column_id: v("af-kb") || null } : {}),
        ...($("af-rev") ? { reviewer_id: v("af-rev") || null } : {}),
      },
    };
  }

  // --------------------------------------------------------------------------
  // Formulário (criar / editar)
  // --------------------------------------------------------------------------

  function openForm(id, folder, link) {
    if (id == null && link && st.detail) {
      // Novo processo derivado: já nasce com cliente, pasta, responsável, assunto e partes do principal.
      const p = st.detail.process;
      st.modal = {
        id: null,
        draft: { status: "ativo", kind: "processo", responsible_id: p.responsible_id || currentUser?.id || null, folder: folderName(p), client_name: p.client_name || "", title: p.title || "", subject: p.subject || "" },
        parties: st.detail.parties.length ? st.detail.parties.map((x) => ({ name: x.name, role: x.role || "", is_client: !!x.is_client })) : [{ name: "", role: "", is_client: false }],
        error: null,
        link: { parentId: p.id, kind: "derivado" },
      };
    } else if (id == null) {
      const f = folder || null;
      const client = f ? (st.list.find((r) => String(r.folder_id) === String(f.id) && r.client_name) || {}).client_name || "" : "";
      st.modal = { id: null, draft: { status: "ativo", kind: "processo", responsible_id: currentUser?.id || null, folder: f ? f.name : "", client_name: client }, parties: [{ name: "", role: "", is_client: false }], error: null };
    } else {
      const p = st.detail.process;
      st.modal = { id, draft: { ...p, folder: folderName(p) }, parties: st.detail.parties.map((x) => ({ name: x.name, role: x.role || "", is_client: !!x.is_client })), error: null };
    }
    renderModal();
  }

  function partyRow(x, i) {
    return `<div class="grid grid-cols-[1fr_150px_auto_auto] gap-2 items-center" data-party="${i}">
      <input data-pf="name" type="text" maxlength="300" value="${esc(x.name)}" placeholder="Nome" class="${INPUT}" />
      <select data-pf="role" class="${INPUT}"><option value=""></option>${(x.role && !PARTY_ROLES.includes(x.role) ? [...PARTY_ROLES, x.role] : PARTY_ROLES).map((r) => `<option ${x.role === r ? "selected" : ""}>${esc(r)}</option>`).join("")}</select>
      <label class="text-xs text-brand-slate flex items-center gap-1"><input data-pf="is_client" type="checkbox" ${x.is_client ? "checked" : ""} />cliente</label>
      <button type="button" data-proc-rm-party="${i}" class="text-xs underline text-brand-slate">Remover</button></div>`;
  }

  function modalHtml() {
    const m = st.modal;
    const d = m.draft;
    const fld = (label, inner, cls = "") => `<label class="text-xs text-brand-slate block ${cls}">${label}${inner}</label>`;
    const t = (id, v, max, ph = "") => `<input id="${id}" type="text" maxlength="${max}" value="${esc(v)}" placeholder="${esc(ph)}" class="${INPUT} mt-1" />`;
    const respOpts = `<option value=""></option>` + st.people.map((p) => `<option value="${esc(p.id)}" ${d.responsible_id === p.id ? "selected" : ""}>${esc(p.full_name || "—")}</option>`).join("");
    const respField = fld("Responsável", `<select id="pf-resp" class="${INPUT} mt-1">${respOpts}</select>`);
    return `
      <div class="fixed inset-0 z-50 bg-black/40 flex items-start justify-center overflow-y-auto p-4" data-proc="modal-backdrop">
        <div class="card w-full max-w-3xl mt-6" role="dialog" aria-modal="true">
          <h3 class="font-heading text-base font-semibold text-brand-navy mb-4">${m.link ? "Novo processo vinculado" : m.id == null ? "Novo processo ou caso" : "Editar " + (d.kind === "caso" ? "caso" : "processo")}</h3>
          ${m.link ? `<div class="mb-4 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-sm text-violet-900">
            <p>Será vinculado a: <b>${esc(procTitleOf(m.link.parentId))}</b></p>
            <label class="text-xs block mt-2">Tipo de vínculo
              <select id="pf-linkkind" class="${INPUT} mt-1">${[["derivado", "Derivado (recurso, incidente, cumprimento…)"], ["apenso", "Apenso"], ["conexo", "Conexo / relacionado"]].map(([k, l]) => `<option value="${k}" ${m.link.kind === k ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>
            </label>
            <p class="text-xs mt-2">Já vieram copiados do principal: cliente, pasta, responsável, assunto, título e partes. Ajuste o que for diferente (número, ação, foro, partes do recurso).</p>
          </div>` : ""}
          <datalist id="dl-clients">${[...new Set(st.list.map((r) => r.client_name).filter(Boolean))].sort((a, b) => a.localeCompare(b, "pt-BR")).map((n) => `<option value="${esc(n)}"></option>`).join("")}</datalist>
          <datalist id="dl-folders">${st.folders.map((f) => `<option value="${esc(f.name)}"></option>`).join("")}</datalist>
          <datalist id="dl-actions">${st.actions.map((a) => `<option value="${esc(a.name)}"></option>`).join("")}</datalist>
          <datalist id="dl-subjects">${st.subjects.map((a) => `<option value="${esc(a.name)}"></option>`).join("")}</datalist>
          <div class="grid sm:grid-cols-2 gap-3">
            ${fld("Tipo (processo = disputa entre partes; caso = pasta individual, em geral consultivo)", `<select id="pf-kind" class="${INPUT} mt-1">${Object.entries(KINDS).map(([k, l]) => `<option value="${k}" ${d.kind === k ? "selected" : ""}>${l}</option>`).join("")}</select>`, "sm:col-span-2")}
            ${fld(`Título (padrão: Autor X Réu) <button type="button" data-proc="gen-title" class="ml-2 underline">Gerar a partir das partes</button>`, t("pf-title", d.title, 300), "sm:col-span-2")}
            ${fld("Número do processo (CNJ)", t("pf-cnj", d.cnj_number, 40, "0000000-00.0000.0.00.0000"))}
            ${fld("Situação", `<select id="pf-status" class="${INPUT} mt-1">${Object.entries(STATUS).map(([k, l]) => `<option value="${k}" ${d.status === k ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
            ${fld("Cliente (escolha da lista ou digite um novo)", `<input id="pf-client" type="text" list="dl-clients" maxlength="200" value="${esc(d.client_name || "")}" class="${INPUT} mt-1" />`)}
            ${fld("Pasta (reúne processos e casos do mesmo cliente)", `<input id="pf-folder" type="text" list="dl-folders" maxlength="200" value="${esc(d.folder || "")}" class="${INPUT} mt-1" />`)}
            ${fld("Ação (escolha da lista ou digite uma nova)", `<input id="pf-action" type="text" list="dl-actions" maxlength="200" value="${esc(d.action_type || "")}" class="${INPUT} mt-1" />`)}
            ${fld("Assunto (escolha da lista ou digite um novo)", `<input id="pf-subject" type="text" list="dl-subjects" maxlength="200" value="${esc(d.subject || "")}" class="${INPUT} mt-1" />`)}
            ${fld("Foro / juízo", t("pf-court", d.court, 300))}
            ${fld("Instância (ex.: 1º grau)", t("pf-instance", d.instance, 40))}
            ${respField}
            ${fld("Valor da causa (R$)", t("pf-value", d.cause_value != null ? String(d.cause_value).replace(".", ",") : "", 20))}
            ${fld("Distribuído em", `<input id="pf-dist" type="date" value="${esc(d.distributed_on || "")}" class="${INPUT} mt-1" />`)}
            ${fld("Última movimentação", `<input id="pf-lastmov" type="date" value="${esc(d.last_movement_on || "")}" class="${INPUT} mt-1" />`)}
            ${fld("Observações", `<textarea id="pf-notes" rows="3" maxlength="5000" class="${INPUT} mt-1">${esc(d.notes || "")}</textarea>`, "sm:col-span-2")}
          </div>
          <div class="mt-4">
            <p class="text-xs text-brand-slate mb-2">Partes</p>
            <div id="pf-parties" class="space-y-2">${m.parties.map(partyRow).join("")}</div>
            <button type="button" data-proc="add-party" class="mt-2 text-sm underline text-brand-slate">Adicionar parte</button>
          </div>
          <p id="proc-modal-error" class="mt-3 text-sm text-rose-700 ${m.error ? "" : "hidden"}">${esc(m.error || "")}</p>
          <div class="mt-5 flex flex-wrap items-center gap-3">
            <button type="button" data-proc="save" class="btn-primary">Salvar</button>
            <button type="button" data-proc="cancel" class="text-sm text-brand-slate underline">Cancelar</button>
            ${m.id != null && isAdmin() ? `<button type="button" data-proc="delete" class="text-sm text-rose-700 underline sm:ml-auto">${m.confirmDelete ? "Confirmar: apagar este processo e todo o histórico" : "Apagar processo"}</button>` : ""}
          </div>
        </div>
      </div>`;
  }

  function renderModal() {
    const host = $("proc-modal");
    if (!host) return;
    host.innerHTML = st.modal ? modalHtml() : "";
    if (st.modal) $("pf-title")?.focus();
  }

  function readForm() {
    const v = (id) => ($(id)?.value ?? "").trim();
    const nul = (s) => (s === "" ? null : s);
    const valueRaw = v("pf-value");
    let cause = null;
    if (valueRaw) {
      const n = Number(valueRaw.replace(/R\$|\s/g, "").replace(/\./g, "").replace(",", "."));
      if (!Number.isFinite(n) || n < 0) return { error: "Valor da causa inválido." };
      cause = n;
    }
    const known = knownNames();
    const parties = [...document.querySelectorAll("#pf-parties [data-party]")]
      .map((row) => ({
        name: canonName(row.querySelector('[data-pf="name"]').value, known),
        role: row.querySelector('[data-pf="role"]').value || null,
        is_client: row.querySelector('[data-pf="is_client"]').checked,
      }))
      .filter((x) => x.name);
    let title = v("pf-title");
    if (!title) title = buildTitle(parties);
    if (!title) return { error: "Informe o título (ou preencha Autor e Réu nas partes para gerar automaticamente)." };
    title = stdTitle(title, known.concat(parties.map((x) => x.name)));
    const row = {
      title,
      kind: v("pf-kind") || "processo",
      cnj_number: nul(v("pf-cnj")),
      status: v("pf-status") || "ativo",
      client_name: nul(canonName(v("pf-client"), known)),
      court: nul(v("pf-court")),
      instance: nul(v("pf-instance")),
      cause_value: cause,
      distributed_on: nul(v("pf-dist")),
      last_movement_on: nul(v("pf-lastmov")),
      notes: nul(v("pf-notes")),
    };
    const resp = $("pf-resp");
    if (resp && !resp.disabled) row.responsible_id = resp.value || null;
    return { row, parties, folderText: v("pf-folder"), actionText: v("pf-action"), subjectText: v("pf-subject") };
  }

  // Nomes já cadastrados (clientes e partes), para reaproveitar a mesma grafia.
  function knownNames() {
    return [...new Set([...st.list.map((r) => r.client_name), ...st.parties.map((x) => x.name)].filter(Boolean))];
  }

  // Título no padrão "Autor X Réu", com a grafia dos nomes já cadastrados.
  function stdTitle(title, known) {
    const sides = String(title).trim().split(/\s+[xX]\s+/);
    return sides.map((s) => canonName(s, known)).join(" X ");
  }

  function buildTitle(parties) {
    const names = (roles) => parties.filter((x) => roles.includes(x.role)).map((x) => x.name);
    const a = names(POLO_ATIVO);
    const r = names(POLO_PASSIVO);
    if (!a.length || !r.length) return "";
    const side = (list) => (list.length > 2 ? `${list[0]} e outros` : list.join(" e "));
    return `${side(a)} X ${side(r)}`;
  }

  // Acha a pasta pelo nome (ignorando acento e caixa) ou cria uma nova.
  async function resolveFolder(text) {
    if (!text) return { folder_id: null, folder: null };
    const k = nameKey(text);
    let f = st.folders.find((x) => nameKey(x.name) === k);
    if (!f) {
      const { data, error } = await db.from("folders").insert({ name: stdText(text) }).select("id,name").single();
      if (error) throw error;
      f = data;
      st.folders.push(f);
    }
    return { folder_id: f.id, folder: f.name };
  }

  // Acha a ação na lista padrão ou acrescenta uma nova (já padronizada).
  async function resolveAction(text) {
    if (!text) return null;
    const k = nameKey(text);
    let a = st.actions.find((x) => nameKey(x.name) === k);
    if (!a) {
      const { data, error } = await db.from("action_types").insert({ name: stdText(text, true) }).select("id,name").single();
      if (error) throw error;
      a = data;
      st.actions.push(a);
    }
    return a.name;
  }

  // Acha o assunto na lista padrão ou acrescenta um novo (já padronizado).
  async function resolveSubject(text) {
    if (!text) return null;
    const k = nameKey(text);
    let a = st.subjects.find((x) => nameKey(x.name) === k);
    if (!a) {
      const { data, error } = await db.from("subject_types").insert({ name: stdText(text, true) }).select("id,name").single();
      if (error) throw error;
      a = data;
      st.subjects.push(a);
    }
    return a.name;
  }

  async function saveForm() {
    const m = st.modal;
    const r = readForm();
    if (r.error) return setModalError(r.error);
    const btn = document.querySelector('[data-proc="save"]');
    if (btn) btn.disabled = true;
    try {
      let id = m.id;
      Object.assign(r.row, await resolveFolder(r.folderText));
      r.row.action_type = await resolveAction(r.actionText);
      r.row.subject = await resolveSubject(r.subjectText);
      if (id == null) {
        const { data, error } = await db.from("processes").insert(r.row).select("id").single();
        if (error) throw error;
        id = data.id;
      } else {
        const { error } = await db.from("processes").update(r.row).eq("id", id);
        if (error) throw error;
        const del = await db.from("process_parties").delete().eq("process_id", id);
        if (del.error) throw del.error;
      }
      if (r.parties.length) {
        const { error } = await db.from("process_parties").insert(r.parties.map((x) => ({ ...x, process_id: id })));
        if (error) throw error;
      }
      let linkMsg = "";
      if (m.id == null && m.link) {
        const kind = $("pf-linkkind")?.value || m.link.kind;
        const a = m.link.parentId;
        const lrow = kind === "conexo" ? { process_id: Math.min(a, id), related_id: Math.max(a, id), kind } : { process_id: a, related_id: id, kind };
        const { error } = await db.from("process_links").insert(lrow);
        linkMsg = error ? " Mas não foi possível criar o vínculo: " + linkFriendly(error) + " Use “Vincular processo existente” para ligar depois." : "";
      }
      st.modal = null;
      renderModal();
      await loadList();
      await openProcess(id, m.link ? "resumo" : st.tab);
      flash(m.link && !linkMsg ? "Processo criado e vinculado." : "Processo salvo." + linkMsg);
    } catch (e) {
      if (btn) btn.disabled = false;
      setModalError(friendly(e));
    }
  }

  function friendly(e) {
    const msg = e?.message || String(e);
    if (/processes_cnj_uidx|duplicate key/i.test(msg)) return "Já existe um processo com esse número.";
    return "Não foi possível salvar: " + msg;
  }

  function setModalError(text) {
    if (st.modal) st.modal.error = text;
    const el = $("proc-modal-error");
    if (el) {
      el.textContent = text || "";
      el.classList.toggle("hidden", !text);
    }
  }

  async function deleteProcess() {
    const m = st.modal;
    if (!m.confirmDelete) {
      m.confirmDelete = true;
      const b = document.querySelector('[data-proc="delete"]');
      if (b) b.textContent = "Confirmar: apagar este processo e todo o histórico";
      return;
    }
    try {
      const { error } = await db.from("processes").delete().eq("id", m.id);
      if (error) throw error;
      st.modal = null;
      renderModal();
      await loadList();
      st.detail = null;
      if (!goBack()) { st.view = "list"; render(); }
      flash("Processo apagado.");
    } catch (e) {
      setModalError("Não foi possível apagar: " + (e.message || e));
    }
  }

  // --------------------------------------------------------------------------
  // Atividades e horas
  // --------------------------------------------------------------------------

  async function refreshDetail() {
    await Promise.all([loadDetail(st.openId), loadOpenActs()]);
    render();
  }

  function setActError(text) {
    if (st.amodal) st.amodal.error = text;
    const el = $("af-error");
    if (el) {
      el.textContent = text || "";
      el.classList.toggle("hidden", !text);
    }
  }

  // Concluir uma atividade deixa um registro no histórico, como no Astrea.
  async function logCompletion(a, pid) {
    pid = pid === undefined ? st.openId : pid;
    if (!pid) return; // atividade avulsa: não há histórico para registrar
    const label = (ACT_KINDS[a.kind] || ACT_KINDS.tarefa).done;
    const { error } = await db.from("process_history").insert({
      process_id: pid,
      occurred_on: todayISO(),
      kind: "atividade",
      body: `${label} (${personName(currentUser?.id) || "—"}) | ${a.title}`,
    });
    if (error) throw error;
  }

  // Campos que a edição de uma série pode levar para as outras tarefas (data, situação e coluna do Kanban ficam só na tarefa aberta).
  const SERIES_SHARED = ["title", "priority", "alert_days", "location", "responsible_id", "responsible_label", "participants", "notes", "due_time", "end_time"];

  function seriesSharedChanged(row, prev) {
    if (!prev) return false;
    const norm1 = (k, v) => (k === "due_time" || k === "end_time" ? (v ? String(v).slice(0, 5) : null) : v === undefined || v === "" ? null : v);
    return SERIES_SHARED.some((k) => JSON.stringify(norm1(k, row[k])) !== JSON.stringify(norm1(k, prev[k])));
  }

  async function seriesRows(sid) {
    const { data, error } = await db.from("process_activities").select("id,due_date,status").eq("series_id", sid).order("due_date").order("id").limit(1000);
    if (error) throw error;
    return data || [];
  }

  // Pergunta o alcance (só esta / esta e as futuras / todas), como o Astrea. Devolve "one", "future", "all" ou null (cancelou).
  function askSeriesScope({ title, action, counts, labels, note, danger }) {
    return new Promise((resolve) => {
      const ov = document.createElement("div");
      ov.className = "fixed inset-0 bg-black/40 flex items-start justify-center p-4"; ov.style.zIndex = "70";
      const opt = (v, text, n, checked) => `<label class="flex items-start gap-3 py-1.5 text-sm text-brand-navy cursor-pointer"><input type="radio" name="ss-scope" value="${v}" ${checked ? "checked" : ""} class="mt-1" /><span>${esc(text)}${n != null ? ` <span class="text-brand-slate">(${n})</span>` : ""}</span></label>`;
      ov.innerHTML = `<div class="card w-full max-w-md mt-24" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <h3 class="font-heading text-base font-semibold text-brand-navy mb-3">${esc(title)}</h3>
        ${opt("one", labels.one, null, true)}${opt("future", labels.future, counts.future, false)}${opt("all", labels.all, counts.all, false)}
        ${note ? `<p class="text-xs text-brand-slate mt-2">${esc(note)}</p>` : ""}
        <div class="mt-4 flex items-center gap-3"><button type="button" id="ss-ok" class="${danger ? "px-4 py-2 rounded-full text-sm font-medium" : "btn-primary"}" ${danger ? 'style="background:#BE123C;color:#fff"' : ""}>${esc(action)}</button><button type="button" id="ss-no" class="text-sm text-brand-slate underline">Cancelar</button></div>
      </div>`;
      const done = (v) => { ov.remove(); resolve(v); };
      ov.addEventListener("click", (e) => { if (e.target === ov) done(null); });
      ov.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); done(null); } });
      ov.querySelector("#ss-no").addEventListener("click", () => done(null));
      ov.querySelector("#ss-ok").addEventListener("click", () => done(ov.querySelector('input[name="ss-scope"]:checked')?.value || "one"));
      document.body.appendChild(ov);
      ov.querySelector("#ss-ok").focus();
    });
  }

  async function saveActivity() {
    const m = st.amodal;
    const r = readActForm();
    if (r.error) return setActError(r.error);
    const btn = document.querySelector('[data-proc="act-save"]');
    if (btn) btn.disabled = true;
    try {
      const row = r.row;
      if (m.id == null && m.parentId) row.parent_id = m.parentId;
      const prev = m.id == null ? null : (m.prev || st.detail?.activities.find((x) => x.id === m.id));
      const wasDone = prev?.status === "concluida";
      if (row.status === "concluida") {
        row.completed_at = wasDone ? prev.completed_at : new Date().toISOString();
        row.completed_by = wasDone ? prev.completed_by : currentUser?.id || null;
      } else {
        row.completed_at = null;
        row.completed_by = null;
      }
      let savedId = m.id;
      let seriesMsg = "";
      if (m.id == null && r.recur) {
        const dates = recurDates(row.due_date, r.recur.rule, r.recur.end);
        if (dates.length > RECUR_MAX) throw new Error(`são repetições demais (máximo de ${RECUR_MAX}). Escolha uma data final mais próxima.`);
        if (dates.length < 2) throw new Error("com essa data final só haveria uma tarefa. Escolha uma data final mais adiante.");
        const sid = crypto.randomUUID();
        const span = row.end_date ? Math.round((new Date(row.end_date + "T00:00:00") - new Date(row.due_date + "T00:00:00")) / 86400000) : 0;
        const rows = dates.map((dt, i) => ({
          ...row, process_id: m.process_id, series_id: sid, due_date: dt, end_date: row.end_date ? isoAdd(dt, span) : null,
          ...(i > 0 ? { status: "a_fazer", completed_at: null, completed_by: null } : {}),
        }));
        const ids = [];
        for (let k = 0; k < rows.length; k += 100) {
          const { data: ins, error } = await db.from("process_activities").insert(rows.slice(k, k + 100)).select("id");
          if (error) throw error;
          ids.push(...(ins || []).map((x) => x.id));
        }
        savedId = ids[0];
        seriesMsg = `${dates.length} tarefas criadas (${formatDateBR(dates[0])} a ${formatDateBR(dates[dates.length - 1])}).`;
      } else if (m.id == null) {
        const { data: ins, error } = await db.from("process_activities").insert({ ...row, process_id: m.process_id }).select("id").single();
        if (error) throw error;
        savedId = ins?.id;
      } else {
        const sid = prev?.series_id || m.draft?.series_id || null;
        let scope = "one";
        if (sid && seriesSharedChanged(row, prev)) {
          const rowsS = await seriesRows(sid);
          const open = (x) => x.status === "a_fazer" || x.status === "em_andamento";
          const nFuture = rowsS.filter((x) => x.id !== m.id && open(x) && x.due_date >= prev.due_date).length;
          const nAll = rowsS.filter((x) => x.id !== m.id && open(x)).length;
          if (nAll > 0) {
            scope = await askSeriesScope({
              title: "Editar tarefa recorrente",
              action: "Salvar",
              counts: { future: nFuture, all: nAll },
              labels: { one: "Alterar apenas esta tarefa", future: "Alterar esta tarefa e as futuras", all: "Alterar todas as tarefas" },
              note: "Só tarefas ainda abertas são alteradas. A data e a situação mudam apenas nesta tarefa.",
            });
            if (!scope) { if (btn) btn.disabled = false; return; }
          }
        }
        const { error } = await db.from("process_activities").update(row).eq("id", m.id);
        if (error) throw error;
        if (sid && scope !== "one") {
          const patch = {};
          for (const k of SERIES_SHARED) patch[k] = row[k] === undefined ? null : row[k];
          let q = db.from("process_activities").update(patch).eq("series_id", sid).neq("id", m.id).in("status", ["a_fazer", "em_andamento"]);
          if (scope === "future") q = q.gte("due_date", prev.due_date);
          const { error: e2 } = await q;
          if (e2) throw e2;
          seriesMsg = scope === "all" ? "Alteração aplicada a todas as tarefas abertas da série." : "Alteração aplicada a esta tarefa e às futuras.";
        }
      }
      notifyDelegation(savedId, row, prev);
      handoffAfterSave(savedId, row, prev);
      if (m.onSaved && m.id == null) { try { await m.onSaved(savedId); } catch (e) { console.warn("Depois de salvar:", e); } }
      if (row.status === "concluida" && !wasDone) await logCompletion(row, m.process_id);
      st.amodal = null;
      renderActModal();
      if (seriesMsg) { try { flash(seriesMsg); } catch (_) {} }
      if (m.after) await m.after();
      else {
        await refreshDetail();
        if (!seriesMsg) flash("Atividade salva.");
      }
      if (m.parentBack) { try { m.parentBack(); } catch (_) {} }
    } catch (e) {
      if (btn) btn.disabled = false;
      setActError("Não foi possível salvar: " + (e.message || e));
    }
  }

  // Avisa por e-mail quem recebeu a atividade (pessoa ou Contencioso). Só chama a função quando o
  // responsável é novo e não é a própria pessoa; falha no envio nunca atrapalha o salvamento.
  async function notifyDelegation(id, row, prev, reason) {
    try {
      if (!id) return;
      const key = row.responsible_id || (row.responsible_label ? "label:" + String(row.responsible_label).toLowerCase() : null);
      if (!key) return;
      const prevKey = prev ? prev.responsible_id || (prev.responsible_label ? "label:" + String(prev.responsible_label).toLowerCase() : null) : null;
      if (key === prevKey) return;
      if (row.responsible_id && row.responsible_id === currentUser?.id) return;
      const { data, error } = await sb.functions.invoke("activity-delegation-email", { body: { activity_id: id, schema: DB_SCHEMA || "public", ...(reason ? { reason } : {}) } });
      if (error || (data && data.ok === false)) console.warn("Aviso por e-mail não enviado:", error?.message || data?.error);
      else if (data?.sent) flash(data.test ? "Aviso por e-mail enviado (teste: chegou só para você)." : "Aviso por e-mail enviado.");
    } catch (e) {
      console.warn("Aviso por e-mail:", e);
    }
  }

  // --------------------------------------------------------------------------
  // Fluxo do cartão no Kanban: Revisão (vai para o revisor) e Para protocolo (vai para a controladoria).
  // O banco passa o cartão adiante (gatilho kanban_handoff); aqui só se pergunta o revisor, se faltar,
  // e se manda o aviso por e-mail. Volta para o executor sem e-mail.
  // --------------------------------------------------------------------------

  function kbColKind(colId) {
    const c = kb.cols.find((x) => x.id === colId);
    const n = norm(c?.name || "");
    return n.startsWith("revis") ? "revisao" : n.startsWith("para protocolo") ? "protocolo" : "";
  }

  function askReviewer(excludeId) {
    return new Promise((resolve) => {
      const ov = document.createElement("div");
      ov.className = "fixed inset-0 bg-black/40 flex items-start justify-center p-4"; ov.style.zIndex = "70";
      ov.innerHTML = `<div class="card w-full max-w-sm mt-24" role="dialog" aria-modal="true" aria-label="Quem vai revisar?">
        <h3 class="font-heading text-base font-semibold text-brand-navy mb-2">Quem vai revisar?</h3>
        <p class="text-sm text-brand-slate mb-3">O cartão passa para essa pessoa, que recebe um aviso por e-mail.</p>
        <select id="rv-pick" class="${INPUT}"><option value=""></option>${st.people.filter((p) => p.id !== excludeId).map((p) => `<option value="${esc(p.id)}">${esc(p.full_name || "—")}</option>`).join("")}</select>
        <p id="rv-err" class="mt-2 text-sm text-rose-700 hidden">Escolha uma pessoa.</p>
        <div class="mt-4 flex items-center gap-3"><button type="button" id="rv-ok" class="btn-primary">Mover para Revisão</button><button type="button" id="rv-no" class="text-sm text-brand-slate underline">Cancelar</button></div>
      </div>`;
      const done = (v) => { ov.remove(); resolve(v); };
      ov.addEventListener("click", (e) => { if (e.target === ov) done(null); });
      ov.querySelector("#rv-no").addEventListener("click", () => done(null));
      ov.querySelector("#rv-ok").addEventListener("click", () => {
        const v = ov.querySelector("#rv-pick").value;
        if (!v) return void ov.querySelector("#rv-err").classList.remove("hidden");
        done(v);
      });
      document.body.appendChild(ov);
      ov.querySelector("#rv-pick").focus();
    });
  }

  // Move o cartão de coluna. Devolve a linha atualizada, ou null se a pessoa desistiu de escolher o revisor.
  async function moveCard(id, colId, cur) {
    colId = colId || null;
    const kind = colId ? kbColKind(colId) : "";
    const patch = { kanban_column_id: colId };
    if (kind === "revisao") {
      if (cur.reviewer_id === undefined) {
        const { data: r } = await db.from("process_activities").select("reviewer_id").eq("id", id).single();
        cur.reviewer_id = r?.reviewer_id || null;
      }
      if (!cur.reviewer_id) {
        await ensurePeople().catch(() => {});
        const pick = await askReviewer(cur.responsible_id);
        if (!pick) return null;
        patch.reviewer_id = pick;
      }
    }
    const { data, error } = await db.from("process_activities").update(patch).eq("id", id).select(KB_COLS).single();
    if (error) throw error;
    if (kind && data.responsible_id && data.responsible_id !== cur.responsible_id) notifyDelegation(id, data, { responsible_id: cur.responsible_id, responsible_label: cur.responsible_label }, kind);
    return data;
  }

  // Salvou pelo formulário trocando a coluna: se o banco passou o cartão adiante, avisa a pessoa.
  async function handoffAfterSave(id, row, prev) {
    try {
      if (!id || !prev || !row.kanban_column_id || row.kanban_column_id === (prev.kanban_column_id || null)) return;
      const kind = kbColKind(row.kanban_column_id);
      if (!kind) return;
      const { data } = await db.from("process_activities").select("responsible_id,responsible_label").eq("id", id).single();
      if (data && data.responsible_id && data.responsible_id !== (row.responsible_id || null)) {
        notifyDelegation(id, data, { responsible_id: row.responsible_id || null, responsible_label: row.responsible_label || null }, kind);
      }
    } catch (e) {
      console.warn("Aviso de revisão/protocolo:", e);
    }
  }

  // Seletor "Coluna do Kanban" nos detalhes de qualquer atividade (Meu dia, Agenda, processo).
  function actColExtra() {
    const m = st.amodal;
    const a = (m && ((m.getAct && m.getAct()) || m.act)) || {};
    if (!kb.cols.length || a.kanban_column_id === undefined) return "";
    return `<label class="text-xs text-brand-slate block mt-4">Coluna do Kanban${kbSelectHtml(a.kanban_column_id || null, "kb-move", INPUT + " mt-1", true)}</label>`;
  }

  async function actColMove(val) {
    const m = st.amodal;
    if (!m || m.view !== "detail") return;
    const a = (m.getAct && m.getAct()) || m.act;
    val = val || null;
    if ((a.kanban_column_id || null) === val) return;
    try {
      const data = await moveCard(m.id, val, a);
      if (!data) return void (st.amodal === m && renderActModal());
      Object.assign(a, data);
      if (st.amodal === m) renderActModal();
      if (m.after) m.after();
    } catch (e) {
      flash("Não foi possível mover a atividade: " + (e.message || e), "error");
      if (st.amodal === m) renderActModal();
    }
  }

  async function actColLoad(id) {
    try {
      await kbEnsureCols();
      const { data } = await db.from("process_activities").select("kanban_column_id,responsible_id,responsible_label,reviewer_id,executor_id").eq("id", id).single();
      const m = st.amodal;
      if (!m || m.view !== "detail" || m.id !== id || !data) return;
      const a = (m.getAct && m.getAct()) || m.act;
      Object.assign(a, data);
      renderActModal();
    } catch (e) { /* sem o seletor de coluna: segue */ }
  }

  async function toggleActivity(id) {
    const a = st.detail.activities.find((x) => x.id === id);
    if (!a) return;
    const done = a.status !== "concluida";
    const patch = done
      ? { status: "concluida", completed_at: new Date().toISOString(), completed_by: currentUser?.id || null }
      : { status: "a_fazer", completed_at: null, completed_by: null };
    try {
      const { error } = await db.from("process_activities").update(patch).eq("id", id);
      if (error) throw error;
      if (done) await logCompletion(a);
      await refreshDetail();
    } catch (e) {
      flash("Não foi possível atualizar a atividade: " + (e.message || e), "error");
      render();
    }
  }

  async function deleteActivity() {
    const m = st.amodal;
    const sid = m.id != null ? (m.prev?.series_id || m.draft?.series_id || null) : null;
    if (sid) {
      try {
        const rowsS = await seriesRows(sid);
        const me = rowsS.find((x) => x.id === m.id);
        const base = me?.due_date || m.prev?.due_date;
        if (rowsS.length > 1) {
          const scope = await askSeriesScope({
            title: "Excluir tarefa recorrente",
            action: "Excluir",
            danger: true,
            counts: { future: rowsS.filter((x) => x.due_date >= base).length, all: rowsS.length },
            labels: { one: "Excluir apenas esta tarefa", future: "Excluir esta tarefa e as futuras", all: "Excluir todas as tarefas" },
            note: "A exclusão não pode ser desfeita.",
          });
          if (!scope) return;
          const ids = scope === "one" ? [m.id] : rowsS.filter((x) => scope === "all" || x.due_date >= base).map((x) => x.id);
          for (let k = 0; k < ids.length; k += 100) {
            const { error } = await db.from("process_activities").delete().in("id", ids.slice(k, k + 100));
            if (error) throw error;
          }
          st.amodal = null;
          renderActModal();
          if (m.after) { await m.after(); return; }
          await refreshDetail();
          flash(ids.length > 1 ? `${ids.length} tarefas apagadas.` : "Atividade apagada.");
          return;
        }
      } catch (e) {
        return setActError("Não foi possível apagar: " + (e.message || e));
      }
    }
    if (!m.confirmDelete) {
      m.confirmDelete = true;
      const b = document.querySelector('[data-proc="act-delete"]');
      if (b) b.textContent = "Confirmar: apagar esta atividade";
      return;
    }
    try {
      const { error } = await db.from("process_activities").delete().eq("id", m.id);
      if (error) throw error;
      st.amodal = null;
      renderActModal();
      if (m.after) { await m.after(); return; }
      await refreshDetail();
      flash("Atividade apagada.");
    } catch (e) {
      setActError("Não foi possível apagar: " + (e.message || e));
    }
  }

  async function deleteTimesheet(id) {
    if (!confirm("Apagar este lançamento de horas?")) return;
    const { error } = await db.from("process_timesheets").delete().eq("id", id);
    if (error) return flash("Não foi possível apagar: " + error.message, "error");
    await refreshDetail();
  }

  // --------------------------------------------------------------------------
  // Histórico
  // --------------------------------------------------------------------------

  async function addHistory() {
    const body = ($("proc-h-body")?.value || "").trim();
    const date = $("proc-h-date")?.value;
    if (!body || !date) return flash("Preencha a data e o texto.", "error");
    const { error } = await db.from("process_history").insert({
      process_id: st.openId,
      occurred_on: date,
      kind: $("proc-h-kind").value,
      body,
    });
    if (error) return flash("Não foi possível salvar: " + error.message, "error");
    await loadDetail(st.openId);
    render();
  }

  async function deleteHistory(id) {
    if (!confirm("Apagar este lançamento do histórico?")) return;
    const { error } = await db.from("process_history").delete().eq("id", id);
    if (error) return flash("Não foi possível apagar: " + error.message, "error");
    await loadDetail(st.openId);
    render();
  }

  // --------------------------------------------------------------------------
  // Navegação e montagem
  // --------------------------------------------------------------------------

  // Pilha de navegação: cada tela guarda de onde veio, para o Voltar levar de volta
  // ao lugar certo (processo → pasta → lista → início).
  function pushBack() {
    st.back.push({ view: st.view, folderId: st.folderId, page: st.page, scroll: window.scrollY });
  }

  function backLabel() {
    const prev = st.back[st.back.length - 1];
    if (prev && prev.view === "folder") {
      const f = st.folders.find((x) => String(x.id) === prev.folderId);
      return "Voltar à pasta" + (f ? " " + f.name : "");
    }
    if (!prev && st.fromHome) return st.fromHome === "timesheet" ? "Voltar ao Timesheet" : st.fromHome === "agenda" ? "Voltar à Agenda" : "Voltar ao Meu dia";
    return "Voltar à lista";
  }

  function goBack() {
    // Com histórico do navegador, o "Voltar" do Hub e a setinha do navegador fazem a mesma coisa.
    if (typeof hubCanBack === "function" && hubCanBack()) { history.back(); return true; }
    const prev = st.back.pop();
    if (!prev) {
      if (st.fromHome) {
        const to = st.fromHome;
        st.fromHome = null;
        st.view = "list";
        st.detail = null;
        goToPanel(to);
        return true;
      }
      if (st.view !== "list") { st.view = "list"; st.detail = null; render(); return true; }
      return false; // já na lista: deixa o botão do topo ir para o início
    }
    st.view = prev.view;
    st.folderId = prev.folderId;
    st.page = prev.page;
    st.detail = null;
    render();
    window.scrollTo({ top: prev.scroll || 0 });
    return true;
  }

  // Foto do ponto em que a pessoa está em Processos; o histórico do navegador guarda uma por passo.
  window.procSnapshot = () => ({
    view: st.view, folderId: st.folderId, openId: st.view === "detail" ? st.openId : null, tab: st.tab, page: st.page,
    fromHome: st.fromHome, back: st.back.map((b) => ({ ...b })),
  });
  const hubPushProc = () => { if (typeof hubPush === "function") hubPush({ panel: "processos", ...window.procSnapshot() }); };

  // Para o botão direito "Abrir em nova guia": endereço (#...) do item sob o cursor, ou nada.
  window.hubRouteFor = (el) => {
    const q = (s) => el.closest(s);
    const viaAct = (a) => (a && a.process_id ? "#processos/" + Number(a.process_id) : null);
    let n;
    if ((n = q("[data-proc-folder]"))) return "#processos/pasta/" + encodeURIComponent(n.dataset.procFolder);
    if ((n = q("[data-proc-open]"))) return "#processos/" + Number(n.dataset.procOpen);
    if ((n = q("[data-tsv-open]"))) return "#processos/" + Number(n.dataset.tsvOpen);
    if ((n = q("[data-tsv-edit]"))) return viaAct(tsv.rows.find((x) => x.id === Number(n.dataset.tsvEdit)));
    if ((n = q("[data-md-open]"))) return viaAct(md.acts.find((x) => x.id === Number(n.dataset.mdOpen)));
    if ((n = q("[data-ag-open]"))) return viaAct(agFind(Number(n.dataset.agOpen)));
    if ((n = q("[data-kb-card]"))) return viaAct(kbFind(Number(n.dataset.kbCard)));
    return null;
  };

  window.hubModalOpen = () => !!(st.modal || st.lmodal || st.amodal || md.picker || tsm.open);
  window.hubCloseModals = () => {
    if (st.modal) { st.modal = null; renderModal(); }
    if (st.lmodal) { st.lmodal = null; renderLinkModal(); }
    if (st.amodal) { st.amodal = null; renderActModal(); }
    if (md.picker) closePicker();
    if (tsm.open) closeTsModal();
  };

  // Chamado quando a pessoa usa a setinha do navegador (ou avança) e o destino é uma tela de Processos.
  window.restoreProcesses = async (s) => {
    ensureWired();
    st.token++;
    st.modal = null;
    if (st.lmodal) { st.lmodal = null; renderLinkModal(); }
    st.back = (s.back || []).map((b) => ({ ...b }));
    st.fromHome = s.fromHome || null;
    st.page = s.page || 0;
    st.folderId = s.folderId || null;
    if (s.view === "detail" && s.openId) {
      if (!st.loaded) { st.view = "list"; st.detail = null; render(); try { await loadList(); } catch (e) { flash("Não foi possível carregar os processos: " + (e.message || e), "error"); return; } }
      st.view = "detail"; // evita empilhar de novo
      await openProcess(s.openId, s.tab, true);
    } else if (s.view === "folder") {
      st.view = "folder"; st.detail = null; render();
      try { await loadList(); } catch (e) { flash("Não foi possível carregar os processos: " + (e.message || e), "error"); return; }
      st.view = "folder"; render();
    } else {
      await renderProcesses();
      st.back = (s.back || []).map((b) => ({ ...b }));
    }
  };

  function openFolder(id) {
    if (st.view !== "folder" || st.folderId !== id) pushBack();
    st.view = "folder";
    st.folderId = id;
    st.detail = null;
    render();
    window.scrollTo({ top: 0 });
    hubPushProc();
  }

  async function openProcess(id, tab, noPush) {
    if (st.view !== "detail") pushBack();
    st.view = "detail";
    st.openId = id;
    st.tab = tab || "resumo";
    st.lrm = null;
    st.hKind = ""; st.hQ = ""; st.hShown = 50;
    st.detail = null;
    render();
    if (!noPush) hubPushProc();
    try {
      await loadDetail(id);
    } catch (e) {
      goBack();
      return flash("Não foi possível abrir o processo: " + (e.message || e), "error");
    }
    render();
    window.scrollTo({ top: 0 });
  }

  function render() {
    const body = $("proc-body");
    if (!body) return;
    if (st.view === "detail") {
      body.innerHTML = detailHtml();
    } else if (st.view === "folder") {
      body.innerHTML = folderHtml();
    } else {
      // Mantém o foco na busca enquanto digita.
      const hadFocus = document.activeElement?.id === "proc-q";
      const pos = hadFocus ? document.activeElement.selectionStart : 0;
      body.innerHTML = st.loaded ? listHtml() : `<p class="text-sm text-brand-slate">Carregando…</p>`;
      if (hadFocus) {
        const q = $("proc-q");
        q.focus();
        q.setSelectionRange(pos, pos);
      }
    }
  }

  function wire(root) {
    // O "Voltar" do topo da aba: se há para onde voltar dentro de Processos, volta um passo;
    // na lista sem histórico, segue para o início como antes.
    const panel = $("panel-processos");
    if (panel) {
      panel.addEventListener("click", (e) => {
        const b = e.target.closest(".back-link");
        if (!b || !panel.contains(b)) return;
        if (st.modal) { st.modal = null; renderModal(); }
        if (st.lmodal) { st.lmodal = null; renderLinkModal(); }
        if (st.amodal) { st.amodal = null; renderActModal(); }
        if (st.view !== "list" || st.back.length) {
          e.preventDefault();
          e.stopPropagation();
          goBack();
        }
      }, true);
    }
    root.addEventListener("input", (e) => {
      if (e.target.id === "proc-q") {
        st.q = e.target.value;
        st.page = 0;
        render();
      }
      if (e.target.id === "proc-hq") {
        st.hQ = e.target.value;
        st.hShown = 50;
        renderHistList();
      }
      if (e.target.id === "plk-q" && st.lmodal) {
        st.lmodal.q = e.target.value;
        st.lmodal.error = null;
        const res = $("plk-results");
        if (res) res.innerHTML = linkResultsHtml();
        setLinkError("");
      }
    });
    root.addEventListener("change", (e) => {
      if (e.target.id === "proc-fstatus") { st.fStatus = e.target.value; st.page = 0; render(); }
      if (e.target.id === "proc-fkind") { st.fKind = e.target.value; st.page = 0; render(); }
      if (e.target.id === "proc-ffolder") { st.fFolder = e.target.value; st.page = 0; render(); }
      if (e.target.id === "proc-fresp") { st.fResp = e.target.value; st.page = 0; render(); }
      if (e.target.id === "plk-rel" && st.lmodal) { st.lmodal.rel = e.target.value; setLinkError(""); }
    });
    root.addEventListener("click", (e) => {
      const t = e.target;
      const vw = t.closest("[data-proc-view]");
      if (vw) { st.listView = vw.dataset.procView; st.page = 0; return void render(); }
      const af = t.closest("[data-act-filter]");
      if (af) { st.actFilter = af.dataset.actFilter; return void render(); }
      const hk = t.closest("[data-hist-kind]");
      if (hk) {
        st.hKind = hk.dataset.histKind; st.hShown = 50;
        const hq = st.hQ;
        render();
        const qi = $("proc-hq"); if (qi) qi.value = hq;
        return;
      }
      const tg = t.closest("[data-act-toggle]");
      if (tg) return void toggleActivity(Number(tg.dataset.actToggle));
      const ae = t.closest("[data-act-edit]");
      if (ae) {
        const id = Number(ae.dataset.actEdit);
        const a = st.detail?.activities.find((x) => x.id === id);
        if (a) openActDetails(a, { ctx: "detail", procTitle: st.detail?.process?.title || "", toggle: toggleActivity, getAct: () => st.detail?.activities.find((x) => x.id === id) });
        return;
      }
      const aa = t.closest("[data-act-add]");
      if (aa) { aa.closest("details")?.removeAttribute("open"); return openActForm(null, aa.dataset.actAdd); }
      const tse = t.closest("[data-ts-edit]");
      if (tse && !t.closest("[data-ts-del]")) {
        const row = st.detail?.timesheets.find((x) => x.id === Number(tse.dataset.tsEdit));
        if (row) return void openTsModal({ edit: row });
      }
      const tsd = t.closest("[data-ts-del]");
      if (tsd) return void deleteTimesheet(Number(tsd.dataset.tsDel));
      const lrm = t.closest("[data-link-rm]");
      if (lrm) return void removeLink(Number(lrm.dataset.linkRm));
      const lpk = t.closest("[data-link-pick]");
      if (lpk && st.lmodal) {
        st.lmodal.picked = Number(lpk.dataset.linkPick);
        st.lmodal.error = null;
        return renderLinkModal();
      }
      const cnjBtn = t.closest("[data-copy-cnj]");
      if (cnjBtn) {
        const num = cnjBtn.dataset.copyCnj;
        const ok = () => flash(`Número copiado: ${num}`);
        const erro = () => flash("Não consegui copiar. Selecione o número e use Ctrl+C.", "error");
        let copiado = false;
        try {
          // Cópia síncrona dentro do clique: não depende de permissão do navegador.
          const ta = document.createElement("textarea");
          ta.value = num;
          ta.setAttribute("readonly", "");
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          copiado = document.execCommand("copy");
          ta.remove();
        } catch (e) { copiado = false; }
        if (copiado) ok();
        else if (navigator.clipboard?.writeText) navigator.clipboard.writeText(num).then(ok, erro);
        else erro();
        return;
      }
      const fol = t.closest("[data-proc-folder]");
      if (fol) return void openFolder(fol.dataset.procFolder);
      const row = t.closest("[data-proc-open]");
      if (row) return void openProcess(Number(row.dataset.procOpen));
      const tab = t.closest("[data-proc-tab]");
      if (tab) { st.tab = tab.dataset.procTab; return void render(); }
      const delH = t.closest("[data-proc-del-h]");
      if (delH) return void deleteHistory(Number(delH.dataset.procDelH));
      const rm = t.closest("[data-proc-rm-party]");
      if (rm) {
        syncParties();
        st.modal.parties.splice(Number(rm.dataset.procRmParty), 1);
        return void renderModal();
      }
      const act = t.closest("[data-proc]");
      if (!act) return;
      switch (act.dataset.proc) {
        case "new": return openForm(null);
        case "edit": return openForm(st.openId);
        case "cancel": st.modal = null; return renderModal();
        case "modal-backdrop": if (t === act) { st.modal = null; renderModal(); } return;
        case "save": return void saveForm();
        case "link-open": return openLinkModal();
        case "link-new": return openForm(null, null, true);
        case "link-cancel": st.lmodal = null; return renderLinkModal();
        case "lmodal-backdrop": if (t === act) { st.lmodal = null; renderLinkModal(); } return;
        case "link-save": return void saveLink();
        case "delete": return void deleteProcess();
        case "add-party": syncParties(); st.modal.parties.push({ name: "", role: "", is_client: false }); return renderModal();
        case "gen-title": {
          syncParties();
          const t = buildTitle(st.modal.parties.filter((x) => x.name.trim()).map((x) => ({ ...x, name: canonName(x.name, knownNames()) })));
          if (!t) return setModalError("Para gerar o título, informe nas partes ao menos um Autor e um Réu.");
          setModalError("");
          st.modal.draft.title = t;
          return renderModal();
        }
        case "add-history": return void addHistory();
        case "hist-more": st.hShown += 100; return renderHistList();
        case "ts-add": return void openTsModal({ processId: st.openId });
        case "add-hist-menu": st.tab = "historico"; render(); return void $("proc-h-body")?.focus();
        case "add-ts-menu": st.tab = "timesheet"; render(); return void openTsModal({ processId: st.openId });
        case "go-back": case "back-list": return void goBack();
        case "new-in-folder": return openForm(null, st.folders.find((x) => String(x.id) === st.folderId));
        case "prev": st.page = Math.max(0, st.page - 1); return render();
        case "next": st.page += 1; return render();
      }
    });
  }

  // Guarda o que já foi digitado nas partes antes de redesenhar o formulário.
  function syncParties() {
    if (!st.modal) return;
    const r = [...document.querySelectorAll("#pf-parties [data-party]")].map((row) => ({
      name: row.querySelector('[data-pf="name"]').value,
      role: row.querySelector('[data-pf="role"]').value,
      is_client: row.querySelector('[data-pf="is_client"]').checked,
    }));
    st.modal.parties = r;
    const d = st.modal.draft;
    const g = (id) => $(id)?.value;
    d.title = g("pf-title"); d.kind = g("pf-kind"); d.cnj_number = g("pf-cnj"); d.status = g("pf-status"); d.client_name = g("pf-client");
    d.folder = g("pf-folder"); d.action_type = g("pf-action"); d.subject = g("pf-subject"); d.court = g("pf-court"); d.instance = g("pf-instance");
    d.distributed_on = g("pf-dist"); d.last_movement_on = g("pf-lastmov"); d.notes = g("pf-notes");
    const resp = $("pf-resp");
    if (resp && !resp.disabled) d.responsible_id = resp.value || null;
    const val = g("pf-value");
    d.cause_value = val ? val : null;
    const lk = $("pf-linkkind");
    if (lk && st.modal.link) st.modal.link.kind = lk.value;
  }

  function ensureWired() {
    const root = $("proc-root");
    if (!root || st.wired) return;
    root.innerHTML = `<div id="proc-flash" class="hidden"></div><div id="proc-body"></div><div id="proc-modal"></div><div id="proc-lmodal"></div>`;
    wire(root);
    st.wired = true;
  }

  async function renderProcesses() {
    const root = $("proc-root");
    if (!root) return;
    ensureWired();
    st.fromHome = null;
    const token = ++st.token;
    st.view = "list";
    st.detail = null;
    st.back = [];
    st.folderId = null;
    render();
    try {
      await loadList();
    } catch (e) {
      if (token === st.token) {
        $("proc-body").innerHTML = "";
        flash("Não foi possível carregar os processos: " + (e.message || e), "error");
      }
      return;
    }
    if (token === st.token) render();
  }

  window.renderProcesses = renderProcesses;
  // ---- ganchos usados pela aba Publicações (publicacoes.js) ----
  window.pubEnsurePeople = () => ensurePeople();
  window.pubPersonName = (id) => personName(id);
  // Abre a janela de nova tarefa já preenchida; onSaved(id) roda depois que a atividade é salva.
  window.pubOpenActivityForm = async (o) => {
    try { await ensurePeople(); } catch (e) { /* segue sem a lista de pessoas */ }
    openActForm(null, "tarefa", { ctx: "agenda", processId: o.processId, procTitle: o.procTitle || "", prefill: o.prefill || null, onSaved: o.onSaved || null, after: async () => { flash("Atividade salva."); }, backTo: null });
  };
  // Abre o cadastro de processo com o número já preenchido.
  window.pubNewProcess = async (prefill) => {
    goToPanel("processos", { skipRender: true, noPush: true });
    try { if (window.renderProcesses) await window.renderProcesses(); } catch (e) { /* abre assim mesmo */ }
    st.modal = { id: null, draft: { status: "ativo", kind: "processo", responsible_id: currentUser?.id || null, folder: "", client_name: "", ...(prefill || {}) }, parties: [{ name: "", role: "", is_client: false }], error: null };
    renderModal();
  };

  // --------------------------------------------------------------------------
  // Meu dia (tela inicial) e Timesheet geral
  // --------------------------------------------------------------------------

  const WEEKDAYS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
  const md = { filter: null, acts: [], procs: new Map(), minutes: 0, loaded: false, token: 0, picker: null, cites: [], citeActs: new Map(), citeProcs: new Map(), hub: null };

  function dueLabel(iso) {
    const d = daysUntil(iso);
    if (d < 0) return d === -1 ? "ontem" : `há ${-d} dias`;
    if (d === 0) return "hoje";
    if (d === 1) return "amanhã";
    return WEEKDAYS[new Date(iso + "T00:00:00").getDay()];
  }
  const dueTone = (iso) => { const d = daysUntil(iso); return d < 0 ? "text-rose-700 font-semibold" : d === 0 ? "text-amber-700 font-semibold" : "text-brand-slate"; };
  const shortDate = (iso) => formatDateBR(iso).slice(0, 5);
  const timeOf = (a) => (a.due_time ? String(a.due_time).slice(0, 5) : "");

  function mondayISO(offset) {
    const d = getMondayOfWeek(new Date());
    d.setDate(d.getDate() + (offset || 0));
    return toISODate(d);
  }

  async function procTitles(ids) {
    const out = new Map();
    const uniq = [...new Set(ids.filter((x) => x != null))];
    for (let i = 0; i < uniq.length; i += 150) {
      const { data, error } = await db.from("processes").select("id,title,cnj_number,client_name,folder_id").in("id", uniq.slice(i, i + 150));
      if (error) throw error;
      (data || []).forEach((p) => out.set(p.id, p));
    }
    return out;
  }

  // Comentários recentes (14 dias) em que alguém citou a pessoa; falha aqui nunca derruba o "Meu dia".
  async function loadCitations(uid) {
    md.cites = [];
    md.citeActs = new Map();
    md.citeProcs = new Map();
    try {
      await ensurePeople().catch(() => {});
      const since = new Date(Date.now() - 14 * 86400000).toISOString();
      const { data, error } = await db.from("activity_comments").select("id,activity_id,author_id,body,created_at").contains("mentions", [uid]).neq("author_id", uid).gte("created_at", since).order("created_at", { ascending: false }).limit(40);
      if (error) throw error;
      const rows = data || [];
      if (!rows.length) return;
      const ids = [...new Set(rows.map((c) => c.activity_id))];
      const acts = await db.from("process_activities").select("*").in("id", ids);
      if (acts.error) throw acts.error;
      // Só vale citação de atividade ainda aberta: ao concluir ou cancelar, ela sai da lista (se reabrir, volta).
      (acts.data || []).filter((a) => a.status === "a_fazer" || a.status === "em_andamento").forEach((a) => md.citeActs.set(a.id, a));
      md.citeProcs = await procTitles([...md.citeActs.values()].map((a) => a.process_id));
      md.cites = rows.filter((c) => md.citeActs.has(c.activity_id)).slice(0, 8);
    } catch (e) {
      console.warn("Citações:", e);
      md.cites = [];
    }
  }

  function citationsHtml() {
    const items = md.cites.length
      ? md.cites.map((c) => {
          const a = md.citeActs.get(c.activity_id);
          const who = personName(c.author_id) || "Alguém";
          const p = md.citeProcs.get(a.process_id);
          const text = String(c.body).replace(/\s+/g, " ");
          return `<li class="py-2.5 border-t border-slate-100 first:border-t-0 cursor-pointer" data-md-cite="${esc(a.id)}">
            <p class="text-xs text-brand-slate"><b class="text-brand-navy">${esc(who)}</b> · ${esc(fmtWhen(c.created_at))}</p>
            <p class="text-sm text-brand-navy break-words">${esc(text.length > 110 ? text.slice(0, 110) + "…" : text)}</p>
            <p class="text-xs text-brand-slate truncate">${esc(a.title)}${p?.title ? " · " + esc(p.title) : ""}</p></li>`;
        }).join("")
      : `<li class="text-sm text-brand-slate">Ninguém citou você nos últimos 14 dias.</li>`;
    return `<div class="card">
          <h3 class="font-heading text-base font-semibold text-brand-navy mb-2">Citações para você</h3>
          <ul>${items}</ul>
        </div>`;
  }

  // Resumo do Hub no "Meu dia" (somente leitura): home office de hoje, férias próximas e último aviso.
  // Qualquer falha aqui só esconde o bloco; nunca derruba o "Meu dia".
  async function loadHubInfo() {
    md.hub = null;
    try {
      await ensurePeople().catch(() => {});
      const today = todayISO();
      const horizon = toISODate(new Date(Date.now() + 30 * 86400000));
      const [ho, vac, ann] = await Promise.all([
        sb.from("homeoffice_entries").select("user_id,period").eq("entry_date", today),
        sb.from("vacations").select("user_id,start_date,end_date,status,profiles!user_id!inner(full_name,email)").is("profiles.left_at", null).neq("status", "rejected").gte("end_date", today).lte("start_date", horizon).order("start_date", { ascending: true }).limit(8),
        sb.from("announcements").select("title,body,created_at").order("created_at", { ascending: false }).limit(2),
      ]);
      const byUser = new Map();
      (ho.data || []).forEach((e) => { if (!byUser.has(e.user_id)) byUser.set(e.user_id, []); byUser.get(e.user_id).push(e.period); });
      const hoList = [...byUser.entries()].map(([id, periods]) => {
        const name = personName(id) || "—";
        return name + (isFullDayPeriods(periods) ? "" : ` (${PERIOD_LABELS[periods[0]] || ""})`);
      }).sort((x, y) => x.localeCompare(y, "pt-BR"));
      md.hub = { ok: !ho.error || !vac.error || !ann.error, ho: ho.error ? null : hoList, vac: vac.error ? null : vac.data || [], ann: ann.error ? null : ann.data || [] };
    } catch (e) {
      console.warn("Hub no Meu dia:", e);
      md.hub = null;
    }
  }

  function hubHtml() {
    const h = md.hub;
    if (!h) return "";
    const today = todayISO();
    const col = (title, body) => `<div class="min-w-0"><p class="text-xs font-medium uppercase tracking-wide text-brand-slate mb-1.5">${title}</p>${body}</div>`;
    const none = (t) => `<p class="text-sm text-brand-slate">${t}</p>`;
    const hoBody = h.ho === null ? none("Indisponível no momento.") : h.ho.length ? `<p class="text-sm font-medium text-brand-navy mb-0.5">${h.ho.length} ${h.ho.length === 1 ? "pessoa" : "pessoas"}</p><p class="text-sm text-brand-navy break-words">${esc(h.ho.join(", "))}</p>` : none("Ninguém hoje.");
    const vacBody = h.vac === null ? none("Indisponível no momento.") : h.vac.length
      ? `<ul class="space-y-1.5">${h.vac.slice(0, 5).map((v) => {
          const name = v.profiles?.full_name || v.profiles?.email || "—";
          const now = v.start_date <= today;
          const range = `${formatDateBR(v.start_date).slice(0, 5)} a ${formatDateBR(v.end_date).slice(0, 5)}`;
          return `<li class="text-sm text-brand-navy"><b class="font-medium">${esc(name)}</b><span class="text-brand-slate"> · ${now ? "em curso, até " + esc(formatDateBR(v.end_date).slice(0, 5)) : esc(range)}${v.status === "pending" ? " (pendente)" : ""}</span></li>`;
        }).join("")}</ul>`
      : none("Nenhuma nos próximos 30 dias.");
    const annBody = h.ann === null ? none("Indisponível no momento.") : h.ann.length
      ? h.ann.map((a) => `<div class="mb-2 last:mb-0"><p class="text-sm font-medium text-brand-navy break-words">${esc(a.title)}</p><p class="text-xs text-brand-slate break-words">${esc(String(a.body || "").replace(/\s+/g, " ").slice(0, 90))}${String(a.body || "").length > 90 ? "…" : ""} · ${esc(formatDateBR(String(a.created_at).slice(0, 10)).slice(0, 5))}</p></div>`).join("")
      : none("Nenhum aviso publicado.");
    return `<div class="card mt-4">
        <h3 class="font-heading text-base font-semibold text-brand-navy mb-3">Resumo do Hub</h3>
        <div class="grid sm:grid-cols-3 gap-5">${col("Home office hoje", hoBody)}${col("Férias", vacBody)}${col("Avisos", annBody)}</div>
      </div>`;
  }

  async function loadMeuDia() {
    const uid = currentUser?.id;
    await tsEnsureRef().catch(() => {});
    const [acts, ts] = await Promise.all([
      fetchAll(() =>
        db.from("process_activities")
          .select("id,process_id,kind,title,due_date,due_time,status,responsible_id,following_id,participants,context_label,completed_at")
          .or(OPEN_OR_DONE_TODAY())
          .or(`responsible_id.eq.${uid},following_id.eq.${uid}`)
          .order("due_date").order("id")
      ),
      db.from("process_timesheets").select("minutes,work_date").eq("user_id", uid).gte("work_date", mondayISO(0)).lte("work_date", mondayISO(6)),
    ]);
    if (ts.error) throw ts.error;
    md.acts = acts.sort(actCmpDoneLast);
    md.procs = await procTitles(acts.map((a) => a.process_id));
    await loadCitations(uid);
    await loadHubInfo();
    md.minutes = (ts.data || []).reduce((n, r) => n + (r.minutes || 0), 0);
    md.todayMin = (ts.data || []).filter((r) => r.work_date === todayISO()).reduce((n, r) => n + (r.minutes || 0), 0);
    md.loaded = true;
  }

  // Texto do cartão de horas: quanto já foi lançado hoje em relação à meta diária (só em dia útil).
  function mdGoalText() {
    const goal = tsGoalFor(!!currentProfile?.is_intern, currentUser?.id);
    const dow = new Date().getDay();
    if (!goal || dow === 0 || dow === 6) return "lançadas no timesheet";
    const t = md.todayMin || 0;
    return `hoje ${fmtMin(t)} de ${fmtMin(goal)}${t >= goal ? " · meta batida" : ""}`;
  }

  // withDone: inclui as concluídas hoje (aparecem riscadas na lista, mas não entram nas contagens).
  function mdBuckets(withDone) {
    const src = withDone ? md.acts : md.acts.filter(isOpenSt);
    const late = src.filter((a) => daysUntil(a.due_date) < 0);
    const today = src.filter((a) => daysUntil(a.due_date) === 0);
    const week = src.filter((a) => { const d = daysUntil(a.due_date); return d >= 1 && d <= 7; });
    const prazos = src.filter((a) => a.kind === "prazo");
    return { late, today, week, prazos };
  }

  function mdRow(a) {
    const p = md.procs.get(a.process_id);
    const sub = p ? `${p.title || "Sem título"}${p.cnj_number ? " · " + p.cnj_number : ""}` : a.context_label || (a.process_id ? "" : "Sem processo");
    const done = a.status === "concluida";
    const withWho = a.following_id === currentUser?.id && a.responsible_id && a.responsible_id !== currentUser?.id
      ? ` <span class="${TS_CHIP} border-violet-200 bg-violet-50 text-violet-800 font-normal">Com ${esc(String(personName(a.responsible_id) || "—").split(" ")[0])}</span>` : "";
    return `<li class="md-row ${done ? "is-done" : ""}">
      <button type="button" data-md-done="${a.id}" class="md-ck ${done ? "is-checked" : ""}" aria-label="${done ? "Reabrir" : "Marcar como concluída"}" title="${done ? "Concluída hoje. Clique para reabrir" : "Marcar como concluída"}"></button>
      <div class="min-w-0 cursor-pointer" data-md-open="${a.id}">
        <p class="text-sm font-medium text-brand-navy ${done ? "line-through" : ""}">${actBadge(a.kind)} ${esc(a.title)}${withWho}</p>
        <p class="text-xs text-brand-slate truncate">${esc(sub)}</p>
      </div>
      <div class="text-right text-xs whitespace-nowrap" data-md-open="${a.id}">
        <p class="${dueTone(a.due_date)}">${esc(dueLabel(a.due_date))}</p>
        <p class="text-brand-mist">${esc(shortDate(a.due_date))}${timeOf(a) ? " · " + esc(timeOf(a)) : ""}</p>
      </div>
    </li>`;
  }


  // Conta prazos, tarefas e audiências de uma lista (cartões do "Meu dia")
  function mdKinds(arr) {
    const n = (k) => arr.filter((a) => a.kind === k).length;
    const f = (v, one, many) => `${v} ${v === 1 ? one : many}`;
    const parts = [f(n("prazo"), "prazo", "prazos"), f(n("tarefa"), "tarefa", "tarefas"), f(n("audiencia"), "audiência", "audiências")];
    if (n("evento")) parts.push(f(n("evento"), "evento", "eventos"));
    return parts.join(" · ");
  }

  function meuDiaHtml() {
    const b = mdBuckets(false);
    const L = mdBuckets(true);
    const first = (currentProfile?.full_name || "").trim().split(/\s+/)[0] || "";
    const h = new Date().getHours();
    const hello = (h < 12 ? "Bom dia" : h < 18 ? "Boa tarde" : "Boa noite") + (first ? ", " + first : "");
    let when = new Date().toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" });
    when = when.charAt(0).toUpperCase() + when.slice(1);
    const bits = [];
    bits.push(b.today.length ? `${b.today.length} ${b.today.length === 1 ? "atividade" : "atividades"} para hoje` : "nada para hoje");
    if (b.late.length) bits.push(`${b.late.length} ${b.late.length === 1 ? "atrasada" : "atrasadas"}`);
    const filter = md.filter || (b.late.length ? "late" : b.today.length ? "today" : "week");
    const chips = [["late", "Atrasadas", b.late], ["today", "Hoje", b.today], ["week", "Próximos 7 dias", b.week], ["prazos", "Só prazos", b.prazos]];
    const list = L[(chips.find(([k]) => k === filter) || chips[0])[0]];
    const chipHtml = chips.map(([k, l, arr]) => `<button type="button" data-md-filter="${k}" class="md-chip ${filter === k ? "is-on" : ""}">${l} ${arr.length}</button>`).join("");
    const quick = [["prazo", "+ Prazo"], ["audiencia", "+ Audiência"], ["tarefa", "+ Tarefa"], ["ts", "+ Lançar horas"]]
      .map(([k, l], i) => `<button type="button" data-md-add="${k}" class="${i === 0 ? "btn-primary" : "px-4 py-2 text-sm rounded-full border border-slate-200 text-brand-navy hover:bg-slate-100 bg-white"}">${l}</button>`).join("");
    const empty = md.acts.some(isOpenSt)
      ? "Nada neste filtro."
      : "Você não tem atividades em aberto. Use os botões acima para criar um prazo, uma audiência ou uma tarefa em um processo ou caso.";
    return `
      <div class="flex flex-wrap items-end justify-between gap-3 mb-4">
        <div><h2 class="font-heading text-2xl font-semibold text-brand-navy">${esc(hello)}</h2>
          <p class="text-brand-slate">${esc(when)} · ${esc(bits.join(" e "))}</p></div>
        <div class="flex flex-wrap gap-2">${quick}</div>
      </div>
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
        <div class="stat-card ${b.late.length ? "md-late" : ""}"><p class="stat-label">Atrasadas</p><p class="stat-value">${b.late.length}</p><p class="stat-sub">${b.late.length ? esc(mdKinds(b.late)) : "tudo em dia"}</p></div>
        <div class="stat-card"><p class="stat-label">Hoje</p><p class="stat-value">${b.today.length}</p><p class="stat-sub">${esc(mdKinds(b.today))}</p></div>
        <div class="stat-card"><p class="stat-label">Próximos 7 dias</p><p class="stat-value">${b.week.length}</p><p class="stat-sub">${esc(mdKinds(b.week))}</p></div>
        <div class="stat-card"><p class="stat-label">Horas na semana</p><p class="stat-value">${esc(fmtMin(md.minutes))}</p><p class="stat-sub">${esc(mdGoalText())}</p></div>
      </div>
      <div class="grid lg:grid-cols-3 gap-4 items-start">
        <div class="card lg:col-span-2">
          <h3 class="font-heading text-base font-semibold text-brand-navy mb-2">Minhas atividades</h3>
          <div class="flex flex-wrap gap-1 mb-2">${chipHtml}</div>
          <ul>${list.length ? list.map(mdRow).join("") : `<li class="py-6 text-sm text-brand-slate text-center">${empty}</li>`}</ul>
        </div>
        ${citationsHtml()}
      </div>
      ${hubHtml()}`;
  }

  function mdPaint() {
    const root = $("meudia-root");
    if (root) root.innerHTML = md.loaded ? meuDiaHtml() : `<p class="text-sm text-brand-slate">Carregando…</p>`;
  }

  async function renderMeuDia() {
    const root = $("meudia-root");
    if (!root) return;
    if (!md.wired) { wireMeuDia(root); md.wired = true; }
    const token = ++md.token;
    mdPaint();
    try {
      await loadMeuDia();
    } catch (e) {
      if (token === md.token) root.innerHTML = `<p class="text-sm text-rose-700">Não foi possível carregar suas atividades: ${esc(e.message || e)}</p>`;
      return;
    }
    if (token === md.token) mdPaint();
  }

  // Concluir (ou reabrir, se foi sem querer): a linha não some, fica riscada até o fim do dia.
  async function completeFromHome(id) {
    const a = md.acts.find((x) => x.id === id);
    if (!a) return;
    const reopen = a.status === "concluida";
    try {
      const patch = reopen
        ? { status: "a_fazer", completed_at: null, completed_by: null }
        : { status: "concluida", completed_at: new Date().toISOString(), completed_by: currentUser?.id || null };
      const { error } = await db.from("process_activities").update(patch).eq("id", id);
      if (error) throw error;
      if (reopen) { Object.assign(a, patch); return mdPaint(); }
      const label = (ACT_KINDS[a.kind] || ACT_KINDS.tarefa).done;
      if (a.process_id) {
        const h = await db.from("process_history").insert({ process_id: a.process_id, occurred_on: todayISO(), kind: "atividade", body: `${label} (${currentProfile?.full_name || "—"}) | ${a.title}` });
        if (h.error) throw h.error;
      }
      Object.assign(a, patch);
      mdPaint();
    } catch (e) {
      alert("Não foi possível concluir a atividade: " + (e.message || e));
    }
  }

  // Abre um processo vindo do "Meu dia" ou do Timesheet; o "Voltar" retorna para onde a pessoa estava.
  async function openFromHome(pid, kind, actId, backTo) {
    goToPanel("processos", { skipRender: true });
    ensureWired();
    st.token++;
    st.back = [];
    st.folderId = null;
    st.fromHome = backTo || "home";
    if (!st.loaded) {
      st.view = "list";
      st.detail = null;
      render();
      try { await loadList(); } catch (e) { flash("Não foi possível carregar os processos: " + (e.message || e), "error"); return; }
    }
    st.view = "detail"; // assim o "Voltar" não passa pela lista
    await openProcess(pid, kind === "ts" ? "timesheet" : "atividades");
    if (!st.detail) return;
    if (kind === "ts") openTsModal({ processId: pid });
    else if (actId) openActForm(actId);
    else if (kind) openActForm(null, kind);
  }

  // Escolher em qual processo ou caso criar a atividade (ou lançar horas).
  function pickerListHtml() {
    const q = norm(md.picker.q).trim();
    const words = q.split(/\s+/).filter(Boolean);
    const hay = (r) => norm(`${r.title} ${r.cnj_number || ""} ${r.client_name || ""}`);
    const rows = st.list.filter((r) => r.status !== "arquivado" && words.every((w) => hay(r).includes(w))).slice(0, 8);
    if (!st.list.length) return `<li class="text-sm text-brand-slate py-2">Carregando…</li>`;
    if (!rows.length) return `<li class="text-sm text-brand-slate py-2">Nenhum processo ou caso encontrado.</li>`;
    return rows.map((r) => `<li><button type="button" data-md-pick="${r.id}" class="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-100">
      <span class="block text-sm font-medium text-brand-navy">${esc(r.title || "Sem título")}</span>
      <span class="block text-xs text-brand-slate">${esc(r.cnj_number || KINDS[r.kind] || "")}${r.client_name ? " · " + esc(r.client_name) : ""}</span></button></li>`).join("");
  }

  async function openPicker(kind, opts) {
    md.picker = { kind, q: "", allowNone: !!opts?.allowNone, onPick: opts?.onPick || null };
    const host = $("home-picker");
    if (!host) return;
    const title = kind === "ts" ? "Lançar horas em qual processo ou caso?" : "Em qual processo ou caso?";
    host.innerHTML = `
      <div class="fixed inset-0 z-50 bg-black/40 flex items-start justify-center p-4" data-md-pick-backdrop="1">
        <div class="card w-full max-w-lg mt-16" role="dialog" aria-modal="true">
          <h3 class="font-heading text-base font-semibold text-brand-navy mb-3">${esc(title)}</h3>
          <input id="md-pick-q" type="search" placeholder="Buscar por nome, número ou cliente" class="${INPUT}" autocomplete="off" />
          <ul id="md-pick-list" class="mt-2 max-h-72 overflow-y-auto">${st.loaded ? pickerListHtml() : `<li class="text-sm text-brand-slate py-2">Carregando…</li>`}</ul>
          <div class="mt-3 flex items-center gap-4">${md.picker.allowNone ? `<button type="button" data-md-pick-none="1" class="text-sm text-brand-navy underline">Atividade avulsa (sem processo)</button>` : ""}<button type="button" data-md-pick-close="1" class="text-sm text-brand-slate underline">Cancelar</button></div>
        </div>
      </div>`;
    $("md-pick-q")?.focus();
    if (!st.loaded) {
      try { await loadList(); } catch (e) { $("md-pick-list").innerHTML = `<li class="text-sm text-rose-700 py-2">Não foi possível carregar: ${esc(e.message || e)}</li>`; return; }
      if (md.picker && $("md-pick-list")) $("md-pick-list").innerHTML = pickerListHtml();
    }
  }

  function closePicker() {
    md.picker = null;
    const host = $("home-picker");
    if (host) host.innerHTML = "";
  }

  function wirePicker() {
    const host = $("home-picker");
    if (!host || host.dataset.wired) return;
    host.dataset.wired = "1";
    host.addEventListener("input", (e) => {
      if (e.target.id === "md-pick-q" && md.picker) {
        md.picker.q = e.target.value;
        const l = $("md-pick-list");
        if (l) l.innerHTML = pickerListHtml();
      }
    });
    host.addEventListener("click", (e) => {
      const t = e.target;
      if (t.closest("[data-md-pick-none]") && md.picker?.onPick) {
        const cb = md.picker.onPick;
        closePicker();
        return void cb(null);
      }
      const pick = t.closest("[data-md-pick]");
      if (pick && md.picker) {
        const kind = md.picker.kind;
        const from = md.picker.from;
        const cb = md.picker.onPick;
        closePicker();
        if (cb) return void cb(Number(pick.dataset.mdPick));
        return void openFromHome(Number(pick.dataset.mdPick), kind, null, from);
      }
      if (t.closest("[data-md-pick-close]") || t.dataset.mdPickBackdrop) closePicker();
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && md.picker) closePicker(); });
  }

  function wireMeuDia(root) {
    wirePicker();
    root.addEventListener("click", (e) => {
      const t = e.target;
      const f = t.closest("[data-md-filter]");
      if (f) { md.filter = f.dataset.mdFilter; return mdPaint(); }
      const done = t.closest("[data-md-done]");
      if (done) return void completeFromHome(Number(done.dataset.mdDone));
      const add = t.closest("[data-md-add]");
      if (add) return void (add.dataset.mdAdd === "ts" ? openTsModal() : openPicker(add.dataset.mdAdd));
      const cite = t.closest("[data-md-cite]");
      if (cite) {
        const a = md.citeActs.get(Number(cite.dataset.mdCite));
        if (!a) return;
        const p = md.citeProcs.get(a.process_id);
        return void ensurePeople().catch(() => {}).then(() => openActDetails(a, { ctx: "agenda", after: () => renderMeuDia(), backTo: "home", procTitle: p?.title || a.context_label || "", toggle: null, getAct: () => a }));
      }
      const op = t.closest("[data-md-open]");
      if (op) {
        const a = md.acts.find((x) => x.id === Number(op.dataset.mdOpen));
        if (!a) return;
        const id = a.id;
        const p = md.procs.get(a.process_id);
        void ensurePeople().catch(() => {}).then(() => openActDetails(a, { ctx: "agenda", after: () => renderMeuDia(), backTo: "home", procTitle: p?.title || a.context_label || "", toggle: completeFromHome, getAct: () => md.acts.find((x) => x.id === id) || a }));
      }
    });
  }


  // --------------------------------------------------------------------------
  // Adicionar timesheet (modelo do Astrea): várias linhas de horas, com processo/caso, cliente e responsável
  // --------------------------------------------------------------------------
  const tsm = { open: false, lines: [], proc: null, client: "", respId: null, err: "", saving: false, pq: "", pOpen: false, editId: null, editRow: null, locked: false, fromTimer: false };
  const tsmLine = (prev) => ({
    date: prev?.date || todayISO(),
    dur: "",
    typeId: prev?.typeId || tsRef.types.find((t) => t.active && t.name === "Hora padrão")?.id || "",
    kind: prev?.kind || "",
    desc: "",
  });
  const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const tsmTotal = () => tsm.lines.reduce((n, l) => n + (parseDuration(l.dur) || 0), 0);

  function tsmHost() {
    let h = $("ts-modal");
    if (!h) {
      h = document.createElement("div");
      h.id = "ts-modal";
      document.body.appendChild(h);
      wireTsModal(h);
    }
    return h;
  }

  async function openTsModal(opts = {}) {
    try {
      await Promise.all([ensurePeople(), tsEnsureRef(), st.loaded ? null : loadList()]);
    } catch (e) {
      return alert("Não foi possível abrir o lançamento de horas: " + (e.message || e));
    }
    if (opts.edit) {
      // Abre um lançamento já feito: dá para ver e editar (se ainda não foi faturado).
      const x = opts.edit;
      let ep = null;
      if (x.process_id != null) {
        ep = st.list.find((r) => r.id === x.process_id) || (st.detail?.process?.id === x.process_id ? st.detail.process : null) || tsv.procs.get(x.process_id) || null;
        if (!ep) {
          const { data } = await db.from("processes").select("id,title,cnj_number,client_name,kind").eq("id", x.process_id).maybeSingle();
          ep = data || null;
        }
      }
      Object.assign(tsm, {
        open: true, editId: x.id, editRow: x, locked: x.status === "faturado_recebido",
        lines: [{ date: String(x.work_date).slice(0, 10), dur: `${Math.floor(x.minutes / 60)}:${String(x.minutes % 60).padStart(2, "0")}`, typeId: x.type_id || "", kind: x.kind || "", desc: x.description || "" }],
        proc: ep, client: ep?.client_name || x.context_label || "", respId: x.user_id || currentUser?.id || null, err: "", saving: false, pq: "", pOpen: false,
      });
      renderTsModal();
      return;
    }
    let p = opts.processId != null ? st.list.find((r) => r.id === opts.processId) : null;
    if (!p && opts.processId != null && st.detail?.process?.id === opts.processId) p = st.detail.process;
    const first = tsmLine();
    if (opts.timer) { first.date = opts.timer.date || first.date; first.dur = opts.timer.dur || ""; }
    Object.assign(tsm, { open: true, editId: null, editRow: null, locked: false, fromTimer: !!opts.timer, lines: [first], proc: p || null, client: p?.client_name || "", respId: currentUser?.id || null, err: opts.timer?.note || "", saving: false, pq: "", pOpen: false });
    renderTsModal();
    tsmHost().querySelector(opts.timer ? '[data-f="desc"]' : '[data-f="dur"]')?.focus();
  }

  function closeTsModal() {
    tsm.open = false;
    tsmHost().innerHTML = "";
  }

  function tsmClients() {
    return [...new Set(st.list.map((r) => (r.client_name || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, "pt-BR"));
  }

  function tsmProcRows() {
    const words = norm(tsm.pq).trim().split(/\s+/).filter(Boolean);
    const cl = norm(tsm.client).trim();
    const known = cl && tsmClients().some((c) => norm(c) === cl);
    const hay = (r) => norm(`${r.title} ${r.cnj_number || ""} ${r.client_name || ""}`);
    return st.list.filter((r) => r.status !== "arquivado" && (!known || norm(r.client_name || "") === cl) && words.every((w) => hay(r).includes(w))).slice(0, 8);
  }

  function tsmProcHtml() {
    if (tsm.proc) {
      return `<div class="flex items-center gap-2 ${INPUT} !bg-slate-50"><span class="min-w-0 flex-1"><span class="block text-sm font-medium text-brand-navy truncate">${esc(tsm.proc.title || "Sem título")}</span><span class="block text-xs text-brand-slate truncate">${esc(tsm.proc.cnj_number || KINDS[tsm.proc.kind] || "")}</span></span><button type="button" data-tsm-clear="1" class="text-xs underline text-brand-slate">Trocar</button></div>`;
    }
    return `<input id="tsm-pq" type="search" value="${esc(tsm.pq)}" placeholder="Encontre um processo, caso ou atendimento" autocomplete="off" class="${INPUT}" /><div id="tsm-plist">${tsmListHtml()}</div>`;
  }

  function tsmListHtml() {
    const rows = tsm.pOpen ? tsmProcRows() : [];
    return tsm.pOpen
      ? `<ul class="absolute z-10 left-0 right-0 mt-1 max-h-60 overflow-y-auto bg-white border border-slate-200 rounded-lg shadow-lg">${rows.length ? rows.map((r) => `<li><button type="button" data-tsm-pick="${r.id}" class="w-full text-left px-3 py-2 hover:bg-slate-100"><span class="block text-sm font-medium text-brand-navy">${esc(r.title || "Sem título")}</span><span class="block text-xs text-brand-slate">${esc(r.cnj_number || KINDS[r.kind] || "")}${r.client_name ? " · " + esc(r.client_name) : ""}</span></button></li>`).join("") : `<li class="px-3 py-2 text-sm text-brand-slate">Nenhum processo ou caso encontrado.</li>`}</ul>`
      : "";
  }

  function renderTsModal() {
    const host = tsmHost();
    if (!tsm.open) { host.innerHTML = ""; return; }
    const types = tsRef.types.filter((t) => t.active);
    const lineHtml = (l, i) => `
      <div class="grid gap-2 sm:grid-cols-[140px_92px_minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,2fr)_auto] items-end py-2 border-t border-slate-100 first:border-t-0">
        <label class="text-xs text-brand-slate">Data*<input type="date" data-tsl="${i}" data-f="date" value="${esc(l.date)}" class="${INPUT} mt-1" /></label>
        <label class="text-xs text-brand-slate">Duração*<input type="text" data-tsl="${i}" data-f="dur" value="${esc(l.dur)}" placeholder="1:30" maxlength="8" class="${INPUT} mt-1" /></label>
        <label class="text-xs text-brand-slate">Tipo*<select data-tsl="${i}" data-f="typeId" class="${INPUT} mt-1"><option value="">Selecionar o tipo</option>${types.map((t) => `<option value="${esc(t.id)}" ${t.id === l.typeId ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></label>
        <label class="text-xs text-brand-slate">Serviço<select data-tsl="${i}" data-f="kind" class="${INPUT} mt-1"><option value="">Selecionar o serviço</option>${(l.kind && !TS_SUGGESTIONS.includes(l.kind) ? [...TS_SUGGESTIONS, l.kind] : TS_SUGGESTIONS).map((k) => `<option value="${esc(k)}" ${k === l.kind ? "selected" : ""}>${esc(k)}</option>`).join("")}</select></label>
        <label class="text-xs text-brand-slate">Descrição*<input type="text" data-tsl="${i}" data-f="desc" value="${esc(l.desc)}" maxlength="1000" placeholder="Descreva o serviço" class="${INPUT} mt-1" /></label>
        ${tsm.lines.length > 1 ? `<button type="button" data-tsm-del="${i}" class="text-xs underline text-brand-slate pb-2">Remover</button>` : "<span></span>"}
      </div>`;
    host.innerHTML = `
      <div class="fixed inset-0 z-50 bg-black/40 overflow-y-auto p-4">
        <div class="card w-full max-w-5xl mx-auto mt-8 mb-8" role="dialog" aria-modal="true" aria-label="${tsm.editId ? (tsm.locked ? "Timesheet lançado" : "Editar timesheet") : "Adicionar timesheet"}">
          <datalist id="dl-tsm-kinds">${TS_SUGGESTIONS.map((k) => `<option value="${esc(k)}"></option>`).join("")}</datalist>
          <datalist id="dl-tsm-clients">${tsmClients().map((c) => `<option value="${esc(c)}"></option>`).join("")}</datalist>
          <h3 class="font-heading text-xl font-semibold text-brand-navy">${tsm.editId ? (tsm.locked ? "Timesheet lançado" : "Editar timesheet") : "Adicionar timesheet"}</h3>
          ${tsm.editId
            ? `<p class="text-sm text-brand-slate mt-2 pb-2 border-b border-slate-200">Situação: ${tsStatusChip(tsm.editRow?.status)}</p>${tsm.locked ? `<p class="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-3">Este lançamento já foi faturado e recebido, por isso não pode ser editado aqui. Para alterar, desfaça o faturamento do mês (Timesheet, Fechamento do mês).</p>` : tsm.editRow?.status === "faturado" ? `<p class="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-3">Este lançamento já está em uma fatura. Você pode editar, mas o valor da fatura já gerada não muda sozinho: para refletir a alteração, desfaça o faturamento do mês e fature de novo (Timesheet, Fechamento do mês).</p>` : ""}`
            : `<p id="tsm-total" class="text-sm text-brand-slate mt-2 pb-2 border-b border-slate-200">${tsm.lines.length} timesheet(s) / ${hhmm(tsmTotal())}</p>`}
          <div ${tsm.locked ? "inert" : ""} class="${tsm.locked ? "opacity-70" : ""}">${tsm.lines.map(lineHtml).join("")}</div>
          <div class="${tsm.editId ? "hidden" : "flex"} items-center gap-2 py-3 border-t border-slate-200">
            <button type="button" data-tsm-add="1" class="px-4 py-2 text-sm font-medium rounded-lg border border-sky-500 text-sky-700 hover:bg-sky-50">ADICIONAR</button>
            <input id="tsm-n" type="number" min="1" max="20" value="1" class="${INPUT} !w-16 text-center" aria-label="Quantidade de linhas" />
            <span class="text-sm text-brand-slate">linha(s)</span>
          </div>
          <div ${tsm.locked ? "inert" : ""} class="grid gap-3 sm:grid-cols-3 pt-3 border-t border-slate-200 ${tsm.locked ? "opacity-70" : ""}">
            <div class="text-xs text-brand-slate">Processo, caso ou atendimento*<div id="tsm-proc" class="relative mt-1">${tsmProcHtml()}</div></div>
            <label class="text-xs text-brand-slate">Cliente*<input id="tsm-client" type="text" list="dl-tsm-clients" value="${esc(tsm.client)}" placeholder="Digite o nome do cliente" autocomplete="off" class="${INPUT} mt-1" /></label>
            <label class="text-xs text-brand-slate">Responsável*<select id="tsm-resp" class="${INPUT} mt-1">${st.people.map((p) => `<option value="${esc(p.id)}" ${p.id === tsm.respId ? "selected" : ""}>${esc(p.full_name || "—")}</option>`).join("")}</select></label>
          </div>
          <p class="text-xs text-brand-slate mt-2">Duração em horas e minutos: 1:30, 1h30, 2h ou 45min. Sem processo, informe só o cliente e o lançamento fica avulso.</p>
          <p id="tsm-error" class="mt-2 text-sm text-rose-700 ${tsm.err ? "" : "hidden"}">${esc(tsm.err)}</p>
          <div class="mt-4 flex justify-end items-center gap-4">
            ${tsm.editRow?.process_id ? `<button type="button" data-tsm-open-proc="1" class="text-sm underline text-brand-slate mr-auto">Abrir o processo ou caso</button>` : ""}
            <button type="button" data-tsm-cancel="1" class="text-sm font-medium text-sky-700 uppercase tracking-wide">${tsm.locked ? "Fechar" : "Cancelar"}</button>
            ${tsm.locked ? "" : `<button type="button" data-tsm-save="1" class="btn-primary" ${tsm.saving ? "disabled" : ""}>${tsm.saving ? "Salvando…" : tsm.editId ? "SALVAR ALTERAÇÕES" : "SALVAR"}</button>`}
          </div>
        </div>
      </div>`;
  }

  // Lê o que a pessoa digitou antes de redesenhar a janela.
  function tsmSync() {
    const host = tsmHost();
    host.querySelectorAll("[data-tsl]").forEach((el) => {
      const l = tsm.lines[Number(el.dataset.tsl)];
      if (l) l[el.dataset.f] = el.value;
    });
    const c = $("tsm-client");
    if (c) tsm.client = c.value;
    const r = $("tsm-resp");
    if (r) tsm.respId = r.value;
  }

  const tsmPaintProc = () => {
    const h = $("tsm-proc");
    if (!h) return;
    const pl = $("tsm-plist");
    if (!tsm.proc && pl && $("tsm-pq")) pl.innerHTML = tsmListHtml();
    else h.innerHTML = tsmProcHtml();
  };
  const tsmErr = (t) => { tsm.err = t; const e = $("tsm-error"); if (e) { e.textContent = t; e.classList.toggle("hidden", !t); } };

  function wireTsModal(host) {
    host.addEventListener("input", (e) => {
      const t = e.target;
      if (t.dataset.tsl != null) {
        if (t.dataset.f === "dur" && !/[a-z]/i.test(t.value)) t.value = maskDur(t.value);
        const l = tsm.lines[Number(t.dataset.tsl)];
        if (l) l[t.dataset.f] = t.value;
        if (t.dataset.f === "dur") { const el = $("tsm-total"); if (el) el.textContent = `${tsm.lines.length} timesheet(s) / ${hhmm(tsmTotal())}`; }
      } else if (t.id === "tsm-pq") {
        tsm.pq = t.value; tsm.pOpen = true;
        tsmPaintProc();
      } else if (t.id === "tsm-client") {
        tsm.client = t.value;
        if (tsm.proc && norm(tsm.proc.client_name || "") !== norm(t.value)) { tsm.proc = null; tsmPaintProc(); }
      }
    });
    host.addEventListener("change", (e) => {
      const t = e.target;
      if (t.dataset.tsl != null) { const l = tsm.lines[Number(t.dataset.tsl)]; if (l) l[t.dataset.f] = t.value; }
      else if (t.id === "tsm-resp") tsm.respId = t.value;
      else if (t.id === "tsm-client") { tsm.client = t.value; if (tsm.proc && norm(tsm.proc.client_name || "") !== norm(t.value)) { tsm.proc = null; } tsmPaintProc(); }
    });
    host.addEventListener("focusin", (e) => {
      if (e.target.id === "tsm-pq" && !tsm.pOpen) { tsm.pOpen = true; tsmPaintProc(); }
    });
    host.addEventListener("click", (e) => {
      const t = e.target;
      const pick = t.closest("[data-tsm-pick]");
      if (pick) {
        tsmSync();
        const r = st.list.find((x) => x.id === Number(pick.dataset.tsmPick));
        if (r) { tsm.proc = r; if (r.client_name) tsm.client = r.client_name; }
        tsm.pOpen = false; tsm.pq = "";
        return void renderTsModal();
      }
      if (t.closest("[data-tsm-clear]")) { tsmSync(); tsm.proc = null; tsm.pOpen = true; renderTsModal(); return void $("tsm-pq")?.focus(); }
      if (t.closest("[data-tsm-add]")) {
        tsmSync();
        const n = Math.max(1, Math.min(20, Number($("tsm-n")?.value) || 1));
        for (let i = 0; i < n; i++) tsm.lines.push(tsmLine(tsm.lines[tsm.lines.length - 1]));
        return void renderTsModal();
      }
      const del = t.closest("[data-tsm-del]");
      if (del) { tsmSync(); tsm.lines.splice(Number(del.dataset.tsmDel), 1); return void renderTsModal(); }
      if (t.closest("[data-tsm-open-proc]")) {
        const pid = tsm.editRow?.process_id;
        closeTsModal();
        if (pid && !(st.view === "detail" && st.openId === pid && $("proc-body")?.offsetParent)) openFromHome(pid, null, null, "timesheet");
        return;
      }
      if (t.closest("[data-tsm-cancel]")) return void closeTsModal();
      if (t.closest("[data-tsm-save]")) return void saveTsModal();
      if (tsm.pOpen && !t.closest("#tsm-proc")) { tsm.pOpen = false; tsmPaintProc(); }
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && tsm.open) closeTsModal(); });
  }

  async function saveTsModal() {
    if (tsm.saving) return;
    tsmSync();
    const rows = [];
    for (const [i, l] of tsm.lines.entries()) {
      const n = tsm.lines.length > 1 ? `Linha ${i + 1}: ` : "";
      const minutes = parseDuration(l.dur);
      if (!l.date) return tsmErr(n + "informe a data.");
      if (!minutes || minutes < 1 || minutes > 1440) return tsmErr(n + "informe a duração, por exemplo 1:30, 1h30 ou 45min (no máximo 24h).");
      if (!l.typeId) return tsmErr(n + "escolha o tipo.");
      if (!l.desc.trim()) return tsmErr(n + "descreva o serviço.");
      rows.push({ work_date: l.date, minutes, type_id: l.typeId, kind: l.kind.trim() || null, description: l.desc.trim() });
    }
    const client = tsm.client.trim();
    if (!tsm.proc && !client) return tsmErr("Escolha o processo ou caso, ou ao menos informe o cliente.");
    if (!tsm.respId) return tsmErr("Escolha o responsável.");
    tsmErr("");
    tsm.saving = true;
    renderTsModal();
    if (tsm.editId) {
      try {
        if (tsm.locked) throw new Error("lançamento já faturado e recebido");
        const wasBilled = tsm.editRow?.status === "faturado";
        const upd = { ...rows[0], process_id: tsm.proc ? tsm.proc.id : null, context_label: tsm.proc ? null : client, user_id: tsm.respId };
        const { data, error } = await db.from("process_timesheets").update(upd).eq("id", tsm.editId).in("status", ["lancado", "faturado"]).select("id");
        if (error) throw error;
        if (!data || !data.length) throw new Error("este lançamento mudou de situação (já foi faturado e recebido) ou não existe mais");
        tsm.open = false; tsm.saving = false; tsm.editId = null; tsm.editRow = null;
        renderTsModal();
        try { flash(wasBilled ? "Lançamento atualizado. Ele já estava em uma fatura: para a fatura refletir a mudança, desfaça o faturamento do mês e fature de novo." : "Lançamento atualizado."); } catch (_) {}
        if (st.view === "detail" && st.openId && $("proc-body")?.offsetParent) await refreshDetail().catch(() => {});
        if (tsv.loaded && $("ts-root")?.offsetParent) await refreshTimesheet();
        if (md.loaded) loadMeuDia().then(() => mdPaint()).catch(() => {});
      } catch (e) {
        tsm.saving = false;
        renderTsModal();
        tsmErr("Não foi possível salvar: " + (e.message || e));
      }
      return;
    }
    try {
      const payload = rows.map((r) => ({ ...r, process_id: tsm.proc ? tsm.proc.id : null, context_label: tsm.proc ? null : client, user_id: tsm.respId }));
      const { error } = await db.from("process_timesheets").insert(payload);
      if (error) throw error;
      const n = payload.length;
      const wasTimer = tsm.fromTimer;
      tsm.open = false; tsm.saving = false; tsm.fromTimer = false;
      if (wasTimer) tmrClear();
      renderTsModal();
      try { flash(n === 1 ? "Horas lançadas." : `${n} lançamentos de horas salvos.`); } catch (_) {}
      if (st.view === "detail" && st.openId && $("proc-body")?.offsetParent) await refreshDetail().catch(() => {});
      if (tsv.loaded && $("ts-root")?.offsetParent) await refreshTimesheet();
      if (md.loaded) loadMeuDia().then(() => mdPaint()).catch(() => {});
    } catch (e) {
      tsm.saving = false;
      renderTsModal();
      tsmErr("Não foi possível salvar: " + (e.message || e));
    }
  }

  // --- Timesheet geral: horas lançadas por mês, com acesso rápido ao processo ---
  const tsv = { y: new Date().getFullYear(), m: new Date().getMonth(), who: "me", rows: [], procs: new Map(), people: [], holidays: new Set(), vacations: [], fType: "", fStatus: "", wired: false, loaded: false, view: "lanc", fech: { rows: [], procs: new Map(), folders: [], groups: [], hourly: [], confirm: null, busy: false, loaded: false } };
  const MONTH_NAMES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];

  async function loadTimesheetMonth() {
    const from = toISODate(new Date(tsv.y, tsv.m, 1));
    const to = toISODate(new Date(tsv.y, tsv.m + 1, 0));
    await tsEnsureRef();
    const [rows, people, hol, vac, hol2] = await Promise.all([
      fetchAll(() => {
        let q = db.from("process_timesheets").select("id,process_id,work_date,minutes,kind,description,user_id,type_id,status,amount,context_label").gte("work_date", from).lte("work_date", to).order("work_date", { ascending: false }).order("id", { ascending: false });
        if (tsv.who === "me") q = q.eq("user_id", currentUser?.id);
        else if (tsv.who !== "all") q = q.eq("user_id", tsv.who);
        return q;
      }),
      tsv.people.length ? Promise.resolve(tsv.people) : sb.from("profiles").select("id,full_name,is_intern,left_at").order("full_name").then(({ data }) => data || []),
      sb.from("holidays").select("date").gte("date", from).lte("date", to),
      sb.from("vacations").select("user_id,start_date,end_date").eq("status", "approved").lte("start_date", to).gte("end_date", from),
      db.from("timesheet_holidays").select("date").gte("date", from).lte("date", to),
    ]);
    tsv.rows = rows;
    tsv.people = people;
    tsv.holidays = new Set([...(hol.data || []), ...(hol2.data || [])].map((h) => String(h.date).slice(0, 10)));
    tsv.vacations = vac.data || [];
    tsv.procs = await procTitles(rows.map((r) => r.process_id));
    tsv.loaded = true;
  }

  // --------------------------------------------------------------------------
  // Fechamento do mês: horas e valor por cliente (contrato por hora), só para administradores
  // --------------------------------------------------------------------------

  async function loadFech() {
    const from = toISODate(new Date(tsv.y, tsv.m, 1));
    const to = toISODate(new Date(tsv.y, tsv.m + 1, 0));
    await tsEnsureRef();
    const [rows, folders] = await Promise.all([
      fetchAll(() => db.from("process_timesheets").select("id,process_id,work_date,minutes,type_id,status,amount,context_label,user_id").gte("work_date", from).lte("work_date", to).order("work_date")),
      db.from("folders").select("id,name").order("name").then(({ data }) => data || []),
    ]);
    const hr = await db.from("timesheet_hourly_clients").select("client_key,client_label,finance_name").order("client_label");
    const f = tsv.fech;
    f.hourly = hr.data || [];
    f.rows = rows;
    f.folders = folders;
    f.procs = await procTitles(rows.map((r) => r.process_id));
    f.groups = tsFechGroups();
    f.loaded = true;
  }

  // Cliente da hora: pasta do contrato (tipo), senão pasta do processo, senão nome do cliente, senão o rótulo do avulso.
  function tsFechGroups() {
    const f = tsv.fech;
    const folderName = (id) => f.folders.find((x) => String(x.id) === String(id))?.name || "";
    const map = new Map();
    for (const r of f.rows) {
      const ty = tsType(r.type_id);
      if (!ty || !ty.billable) continue;
      const p = r.process_id ? f.procs.get(r.process_id) : null;
      let key, label;
      if (ty.folder_id != null) { key = "f:" + ty.folder_id; label = folderName(ty.folder_id) || "Pasta"; }
      else if (p?.folder_id != null) { key = "f:" + p.folder_id; label = folderName(p.folder_id) || "Pasta"; }
      else if (p?.client_name) { key = "c:" + p.client_name; label = p.client_name; }
      else if (r.context_label) { key = "x:" + r.context_label; label = r.context_label; }
      else { key = "s:"; label = "Sem cliente (avulso)"; }
      let g = map.get(key);
      if (!g) { g = { key, label, minutes: 0, amount: 0, types: new Set(), n: { lancado: 0, faturado: 0, faturado_recebido: 0 }, ids: { lancado: [], faturado: [] }, amt: { lancado: 0, faturado: 0 } }; map.set(key, g); }
      const v = Number(r.amount || 0);
      g.minutes += r.minutes;
      g.amount += v;
      g.types.add(ty.name);
      g.n[r.status] = (g.n[r.status] || 0) + 1;
      if (r.status === "lancado") { g.ids.lancado.push(r.id); g.amt.lancado += v; }
      else if (r.status === "faturado") { g.ids.faturado.push(r.id); g.amt.faturado += v; }
    }
    return [...map.values()].sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label, "pt-BR"));
  }

  function tsFechHtml() {
    const f = tsv.fech;
    const hset = new Set(f.hourly.map((h) => h.client_key));
    const hourlyIdx = f.groups.map((g, i) => i).filter((i) => hset.has(f.groups[i].key));
    const otherIdx = f.groups.map((g, i) => i).filter((i) => !hset.has(f.groups[i].key));
    const gs = hourlyIdx.map((i) => f.groups[i]);
    const sum = (fn) => gs.reduce((n, g) => n + fn(g), 0);
    const toBill = sum((g) => g.amt.lancado);
    const billed = sum((g) => g.amt.faturado);
    const recvAmt = gs.reduce((n, g) => n + Math.max(0, g.amount - g.amt.lancado - g.amt.faturado), 0);
    const statusCell = (g) => {
      const parts = [];
      if (g.n.lancado) parts.push(`<span class="${TS_CHIP} ${TS_STATUS_CLS.lancado}">${g.n.lancado} a faturar</span>`);
      if (g.n.faturado) parts.push(`<span class="${TS_CHIP} ${TS_STATUS_CLS.faturado}">${g.n.faturado} faturado(s)</span>`);
      if (g.n.faturado_recebido) parts.push(`<span class="${TS_CHIP} ${TS_STATUS_CLS.faturado_recebido}">${g.n.faturado_recebido} recebido(s)</span>`);
      return parts.join(" ");
    };
    const actionCell = (g, i) => {
      if (f.confirm && f.confirm.i === i) {
        const what = f.confirm.kind === "fat"
          ? `Marcar ${g.ids.lancado.length} lançamento(s) (${money(g.amt.lancado)}) como faturados e lançar a receita no Financeiro? ${finRevPlanText(g, f.confirm.fin)}`
          : `Voltar ${g.ids.faturado.length} lançamento(s) faturados para “lançado” e tirar a receita do Financeiro (se ainda não houve recebimento)?`;
        return `<span class="block text-xs text-brand-slate mb-1">${esc(what)}</span><button type="button" data-tsv-ok="${i}" class="btn-primary text-xs px-3 py-1" ${f.busy || (f.confirm.kind === "fat" && !f.confirm.fin) ? "disabled" : ""}>Confirmar</button> <button type="button" data-tsv-cancel="1" class="text-xs underline text-brand-slate ml-1">Cancelar</button>`;
      }
      const btns = [];
      if (g.ids.lancado.length) btns.push(`<button type="button" data-tsv-fat="${i}" class="btn-primary text-xs px-3 py-1">Faturar mês</button>`);
      if (g.ids.faturado.length && !g.n.faturado_recebido) btns.push(`<button type="button" data-tsv-unfat="${i}" class="text-xs underline text-brand-slate ml-2">Desfazer</button>`);
      return btns.join("") || `<span class="text-xs text-brand-mist">—</span>`;
    };
    const rows = hourlyIdx.length
      ? hourlyIdx.map((i) => { const g = f.groups[i]; return `<tr class="border-t border-slate-100 align-top">
          <td class="py-2 pr-3 font-medium text-brand-navy">${esc(clip(g.label, 50))}</td>
          <td class="py-2 pr-3 text-brand-slate text-xs">${esc([...g.types].join(", "))}</td>
          <td class="py-2 pr-3 text-right whitespace-nowrap">${esc(fmtMin(g.minutes))}</td>
          <td class="py-2 pr-3 text-right whitespace-nowrap font-medium text-brand-navy">${esc(money(g.amount))}</td>
          <td class="py-2 pr-3">${statusCell(g)}</td>
          <td class="py-2 text-right whitespace-nowrap">${actionCell(g, i)}</td></tr>`; }).join("")
      : `<tr><td colspan="6" class="py-6 text-center text-brand-slate">Nenhuma hora de cliente por hora neste mês.</td></tr>`;
    const otherRows = otherIdx.map((i) => { const g = f.groups[i]; return `<tr class="border-t border-slate-100">
        <td class="py-2 pr-3 text-brand-navy">${esc(clip(g.label, 50))}</td>
        <td class="py-2 pr-3 text-right whitespace-nowrap">${esc(fmtMin(g.minutes))}</td>
        <td class="py-2 text-right"><button type="button" data-tsv-hadd="${i}" class="text-xs underline text-brand-slate">É cliente por hora</button></td></tr>`; }).join("");
    const hourlyChips = f.hourly.map((h, i) => `<span class="inline-flex items-center gap-1 border border-slate-200 rounded-full bg-white px-3 py-1 text-xs text-brand-navy mr-2 mb-2">${esc(clip(h.client_label, 40))}<button type="button" data-tsv-hdel="${i}" class="text-brand-mist hover:text-brand-navy" aria-label="Tirar ${esc(h.client_label)} da lista de clientes por hora">×</button></span>`).join("");
    const contracts = tsRef.types.filter((t) => t.billable && Number(t.hourly_rate) > 0);
    const folderOpts = (cur) => `<option value="">— sem pasta (usa a pasta de cada processo) —</option>` + f.folders.map((x) => `<option value="${esc(x.id)}" ${String(cur) === String(x.id) ? "selected" : ""}>${esc(x.name)}</option>`).join("");
    const contractRows = contracts.map((t) => `<tr class="border-t border-slate-100">
        <td class="py-2 pr-3 text-brand-navy">${esc(t.name)}${t.active ? "" : ` <span class="text-xs text-brand-mist">(inativo)</span>`}</td>
        <td class="py-2 pr-3 text-right whitespace-nowrap text-brand-slate">${esc(money(t.hourly_rate))}/h</td>
        <td class="py-2"><select data-tsv-contract="${esc(t.id)}" class="${INPUT} w-full sm:max-w-[22rem]" aria-label="Pasta do cliente do contrato ${esc(t.name)}">${folderOpts(t.folder_id)}</select></td></tr>`).join("");
    return `
      <div class="flex flex-wrap items-center gap-2 mb-4">
        <button type="button" data-tsv-month="-1" class="px-3 py-1.5 text-sm rounded-full border border-slate-200 bg-white hover:bg-slate-100" aria-label="Mês anterior">‹</button>
        <span class="font-heading font-semibold text-brand-navy min-w-[9rem] text-center">${MONTH_NAMES[tsv.m]} ${tsv.y}</span>
        <button type="button" data-tsv-month="1" class="px-3 py-1.5 text-sm rounded-full border border-slate-200 bg-white hover:bg-slate-100" aria-label="Próximo mês">›</button>
        ${tsViewToggle()}
      </div>
      <div class="grid grid-cols-2 sm:grid-cols-3 max-w-2xl gap-3 mb-4">
        <div class="stat-card"><p class="stat-label">A faturar</p><p class="stat-value">${esc(money(toBill))}</p><p class="stat-sub">horas ainda “lançadas”</p></div>
        <div class="stat-card"><p class="stat-label">Faturado</p><p class="stat-value">${esc(money(billed))}</p><p class="stat-sub">aguardando recebimento</p></div>
        <div class="stat-card"><p class="stat-label">Recebido</p><p class="stat-value">${esc(money(recvAmt))}</p><p class="stat-sub">faturado e recebido</p></div>
      </div>
      <div class="card overflow-x-auto mb-4">
        <h3 class="font-heading text-base font-semibold text-brand-navy mb-1">Fechamento do mês por cliente</h3>
        <p class="text-xs text-brand-slate mb-3">Só entram horas de tipos cobráveis. “Faturar mês” marca as horas do cliente como faturadas e lança a receita no Financeiro, no mês seguinte, na linha do cliente (o nome no Financeiro fica cadastrado no banco; sem cadastro, “Cliente - horas”). Se o cliente já tiver essa linha zerada no mês, ela é preenchida. “Desfazer” tira a receita de volta, desde que ainda não tenha recebimento.</p>
        <table class="w-full min-w-[760px] text-sm text-left"><thead><tr class="text-xs uppercase text-brand-mist"><th class="pb-2 pr-3">Cliente</th><th class="pb-2 pr-3">Contrato</th><th class="pb-2 pr-3 text-right">Horas</th><th class="pb-2 pr-3 text-right">Valor</th><th class="pb-2 pr-3">Situação</th><th class="pb-2"></th></tr></thead><tbody>${rows}</tbody></table>
      </div>
      <div class="card mb-4">
        <h3 class="font-heading text-base font-semibold text-brand-navy mb-1">Clientes cobrados por hora</h3>
        <p class="text-xs text-brand-slate mb-3">Só estes clientes entram no fechamento. Mensalistas e êxito ficam de fora, mesmo que tenham horas lançadas.</p>
        <div>${hourlyChips || `<span class="text-xs text-brand-slate">Nenhum cliente cadastrado.</span>`}</div>
        ${otherRows ? `<h4 class="text-xs uppercase text-brand-mist mt-3 mb-1">Com horas neste mês, fora do fechamento</h4>
        <table class="w-full min-w-[420px] text-sm text-left"><tbody>${otherRows}</tbody></table>` : ""}
      </div>
      <div class="card overflow-x-auto">
        <h3 class="font-heading text-base font-semibold text-brand-navy mb-1">Contratos por hora e pasta do cliente</h3>
        <p class="text-xs text-brand-slate mb-3">Escolha a pasta do cliente de cada contrato. Contratos sem pasta usam a pasta de cada processo (ou o nome do cliente). O valor da hora de cada contrato continua sendo o do tipo de lançamento.</p>
        <table class="w-full min-w-[560px] text-sm text-left"><thead><tr class="text-xs uppercase text-brand-mist"><th class="pb-2 pr-3">Contrato</th><th class="pb-2 pr-3 text-right">Valor da hora</th><th class="pb-2">Pasta do cliente</th></tr></thead><tbody>${contractRows || `<tr><td colspan="3" class="py-4 text-brand-slate">Nenhum tipo cobrável com valor.</td></tr>`}</tbody></table>
      </div>`;
  }

  const tsViewToggle = () => isAdmin()
    ? `<span class="inline-flex gap-1 sm:ml-2">${[["lanc", "Lançamentos"], ["fech", "Fechamento do mês"]].map(([k, l]) => `<button type="button" data-tsv-view="${k}" class="px-3 py-1.5 text-sm rounded-full border ${tsv.view === k ? "border-brand-navy bg-brand-navy text-white" : "border-slate-200 bg-white hover:bg-slate-100"}">${l}</button>`).join("")}</span>`
    : "";

  // ---- Receita no Financeiro (tabela fin_revenues) ----
  // Entra no mês seguinte ao das horas, com o nome "Cliente - horas". Linha existente do cliente com faturado zerado é preenchida.
  const finRevMonthDate = () => new Date(tsv.y, tsv.m + 1, 1);
  const finRevMonthIso = () => toISODate(finRevMonthDate());
  const finRevMonthLabel = () => { const d = finRevMonthDate(); return `${MONTH_NAMES[d.getMonth()].toLowerCase()}/${d.getFullYear()}`; };
  // Nome da linha no Financeiro: o que foi cadastrado para o cliente (coluna finance_name); sem cadastro, "Cliente - horas".
  const finRevName = (g) => String(tsv.fech.hourly.find((h) => h.client_key === g.key)?.finance_name || "").trim() || `${String(g.label).trim()} - horas`;
  const finRevMarker = () => `Horas de ${MONTH_NAMES[tsv.m].toLowerCase()}/${tsv.y} (Nemo)`;
  const finNorm = (s) => String(s || "").trim().toLowerCase();

  async function finRevRows(g) {
    const { data, error } = await sb.from("fin_revenues").select("id,client,billed,received,invoice_ok,is_fixed,note").eq("month", finRevMonthIso()).order("id");
    if (error) throw error;
    const names = [finNorm(finRevName(g)), finNorm(g.label)];
    return (data || []).filter((r) => names.includes(finNorm(r.client)));
  }

  async function finRevPlan(g) {
    const rows = await finRevRows(g);
    const fill = rows.find((r) => Number(r.billed) === 0 && Number(r.received) === 0);
    return fill ? { mode: "fill", client: fill.client } : { mode: "new", client: finRevName(g) };
  }

  function finRevPlanText(g, plan) {
    if (!plan) return "Verificando o Financeiro…";
    if (plan.error) return `Não consegui ler o Financeiro (${plan.error}).`;
    const val = money(Math.round(g.amt.lancado * 100) / 100);
    return plan.mode === "fill"
      ? `Vai preencher a linha “${plan.client}” de ${finRevMonthLabel()} com ${val}.`
      : `Vai criar a linha “${plan.client}” de ${finRevMonthLabel()} com ${val}.`;
  }

  // Lança a receita; devolve um texto curto dizendo o que foi feito.
  async function finRevPost(g, amount) {
    if (!(amount > 0)) return "Sem valor a lançar no Financeiro.";
    const plan = await finRevPlan(g);
    const marker = finRevMarker();
    if (plan.mode === "fill") {
      const rows = await finRevRows(g);
      const row = rows.find((r) => Number(r.billed) === 0 && Number(r.received) === 0);
      const note = row.note ? `${row.note} · ${marker}` : marker;
      const { error } = await sb.from("fin_revenues").update({ billed: amount, note }).eq("id", row.id);
      if (error) throw error;
    } else {
      const { error } = await sb.from("fin_revenues").insert({ month: finRevMonthIso(), client: plan.client, billed: amount, received: 0, invoice_ok: false, counted: true, is_fixed: false, note: marker });
      if (error) throw error;
    }
    return `Receita de ${money(amount)} lançada no Financeiro (${finRevMonthLabel()}).`;
  }

  // Desfaz a receita lançada por este botão (só se ainda não houve recebimento nem nota emitida).
  async function finRevUndo(g) {
    const marker = finRevMarker();
    const rows = (await finRevRows(g)).filter((r) => String(r.note || "").includes(marker));
    if (!rows.length) return "Não achei a receita no Financeiro; confira lá.";
    const row = rows[0];
    if (Number(row.received) > 0 || row.invoice_ok) return "A receita no Financeiro já tem recebimento ou nota emitida, então não mexi nela. Ajuste lá se precisar.";
    if (row.is_fixed) {
      const rest = String(row.note).replace(` · ${marker}`, "").replace(marker, "").trim();
      const { error } = await sb.from("fin_revenues").update({ billed: 0, note: rest || null }).eq("id", row.id);
      if (error) throw error;
    } else {
      const { error } = await sb.from("fin_revenues").delete().eq("id", row.id);
      if (error) throw error;
    }
    return "Receita tirada do Financeiro.";
  }

  async function tsFechAct(i, kind) {
    const f = tsv.fech;
    const g = f.groups[i];
    if (!g || f.busy || !isAdmin()) return;
    f.busy = true;
    try {
      const monthIso = toISODate(new Date(tsv.y, tsv.m, 1));
      const ids = kind === "fat" ? g.ids.lancado : g.ids.faturado;
      const amountBilled = Math.round((kind === "fat" ? g.amt.lancado : g.amt.faturado) * 100) / 100;
      for (let k = 0; k < ids.length; k += 100) {
        const { error } = await db.from("process_timesheets").update({ status: kind === "fat" ? "faturado" : "lancado" }).in("id", ids.slice(k, k + 100));
        if (error) throw error;
      }
      if (kind === "fat") {
        const { error } = await db.from("timesheet_closings").insert({ month: monthIso, client_key: g.key, client_label: g.label, minutes: g.minutes, amount: Math.round(g.amt.lancado * 100) / 100, closed_by: currentUser?.id || null });
        if (error && error.code !== "23505") throw error;
      } else {
        const { error } = await db.from("timesheet_closings").update({ reopened_at: new Date().toISOString() }).eq("month", monthIso).eq("client_key", g.key).is("reopened_at", null);
        if (error) throw error;
      }
      // Financeiro: se falhar, as horas já estão marcadas; avisamos para lançar/ajustar à mão.
      let finMsg = "";
      let finFailed = false;
      try {
        finMsg = kind === "fat" ? await finRevPost(g, amountBilled) : await finRevUndo(g);
      } catch (fe) {
        finFailed = true;
        finMsg = `Atenção: as horas foram ${kind === "fat" ? "marcadas como faturadas" : "reabertas"}, mas o Financeiro não foi atualizado (${fe.message || fe}). Faça isso à mão lá.`;
      }
      f.confirm = null;
      f.busy = false;
      await refreshTimesheet();
      flash((kind === "fat" ? `Mês faturado para ${g.label}. ` : `Faturamento de ${g.label} desfeito. `) + finMsg, finFailed ? "error" : undefined);
    } catch (e) {
      f.busy = false;
      f.confirm = null;
      await refreshTimesheet().catch(() => {});
      flash("Não foi possível concluir: " + (e.message || e), "error");
    }
  }

  async function tsHourlySet(i, add) {
    const f = tsv.fech;
    if (!isAdmin() || f.busy) return;
    const row = add ? f.groups[i] : f.hourly[i];
    if (!row) return;
    const key = add ? row.key : row.client_key;
    const label = add ? row.label : row.client_label;
    const { error } = add
      ? await db.from("timesheet_hourly_clients").insert({ client_key: key, client_label: label })
      : await db.from("timesheet_hourly_clients").delete().eq("client_key", key);
    if (error && error.code !== "23505") { flash("Não foi possível salvar: " + error.message, "error"); return; }
    f.confirm = null;
    await refreshTimesheet();
    flash(add ? `${label} agora é cliente por hora.` : `${label} saiu da lista de clientes por hora.`);
  }

  async function tsSetContractFolder(typeId, folderId) {
    if (!isAdmin()) return;
    const { error } = await db.from("timesheet_types").update({ folder_id: folderId || null }).eq("id", typeId);
    if (error) { flash("Não foi possível salvar a pasta do contrato: " + error.message, "error"); return; }
    const t = tsType(typeId);
    if (t) t.folder_id = folderId || null;
    tsv.fech.groups = tsFechGroups();
    $("ts-root").innerHTML = timesheetPageHtml();
    flash("Pasta do contrato atualizada.");
  }

  // Meta diária do mês para uma pessoa: dias úteis, menos feriados cadastrados, férias aprovadas e dias após a saída.
  // O dia de hoje ainda está em andamento, por isso não entra na contagem de dias fechados.
  function tsGoalStats() {
    const pid = tsv.who === "me" ? currentUser?.id : tsv.who;
    if (!pid || pid === "all") return null;
    const person = tsv.people.find((p) => p.id === pid) || (pid === currentUser?.id ? currentProfile : null);
    const goal = tsGoalFor(!!person?.is_intern, pid);
    if (!goal) return null;
    const perDay = new Map();
    for (const r of tsv.rows) perDay.set(r.work_date, (perDay.get(r.work_date) || 0) + r.minutes);
    const today = todayISO();
    const last = new Date(tsv.y, tsv.m + 1, 0).getDate();
    const left = person?.left_at ? String(person.left_at).slice(0, 10) : null;
    const vacs = tsv.vacations.filter((v) => v.user_id === pid);
    const closed = [];
    let todayValid = false;
    for (let d = 1; d <= last; d++) {
      const iso = toISODate(new Date(tsv.y, tsv.m, d));
      const dow = new Date(tsv.y, tsv.m, d).getDay();
      if (dow === 0 || dow === 6 || tsv.holidays.has(iso)) continue;
      if (left && iso > left) continue;
      if (vacs.some((v) => v.start_date <= iso && iso <= v.end_date)) continue;
      if (iso === today) { todayValid = true; continue; }
      if (iso > today) continue;
      closed.push({ iso, min: perDay.get(iso) || 0 });
    }
    const missed = closed.filter((x) => x.min < goal);
    return { goal, isIntern: !!person?.is_intern, closed: closed.length, met: closed.length - missed.length, missed, todayValid, todayMin: perDay.get(today) || 0, isCurrent: tsv.y === new Date().getFullYear() && tsv.m === new Date().getMonth(), name: person?.full_name || "" };
  }

  function tsGoalHtml() {
    const g = tsGoalStats();
    if (!g) return "";
    const pct = Math.min(100, Math.round((g.todayMin / g.goal) * 100));
    const todayBlock = g.isCurrent && g.todayValid
      ? `<div class="mt-3"><p class="text-xs text-brand-slate">Hoje: <strong class="text-brand-navy">${esc(fmtMin(g.todayMin))}</strong> de ${esc(fmtMin(g.goal))}${g.todayMin >= g.goal ? " · meta batida" : ""}</p>
           <div class="h-2 rounded-full bg-slate-100 mt-1 overflow-hidden"><div class="h-2 rounded-full ${g.todayMin >= g.goal ? "bg-emerald-500" : "bg-amber-500"}" style="width:${pct}%"></div></div></div>`
      : "";
    const missed = g.missed.length
      ? `<p class="text-xs text-brand-slate mt-3">Dias abaixo da meta:</p><div class="flex flex-wrap gap-1 mt-1">${g.missed.map((x) => `<span class="text-[11px] border border-amber-200 bg-amber-50 text-amber-800 rounded px-1.5 py-0.5">${esc(formatDateBR(x.iso).slice(0, 5))} · ${esc(fmtMin(x.min))}</span>`).join("")}</div>`
      : g.closed ? `<p class="text-xs text-emerald-700 mt-3">Todos os dias fechados até aqui bateram a meta.</p>` : "";
    return `<div class="card mb-4 max-w-xl">
      <p class="stat-label">Meta diária de horas${g.name ? " · " + esc(g.name) : ""}</p>
      <p class="text-sm text-brand-slate mt-1"><strong class="text-brand-navy">${esc(fmtMin(g.goal))}</strong> por dia útil (${g.isIntern ? "estagiário" : "advogado"}) · bateu a meta em <strong class="text-brand-navy">${g.met} de ${g.closed}</strong> dia(s) útil(eis) ${g.isCurrent ? "já fechados" : "do mês"}.</p>
      ${todayBlock}${missed}
      <p class="text-xs text-brand-mist mt-3">Contam todas as horas lançadas, inclusive as não cobráveis. Descontados fins de semana, feriados cadastrados e férias aprovadas.</p>
    </div>`;
  }

  function timesheetPageHtml() {
    if (tsv.view === "fech" && isAdmin()) return tsFechHtml();
    const nameOf = (id) => tsv.people.find((p) => p.id === id)?.full_name || "—";
    const total = tsv.rows.reduce((n, r) => n + r.minutes, 0);
    const days = new Set(tsv.rows.map((r) => r.work_date)).size;
    const billableMin = tsv.rows.reduce((n, r) => n + (tsType(r.type_id)?.billable ? r.minutes : 0), 0);
    const showMoney = isAdmin();
    const amount = tsv.rows.reduce((n, r) => n + Number(r.amount || 0), 0);
    const whoSel = isAdmin()
      ? `<select id="tsv-who" class="${INPUT} sm:max-w-[14rem]"><option value="me" ${tsv.who === "me" ? "selected" : ""}>Meus lançamentos</option><option value="all" ${tsv.who === "all" ? "selected" : ""}>Toda a equipe</option>${tsv.people.map((p) => `<option value="${esc(p.id)}" ${tsv.who === p.id ? "selected" : ""}>${esc(p.full_name || "—")}</option>`).join("")}</select>`
      : "";
    const showUser = tsv.who !== "me";
    const shown = tsv.rows.filter((r) => (!tsv.fType || r.type_id === tsv.fType) && (!tsv.fStatus || r.status === tsv.fStatus));
    const cols = 7 + (showUser ? 1 : 0) + (showMoney ? 1 : 0);
    const body = shown.length
      ? shown.map((r) => {
          const p = tsv.procs.get(r.process_id);
          const client = r.process_id ? p?.client_name || "—" : r.context_label || "—";
          const proc = r.process_id ? p?.title || "—" : "Sem processo (avulso)";
          return `<tr class="border-t border-slate-100 align-top cursor-pointer hover:bg-slate-50" data-tsv-edit="${r.id}" title="Abrir este lançamento">
            <td class="py-2 pr-3 whitespace-nowrap text-brand-slate">${esc(formatDateBR(r.work_date))}</td>
            <td class="py-2 pr-3 text-brand-navy">${esc(clip(client, 40))}</td>
            <td class="py-2 pr-3"><span class="font-medium text-brand-navy">${esc(clip(proc, 70))}</span></td>
            <td class="py-2 pr-3 text-brand-slate">${r.kind ? `<span class="block text-xs">${esc(r.kind)}</span>` : ""}${esc(clip(r.description, 140))}</td>
            <td class="py-2 pr-3">${tsTypeChip(r.type_id)}</td>
            ${showUser ? `<td class="py-2 pr-3 whitespace-nowrap text-brand-slate">${esc(nameOf(r.user_id))}</td>` : ""}
            <td class="py-2 pr-3 text-right whitespace-nowrap font-medium text-brand-navy">${esc(fmtMin(r.minutes))}</td>
            <td class="py-2 ${showMoney ? "pr-3" : ""}">${tsStatusChip(r.status)}</td>
            ${showMoney ? `<td class="py-2 text-right whitespace-nowrap text-brand-slate">${esc(money(r.amount))}</td>` : ""}</tr>`;
        }).join("")
      : `<tr><td colspan="${cols}" class="py-6 text-center text-brand-slate">Nenhum lançamento ${tsv.rows.length ? "com esses filtros" : "neste mês"}.</td></tr>`;
    const typeSel = `<select id="tsv-type" class="${INPUT} sm:max-w-[14rem]" aria-label="Filtrar por tipo"><option value="">Todos os tipos</option>${tsRef.types.map((t) => `<option value="${esc(t.id)}" ${tsv.fType === t.id ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select>`;
    const statusSel = `<select id="tsv-status" class="${INPUT} sm:max-w-[12rem]" aria-label="Filtrar por situação"><option value="">Todas as situações</option>${Object.entries(TS_STATUS).map(([k, l]) => `<option value="${k}" ${tsv.fStatus === k ? "selected" : ""}>${l}</option>`).join("")}</select>`;
    return `
      <div class="flex flex-wrap items-center gap-2 mb-4">
        <button type="button" data-tsv-month="-1" class="px-3 py-1.5 text-sm rounded-full border border-slate-200 bg-white hover:bg-slate-100" aria-label="Mês anterior">‹</button>
        <span class="font-heading font-semibold text-brand-navy min-w-[9rem] text-center">${MONTH_NAMES[tsv.m]} ${tsv.y}</span>
        <button type="button" data-tsv-month="1" class="px-3 py-1.5 text-sm rounded-full border border-slate-200 bg-white hover:bg-slate-100" aria-label="Próximo mês">›</button>
        ${tsViewToggle()}
        ${whoSel}
        <button type="button" data-tsv-add="1" class="btn-primary sm:ml-auto">+ Lançar horas</button>
      </div>
      <div class="grid grid-cols-2 ${showMoney ? "sm:grid-cols-3 max-w-2xl" : "max-w-md"} gap-3 mb-4">
        <div class="stat-card"><p class="stat-label">Total do mês</p><p class="stat-value">${esc(fmtMin(total))}</p><p class="stat-sub">${tsv.rows.length} lançamento(s) · ${esc(fmtMin(billableMin))} cobráveis</p></div>
        <div class="stat-card"><p class="stat-label">Dias com horas</p><p class="stat-value">${days}</p><p class="stat-sub">${days ? esc(fmtMin(Math.round(total / days))) + " por dia" : "—"}</p></div>
        ${showMoney ? `<div class="stat-card"><p class="stat-label">Valor lançado</p><p class="stat-value">${esc(money(amount))}</p><p class="stat-sub">tempo × valor da hora</p></div>` : ""}
      </div>
      ${tsGoalHtml()}
      <div class="flex flex-wrap items-center gap-2 mb-2">${typeSel}${statusSel}<span class="text-xs text-brand-slate">${shown.length === tsv.rows.length ? `${tsv.rows.length} lançamento(s)` : `${shown.length} de ${tsv.rows.length} lançamento(s)`}</span></div>
      <div class="card overflow-x-auto">
        <table class="w-full min-w-[880px] text-sm text-left"><thead><tr class="text-xs uppercase text-brand-mist"><th class="pb-2 pr-3">Data</th><th class="pb-2 pr-3">Cliente</th><th class="pb-2 pr-3">Processo ou caso</th><th class="pb-2 pr-3">Descrição</th><th class="pb-2 pr-3">Tipo</th>${showUser ? `<th class="pb-2 pr-3">Quem</th>` : ""}<th class="pb-2 pr-3 text-right">Tempo</th><th class="pb-2 ${showMoney ? "pr-3" : ""}">Situação</th>${showMoney ? `<th class="pb-2 text-right">Valor</th>` : ""}</tr></thead>
        <tbody>${body}</tbody></table>
      </div>`;
  }

  async function renderTimesheet() {
    const root = $("ts-root");
    if (!root) return;
    if (!tsv.wired) {
      wirePicker();
      root.addEventListener("click", (e) => {
        const t = e.target;
        const mo = t.closest("[data-tsv-month]");
        if (mo) {
          const d = new Date(tsv.y, tsv.m + Number(mo.dataset.tsvMonth), 1);
          tsv.y = d.getFullYear(); tsv.m = d.getMonth();
          return void refreshTimesheet();
        }
        const vw = t.closest("[data-tsv-view]");
        if (vw) { tsv.view = vw.dataset.tsvView; tsv.fech.confirm = null; return void refreshTimesheet(); }
        const fat = t.closest("[data-tsv-fat]");
        if (fat) {
          const ci = Number(fat.dataset.tsvFat);
          const cf = { i: ci, kind: "fat", fin: null };
          tsv.fech.confirm = cf;
          root.innerHTML = timesheetPageHtml();
          // Confere no Financeiro se já existe a linha do cliente naquele mês, para mostrar o que vai acontecer.
          finRevPlan(tsv.fech.groups[ci]).then((plan) => { cf.fin = plan; }).catch((err) => { cf.fin = { error: err.message || String(err) }; }).finally(() => { if (tsv.fech.confirm === cf) root.innerHTML = timesheetPageHtml(); });
          return;
        }
        const unf = t.closest("[data-tsv-unfat]");
        if (unf) { tsv.fech.confirm = { i: Number(unf.dataset.tsvUnfat), kind: "unfat" }; return void (root.innerHTML = timesheetPageHtml()); }
        const had = t.closest("[data-tsv-hadd]");
        if (had) return void tsHourlySet(Number(had.dataset.tsvHadd), true);
        const hdl = t.closest("[data-tsv-hdel]");
        if (hdl) return void tsHourlySet(Number(hdl.dataset.tsvHdel), false);
        const okb = t.closest("[data-tsv-ok]");
        if (okb) return void tsFechAct(Number(okb.dataset.tsvOk), tsv.fech.confirm?.kind === "unfat" ? "unfat" : "fat");
        if (t.closest("[data-tsv-cancel]")) { tsv.fech.confirm = null; return void (root.innerHTML = timesheetPageHtml()); }
        if (t.closest("[data-tsv-add]")) return void openTsModal();
        const ed = t.closest("[data-tsv-edit]");
        if (ed) {
          const row = tsv.rows.find((r) => r.id === Number(ed.dataset.tsvEdit));
          if (row) openTsModal({ edit: row });
          return;
        }
        const op = t.closest("[data-tsv-open]");
        if (op) openFromHome(Number(op.dataset.tsvOpen), "ts", null, "timesheet");
      });
      root.addEventListener("change", (e) => {
        if (e.target.dataset && e.target.dataset.tsvContract) tsSetContractFolder(e.target.dataset.tsvContract, e.target.value);
        else if (e.target.id === "tsv-who") { tsv.who = e.target.value; refreshTimesheet(); }
        else if (e.target.id === "tsv-type") { tsv.fType = e.target.value; root.innerHTML = timesheetPageHtml(); }
        else if (e.target.id === "tsv-status") { tsv.fStatus = e.target.value; root.innerHTML = timesheetPageHtml(); }
      });
      tsv.wired = true;
    }
    root.innerHTML = `<p class="text-sm text-brand-slate">Carregando…</p>`;
    await refreshTimesheet();
  }

  async function refreshTimesheet() {
    const root = $("ts-root");
    try {
      await loadTimesheetMonth();
      if (tsv.view === "fech" && isAdmin()) await loadFech();
      root.innerHTML = timesheetPageHtml();
    } catch (e) {
      root.innerHTML = `<p class="text-sm text-rose-700">Não foi possível carregar o timesheet: ${esc(e.message || e)}</p>`;
    }
  }

  // --------------------------------------------------------------------------
  // Agenda: visões em lista, por dia, por semana e por mês, com os filtros do Astrea
  // --------------------------------------------------------------------------

  const AG_COLS = "id,process_id,kind,title,due_date,due_time,end_date,end_time,status,priority,alert_days,location,notes,responsible_id,participants,created_by,tags,responsible_label,context_label,completed_at,completed_by,kanban_column_id,reviewer_id,executor_id,following_id,series_id";
  const AG_STATUS = { open: "Em aberto", done: "Concluídas", cancel: "Canceladas", all: "Todas" };
  const AG_ATTRIB = { resp: "Responsáveis", env: "Envolvidos", criou: "Quem criou" };
  const AG_PERIOD = { next30: "Atrasadas e próximos 30 dias", today: "Hoje", week: "Esta semana", month: "Este mês", all: "Todas as datas", custom: "Escolher datas…" };
  const AG_VIEWS = { list: "Em lista", day: "Por dia", week: "Por semana", month: "Por mês" };
  const ag = {
    view: "month", anchor: todayISO(), attrib: "resp", people: undefined, kinds: new Set(), status: "open", tag: "", q: "",
    period: "next30", from: "", to: "", acts: [], procs: new Map(), summary: null, sumOpen: null, sumActs: [], sumLoaded: false, sumShown: 50, selDay: null, loaded: false, token: 0, wired: false, pop: null, shown: 150,
  };

  async function ensurePeople() {
    if (st.peopleAll.length) return;
    const { data, error } = await sb.from("profiles").select("id,full_name,left_at").order("full_name");
    if (error) throw error;
    setPeople(data);
  }

  const isoAdd = (iso, n) => { const d = new Date(iso + "T00:00:00"); d.setDate(d.getDate() + n); return toISODate(d); };
  const mondayOf = (iso) => toISODate(getMondayOfWeek(new Date(iso + "T00:00:00")));
  const sundayOf = (iso) => isoAdd(iso, -new Date(iso + "T00:00:00").getDay());
  const monthStart = (iso) => iso.slice(0, 8) + "01";
  const monthEnd = (iso) => toISODate(new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0));
  const actLast = (a) => (a.end_date && a.end_date > a.due_date ? a.end_date : a.due_date);
  const longDate = (iso) => new Date(iso + "T00:00:00").toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

  function agPeopleSet() {
    if (ag.people === undefined) ag.people = new Set(currentUser?.id ? [currentUser.id] : []);
    return ag.people;
  }

  function agRange() {
    const t = todayISO();
    if (ag.view === "day") return [ag.anchor, ag.anchor];
    if (ag.view === "week") { const m = mondayOf(ag.anchor); return [m, isoAdd(m, 6)]; }
    if (ag.view === "month") return [sundayOf(monthStart(ag.anchor)), isoAdd(sundayOf(monthEnd(ag.anchor)), 6)];
    switch (ag.period) {
      case "today": return [t, t];
      case "week": { const m = mondayOf(t); return [m, isoAdd(m, 6)]; }
      case "month": return [monthStart(t), monthEnd(t)];
      case "all": return [null, null];
      case "custom": return [ag.from || null, ag.to || null];
      default: return [ag.status === "open" ? null : isoAdd(t, -30), isoAdd(t, 30)];
    }
  }

  async function agLoad() {
    const [from, to] = agRange();
    const acts = await fetchAll(() => {
      let q = db.from("process_activities").select(AG_COLS);
      if (ag.status === "open") q = q.or(OPEN_OR_DONE_TODAY());
      else if (ag.status === "done") q = q.eq("status", "concluida");
      else if (ag.status === "cancel") q = q.eq("status", "cancelada");
      if (to) q = q.lte("due_date", to);
      if (from) q = q.or(`due_date.gte.${from},end_date.gte.${from}`);
      return q.order("due_date").order("id");
    });
    const missing = [...new Set(acts.map((a) => a.process_id).filter((id) => id != null && !ag.procs.has(id)))];
    if (missing.length) (await procTitles(missing)).forEach((p, id) => ag.procs.set(id, p));
    ag.acts = acts;
    ag.loaded = true;
  }

  async function agLoadSummary() {
    const t = todayISO();
    const open = ["a_fazer", "em_andamento"];
    const cnt = async (q) => { const r = await q; if (r.error) throw r.error; return r.count || 0; };
    const base = () => db.from("process_activities").select("id", { count: "exact", head: true });
    const [done, today, late] = await Promise.all([
      cnt(base().eq("status", "concluida").gte("completed_at", new Date(t + "T00:00:00").toISOString())),
      cnt(base().in("status", open).eq("due_date", t)),
      cnt(base().in("status", open).lt("due_date", t)),
    ]);
    ag.summary = { done, today, late };
  }

  async function agLoadSumList() {
    const kind = ag.sumOpen;
    if (!kind) return;
    const t = todayISO();
    const acts = await fetchAll(() => {
      let q = db.from("process_activities").select(AG_COLS);
      if (kind === "done") q = q.eq("status", "concluida").gte("completed_at", midnightDate().toISOString());
      else if (kind === "today") q = q.in("status", OPEN_ST).eq("due_date", t);
      else q = q.in("status", OPEN_ST).lt("due_date", t);
      return q.order("due_date").order("id");
    });
    const missing = [...new Set(acts.map((a) => a.process_id).filter((id) => id != null && !ag.procs.has(id)))];
    if (missing.length) (await procTitles(missing)).forEach((p, id) => ag.procs.set(id, p));
    if (ag.sumOpen === kind) { ag.sumActs = acts.sort(actCmp); ag.sumLoaded = true; }
  }

  async function agToggleSum(kind) {
    ag.sumOpen = ag.sumOpen === kind ? null : kind;
    ag.sumActs = [];
    ag.sumLoaded = false;
    ag.sumShown = 50;
    agPaintSummary();
    if (!ag.sumOpen) return;
    const k = ag.sumOpen;
    try { await agLoadSumList(); } catch (e) { if (ag.sumOpen === k) { ag.sumLoaded = true; ag.sumError = e.message || String(e); } }
    if (ag.sumOpen === k) agPaintSummary();
  }

  function agFind(id) { return ag.acts.find((x) => x.id === id) || ag.sumActs.find((x) => x.id === id); }

  function agFiltered() {
    agPeopleSet();
    const sel = ag.people; // null = todo o escritório
    const words = norm(ag.q).split(/\s+/).filter(Boolean);
    const out = ag.acts.filter((a) => {
      if (ag.kinds.size && !ag.kinds.has(a.kind)) return false;
      if (ag.tag && !(a.tags || []).includes(ag.tag)) return false;
      if (sel) {
        let ok;
        if (ag.attrib === "resp") ok = (a.responsible_id ? sel.has(a.responsible_id) : sel.has("none")) || (!!a.following_id && sel.has(a.following_id));
        else if (ag.attrib === "env") ok = (a.participants || []).length ? a.participants.some((id) => sel.has(id)) : sel.has("none");
        else ok = a.created_by ? sel.has(a.created_by) : sel.has("none");
        if (!ok) return false;
      }
      if (words.length) {
        const p = ag.procs.get(a.process_id);
        const hay = norm(`${a.title} ${p?.title || ""} ${p?.cnj_number || ""} ${a.context_label || ""} ${a.responsible_label || ""} ${(a.tags || []).join(" ")}`);
        if (!words.every((w) => hay.includes(w))) return false;
      }
      return true;
    });
    return out.sort(actCmp);
  }

  function agAvatars(a) {
    const uniq = [...new Set([a.responsible_id, a.following_id, ...(a.participants || [])].filter(Boolean))];
    const av = uniq.slice(0, 3).map((id, i) => `<span class="ag-av ${i === 0 && id === a.responsible_id ? "is-resp" : ""}" title="${esc(personName(id) || "—")}${id === a.responsible_id ? " (responsável)" : id === a.following_id ? " (acompanhando)" : ""}">${esc(initials(personName(id)) || "?")}</span>`).join("");
    const more = uniq.length > 3 ? `<span class="ag-av">+${uniq.length - 3}</span>` : "";
    const lab = !a.responsible_id && a.responsible_label ? `<span class="text-xs text-brand-slate">${esc(a.responsible_label)}</span>` : "";
    return av + more + lab;
  }

  function agRow(a, compact) {
    const p = ag.procs.get(a.process_id);
    const sub = p ? `${p.title || "Sem título"}${p.cnj_number ? " · " + p.cnj_number : ""}` : a.context_label || "Sem processo";
    const done = a.status === "concluida";
    const canc = a.status === "cancelada";
    const t = timeOf(a);
    const when = t ? t + (a.end_time ? "–" + String(a.end_time).slice(0, 5) : "") : "";
    const span = a.end_date && a.end_date > a.due_date ? `até ${shortDate(a.end_date)}` : "";
    const prio = a.priority ? `<span class="ag-prio ag-prio-${a.priority}">${esc(PRIORITIES[a.priority] || a.priority)}</span>` : "";
    const tags = (a.tags || []).slice(0, 3).map((x) => `<span class="ag-tag">${esc(x)}</span>`).join("");
    return `<li class="ag-row ${compact ? "is-compact" : ""} ${done || canc ? "is-done" : ""}" data-ag-open="${a.id}">
      <button type="button" data-ag-done="${a.id}" class="md-ck ${done ? "is-checked" : ""}" ${canc ? "disabled" : ""} aria-label="${done ? "Reabrir" : "Marcar como concluída"}" title="${canc ? "Cancelada" : done ? "Concluída. Clique para reabrir" : "Marcar como concluída"}"></button>
      <div class="min-w-0">
        <p class="text-sm font-medium text-brand-navy">${actBadge(a.kind)} <span class="${canc || done ? "line-through" : ""}">${esc(a.title)}</span>${canc ? ` <span class="ag-tag">Cancelada</span>` : ""}${done ? ` <span class="ag-tag ag-tag-done">Concluída</span>` : ""}</p>
        <p class="text-xs text-brand-slate truncate">${esc(sub)} ${tags}</p>
      </div>
      <div class="ag-meta">
        <span class="text-xs text-brand-slate whitespace-nowrap">${esc([when, span].filter(Boolean).join(" · "))}</span>
        ${prio}
        <span class="ag-avs">${agAvatars(a)}</span>
      </div>
    </li>`;
  }

  function dayHeading(iso) {
    const d = daysUntil(iso);
    const base = `${WEEKDAYS[new Date(iso + "T00:00:00").getDay()]}, ${formatDateBR(iso)}`;
    return d === 0 ? `Hoje · ${base}` : d === 1 ? `Amanhã · ${base}` : d === -1 ? `Ontem · ${base}` : base;
  }

  function agListHtml(acts, opts) {
    if (!acts.length) return `<div class="card py-8 text-center text-sm text-brand-slate">Nenhuma atividade com estes filtros.</div>`;
    const t = todayISO();
    const groups = [];
    const lateOn = ag.status === "open" && !opts?.single;
    // Concluídas hoje (de qualquer data) ficam juntas no fim da lista, riscadas.
    const doneAll = lateOn ? acts.filter((a) => !isOpenSt(a)) : [];
    const live = lateOn ? acts.filter(isOpenSt) : acts;
    const late = lateOn ? live.filter((a) => a.due_date < t) : [];
    if (late.length) groups.push({ head: `Atrasadas (${late.length})`, tone: "text-rose-700", items: late });
    const rest = lateOn ? live.filter((a) => a.due_date >= t) : acts;
    const byDay = new Map();
    rest.forEach((a) => { if (!byDay.has(a.due_date)) byDay.set(a.due_date, []); byDay.get(a.due_date).push(a); });
    byDay.forEach((items, d) => groups.push({ head: dayHeading(d), tone: d === t ? "text-amber-700" : "text-brand-navy", items, hideHead: opts?.single }));
    if (doneAll.length) groups.push({ head: `Concluídas hoje (${doneAll.length})`, tone: "text-emerald-700", items: doneAll });
    let left = ag.shown;
    let cut = false;
    const html = groups.map((g) => {
      if (left <= 0) { cut = true; return ""; }
      const items = g.items.slice(0, left);
      if (items.length < g.items.length) cut = true;
      left -= items.length;
      return `<div class="card mb-3">${g.hideHead ? "" : `<h3 class="text-xs font-semibold uppercase tracking-wide ${g.tone} mb-1">${esc(g.head)}</h3>`}<ul>${items.map(agRow).join("")}</ul></div>`;
    }).join("");
    return html + (cut ? `<div class="text-center"><button type="button" data-ag-more="1" class="px-4 py-2 text-sm rounded-full border border-slate-200 bg-white hover:bg-slate-100">Mostrar mais</button></div>` : "");
  }

  function agWho(a) {
    if (a.responsible_id) return initials(personName(a.responsible_id));
    return a.responsible_label ? String(a.responsible_label).trim().slice(0, 2).toUpperCase() : "";
  }

  function agChip(a) {
    const t = timeOf(a);
    const who = agWho(a);
    const closed = a.status === "concluida" || a.status === "cancelada";
    // <div> em vez de <button>: alguns navegadores não deixam arrastar botões.
    return `<div role="button" tabindex="0" data-ag-open="${a.id}" ${closed ? "" : `draggable="true" data-ag-drag="${a.id}"`} class="ag-chip ag-k-${a.kind} ${closed ? "is-done" : ""}" title="${esc(a.title)}${closed ? "" : " (segure e arraste para outro dia)"}">${t ? `<b>${esc(t)}</b> ` : ""}<span>${who ? esc(who) + " - " : ""}${esc(clip(a.title, 70))}</span></div>`;
  }

  // Linha do painel do dia: mostra a atividade inteira (título, processo, responsável, observação e etiquetas).
  function agRowFull(a) {
    const p = ag.procs.get(a.process_id);
    const done = a.status === "concluida";
    const canc = a.status === "cancelada";
    const t = timeOf(a);
    const when = t ? t + (a.end_time ? "–" + String(a.end_time).slice(0, 5) : "") : "Dia todo";
    const span = a.end_date && a.end_date > a.due_date ? ` · até ${shortDate(a.end_date)}` : "";
    const proc = p ? `${p.title || "Sem título"}${p.cnj_number ? " · " + p.cnj_number : ""}` : a.context_label || "Sem processo";
    const resp = a.responsible_id ? personName(a.responsible_id) : a.responsible_label || "";
    const others = (a.participants || []).filter((id) => id && id !== a.responsible_id).map((id) => personName(id)).filter(Boolean);
    const who = [resp ? `Responsável: ${resp}` : "", others.length ? `Envolvidos: ${others.join(", ")}` : ""].filter(Boolean).join(" · ");
    const prio = a.priority ? `<span class="ag-prio ag-prio-${a.priority}">${esc(PRIORITIES[a.priority] || a.priority)}</span>` : "";
    const tags = (a.tags || []).map((x) => `<span class="ag-tag">${esc(x)}</span>`).join(" ");
    return `<li class="ag-row ag-full ${done || canc ? "is-done" : ""}" data-ag-open="${a.id}" ${done || canc ? "" : `draggable="true" data-ag-drag="${a.id}" title="Segure e arraste para outro dia do calendário"`}>
      <button type="button" data-ag-done="${a.id}" class="md-ck ${done ? "is-checked" : ""}" ${canc ? "disabled" : ""} aria-label="${done ? "Reabrir" : "Marcar como concluída"}" title="${canc ? "Cancelada" : done ? "Concluída. Clique para reabrir" : "Marcar como concluída"}"></button>
      <div class="min-w-0">
        <p class="text-xs text-brand-slate">${actBadge(a.kind)} ${esc(when + span)} ${prio}${canc ? ` <span class="ag-tag">Cancelada</span>` : ""}${done ? ` <span class="ag-tag ag-tag-done">Concluída</span>` : ""}</p>
        <p class="ag-full-title text-sm font-medium text-brand-navy ${canc || done ? "line-through" : ""}">${esc(a.title)}</p>
        <p class="ag-full-sub text-xs text-brand-slate">${esc(proc)}</p>
        ${who ? `<p class="text-xs text-brand-slate mt-0.5">${esc(who)}</p>` : ""}
        ${a.notes ? `<p class="ag-full-notes text-xs text-brand-navy mt-1">${esc(a.notes)}</p>` : ""}
        ${tags ? `<p class="mt-1">${tags}</p>` : ""}
      </div>
    </li>`;
  }

  const onDay = (a, d) => a.due_date <= d && actLast(a) >= d;

  function agWeekHtml(acts) {
    const [from] = agRange();
    const t = todayISO();
    const cols = Array.from({ length: 7 }, (_, i) => isoAdd(from, i)).map((d) => {
      const dt = new Date(d + "T00:00:00");
      const list = acts.filter((a) => onDay(a, d)).sort(dayCmp);
      return `<div class="ag-col ${d === t ? "is-today" : ""} ${d === ag.selDay ? "is-sel" : ""}" data-ag-day="${d}">
        <div class="ag-colhead"><button type="button" data-ag-day="${d}" class="ag-dayno"><small>${WEEKDAYS[dt.getDay()]}</small>${dt.getDate()}</button><button type="button" data-ag-new-day="${d}" class="ag-plus" title="Nova atividade neste dia" aria-label="Nova atividade neste dia">+</button></div>
        <div class="ag-chips">${list.length ? list.map(agChip).join("") : `<span class="ag-empty">—</span>`}</div></div>`;
    }).join("");
    return `<div class="ag-week">${cols}</div>`;
  }

  function agMonthHtml(acts) {
    const [from, to] = agRange();
    const t = todayISO();
    const cur = ag.anchor.slice(0, 7);
    const head = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"].map((w) => `<div class="ag-wd">${w}</div>`).join("");
    let cells = "";
    for (let d = from; d <= to; d = isoAdd(d, 1)) {
      const list = acts.filter((a) => onDay(a, d)).sort(dayCmp);
      const shownList = list.slice(0, 4);
      const more = list.length - shownList.length;
      cells += `<div class="ag-cell ${d.slice(0, 7) !== cur ? "is-out" : ""} ${d === t ? "is-today" : ""} ${d === ag.selDay ? "is-sel" : ""}" data-ag-day="${d}">
        <button type="button" data-ag-day="${d}" class="ag-num">${Number(d.slice(8))}</button>
        ${shownList.map(agChip).join("")}
        ${more > 0 ? `<button type="button" data-ag-day="${d}" class="ag-more">mais ${more}</button>` : ""}</div>`;
    }
    return `<div class="ag-month">${head}${cells}</div>`;
  }

  function agNavLabel() {
    if (ag.view === "day") { const s = longDate(ag.anchor); return s.charAt(0).toUpperCase() + s.slice(1); }
    if (ag.view === "week") {
      const [a, b] = agRange();
      return `${formatDateBR(a).slice(0, 5)} a ${formatDateBR(b)}`;
    }
    return `${MONTH_NAMES[Number(ag.anchor.slice(5, 7)) - 1]} ${ag.anchor.slice(0, 4)}`;
  }

  function agPeopleLabel() {
    const sel = agPeopleSet();
    const all = ag.people === null;
    let txt;
    if (all) txt = "Todos";
    else if (sel.size === 1 && sel.has(currentUser?.id)) txt = "Eu";
    else if (sel.size === 1) { const id = [...sel][0]; txt = id === "none" ? "Sem responsável" : personName(id) || "1 pessoa"; }
    else if (!sel.size) txt = "Ninguém";
    else txt = `${sel.size} pessoas`;
    return `${AG_ATTRIB[ag.attrib]}: ${txt}`;
  }

  function agTypeLabel() {
    const k = ag.kinds.size ? (ag.kinds.size === 1 ? ACT_KINDS[[...ag.kinds][0]].label : `${ag.kinds.size} tipos`) : "Todos os tipos";
    return `${k} · ${AG_STATUS[ag.status]}`;
  }

  function agToolbarHtml() {
    const sel = agPeopleSet();
    const all = ag.people === null;
    const views = Object.entries(AG_VIEWS).map(([k, l]) => `<button type="button" data-ag-view="${k}" class="md-chip ${ag.view === k ? "is-on" : ""}">${l}</button>`).join("");
    const kinds = [["prazo", "+ Prazo"], ["audiencia", "+ Audiência"], ["evento", "+ Evento"], ["tarefa", "+ Tarefa"]]
      .map(([k, l]) => `<button type="button" data-ag-new="${k}" class="block w-full text-left px-3 py-2 text-sm hover:bg-slate-100 rounded">${l.slice(2)}</button>`).join("");
    const newBtn = `<details class="relative" id="ag-new-menu"><summary class="btn-primary cursor-pointer list-none select-none">+ Nova atividade</summary><div class="absolute right-0 mt-1 w-44 bg-white border border-slate-200 rounded-lg shadow-lg p-1 z-30">${kinds}</div></details>`;
    const people = [...st.people.map((p) => [p.id, p.full_name || "—"]), ["none", "Sem responsável (contencioso)"]];
    const peopleHtml = people.map(([id, name]) => `<label class="flex items-center gap-2 text-sm text-brand-navy py-0.5"><input type="checkbox" data-ag-person="${esc(id)}" ${all || sel.has(id) ? "checked" : ""} />${esc(name)}</label>`).join("");
    const respPop = ag.pop === "resp" ? `<div class="ag-pop">
        <p class="text-xs text-brand-slate mb-1">Mostrar atividades por</p>
        <div class="flex flex-wrap gap-x-3 mb-2">${Object.entries(AG_ATTRIB).map(([k, l]) => `<label class="text-sm text-brand-navy flex items-center gap-1"><input type="radio" name="ag-attrib" data-ag-attrib="${k}" ${ag.attrib === k ? "checked" : ""} />${l}</label>`).join("")}</div>
        <div class="flex gap-2 mb-2"><button type="button" data-ag-people="me" class="md-chip">Só eu</button><button type="button" data-ag-people="all" class="md-chip">Marcar todos</button><button type="button" data-ag-people="none" class="md-chip">Desmarcar todos</button></div>
        <div class="max-h-56 overflow-y-auto border-t border-slate-100 pt-2">${peopleHtml}</div></div>` : "";
    const typePop = ag.pop === "type" ? `<div class="ag-pop">
        <p class="text-xs text-brand-slate mb-1">Tipo</p>
        ${Object.entries(ACT_KINDS).map(([k, v]) => `<label class="flex items-center gap-2 text-sm text-brand-navy py-0.5"><input type="checkbox" data-ag-kind="${k}" ${!ag.kinds.size || ag.kinds.has(k) ? "checked" : ""} />${v.label}</label>`).join("")}
        <p class="text-xs text-brand-slate mt-3 mb-1">Situação</p>
        ${Object.entries(AG_STATUS).map(([k, l]) => `<label class="flex items-center gap-2 text-sm text-brand-navy py-0.5"><input type="radio" name="ag-status" data-ag-status="${k}" ${ag.status === k ? "checked" : ""} />${l}</label>`).join("")}</div>` : "";
    const tags = [...new Set(ag.acts.flatMap((a) => a.tags || []))].sort((a, b) => a.localeCompare(b, "pt-BR"));
    const tagSel = tags.length || ag.tag ? `<select id="ag-tag" class="${INPUT} sm:max-w-[13rem]" aria-label="Etiqueta"><option value="">Todas as etiquetas</option>${(tags.includes(ag.tag) || !ag.tag ? tags : [...tags, ag.tag]).map((x) => `<option value="${esc(x)}" ${ag.tag === x ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>` : "";
    const when = ag.view === "list"
      ? `<select id="ag-period" class="${INPUT} sm:max-w-[16rem]" aria-label="Período">${Object.entries(AG_PERIOD).map(([k, l]) => `<option value="${k}" ${ag.period === k ? "selected" : ""}>${l}</option>`).join("")}</select>${ag.period === "custom" ? `<input id="ag-from" type="date" value="${esc(ag.from)}" class="${INPUT} sm:max-w-[10rem]" aria-label="De" /><input id="ag-to" type="date" value="${esc(ag.to)}" class="${INPUT} sm:max-w-[10rem]" aria-label="Até" />` : ""}`
      : `<div class="flex items-center gap-1"><button type="button" data-ag-nav="-1" class="px-3 py-1.5 text-sm rounded-full border border-slate-200 bg-white hover:bg-slate-100" aria-label="Anterior">‹</button><button type="button" data-ag-nav="0" class="px-3 py-1.5 text-sm rounded-full border border-slate-200 bg-white hover:bg-slate-100">Hoje</button><button type="button" data-ag-nav="1" class="px-3 py-1.5 text-sm rounded-full border border-slate-200 bg-white hover:bg-slate-100" aria-label="Próximo">›</button></div><span class="font-heading font-semibold text-brand-navy">${esc(agNavLabel())}</span>`;
    return `
      <div class="flex flex-wrap items-center justify-between gap-2 mb-3"><div class="flex flex-wrap gap-1">${views}</div>${newBtn}</div>
      <div class="flex flex-wrap items-center gap-2 mb-3">
        <div class="relative ag-pop-wrap"><button type="button" data-ag-pop="resp" class="ag-filter ${ag.pop === "resp" ? "is-on" : ""}">${esc(agPeopleLabel())} <span aria-hidden="true">▾</span></button>${respPop}</div>
        <div class="relative ag-pop-wrap"><button type="button" data-ag-pop="type" class="ag-filter ${ag.pop === "type" ? "is-on" : ""}">${esc(agTypeLabel())} <span aria-hidden="true">▾</span></button>${typePop}</div>
        ${tagSel}
        <input id="ag-q" type="search" value="${esc(ag.q)}" placeholder="Buscar atividade, processo ou etiqueta" class="${INPUT} sm:max-w-[16rem]" autocomplete="off" />
      </div>
      <div class="flex flex-wrap items-center gap-2 mb-4">${when}</div>`;
  }

  function agSummaryHtml() {
    const s = ag.summary;
    const v = (n) => (s ? n : "—");
    const box = (k, label, n, extra) => `<button type="button" data-ag-sum="${k}" class="stat-card ag-sumbox text-left ${extra || ""} ${ag.sumOpen === k ? "is-open" : ""}" aria-expanded="${ag.sumOpen === k}"><p class="stat-label">${label}</p><p class="stat-value">${v(n)}</p><p class="stat-sub">${ag.sumOpen === k ? "clique para fechar" : "clique para ver"}</p></button>`;
    const titles = { done: "Concluídas hoje", today: "A concluir hoje", late: "Atrasadas" };
    let panel = "";
    if (ag.sumOpen) {
      let inner;
      if (!ag.sumLoaded) inner = `<p class="text-sm text-brand-slate py-3">Carregando…</p>`;
      else if (ag.sumError) inner = `<p class="text-sm text-rose-700 py-3">Não foi possível carregar: ${esc(ag.sumError)}</p>`;
      else if (!ag.sumActs.length) inner = `<p class="text-sm text-brand-slate py-3">Nada por aqui.</p>`;
      else {
        const shown = ag.sumActs.slice(0, ag.sumShown);
        inner = `<ul>${shown.map(agRow).join("")}</ul>${ag.sumActs.length > shown.length ? `<div class="text-center pt-2"><button type="button" data-ag-summore="1" class="px-4 py-2 text-sm rounded-full border border-slate-200 bg-white hover:bg-slate-100">Mostrar mais (${ag.sumActs.length - shown.length})</button></div>` : ""}`;
      }
      panel = `<div class="card mb-5"><div class="flex items-center justify-between mb-1"><h3 class="font-heading text-sm font-semibold text-brand-navy">${titles[ag.sumOpen]} no escritório${ag.sumLoaded && !ag.sumError ? ` (${ag.sumActs.length})` : ""}</h3><button type="button" data-ag-sum="${ag.sumOpen}" class="text-xs text-brand-slate underline">Fechar</button></div>${inner}</div>`;
    }
    return `<p class="text-xs font-semibold uppercase tracking-wide text-brand-mist mb-2">Atividades do escritório</p>
      <div class="grid grid-cols-3 gap-3 ${ag.sumOpen ? "mb-3" : "mb-5"}">
        ${box("done", "Concluídas hoje", s?.done)}
        ${box("today", "A concluir hoje", s?.today)}
        ${box("late", "Atrasadas", s?.late, s?.late ? "md-late" : "")}
      </div>${panel}`;
  }

  // Painel ao lado: o que há no dia clicado, sem sair da semana ou do mês.
  function agDayPanelHtml(acts) {
    const d = ag.selDay;
    if (!d) return `<aside class="card text-sm text-brand-slate">Clique num dia para ver o que há nele.</aside>`;
    const list = acts.filter((a) => onDay(a, d)).sort(dayCmp);
    const long = longDate(d);
    return `<aside class="card">
      <div class="flex items-start justify-between gap-2 mb-2">
        <div><p class="text-xs uppercase tracking-wide text-brand-mist">${esc(d === todayISO() ? "Hoje" : WEEKDAYS[new Date(d + "T00:00:00").getDay()])}</p>
        <h3 class="font-heading font-semibold text-brand-navy">${esc(long.charAt(0).toUpperCase() + long.slice(1))}</h3></div>
        <button type="button" data-ag-new-day="${d}" class="btn-primary !px-3 !py-1.5 text-xs whitespace-nowrap">+ Nova</button>
      </div>
      ${list.length ? `<ul>${list.map(agRowFull).join("")}</ul>` : `<p class="text-sm text-brand-slate py-4 text-center">Nada neste dia.</p>`}
    </aside>`;
  }

  // O dia selecionado precisa estar dentro do período mostrado; senão volta para hoje (ou o primeiro dia).
  function agEnsureSel() {
    const [from, to] = agRange();
    if (ag.selDay && ag.selDay >= from && ag.selDay <= to) return;
    const t = todayISO();
    ag.selDay = t >= from && t <= to ? t : ag.view === "month" ? monthStart(ag.anchor) : from;
  }

  function agBodyHtml() {
    if (!ag.loaded) return `<p class="text-sm text-brand-slate">Carregando…</p>`;
    const acts = agFiltered();
    const count = `<p class="text-xs text-brand-slate mb-2">${acts.length} ${acts.length === 1 ? "atividade" : "atividades"}</p>`;
    if (ag.view === "week" || ag.view === "month") {
      agEnsureSel();
      return count + `<div class="grid lg:grid-cols-[minmax(0,1fr)_24rem] gap-4 items-start"><div>${ag.view === "week" ? agWeekHtml(acts) : agMonthHtml(acts)}</div>${agDayPanelHtml(acts)}</div>`;
    }
    return count + agListHtml(acts, { single: ag.view === "day" });
  }

  function agPaintToolbar() { const el = $("ag-toolbar"); if (el) el.innerHTML = agToolbarHtml(); }
  function agPaintBody() { const el = $("ag-body"); if (el) el.innerHTML = agBodyHtml(); }
  function agPaintSummary() { const el = $("ag-summary"); if (el) el.innerHTML = agSummaryHtml(); }
  function agPaint() {
    agPaintSummary();
    // A busca mantém o foco enquanto se digita.
    const had = document.activeElement?.id === "ag-q";
    const pos = had ? document.activeElement.selectionStart : 0;
    agPaintToolbar();
    agPaintBody();
    if (had) { const q = $("ag-q"); if (q) { q.focus(); q.setSelectionRange(pos, pos); } }
  }

  async function agReload() {
    const token = ++ag.token;
    ag.loaded = false;
    ag.shown = 150;
    agPaintToolbar();
    agPaintBody();
    try {
      await Promise.all([agLoad(), agLoadSummary().catch(() => { ag.summary = null; }), ag.sumOpen ? agLoadSumList().catch((e) => { ag.sumError = e.message || String(e); ag.sumLoaded = true; }) : null]);
    } catch (e) {
      if (token === ag.token) { const b = $("ag-body"); if (b) b.innerHTML = `<p class="text-sm text-rose-700">Não foi possível carregar a agenda: ${esc(e.message || e)}</p>`; }
      return;
    }
    if (token === ag.token) agPaint();
  }

  async function agOpen(id) {
    const a = agFind(id);
    if (!a) return;
    try { await ensurePeople(); } catch (e) { return alert("Não foi possível abrir a atividade: " + (e.message || e)); }
    const p = ag.procs.get(a.process_id);
    openActDetails(a, { ctx: "agenda", after: agReload, backTo: "agenda", procTitle: p?.title || a.context_label || "", toggle: agToggle, getAct: () => agFind(id) || a });
  }

  // Abre uma atividade direto pelo endereço (#atividade/ID), usado no botão dos e-mails de designação.
  async function openActivityById(id) {
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0) return false;
    const { data: a, error } = await db.from("process_activities").select("*").eq("id", n).maybeSingle();
    if (error) { alert("Não foi possível abrir a atividade: " + (error.message || error)); return false; }
    if (!a) { alert("Essa atividade não foi encontrada. Ela pode ter sido apagada."); return false; }
    try { await ensurePeople(); } catch (e) { /* segue sem a lista de pessoas */ }
    let procTitle = a.context_label || "";
    if (a.process_id) {
      const { data: p } = await db.from("processes").select("title").eq("id", a.process_id).maybeSingle();
      if (p && p.title) procTitle = p.title;
    }
    openActDetails(a, { ctx: "agenda", after: () => renderMeuDia(), backTo: "home", procTitle, toggle: null, getAct: () => a });
    return true;
  }

  async function agNew(kind, date) {
    try { await ensurePeople(); } catch (e) { return alert("Não foi possível abrir o formulário: " + (e.message || e)); }
    await openPicker(kind, {
      allowNone: true,
      onPick: (pid) => {
        const p = pid ? st.list.find((r) => r.id === pid) : null;
        openActForm(null, kind, { ctx: "agenda", processId: pid, procTitle: p?.title || "", date: date || (ag.view === "day" ? ag.anchor : null), after: agReload, backTo: "agenda" });
      },
    });
  }

  async function agToggle(id) {
    const a = agFind(id);
    if (!a || a.status === "cancelada") return;
    const done = a.status !== "concluida";
    const patch = done
      ? { status: "concluida", completed_at: new Date().toISOString(), completed_by: currentUser?.id || null }
      : { status: "a_fazer", completed_at: null, completed_by: null };
    try {
      const { error } = await db.from("process_activities").update(patch).eq("id", id);
      if (error) throw error;
      if (done) await logCompletion(a, a.process_id);
      // Nada some ao clicar: a linha só muda de aspecto (riscada se concluída) e o clique pode ser desfeito.
      [...ag.acts, ...ag.sumActs].filter((x) => x.id === id).forEach((x) => Object.assign(x, patch));
      agPaintBody();
      agLoadSummary().then(agPaintSummary).catch(() => {});
      if (ag.sumOpen) agPaintSummary();
    } catch (e) {
      alert("Não foi possível atualizar a atividade: " + (e.message || e));
    }
  }

  function agShift(dir) {
    if (dir === 0) { ag.anchor = todayISO(); return; }
    if (ag.view === "day") ag.anchor = isoAdd(ag.anchor, dir);
    else if (ag.view === "week") ag.anchor = isoAdd(ag.anchor, 7 * dir);
    else { const d = new Date(Number(ag.anchor.slice(0, 4)), Number(ag.anchor.slice(5, 7)) - 1 + dir, 1); ag.anchor = toISODate(d); }
  }

  // Arrastar uma atividade para outro dia (semana e mês). Mantém horário e duração; só muda a data.
  const daysBetween = (a, b) => Math.round((new Date(b + "T00:00:00") - new Date(a + "T00:00:00")) / 86400000);

  async function agMove(id, from, to) {
    const a = agFind(id);
    if (!a || !to || a.status === "concluida" || a.status === "cancelada") return;
    const delta = daysBetween(from || a.due_date, to);
    if (!delta) return;
    const newDue = isoAdd(a.due_date, delta);
    const newEnd = a.end_date ? isoAdd(a.end_date, delta) : null;
    if (a.kind === "prazo" || a.kind === "audiencia") {
      const nome = a.kind === "prazo" ? "o prazo" : "a audiência";
      if (!confirm(`Mover ${nome} "${a.title}" de ${formatDateBR(a.due_date)} para ${formatDateBR(newDue)}?`)) return;
    }
    const old = { due_date: a.due_date, end_date: a.end_date };
    const apply = (v) => [...ag.acts, ...ag.sumActs].filter((x) => x.id === id).forEach((x) => Object.assign(x, v));
    apply({ due_date: newDue, end_date: newEnd });
    ag.selDay = to;
    agPaintBody();
    try {
      const { data, error } = await db.from("process_activities").update({ due_date: newDue, end_date: newEnd }).eq("id", id).in("status", ["a_fazer", "em_andamento"]).select("id");
      if (error) throw error;
      if (!data || !data.length) throw new Error("não foi possível alterar esta atividade (sem permissão ou ela já foi concluída)");
      try { flash(`Atividade movida para ${formatDateBR(newDue).slice(0, 5)}.`); } catch (_) {}
      agLoadSummary().then(agPaintSummary).catch(() => {});
      if (ag.sumOpen) agLoadSumList().then(agPaintSummary).catch(() => {});
    } catch (e) {
      apply(old);
      agPaintBody();
      alert("Não foi possível mover a atividade: " + (e.message || e));
    }
  }

  function agClearDrop(root) { root.querySelectorAll(".is-drop").forEach((n) => n.classList.remove("is-drop")); }

  function wireAgendaDrag(root) {
    const dayBox = (el) => el?.closest?.(".ag-cell, .ag-col");
    root.addEventListener("dragstart", (e) => {
      const el = e.target.closest?.("[data-ag-drag]");
      if (!el) return;
      const box = dayBox(el);
      ag.drag = { id: Number(el.dataset.agDrag), from: box?.dataset.agDay || ag.selDay || null };
      e.dataTransfer.effectAllowed = "move";
      try { e.dataTransfer.setData("text/plain", String(ag.drag.id)); } catch (_) {}
      el.classList.add("is-dragging");
    });
    root.addEventListener("dragover", (e) => {
      if (!ag.drag) return;
      const box = dayBox(e.target);
      if (!box) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (!box.classList.contains("is-drop")) { agClearDrop(root); box.classList.add("is-drop"); }
    });
    root.addEventListener("drop", (e) => {
      if (!ag.drag) return;
      const box = dayBox(e.target);
      const d = ag.drag;
      ag.drag = null;
      agClearDrop(root);
      if (!box) return;
      e.preventDefault();
      agMove(d.id, d.from, box.dataset.agDay);
    });
    root.addEventListener("dragend", () => {
      ag.drag = null;
      agClearDrop(root);
      root.querySelectorAll(".is-dragging").forEach((n) => n.classList.remove("is-dragging"));
    });
    // Como o chip agora é um <div>, Enter/Espaço também abrem a atividade.
    root.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && e.target.matches?.(".ag-chip[data-ag-open]")) { e.preventDefault(); agOpen(Number(e.target.dataset.agOpen)); }
    });
  }

  function wireAgenda(root) {
    wireAgendaDrag(root);
    root.addEventListener("click", (e) => {
      const t = e.target;
      const nm = $("ag-new-menu");
      const nw = t.closest("[data-ag-new]");
      if (nw) { nm?.removeAttribute("open"); return void agNew(nw.dataset.agNew); }
      const vw = t.closest("[data-ag-view]");
      if (vw) { ag.view = vw.dataset.agView; ag.pop = null; return void agReload(); }
      const nv = t.closest("[data-ag-nav]");
      if (nv) { agShift(Number(nv.dataset.agNav)); return void agReload(); }
      const sm = t.closest("[data-ag-sum]");
      if (sm) return void agToggleSum(sm.dataset.agSum);
      if (t.closest("[data-ag-summore]")) { ag.sumShown += 50; return agPaintSummary(); }
      const nd = t.closest("[data-ag-new-day]");
      if (nd) return void agNew("tarefa", nd.dataset.agNewDay);
      const done = t.closest("[data-ag-done]");
      if (done) return void agToggle(Number(done.dataset.agDone));
      const op = t.closest("[data-ag-open]");
      if (op) return void agOpen(Number(op.dataset.agOpen));
      const dy = t.closest("[data-ag-day]");
      if (dy) {
        // Dois cliques seguidos no mesmo dia abrem a visão "Por dia".
        const now = Date.now();
        if (ag.lastDay && ag.lastDay.d === dy.dataset.agDay && now - ag.lastDay.t < 450) { ag.lastDay = null; ag.view = "day"; ag.anchor = dy.dataset.agDay; return void agReload(); }
        ag.lastDay = { d: dy.dataset.agDay, t: now };
        ag.selDay = dy.dataset.agDay;
        return agPaintBody();
      }
      const pp = t.closest("[data-ag-pop]");
      if (pp) { ag.pop = ag.pop === pp.dataset.agPop ? null : pp.dataset.agPop; return agPaintToolbar(); }
      const pe = t.closest("[data-ag-people]");
      if (pe) { const w = pe.dataset.agPeople; ag.people = w === "all" ? null : w === "none" ? new Set() : new Set(currentUser?.id ? [currentUser.id] : []); agPaintToolbar(); return agPaintBody(); }
      if (t.closest("[data-ag-more]")) { ag.shown += 150; return agPaintBody(); }
    });
    root.addEventListener("change", (e) => {
      const t = e.target;
      if (t.dataset.agPerson) {
        const ids = [...st.people.map((p) => p.id), "none"];
        const cur = ag.people === null ? new Set(ids) : agPeopleSet();
        if (t.checked) cur.add(t.dataset.agPerson); else cur.delete(t.dataset.agPerson);
        ag.people = ids.every((id) => cur.has(id)) ? null : cur;
        agPaintToolbar(); return agPaintBody();
      }
      if (t.dataset.agAttrib) { ag.attrib = t.dataset.agAttrib; agPaintToolbar(); return agPaintBody(); }
      if (t.dataset.agKind) {
        const all = Object.keys(ACT_KINDS);
        const cur = ag.kinds.size ? new Set(ag.kinds) : new Set(all);
        if (t.checked) cur.add(t.dataset.agKind); else cur.delete(t.dataset.agKind);
        ag.kinds = all.every((k) => cur.has(k)) ? new Set() : cur;
        agPaintToolbar(); return agPaintBody();
      }
      if (t.dataset.agStatus) { ag.status = t.dataset.agStatus; return void agReload(); }
      if (t.id === "ag-tag") { ag.tag = t.value; agPaintToolbar(); return agPaintBody(); }
      if (t.id === "ag-period") { ag.period = t.value; if (t.value === "custom") { agPaintToolbar(); if (!(ag.from || ag.to)) return; } return void agReload(); }
      if (t.id === "ag-from" || t.id === "ag-to") { ag[t.id === "ag-from" ? "from" : "to"] = t.value; return void agReload(); }
    });
    root.addEventListener("input", (e) => {
      if (e.target.id === "ag-q") { ag.q = e.target.value; ag.shown = 150; agPaintBody(); }
    });
    document.addEventListener("click", (e) => {
      if (!ag.pop) return;
      // composedPath é calculado antes de o clique redesenhar a barra, por isso ainda inclui o painel.
      if (e.composedPath().some((n) => n.classList?.contains("ag-pop-wrap"))) return;
      ag.pop = null;
      agPaintToolbar();
    });
  }

  async function renderAgenda() {
    const root = $("agenda-root");
    if (!root) return;
    if (!ag.wired) { wireAgenda(root); wirePicker(); ag.wired = true; }
    agPeopleSet();
    root.innerHTML = `<div id="ag-summary"></div><div id="ag-toolbar"></div><div id="ag-body"></div>`;
    agPaintSummary();
    try { await ensurePeople(); } catch (e) { root.innerHTML = `<p class="text-sm text-rose-700">Não foi possível carregar a equipe: ${esc(e.message || e)}</p>`; return; }
    await agReload();
  }

  // --------------------------------------------------------------------------
  // Kanban: quadros Sherwood e Geral. Cada cartão é uma atividade da Agenda; a coluna fica gravada na atividade.
  // Concluir uma atividade (em qualquer tela) leva o cartão para a coluna "Concluído", e arrastar para
  // "Concluído" conclui a atividade: quem garante isso é o gatilho kanban_sync, no banco.
  // --------------------------------------------------------------------------

  const KB_COLS = AG_COLS;
  const KB_DONE_DAYS = 7;
  const kb = { boards: [], cols: [], colsLoaded: false, board: null, acts: [], loaded: false, token: 0, wired: false, person: "", kind: "", q: "", drag: null, newOpen: false, newBusy: false, newErr: "" };

  async function kbEnsureCols(force) {
    if (kb.colsLoaded && !force) return;
    const [b, c] = await Promise.all([
      db.from("kanban_boards").select("id,slug,name,position").order("position"),
      db.from("kanban_columns").select("id,board_id,name,position,is_done").order("position"),
    ]);
    if (b.error) throw b.error;
    if (c.error) throw c.error;
    kb.boards = b.data || [];
    kb.cols = c.data || [];
    kb.colsLoaded = true;
    if (!kb.board || !kb.boards.some((x) => x.id === kb.board)) {
      let saved = null;
      try { saved = localStorage.getItem("hub-kanban-board"); } catch (e) { /* sem armazenamento: segue */ }
      kb.board = (kb.boards.find((x) => x.slug === saved) || kb.boards[0] || {}).id || null;
    }
  }

  // Atividade nova entra, por padrão, na coluna "A Fazer" do quadro Geral (dá para trocar ou tirar no formulário).
  function kbDefaultCol() {
    const b = kb.boards.find((x) => x.slug === "geral");
    return (b && kb.cols.find((c) => c.board_id === b.id && c.name === "A Fazer"))?.id || null;
  }

  const kbBoardCols = () => kb.cols.filter((c) => c.board_id === kb.board).sort((a, b) => a.position - b.position);
  const kbFind = (id) => kb.acts.find((x) => x.id === id);

  // Campo "Quadro Kanban" do formulário de atividade (coluna atual ou "Fora do Kanban").
  function kbSelectHtml(current, id, cls, withDone) {
    if (!kb.cols.length) return "";
    const groups = kb.boards.map((b) => {
      const opts = kb.cols.filter((c) => c.board_id === b.id && (withDone || !c.is_done || c.id === current)).sort((x, y) => x.position - y.position)
        .map((c) => `<option value="${esc(c.id)}" ${c.id === current ? "selected" : ""}>${esc(c.name)}</option>`).join("");
      return `<optgroup label="${esc(b.name)}">${opts}</optgroup>`;
    }).join("");
    return `<select id="${id}" class="${cls}"><option value="">Fora do Kanban</option>${groups}</select>`;
  }

  async function kbLoad() {
    await kbEnsureCols();
    const cols = kbBoardCols();
    const openIds = cols.filter((c) => !c.is_done).map((c) => c.id);
    const doneIds = cols.filter((c) => c.is_done).map((c) => c.id);
    const since = new Date(Date.now() - KB_DONE_DAYS * 86400000).toISOString();
    const [open, done] = await Promise.all([
      openIds.length ? fetchAll(() => db.from("process_activities").select(KB_COLS).in("kanban_column_id", openIds).neq("status", "cancelada").order("due_date").order("id")) : [],
      doneIds.length ? fetchAll(() => db.from("process_activities").select(KB_COLS).in("kanban_column_id", doneIds).gte("completed_at", since).order("due_date").order("id")) : [],
    ]);
    // Tarefa recorrente: no quadro aparece só a próxima aberta de cada série (as outras entram quando ela for concluída).
    const seenSeries = new Set();
    const openShown = open.filter((a) => {
      if (!a.series_id || a.status === "concluida") return true;
      if (seenSeries.has(a.series_id)) return false;
      seenSeries.add(a.series_id);
      return true;
    });
    const acts = [...openShown, ...done];
    const missing = [...new Set(acts.map((a) => a.process_id).filter((id) => id != null && !ag.procs.has(id)))];
    if (missing.length) (await procTitles(missing)).forEach((p, id) => ag.procs.set(id, p));
    kb.acts = acts;
    kb.loaded = true;
  }

  function kbVisible(a) {
    if (kb.kind && a.kind !== kb.kind) return false;
    if (kb.person) {
      const me = kb.person === "me" ? currentUser?.id : kb.person;
      if (kb.person === "none") { if (a.responsible_id || (a.participants || []).length) return false; }
      else if (a.responsible_id !== me && a.following_id !== me && !(a.participants || []).includes(me)) return false;
    }
    const words = norm(kb.q).split(/\s+/).filter(Boolean);
    if (words.length) {
      const p = ag.procs.get(a.process_id);
      const hay = norm(`${a.title} ${p?.title || ""} ${p?.cnj_number || ""} ${a.context_label || ""} ${a.responsible_label || ""} ${(a.tags || []).join(" ")}`);
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  }

  function kbCardHtml(a) {
    const p = ag.procs.get(a.process_id);
    const sub = p ? `${p.title || "Sem título"}${p.cnj_number ? " · " + p.cnj_number : ""}` : a.context_label || "";
    const done = a.status === "concluida";
    const late = !done && a.due_date < todayISO();
    const d = daysUntil(a.due_date);
    const when = d === 0 ? "Hoje" : d === 1 ? "Amanhã" : shortDate(a.due_date);
    const t = timeOf(a);
    const prio = a.priority === "alta" || a.priority === "media" ? `<span class="ag-prio ag-prio-${a.priority}">${esc(PRIORITIES[a.priority])}</span>` : "";
    return `<div class="kb-card kb-k-${esc(a.kind)} ${done ? "is-done" : ""}" draggable="true" data-kb-card="${a.id}">
      <div class="flex items-start gap-2">
        <button type="button" data-kb-done="${a.id}" class="md-ck mt-0.5 shrink-0 ${done ? "is-checked" : ""}" aria-label="${done ? "Reabrir" : "Marcar como concluída"}" title="${done ? "Concluída. Clique para reabrir" : "Marcar como concluída"}"></button>
        <p class="kb-title ${done ? "line-through" : ""}">${esc(a.title)}</p>
      </div>
      ${sub ? `<p class="kb-sub">${esc(sub)}</p>` : ""}
      <div class="kb-foot">
        <span class="ag-avs">${agAvatars(a)}</span>
        <span class="flex items-center gap-1.5">${prio}<span class="kb-date ${late ? "is-late" : ""}">${esc(when)}${t ? " " + esc(t) : ""}</span></span>
      </div>
    </div>`;
  }

  function kbBoardHtml() {
    if (!kb.loaded) return `<p class="text-sm text-brand-slate">Carregando…</p>`;
    const cols = kbBoardCols();
    if (!cols.length) return `<div class="card py-8 text-center text-sm text-brand-slate">Este quadro ainda não tem colunas.</div>`;
    const html = cols.map((c) => {
      let list = kb.acts.filter((a) => a.kanban_column_id === c.id && kbVisible(a));
      list = c.is_done ? list.sort((x, y) => String(y.completed_at || "").localeCompare(String(x.completed_at || ""))) : list.sort(actCmp);
      return `<section class="kb-col" data-kb-col="${esc(c.id)}">
        <header class="kb-colhead">
          <h3 class="kb-colname">${esc(c.name)}</h3>
          <span class="kb-count">${list.length}</span>
          ${c.is_done ? "" : `<button type="button" data-kb-new="${esc(c.id)}" class="ag-plus ml-auto" title="Nova atividade nesta coluna" aria-label="Nova atividade nesta coluna">+</button>`}
        </header>
        ${c.is_done ? `<p class="text-[11px] text-brand-slate px-1 pb-1">Concluídas nos últimos ${KB_DONE_DAYS} dias</p>` : ""}
        <div class="kb-body">${list.length ? list.map(kbCardHtml).join("") : `<p class="kb-empty">Arraste cartões para cá</p>`}</div>
      </section>`;
    }).join("");
    return `<div class="kb-board">${html}</div>`;
  }

  function kbToolbarHtml() {
    const tabs = kb.boards.map((b) => `<button type="button" data-kb-board="${esc(b.id)}" class="md-chip ${b.id === kb.board ? "is-on" : ""}">${esc(b.name)}</button>`).join("");
    const people = st.people.map((p) => `<option value="${esc(p.id)}" ${kb.person === p.id ? "selected" : ""}>${esc(p.full_name || "—")}</option>`).join("");
    const kinds = Object.entries(ACT_KINDS).map(([k, v]) => `<option value="${k}" ${kb.kind === k ? "selected" : ""}>${esc(v.label)}</option>`).join("");
    const newForm = kb.newOpen ? `<div class="card mb-3">
      <p class="text-sm font-medium text-brand-navy mb-2">Novo quadro Kanban</p>
      <div class="grid sm:grid-cols-[14rem_1fr] gap-3">
        <label class="text-xs text-brand-slate">Nome do quadro<input id="kb-nb-name" type="text" maxlength="60" class="${INPUT} mt-1" placeholder="Ex.: Contratos" autocomplete="off" /></label>
        <label class="text-xs text-brand-slate">Colunas, separadas por vírgula (a última é a de concluído)<input id="kb-nb-cols" type="text" maxlength="400" class="${INPUT} mt-1" value="Backlog, A Fazer, Fazendo, Revisão, Concluído" autocomplete="off" /></label>
      </div>
      ${kb.newErr ? `<p class="text-sm text-rose-700 mt-2">${esc(kb.newErr)}</p>` : ""}
      <div class="mt-3 flex gap-2"><button type="button" data-kb-create="1" class="btn-primary" ${kb.newBusy ? "disabled" : ""}>${kb.newBusy ? "Criando…" : "Criar quadro"}</button><button type="button" data-kb-newcancel="1" class="px-4 py-2 text-sm rounded-full border border-slate-200 bg-white hover:bg-slate-100">Cancelar</button></div>
    </div>` : "";
    return `<div class="flex flex-wrap items-center gap-2 mb-3">
      <div class="flex gap-2">${tabs}<button type="button" data-kb-newboard="1" class="md-chip" title="Criar outro quadro Kanban">+ Novo quadro</button></div>
      <select id="kb-person" class="ag-filter" aria-label="Pessoa"><option value="">Todas as pessoas</option><option value="me" ${kb.person === "me" ? "selected" : ""}>Eu</option>${people}<option value="none" ${kb.person === "none" ? "selected" : ""}>Sem responsável</option></select>
      <select id="kb-kind" class="ag-filter" aria-label="Tipo"><option value="">Todos os tipos</option>${kinds}</select>
      <input id="kb-q" type="search" value="${esc(kb.q)}" placeholder="Buscar" class="${INPUT} !w-44 !rounded-full" autocomplete="off" />
    </div>${newForm}`;
  }

  const kbSlug = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "quadro";

  async function kbCreateBoard() {
    const name = ($("kb-nb-name")?.value || "").replace(/\s+/g, " ").trim();
    const cols = [...new Set(($("kb-nb-cols")?.value || "").split(",").map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean))];
    kb.newErr = "";
    if (!name) kb.newErr = "Dê um nome ao quadro.";
    else if (kb.boards.some((b) => nameKey(b.name) === nameKey(name))) kb.newErr = "Já existe um quadro com esse nome.";
    else if (cols.length < 2) kb.newErr = "Informe pelo menos duas colunas (por exemplo: A Fazer, Concluído).";
    if (kb.newErr) return kbPaintToolbar();
    kb.newBusy = true;
    kbPaintToolbar();
    let boardId = null;
    try {
      let slug = kbSlug(name);
      if (kb.boards.some((b) => b.slug === slug)) slug += "-" + Date.now().toString(36).slice(-4);
      const pos = kb.boards.reduce((m, b) => Math.max(m, b.position || 0), 0) + 1;
      const b = await db.from("kanban_boards").insert({ slug, name, position: pos }).select("id,slug").single();
      if (b.error) throw b.error;
      boardId = b.data.id;
      const c = await db.from("kanban_columns").insert(cols.map((n, i) => ({ board_id: boardId, name: n, position: i + 1, is_done: i === cols.length - 1 })));
      if (c.error) throw c.error;
      kb.newOpen = false;
      kb.newBusy = false;
      await kbEnsureCols(true);
      kb.board = boardId;
      try { localStorage.setItem("hub-kanban-board", b.data.slug); } catch (err) { /* sem armazenamento: segue */ }
      flash(`Quadro "${name}" criado.`);
      await kbReload();
    } catch (e) {
      if (boardId) { try { await db.from("kanban_boards").delete().eq("id", boardId); } catch (err) { /* segue */ } }
      kb.newBusy = false;
      kb.newErr = "Não foi possível criar o quadro: " + (e.message || e);
      kbPaintToolbar();
    }
  }

  function kbPaintToolbar() { const el = $("kb-toolbar"); if (el) el.innerHTML = kbToolbarHtml(); }
  function kbPaintBoard() {
    const el = $("kb-body");
    if (!el) return;
    // Mantém a rolagem horizontal e a de cada coluna ao redesenhar.
    const board = el.querySelector(".kb-board");
    const x = board ? board.scrollLeft : 0;
    const ys = [...el.querySelectorAll(".kb-body")].map((b) => b.scrollTop);
    el.innerHTML = kbBoardHtml();
    const nb = el.querySelector(".kb-board");
    if (nb) nb.scrollLeft = x;
    el.querySelectorAll(".kb-body").forEach((b, i) => { b.scrollTop = ys[i] || 0; });
  }

  async function kbReload() {
    const token = ++kb.token;
    kb.loaded = false;
    kbPaintToolbar();
    kbPaintBoard();
    try { await kbLoad(); } catch (e) {
      if (token === kb.token) { const b = $("kb-body"); if (b) b.innerHTML = `<p class="text-sm text-rose-700">Não foi possível carregar o Kanban: ${esc(e.message || e)}</p>`; }
      return;
    }
    if (token === kb.token) { kbPaintToolbar(); kbPaintBoard(); }
  }

  // Aplica o que o banco devolveu (inclui a coluna e a situação acertadas pelo gatilho).
  function kbApply(a, data) {
    Object.assign(a, data);
    if (!kbBoardCols().some((c) => c.id === a.kanban_column_id)) kb.acts = kb.acts.filter((x) => x.id !== a.id);
  }

  async function kbMove(id, colId) {
    const a = kbFind(id);
    colId = colId || null;
    if (!a || (a.kanban_column_id || null) === colId) return;
    const wasDone = a.status === "concluida";
    try {
      const data = await moveCard(id, colId, a);
      if (!data) { kbPaintBoard(); return; } // desistiu de escolher o revisor: o cartão fica onde estava
      kbApply(a, data);
      if (data.status === "concluida" && !wasDone) await logCompletion(data, data.process_id).catch(() => {});
      kbPaintBoard();
    } catch (e) {
      flash("Não foi possível mover o cartão: " + (e.message || e), "error");
      kbReload();
    }
  }

  async function kbToggle(id) {
    const a = kbFind(id);
    if (!a || a.status === "cancelada") return;
    const done = a.status !== "concluida";
    const patch = done
      ? { status: "concluida", completed_at: new Date().toISOString(), completed_by: currentUser?.id || null }
      : { status: "a_fazer", completed_at: null, completed_by: null };
    try {
      const { data, error } = await db.from("process_activities").update(patch).eq("id", id).select(KB_COLS).single();
      if (error) throw error;
      if (done) await logCompletion(a, a.process_id).catch(() => {});
      // O cartão muda de coluna sozinho (gatilho do banco), mas não some da tela de um clique só: fica na coluna nova.
      Object.assign(a, data);
      kbPaintBoard();
    } catch (e) {
      flash("Não foi possível atualizar a atividade: " + (e.message || e), "error");
    }
  }

  async function kbOpen(id) {
    const a = kbFind(id);
    if (!a) return;
    try { await ensurePeople(); } catch (e) { return flash("Não foi possível abrir a atividade: " + (e.message || e), "error"); }
    const p = ag.procs.get(a.process_id);
    openActDetails(a, {
      ctx: "agenda", after: kbReload, backTo: "kanban", procTitle: p?.title || a.context_label || "", toggle: kbToggle,
      getAct: () => kbFind(id) || a,
      extra: () => `<label class="text-xs text-brand-slate block mt-4">Coluna do Kanban${kbSelectHtml((kbFind(id) || a).kanban_column_id || null, "kb-move", INPUT + " mt-1", true)}</label>`,
      onMove: async (val) => { await kbMove(id, val); if (st.amodal && st.amodal.id === id) renderActModal(); },
    });
  }

  async function kbNew(colId) {
    try { await ensurePeople(); } catch (e) { return flash("Não foi possível abrir o formulário: " + (e.message || e), "error"); }
    await openPicker("tarefa", {
      allowNone: true,
      onPick: (pid) => {
        const p = pid ? st.list.find((r) => r.id === pid) : null;
        openActForm(null, "tarefa", { ctx: "agenda", processId: pid, procTitle: p?.title || "", after: kbReload, backTo: "kanban", kbColumn: colId });
      },
    });
  }

  function kbClearOver() { document.querySelectorAll(".kb-col.is-over").forEach((c) => c.classList.remove("is-over")); }

  function wireKanban(root) {
    root.addEventListener("click", (e) => {
      const t = e.target;
      if (t.closest("[data-kb-newboard]")) { kb.newOpen = !kb.newOpen; kb.newErr = ""; return kbPaintToolbar(); }
      if (t.closest("[data-kb-newcancel]")) { kb.newOpen = false; kb.newErr = ""; return kbPaintToolbar(); }
      if (t.closest("[data-kb-create]")) return void kbCreateBoard();
      const bd = t.closest("[data-kb-board]");
      if (bd) {
        kb.board = bd.dataset.kbBoard;
        try { localStorage.setItem("hub-kanban-board", (kb.boards.find((b) => b.id === kb.board) || {}).slug || ""); } catch (err) { /* sem armazenamento: segue */ }
        return void kbReload();
      }
      const nw = t.closest("[data-kb-new]");
      if (nw) return void kbNew(nw.dataset.kbNew);
      const dn = t.closest("[data-kb-done]");
      if (dn) return void kbToggle(Number(dn.dataset.kbDone));
      const cd = t.closest("[data-kb-card]");
      if (cd) return void kbOpen(Number(cd.dataset.kbCard));
    });
    root.addEventListener("change", (e) => {
      if (e.target.id === "kb-person") { kb.person = e.target.value; return kbPaintBoard(); }
      if (e.target.id === "kb-kind") { kb.kind = e.target.value; return kbPaintBoard(); }
    });
    root.addEventListener("input", (e) => {
      if (e.target.id === "kb-q") { kb.q = e.target.value; kbPaintBoard(); }
    });
    // Arrastar e soltar (computador). No celular, a coluna se troca nos detalhes do cartão.
    root.addEventListener("dragstart", (e) => {
      const c = e.target.closest("[data-kb-card]");
      if (!c) return;
      kb.drag = Number(c.dataset.kbCard);
      e.dataTransfer.effectAllowed = "move";
      try { e.dataTransfer.setData("text/plain", String(kb.drag)); } catch (err) { /* ok */ }
      c.classList.add("is-drag");
    });
    root.addEventListener("dragend", (e) => {
      kb.drag = null;
      e.target.closest?.("[data-kb-card]")?.classList.remove("is-drag");
      kbClearOver();
    });
    root.addEventListener("dragover", (e) => {
      const col = e.target.closest("[data-kb-col]");
      if (!col || kb.drag == null) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (!col.classList.contains("is-over")) { kbClearOver(); col.classList.add("is-over"); }
    });
    root.addEventListener("drop", (e) => {
      const col = e.target.closest("[data-kb-col]");
      if (!col || kb.drag == null) return;
      e.preventDefault();
      const id = kb.drag;
      kb.drag = null;
      kbClearOver();
      kbMove(id, col.dataset.kbCol);
    });
  }

  async function renderKanban() {
    const root = $("kanban-root");
    if (!root) return;
    if (!kb.wired) { wireKanban(root); wirePicker(); kb.wired = true; }
    root.innerHTML = `<div id="kb-toolbar"></div><div id="kb-body"></div>`;
    try { await ensurePeople(); await kbEnsureCols(); } catch (e) { root.innerHTML = `<p class="text-sm text-rose-700">Não foi possível carregar o Kanban: ${esc(e.message || e)}</p>`; return; }
    await kbReload();
  }

  // --------------------------------------------------------------------------
  // Cronômetro no topo: começa a contar na hora; processo/caso/cliente é escolhido ao parar
  // --------------------------------------------------------------------------
  const tmr = { uid: null, row: null, loaded: false, busy: false, shown: "" };
  const tmrSlot = () => $("timer-slot");
  const tmrElapsed = () => {
    if (!tmr.row) return 0;
    const end = tmr.row.stopped_at ? new Date(tmr.row.stopped_at).getTime() : Date.now();
    return Math.max(0, end - new Date(tmr.row.started_at).getTime());
  };
  const tmrFmt = (ms) => {
    const s = Math.floor(ms / 1000);
    return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  };

  function tmrRender() {
    const slot = tmrSlot();
    if (!slot) return;
    if (!currentUser?.id || !tmr.loaded) { slot.innerHTML = ""; tmr.shown = ""; return; }
    const state = !tmr.row ? "idle" : tmr.row.stopped_at ? "paused" : "run";
    if (state === tmr.shown) { const t = slot.querySelector("[data-tmr-time]"); if (t) t.textContent = tmrFmt(tmrElapsed()); return; }
    tmr.shown = state;
    if (state === "idle") {
      slot.innerHTML = `<button type="button" data-tmr="start" class="tmr-btn" title="Começa a contar o tempo agora; você escolhe o processo ou cliente ao parar"><span class="tmr-long">Iniciar cronômetro</span><span class="tmr-short">Cronômetro</span></button>`;
    } else if (state === "run") {
      slot.innerHTML = `<span class="tmr-run"><span class="tmr-dot" aria-hidden="true"></span><span class="tmr-time" data-tmr-time>${tmrFmt(tmrElapsed())}</span><button type="button" data-tmr="stop" class="tmr-stop">Parar</button></span>`;
    } else {
      slot.innerHTML = `<span class="tmr-run"><span class="tmr-dot is-paused" aria-hidden="true"></span><span class="tmr-time" data-tmr-time>${tmrFmt(tmrElapsed())}</span><button type="button" data-tmr="log" class="tmr-stop">Lançar</button><button type="button" data-tmr="discard" class="tmr-link">Descartar</button></span>`;
    }
  }

  async function tmrLoad() {
    const uid = currentUser?.id || null;
    tmr.uid = uid;
    if (!uid) { tmr.row = null; tmr.loaded = false; tmrRender(); return; }
    try {
      const { data, error } = await db.from("timesheet_timers").select("started_at,stopped_at").eq("user_id", uid).maybeSingle();
      if (error) throw error;
      if (tmr.uid !== uid) return;
      tmr.row = data || null;
      tmr.loaded = true;
    } catch (_) {
      tmr.row = null; tmr.loaded = false; // sem a tabela ou sem rede: o botão fica escondido
    }
    tmr.shown = "";
    tmrRender();
  }

  async function tmrStart() {
    if (tmr.busy || !currentUser?.id) return;
    tmr.busy = true;
    try {
      const { data, error } = await db.from("timesheet_timers").insert({ user_id: currentUser.id, started_at: new Date().toISOString() }).select("started_at,stopped_at").single();
      if (error) { if (error.code === "23505") { await tmrLoad(); return; } throw error; }
      tmr.row = data; tmr.shown = ""; tmrRender();
    } catch (e) {
      try { flash("Não foi possível iniciar o cronômetro: " + (e.message || e)); } catch (_) { alert("Não foi possível iniciar o cronômetro."); }
    } finally { tmr.busy = false; }
  }

  function tmrOpenModal() {
    if (!tmr.row) return;
    const ms = tmrElapsed();
    let mins = Math.max(1, Math.round(ms / 60000));
    let note = "";
    if (mins > 1440) { mins = 1440; note = "O cronômetro passou de 24 horas; a duração foi limitada a 24:00. Ajuste se precisar."; }
    openTsModal({ timer: { date: toISODate(new Date(tmr.row.started_at)), dur: `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, "0")}`, note } });
  }

  async function tmrStop() {
    if (tmr.busy || !tmr.row) return;
    if (tmr.row.stopped_at) return tmrOpenModal();
    tmr.busy = true;
    try {
      const stoppedAt = new Date().toISOString();
      const { data, error } = await db.from("timesheet_timers").update({ stopped_at: stoppedAt }).eq("user_id", currentUser.id).is("stopped_at", null).select("started_at,stopped_at");
      if (error) throw error;
      if (data && data[0]) tmr.row = data[0]; else await tmrLoad();
      tmr.shown = ""; tmrRender();
    } catch (e) {
      tmr.busy = false;
      try { flash("Não foi possível parar o cronômetro: " + (e.message || e)); } catch (_) { alert("Não foi possível parar o cronômetro."); }
      return;
    }
    tmr.busy = false;
    tmrOpenModal();
  }

  async function tmrDelete() {
    try { await db.from("timesheet_timers").delete().eq("user_id", currentUser.id); } catch (_) {}
    tmr.row = null; tmr.shown = ""; tmrRender();
  }
  function tmrClear() { tmrDelete(); }

  async function tmrDiscard() {
    if (!confirm("Descartar este cronômetro? O tempo contado será perdido.")) return;
    await tmrDelete();
  }

  function tmrWire() {
    document.addEventListener("click", (e) => {
      const b = e.target.closest?.("[data-tmr]");
      if (!b) return;
      const a = b.dataset.tmr;
      if (a === "start") tmrStart();
      else if (a === "stop") tmrStop();
      else if (a === "log") tmrOpenModal();
      else if (a === "discard") tmrDiscard();
    });
    setInterval(() => {
      if ((currentUser?.id || null) !== tmr.uid) { tmrLoad(); return; }
      if (tmr.row) tmrRender();
    }, 1000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden && currentUser?.id) tmrLoad(); });
  }
  tmrWire();

  window.renderKanban = renderKanban;

  window.renderAgenda = renderAgenda;
  window.renderMeuDia = renderMeuDia;
  window.openActivityById = openActivityById;
  window.renderTimesheet = renderTimesheet;
})();
