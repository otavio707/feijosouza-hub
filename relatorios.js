// ============================================================================
// Hub Feijó Souza — aba Relatórios: horas (timesheet) e produtividade da equipe.
// ============================================================================
// Carregado depois do processos.js. Usa as globais do app.js (sb, currentUser, currentProfile,
// escapeHtml, formatDateBR, toISODate). Administradores veem a equipe toda e os valores em reais;
// as demais pessoas veem só as próprias horas e atividades, sem valores. A trava de verdade é o RLS.
// Exportar PDF: abre uma prévia do relatório (português ou inglês) e usa "Imprimir / Salvar como PDF".

(function () {
  "use strict";

  const DB_SCHEMA = null;
  const db = DB_SCHEMA ? sb.schema(DB_SCHEMA) : sb;
  const esc = (s) => escapeHtml(String(s ?? ""));
  const $ = (id) => document.getElementById(id);
  const INPUT = "border border-slate-200 rounded-lg px-3 py-2 text-sm bg-white w-full";
  const isAdmin = () => !!currentProfile?.is_admin;
  const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

  // ---- textos (português e inglês, para o PDF) --------------------------------
  const MONTHS = {
    pt: ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"],
    en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
  };
  const T = {
    pt: {
      firm: "Feijó Souza", hoursTitle: "Relatório de horas", prodTitle: "Produtividade da equipe", period: "Período", generated: "Gerado em",
      person: "Pessoa", client: "Cliente", type: "Tipo", status: "Situação", month: "Mês", process: "Processo ou caso", day: "Dia",
      hours: "Horas", billable: "Cobráveis", nonbill: "Não cobráveis", entries: "Lançamentos", total: "Total", value: "Valor", share: "%",
      date: "Data", description: "Descrição", service: "Serviço", all: "Todos", allF: "Todas", noClient: "Sem cliente", noProc: "Sem processo (avulso)", others: "Outros",
      groupedBy: "Agrupado por", filters: "Filtros", details: "Lançamentos", noData: "Nenhum lançamento neste período.", unit: "Horas",
      goalDays: "Dias que bateram a meta", avg: "Média por dia útil", validDays: "Dias úteis", goal: "Meta diária", done: "Concluídas", onTime: "No prazo", late: "Fora do prazo",
      overdue: "Atrasadas hoje", open: "Em aberto", noPerson: "Sem responsável", prodNote: "Atividades contadas pelo responsável. “No prazo” = concluída até a data de vencimento. As concluídas importadas do histórico do Astrea não trazem vencimento nem responsável: aparecem em “Sem responsável” e não entram em no prazo/fora do prazo.",
      descNote: "Descrições dos serviços exibidas como foram lançadas.", billablePct: "% cobrável", loggedOnly: "Horas lançadas no período.",
      statuses: { lancado: "Lançado", faturado: "Faturado", faturado_recebido: "Faturado e recebido" },
    },
    en: {
      firm: "Feijó Souza", hoursTitle: "Time report", prodTitle: "Team productivity", period: "Period", generated: "Generated on",
      person: "Person", client: "Client", type: "Type", status: "Status", month: "Month", process: "Case or matter", day: "Day",
      hours: "Hours", billable: "Billable", nonbill: "Non-billable", entries: "Entries", total: "Total", value: "Amount", share: "%",
      date: "Date", description: "Description", service: "Service", all: "All", allF: "All", noClient: "No client", noProc: "No case (standalone)", others: "Others",
      groupedBy: "Grouped by", filters: "Filters", details: "Time entries", noData: "No time entries in this period.", unit: "Hours",
      goalDays: "Days meeting the daily goal", avg: "Average per business day", validDays: "Business days", goal: "Daily goal", done: "Completed", onTime: "On time", late: "Late",
      overdue: "Overdue today", open: "Open", noPerson: "Unassigned", prodNote: "Tasks are counted by the person responsible. “On time” = completed on or before the due date. Completed tasks imported from the Astrea history have no due date or owner: they appear under “Unassigned” and are not counted as on time or late.",
      descNote: "Service descriptions are shown as originally entered.", billablePct: "% billable", loggedOnly: "Hours logged in the period.",
      statuses: { lancado: "Logged", faturado: "Invoiced", faturado_recebido: "Invoiced and paid" },
    },
  };
  const TYPE_EN = { "Hora padrão": "Standard hour", "Hora não cobrável": "Non-billable hour" };
  const GROUPS = { month: "month", person: "person", client: "client", type: "type", process: "process", status: "status" };

  // ---- estado ------------------------------------------------------------------
  const today = () => toISODate(new Date());
  const monthRange = (offset) => {
    const d = new Date(new Date().getFullYear(), new Date().getMonth() + offset, 1);
    return [toISODate(d), toISODate(new Date(d.getFullYear(), d.getMonth() + 1, 0))];
  };
  const [m0, m1] = monthRange(0);
  const rep = {
    tab: "horas", from: m0, to: m1, who: "all", client: "", type: "", status: "", group: "client", cross: "", metric: "hours", shown: 100,
    lang: "pt", incDetails: true, incValues: true, incPerson: true,
    people: [], types: [], folders: new Map(), goals: { advogado: 360, estagiario: 270 }, exempt: new Set(), refLoaded: false,
    rows: [], procs: new Map(), holidays: new Set(), vacs: [], acts: [], loaded: false, loading: false, token: 0, wired: false, preview: null, err: "",
  };

  // ---- dados -------------------------------------------------------------------
  async function fetchAll(makeQuery) {
    const out = [];
    for (let from = 0; from < 40000; from += 1000) {
      const { data, error } = await makeQuery().range(from, from + 999);
      if (error) throw error;
      out.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    return out;
  }

  async function loadRef() {
    if (rep.refLoaded) return;
    const [people, types, goals, exempt, folders] = await Promise.all([
      sb.from("profiles").select("id,full_name,is_intern,left_at").order("full_name"),
      db.from("timesheet_types").select("id,name,hourly_rate,billable,active,position,folder_id").order("position"),
      db.from("timesheet_goals").select("role,daily_minutes"),
      db.from("timesheet_exempt").select("user_id"),
      fetchAll(() => db.from("folders").select("id,name").order("id")),
    ]);
    if (people.error) throw people.error;
    if (types.error) throw types.error;
    rep.people = people.data || [];
    rep.types = types.data || [];
    rep.folders = new Map((folders || []).map((f) => [String(f.id), f.name]));
    for (const g of goals.data || []) rep.goals[g.role] = g.daily_minutes;
    rep.exempt = new Set((exempt.data || []).map((r) => r.user_id));
    rep.refLoaded = true;
  }

  async function loadPeriod() {
    const token = ++rep.token;
    rep.loading = true;
    rep.err = "";
    paint();
    try {
      await loadRef();
      const me = currentUser?.id;
      const { from, to } = rep;
      const nextDay = toISODate(new Date(new Date(to + "T00:00:00").getTime() + 86400000));
      const [rows, hol, hol2, vac, done, open] = await Promise.all([
        fetchAll(() => {
          let q = db.from("process_timesheets").select("id,process_id,work_date,minutes,kind,description,user_id,type_id,status,amount,context_label").gte("work_date", from).lte("work_date", to).order("work_date").order("id");
          if (!isAdmin()) q = q.eq("user_id", me);
          return q;
        }),
        sb.from("holidays").select("date").gte("date", from).lte("date", to),
        db.from("timesheet_holidays").select("date").gte("date", from).lte("date", to),
        sb.from("vacations").select("user_id,start_date,end_date").eq("status", "approved").lte("start_date", to).gte("end_date", from),
        fetchAll(() => {
          let q = db.from("process_activities").select("id,responsible_id,responsible_label,status,due_date,completed_at,kind,tags").eq("status", "concluida").gte("completed_at", from + "T00:00:00").lt("completed_at", nextDay + "T00:00:00").order("id");
          if (!isAdmin()) q = q.eq("responsible_id", me);
          return q;
        }),
        fetchAll(() => {
          let q = db.from("process_activities").select("id,responsible_id,responsible_label,status,due_date,kind").in("status", ["a_fazer", "em_andamento"]).order("id");
          if (!isAdmin()) q = q.eq("responsible_id", me);
          return q;
        }),
      ]);
      if (token !== rep.token) return;
      // processos citados nas horas
      const ids = [...new Set(rows.map((r) => r.process_id).filter((x) => x != null))];
      const procs = new Map();
      for (let i = 0; i < ids.length; i += 150) {
        const { data, error } = await db.from("processes").select("id,title,client_name,cnj_number,folder_id").in("id", ids.slice(i, i + 150));
        if (error) throw error;
        (data || []).forEach((p) => procs.set(p.id, p));
      }
      if (token !== rep.token) return;
      rep.rows = rows;
      rep.procs = procs;
      rep.holidays = new Set([...(hol.data || []), ...(hol2.data || [])].map((h) => String(h.date).slice(0, 10)));
      rep.vacs = vac.data || [];
      rep.acts = [...done, ...open];
      rep.loaded = true;
    } catch (e) {
      if (token === rep.token) rep.err = e.message || String(e);
    }
    if (token === rep.token) { rep.loading = false; paint(); }
  }

  // ---- cálculos ----------------------------------------------------------------
  const typeOf = (id) => rep.types.find((t) => t.id === id);
  const personName = (id) => rep.people.find((p) => p.id === id)?.full_name || "—";
  // Mesma regra do Fechamento: pasta do contrato (tipo), senão pasta do processo, senão cliente, senão rótulo do avulso.
  const clientOf = (r) => {
    const fn = (id) => rep.folders.get(String(id)) || "";
    const ty = typeOf(r.type_id);
    if (ty && ty.folder_id != null && fn(ty.folder_id)) return fn(ty.folder_id);
    const p = r.process_id ? rep.procs.get(r.process_id) : null;
    if (p && p.folder_id != null && fn(p.folder_id)) return fn(p.folder_id);
    return (p ? p.client_name : r.context_label) || "";
  };
  const procOf = (r) => (r.process_id ? rep.procs.get(r.process_id)?.title || "—" : "");
  const tName = (id, lang) => { const n = typeOf(id)?.name || "—"; return lang === "en" ? TYPE_EN[n] || n : n; };

  function filtered() {
    return rep.rows.filter((r) =>
      (rep.who === "all" || r.user_id === rep.who) &&
      (!rep.client || norm(clientOf(r)) === norm(rep.client)) &&
      (!rep.type || r.type_id === rep.type) &&
      (!rep.status || r.status === rep.status));
  }

  function fmtMin(m, lang) {
    m = Math.round(Number(m) || 0);
    const h = Math.floor(m / 60), r = m % 60;
    if (lang === "en") return h ? (r ? `${h}h ${r}m` : `${h}h`) : `${r}m`;
    return h ? (r ? `${h}h${String(r).padStart(2, "0")}` : `${h}h`) : `${r}min`;
  }
  const money = (v, lang) => Number(v || 0).toLocaleString(lang === "en" ? "en-US" : "pt-BR", { style: "currency", currency: "BRL" });
  const fmtDate = (iso, lang) => {
    if (!iso) return "—";
    if (lang !== "en") return formatDateBR(iso);
    const [y, m, d] = iso.split("-");
    return `${MONTHS.en[Number(m) - 1].slice(0, 3)} ${Number(d)}, ${y}`;
  };
  const monthLabel = (key, lang) => { const [y, m] = key.split("-"); return `${MONTHS[lang][Number(m) - 1]}/${y}`; };

  function keyOf(kind, r, lang) {
    const t = T[lang];
    switch (kind) {
      case "month": return { k: r.work_date.slice(0, 7), label: monthLabel(r.work_date.slice(0, 7), lang), sort: r.work_date.slice(0, 7) };
      case "person": return { k: r.user_id, label: personName(r.user_id) };
      case "client": { const c = clientOf(r); return { k: norm(c) || "-", label: c || t.noClient }; }
      case "type": return { k: r.type_id || "-", label: tName(r.type_id, lang) };
      case "process": return { k: r.process_id || "-", label: r.process_id ? procOf(r) : t.noProc };
      case "status": return { k: r.status, label: t.statuses[r.status] || r.status };
      default: return { k: "-", label: "—" };
    }
  }

  // Agrupa as linhas: grupos (linhas da tabela) e, opcionalmente, colunas cruzadas.
  function aggregate(rows, group, cross, lang) {
    const groups = new Map();
    const cols = new Map();
    const add = (o, r) => {
      o.min += r.minutes;
      if (typeOf(r.type_id)?.billable) o.bill += r.minutes;
      o.amount += Number(r.amount || 0);
      o.n += 1;
    };
    const blank = (label, sort) => ({ label, sort, min: 0, bill: 0, amount: 0, n: 0, cells: new Map() });
    const total = blank("", "");
    for (const r of rows) {
      const g = keyOf(group, r, lang);
      if (!groups.has(g.k)) groups.set(g.k, blank(g.label, g.sort));
      const go = groups.get(g.k);
      add(go, r); add(total, r);
      if (cross) {
        const c = keyOf(cross, r, lang);
        if (!cols.has(c.k)) cols.set(c.k, { label: c.label, sort: c.sort, min: 0, amount: 0 });
        cols.get(c.k).min += r.minutes;
        cols.get(c.k).amount += Number(r.amount || 0);
        if (!go.cells.has(c.k)) go.cells.set(c.k, { min: 0, amount: 0 });
        go.cells.get(c.k).min += r.minutes;
        go.cells.get(c.k).amount += Number(r.amount || 0);
      }
    }
    const byKey = (a, b) => (a[1].sort < b[1].sort ? -1 : a[1].sort > b[1].sort ? 1 : 0);
    let glist = [...groups.entries()];
    glist = group === "month" ? glist.sort(byKey) : glist.sort((a, b) => b[1].min - a[1].min);
    let clist = [...cols.entries()];
    clist = cross === "month" ? clist.sort(byKey) : clist.sort((a, b) => b[1].min - a[1].min);
    return { glist, clist, total };
  }

  // Dias úteis fechados (antes de hoje) de uma pessoa no período: sem fins de semana, feriados, férias aprovadas e dias após a saída.
  function validDays(person, from, to) {
    const out = [];
    const left = person?.left_at ? String(person.left_at).slice(0, 10) : null;
    const vacs = rep.vacs.filter((v) => v.user_id === person?.id);
    const t = today();
    for (let d = new Date(from + "T00:00:00"); toISODate(d) <= to; d.setDate(d.getDate() + 1)) {
      const iso = toISODate(d);
      const dow = d.getDay();
      if (iso >= t) break;
      if (dow === 0 || dow === 6 || rep.holidays.has(iso)) continue;
      if (left && iso > left) continue;
      if (vacs.some((v) => v.start_date <= iso && iso <= v.end_date)) continue;
      out.push(iso);
    }
    return out;
  }

  function productivity() {
    const t = today();
    const people = rep.people.filter((p) => (isAdmin() ? true : p.id === currentUser?.id) && (!p.left_at || String(p.left_at).slice(0, 10) >= rep.from));
    const rows = people.map((p) => ({ id: p.id, name: p.full_name || "—", person: p }));
    rows.push({ id: null, name: null, person: null });
    const out = [];
    for (const r of rows) {
      const hrs = rep.rows.filter((x) => x.user_id === r.id);
      const acts = rep.acts.filter((a) => (r.id ? a.responsible_id === r.id : !a.responsible_id));
      const done = acts.filter((a) => a.status === "concluida");
      // Concluídas importadas do histórico do Astrea não têm vencimento real: contam como concluídas, mas ficam fora de "no prazo/fora do prazo".
      const isHist = (a) => Array.isArray(a.tags) && a.tags.includes("historico-astrea");
      const doneDue = done.filter((a) => !isHist(a));
      const onTime = doneDue.filter((a) => a.due_date && toISODate(new Date(a.completed_at)) <= a.due_date).length;
      const open = acts.filter((a) => a.status !== "concluida");
      const overdue = open.filter((a) => a.due_date && a.due_date < t).length;
      const min = hrs.reduce((n, x) => n + x.minutes, 0);
      const bill = hrs.reduce((n, x) => n + (typeOf(x.type_id)?.billable ? x.minutes : 0), 0);
      let days = [], met = 0, goal = 0;
      if (r.person && !rep.exempt.has(r.id)) {
        goal = Number((r.person.is_intern ? rep.goals.estagiario : rep.goals.advogado) || 0);
        days = validDays(r.person, rep.from, rep.to);
        const perDay = new Map();
        for (const x of hrs) perDay.set(x.work_date, (perDay.get(x.work_date) || 0) + x.minutes);
        met = days.filter((d) => (perDay.get(d) || 0) >= goal).length;
      }
      if (!r.id && !done.length && !open.length) continue; // linha "sem responsável" só se houver atividade
      out.push({ ...r, noGoal: !!r.person && rep.exempt.has(r.id), min, bill, goal, days: days.length, met, avg: days.length ? min / days.length : 0, done: done.length, onTime, late: doneDue.length - onTime, overdue, open: open.length });
    }
    return out.sort((a, b) => (a.id === null) - (b.id === null) || b.min - a.min);
  }

  // ---- tela --------------------------------------------------------------------
  function groupSel(id, value, extra, withNone) {
    const l = T.pt;
    const opts = [["month", l.month], ["person", l.person], ["client", l.client], ["type", l.type], ["process", l.process], ["status", l.status]];
    return `<select id="${id}" class="${INPUT}">${withNone ? `<option value="">Nenhum</option>` : ""}${opts.filter(([k]) => k !== extra).map(([k, n]) => `<option value="${k}" ${value === k ? "selected" : ""}>${n}</option>`).join("")}</select>`;
  }

  function periodBar() {
    const btn = (k, l) => `<button type="button" data-rel-preset="${k}" class="px-3 py-1.5 text-xs rounded-full border border-slate-200 bg-white hover:bg-slate-100">${l}</button>`;
    return `<div class="flex flex-wrap items-end gap-2 mb-3">
      <label class="text-xs text-brand-slate">De<input id="rel-from" type="date" value="${esc(rep.from)}" class="${INPUT} mt-1" /></label>
      <label class="text-xs text-brand-slate">Até<input id="rel-to" type="date" value="${esc(rep.to)}" class="${INPUT} mt-1" /></label>
      <div class="flex flex-wrap gap-1 pb-0.5">${btn("month", "Este mês")}${btn("prev", "Mês anterior")}${btn("year", "Este ano")}${btn("all", "Tudo")}</div>
    </div>`;
  }

  function tabs() {
    const b = (k, l) => `<button type="button" data-rel-tab="${k}" class="md-chip ${rep.tab === k ? "is-on" : ""}">${l}</button>`;
    return `<div class="flex flex-wrap gap-1 mb-4">${b("horas", "Horas (timesheet)")}${b("prod", "Produtividade da equipe")}</div>`;
  }

  function exportBar(kind) {
    return `<div class="card mt-4 flex flex-wrap items-end gap-3">
      <label class="text-xs text-brand-slate">Idioma do PDF<select id="rel-lang" class="${INPUT} mt-1"><option value="pt" ${rep.lang === "pt" ? "selected" : ""}>Português</option><option value="en" ${rep.lang === "en" ? "selected" : ""}>English</option></select></label>
      ${kind === "horas" ? `<label class="flex items-center gap-2 text-sm text-brand-slate pb-2"><input id="rel-incdet" type="checkbox" ${rep.incDetails ? "checked" : ""} /> Incluir lançamentos</label>` : ""}
      ${kind === "horas" && isAdmin() ? `<label class="flex items-center gap-2 text-sm text-brand-slate pb-2" title="Desmarque para tirar o nome de quem lançou: o PDF mostra só data, cliente, processo, descrição, tipo e tempo."><input id="rel-incperson" type="checkbox" ${rep.incPerson ? "checked" : ""} /> Incluir nome dos advogados</label>` : ""}
      ${kind === "horas" && isAdmin() ? `<label class="flex items-center gap-2 text-sm text-brand-slate pb-2"><input id="rel-incval" type="checkbox" ${rep.incValues ? "checked" : ""} /> Incluir valores</label>` : ""}
      <button type="button" data-rel-export="${kind}" class="btn-primary">Exportar PDF</button>
    </div>`;
  }

  function horasHtml() {
    const rows = filtered();
    const l = T.pt;
    const showMoney = isAdmin();
    const clients = [...new Map(rep.rows.map((r) => [norm(clientOf(r)), clientOf(r)]).filter(([k]) => k)).values()].sort((a, b) => a.localeCompare(b, "pt-BR"));
    const filterBar = `<div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 mb-3">
      ${isAdmin() ? `<label class="text-xs text-brand-slate">Pessoa<select id="rel-who" class="${INPUT} mt-1"><option value="all">Toda a equipe</option>${rep.people.map((p) => `<option value="${esc(p.id)}" ${rep.who === p.id ? "selected" : ""}>${esc(p.full_name || "—")}</option>`).join("")}</select></label>` : ""}
      <label class="text-xs text-brand-slate">Cliente<input id="rel-client" list="rel-clients" value="${esc(rep.client)}" placeholder="Todos os clientes" autocomplete="off" class="${INPUT} mt-1" /><datalist id="rel-clients">${clients.map((c) => `<option value="${esc(c)}"></option>`).join("")}</datalist></label>
      <label class="text-xs text-brand-slate">Tipo<select id="rel-type" class="${INPUT} mt-1"><option value="">Todos os tipos</option>${rep.types.map((t) => `<option value="${esc(t.id)}" ${rep.type === t.id ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></label>
      <label class="text-xs text-brand-slate">Situação<select id="rel-status" class="${INPUT} mt-1"><option value="">Todas as situações</option>${Object.entries(l.statuses).map(([k, n]) => `<option value="${k}" ${rep.status === k ? "selected" : ""}>${n}</option>`).join("")}</select></label>
    </div>
    <div class="grid gap-2 sm:grid-cols-3 mb-4">
      <label class="text-xs text-brand-slate">Agrupar por${groupSel("rel-group", rep.group, rep.cross, false).replace("<select", '<select').replace('class="', 'class="mt-1 ')}</label>
      <label class="text-xs text-brand-slate">Cruzar com (colunas)${groupSel("rel-cross", rep.cross, rep.group, true).replace('class="', 'class="mt-1 ')}</label>
      ${showMoney ? `<label class="text-xs text-brand-slate">Mostrar nas colunas<select id="rel-metric" class="${INPUT} mt-1"><option value="hours" ${rep.metric === "hours" ? "selected" : ""}>Horas</option><option value="amount" ${rep.metric === "amount" ? "selected" : ""}>Valor (R$)</option></select></label>` : ""}
    </div>`;
    if (!rows.length) return filterBar + `<div class="card text-sm text-brand-slate text-center py-8">${l.noData}</div>`;
    const ag = aggregate(rows, rep.group, rep.cross, "pt");
    const tot = ag.total;
    const cards = `<div class="grid grid-cols-2 ${showMoney ? "sm:grid-cols-4" : "sm:grid-cols-3"} gap-3 mb-4">
      <div class="stat-card"><p class="stat-label">Horas</p><p class="stat-value">${esc(fmtMin(tot.min))}</p><p class="stat-sub">${tot.n} lançamento(s)</p></div>
      <div class="stat-card"><p class="stat-label">Cobráveis</p><p class="stat-value">${esc(fmtMin(tot.bill))}</p><p class="stat-sub">${tot.min ? Math.round((tot.bill / tot.min) * 100) : 0}% do total</p></div>
      <div class="stat-card"><p class="stat-label">Não cobráveis</p><p class="stat-value">${esc(fmtMin(tot.min - tot.bill))}</p><p class="stat-sub">${tot.min ? Math.round(((tot.min - tot.bill) / tot.min) * 100) : 0}% do total</p></div>
      ${showMoney ? `<div class="stat-card"><p class="stat-label">Valor</p><p class="stat-value">${esc(money(tot.amount))}</p><p class="stat-sub">tempo × valor da hora</p></div>` : ""}
    </div>`;
    const gl = { month: l.month, person: l.person, client: l.client, type: l.type, process: l.process, status: l.status }[rep.group];
    let table;
    if (!rep.cross) {
      const body = ag.glist.map(([, g]) => `<tr class="border-t border-slate-100">
        <td class="py-2 pr-3 text-brand-navy font-medium">${esc(g.label)}</td>
        <td class="py-2 pr-3 text-right whitespace-nowrap">${esc(fmtMin(g.min))}</td>
        <td class="py-2 pr-3 text-right whitespace-nowrap text-brand-slate">${esc(fmtMin(g.bill))}</td>
        <td class="py-2 pr-3 text-right whitespace-nowrap text-brand-slate">${esc(fmtMin(g.min - g.bill))}</td>
        <td class="py-2 pr-3 text-right text-brand-slate">${g.n}</td>
        <td class="py-2 pr-3 w-28"><div class="h-2 rounded-full bg-slate-100 overflow-hidden"><div class="h-2 rounded-full bg-brand-navy" style="width:${tot.min ? Math.max(2, Math.round((g.min / tot.min) * 100)) : 0}%"></div></div></td>
        ${showMoney ? `<td class="py-2 text-right whitespace-nowrap">${esc(money(g.amount))}</td>` : ""}</tr>`).join("");
      table = `<table class="w-full min-w-[640px] text-sm text-left"><thead><tr class="text-xs uppercase text-brand-mist"><th class="pb-2 pr-3">${esc(gl)}</th><th class="pb-2 pr-3 text-right">Horas</th><th class="pb-2 pr-3 text-right">Cobráveis</th><th class="pb-2 pr-3 text-right">Não cobráveis</th><th class="pb-2 pr-3 text-right">Lanç.</th><th class="pb-2 pr-3"></th>${showMoney ? `<th class="pb-2 text-right">Valor</th>` : ""}</tr></thead><tbody>${body}
        <tr class="border-t-2 border-slate-300 font-semibold"><td class="py-2 pr-3">Total</td><td class="py-2 pr-3 text-right">${esc(fmtMin(tot.min))}</td><td class="py-2 pr-3 text-right">${esc(fmtMin(tot.bill))}</td><td class="py-2 pr-3 text-right">${esc(fmtMin(tot.min - tot.bill))}</td><td class="py-2 pr-3 text-right">${tot.n}</td><td></td>${showMoney ? `<td class="py-2 text-right">${esc(money(tot.amount))}</td>` : ""}</tr></tbody></table>`;
    } else {
      const cols = ag.clist.slice(0, 12);
      const cell = (c) => (c ? (rep.metric === "amount" && showMoney ? money(c.amount) : fmtMin(c.min)) : "—");
      const head = cols.map(([, c]) => `<th class="pb-2 px-2 text-right whitespace-nowrap">${esc(c.label)}</th>`).join("");
      const body = ag.glist.map(([, g]) => `<tr class="border-t border-slate-100"><td class="py-2 pr-3 text-brand-navy font-medium">${esc(g.label)}</td>${cols.map(([k]) => `<td class="py-2 px-2 text-right whitespace-nowrap text-brand-slate">${esc(cell(g.cells.get(k)))}</td>`).join("")}<td class="py-2 pl-2 text-right whitespace-nowrap font-medium">${esc(cell({ min: g.min, amount: g.amount }))}</td></tr>`).join("");
      const foot = `<tr class="border-t-2 border-slate-300 font-semibold"><td class="py-2 pr-3">Total</td>${cols.map(([, c]) => `<td class="py-2 px-2 text-right whitespace-nowrap">${esc(cell(c))}</td>`).join("")}<td class="py-2 pl-2 text-right whitespace-nowrap">${esc(cell({ min: tot.min, amount: tot.amount }))}</td></tr>`;
      table = `<table class="w-full text-sm text-left"><thead><tr class="text-xs uppercase text-brand-mist"><th class="pb-2 pr-3">${esc(gl)}</th>${head}<th class="pb-2 pl-2 text-right">Total</th></tr></thead><tbody>${body}${foot}</tbody></table>${ag.clist.length > 12 ? `<p class="text-xs text-brand-slate mt-2">Mostrando as 12 maiores colunas de ${ag.clist.length}. O total considera todas.</p>` : ""}`;
    }
    const detail = rows.slice().sort((a, b) => (a.work_date < b.work_date ? 1 : a.work_date > b.work_date ? -1 : b.id - a.id));
    const shown = detail.slice(0, rep.shown);
    const dbody = shown.map((r) => `<tr class="border-t border-slate-100 align-top">
      <td class="py-2 pr-3 whitespace-nowrap text-brand-slate">${esc(formatDateBR(r.work_date))}</td>
      <td class="py-2 pr-3 text-brand-navy">${esc(clientOf(r) || "—")}</td>
      <td class="py-2 pr-3">${esc(r.process_id ? procOf(r) : l.noProc)}</td>
      <td class="py-2 pr-3 text-brand-slate">${r.kind ? `<span class="block text-xs">${esc(r.kind)}</span>` : ""}${esc(r.description)}</td>
      <td class="py-2 pr-3 text-brand-slate whitespace-nowrap">${esc(personName(r.user_id))}</td>
      <td class="py-2 pr-3 text-brand-slate">${esc(tName(r.type_id, "pt"))}</td>
      <td class="py-2 text-right whitespace-nowrap font-medium">${esc(fmtMin(r.minutes))}</td>${showMoney ? `<td class="py-2 pl-3 text-right whitespace-nowrap text-brand-slate">${esc(money(r.amount))}</td>` : ""}</tr>`).join("");
    return filterBar + cards + `<div class="card overflow-x-auto">${table}</div>
      <h3 class="font-heading text-base font-semibold text-brand-navy mt-6 mb-2">Lançamentos (${detail.length})</h3>
      <div class="card overflow-x-auto"><table class="w-full min-w-[900px] text-sm text-left"><thead><tr class="text-xs uppercase text-brand-mist"><th class="pb-2 pr-3">Data</th><th class="pb-2 pr-3">Cliente</th><th class="pb-2 pr-3">Processo ou caso</th><th class="pb-2 pr-3">Descrição</th><th class="pb-2 pr-3">Pessoa</th><th class="pb-2 pr-3">Tipo</th><th class="pb-2 text-right">Tempo</th>${showMoney ? `<th class="pb-2 pl-3 text-right">Valor</th>` : ""}</tr></thead><tbody>${dbody}</tbody></table></div>
      ${detail.length > shown.length ? `<div class="mt-3 text-center"><button type="button" data-rel-more="1" class="px-4 py-2 text-sm rounded-full border border-slate-200 bg-white hover:bg-slate-100">Mostrar mais ${Math.min(100, detail.length - shown.length)}</button></div>` : ""}`
      + exportBar("horas");
  }

  function prodHtml() {
    const data = productivity();
    const l = T.pt;
    if (!data.length) return `<div class="card text-sm text-brand-slate text-center py-8">Sem dados neste período.</div>`;
    const pct = (a, b) => (b ? Math.round((a / b) * 100) + "%" : "—");
    const body = data.map((r) => `<tr class="border-t border-slate-100">
      <td class="py-2 pr-3 text-brand-navy font-medium">${esc(r.name || l.noPerson)}</td>
      <td class="py-2 pr-3 text-right whitespace-nowrap">${esc(fmtMin(r.min))}</td>
      <td class="py-2 pr-3 text-right whitespace-nowrap text-brand-slate">${r.noGoal ? "isento(a)" : r.id ? `${r.met} de ${r.days}` : "—"}</td>
      <td class="py-2 pr-3 text-right text-brand-slate">${r.id && !r.noGoal ? pct(r.met, r.days) : "—"}</td>
      <td class="py-2 pr-3 text-right whitespace-nowrap text-brand-slate">${r.id && !r.noGoal ? esc(fmtMin(r.avg)) : "—"}</td>
      <td class="py-2 pr-3 text-right text-brand-slate">${r.min ? pct(r.bill, r.min) : "—"}</td>
      <td class="py-2 pr-3 text-right">${r.done}</td>
      <td class="py-2 pr-3 text-right text-brand-slate">${r.onTime}</td>
      <td class="py-2 pr-3 text-right ${r.late ? "text-amber-700" : "text-brand-slate"}">${r.late}</td>
      <td class="py-2 pr-3 text-right ${r.overdue ? "text-rose-700 font-medium" : "text-brand-slate"}">${r.overdue}</td>
      <td class="py-2 text-right text-brand-slate">${r.open}</td></tr>`).join("");
    return `<div class="card overflow-x-auto"><table class="w-full min-w-[820px] text-sm text-left"><thead><tr class="text-xs uppercase text-brand-mist"><th class="pb-2 pr-3">Pessoa</th><th class="pb-2 pr-3 text-right">Horas</th><th class="pb-2 pr-3 text-right">Meta batida</th><th class="pb-2 pr-3 text-right">%</th><th class="pb-2 pr-3 text-right">Média/dia útil</th><th class="pb-2 pr-3 text-right">% cobrável</th><th class="pb-2 pr-3 text-right">Concluídas</th><th class="pb-2 pr-3 text-right">No prazo</th><th class="pb-2 pr-3 text-right">Fora do prazo</th><th class="pb-2 pr-3 text-right">Atrasadas hoje</th><th class="pb-2 text-right">Em aberto</th></tr></thead><tbody>${body}</tbody></table></div>
      <p class="text-xs text-brand-slate mt-2">Meta batida: dias úteis já fechados em que a pessoa lançou ao menos a meta diária (6h advogado, 4h30 estagiário), descontados fins de semana, feriados, férias aprovadas e dias após a saída. Pessoas isentas da meta aparecem como “isento(a)”. Todas as horas contam, inclusive as não cobráveis. Atividades contadas pelo responsável; “No prazo” é concluída até a data de vencimento. “Atrasadas hoje” e “Em aberto” mostram a situação de hoje, independentemente do período.</p>`
      + exportBar("prod");
  }

  function paint() {
    const root = $("rel-root");
    if (!root) return;
    const note = isAdmin() ? "" : `<p class="text-xs text-brand-slate mb-3">Você vê apenas as suas próprias horas e atividades.</p>`;
    let body;
    if (rep.err) body = `<p class="text-sm text-rose-700">Não foi possível carregar o relatório: ${esc(rep.err)}</p>`;
    else if (!rep.loaded && rep.loading) body = `<p class="text-sm text-brand-slate">Carregando…</p>`;
    else body = (rep.loading ? `<p class="text-xs text-brand-slate mb-2">Atualizando…</p>` : "") + (rep.tab === "horas" ? horasHtml() : prodHtml());
    // mantém a posição do cursor ao digitar no filtro de cliente
    const active = document.activeElement?.id;
    root.innerHTML = tabs() + note + periodBar() + body;
    if (active === "rel-client") { const el = $("rel-client"); if (el) { el.focus(); const n = el.value.length; try { el.setSelectionRange(n, n); } catch (_) {} } }
  }

  // ---- PDF (prévia + imprimir) ---------------------------------------------------
  function periodText(lang) {
    return `${fmtDate(rep.from, lang)} – ${fmtDate(rep.to, lang)}`;
  }

  function docHoras(lang, incDetails, incValues, incPerson) {
    const t = T[lang];
    const rows = filtered();
    const showMoney = isAdmin() && incValues;
    // Sem os nomes dos advogados: agrupar ou cruzar por pessoa mostraria os nomes, então o PDF agrupa por cliente.
    const grp = !incPerson && rep.group === "person" ? "client" : rep.group;
    const crs = !incPerson && rep.cross === "person" ? "" : rep.cross;
    const ag = aggregate(rows, grp, crs, lang);
    const tot = ag.total;
    const gl = { month: t.month, person: t.person, client: t.client, type: t.type, process: t.process, status: t.status }[grp];
    const flt = [];
    if (incPerson && rep.who !== "all") flt.push(`${t.person}: ${personName(rep.who)}`);
    if (rep.client) flt.push(`${t.client}: ${rep.client}`);
    if (rep.type) flt.push(`${t.type}: ${tName(rep.type, lang)}`);
    if (rep.status) flt.push(`${t.status}: ${t.statuses[rep.status]}`);
    let table;
    if (!crs) {
      table = `<table class="rp-table"><thead><tr><th>${esc(gl)}</th><th class="r">${t.hours}</th><th class="r">${t.billable}</th><th class="r">${t.nonbill}</th><th class="r">${t.entries}</th><th class="r">${t.share}</th>${showMoney ? `<th class="r">${t.value}</th>` : ""}</tr></thead><tbody>
        ${ag.glist.map(([, g]) => `<tr><td>${esc(g.label)}</td><td class="r">${esc(fmtMin(g.min, lang))}</td><td class="r">${esc(fmtMin(g.bill, lang))}</td><td class="r">${esc(fmtMin(g.min - g.bill, lang))}</td><td class="r">${g.n}</td><td class="r">${tot.min ? Math.round((g.min / tot.min) * 100) : 0}%</td>${showMoney ? `<td class="r">${esc(money(g.amount, lang))}</td>` : ""}</tr>`).join("")}
        <tr class="tot"><td>${t.total}</td><td class="r">${esc(fmtMin(tot.min, lang))}</td><td class="r">${esc(fmtMin(tot.bill, lang))}</td><td class="r">${esc(fmtMin(tot.min - tot.bill, lang))}</td><td class="r">${tot.n}</td><td class="r">100%</td>${showMoney ? `<td class="r">${esc(money(tot.amount, lang))}</td>` : ""}</tr></tbody></table>`;
    } else {
      const cols = ag.clist.slice(0, 10);
      const cell = (c) => (c ? (rep.metric === "amount" && showMoney ? money(c.amount, lang) : fmtMin(c.min, lang)) : "—");
      table = `<table class="rp-table"><thead><tr><th>${esc(gl)}</th>${cols.map(([, c]) => `<th class="r">${esc(c.label)}</th>`).join("")}<th class="r">${t.total}</th></tr></thead><tbody>
        ${ag.glist.map(([, g]) => `<tr><td>${esc(g.label)}</td>${cols.map(([k]) => `<td class="r">${esc(cell(g.cells.get(k)))}</td>`).join("")}<td class="r">${esc(cell({ min: g.min, amount: g.amount }))}</td></tr>`).join("")}
        <tr class="tot"><td>${t.total}</td>${cols.map(([, c]) => `<td class="r">${esc(cell(c))}</td>`).join("")}<td class="r">${esc(cell({ min: tot.min, amount: tot.amount }))}</td></tr></tbody></table>`;
    }
    const det = incDetails
      ? `<h2>${t.details} (${rows.length})</h2><table class="rp-table rp-small"><thead><tr><th>${t.date}</th><th>${t.client}</th><th>${t.process}</th><th>${t.description}</th>${incPerson ? `<th>${t.person}</th>` : ""}<th>${t.type}</th><th class="r">${t.hours}</th>${showMoney ? `<th class="r">${t.value}</th>` : ""}</tr></thead><tbody>
        ${rows.slice().sort((a, b) => (a.work_date < b.work_date ? -1 : a.work_date > b.work_date ? 1 : a.id - b.id)).map((r) => `<tr><td class="nw">${esc(fmtDate(r.work_date, lang))}</td><td>${esc(clientOf(r) || "—")}</td><td>${esc(r.process_id ? procOf(r) : t.noProc)}</td><td>${r.kind ? `<i>${esc(r.kind)}</i> — ` : ""}${esc(r.description)}</td>${incPerson ? `<td class="nw">${esc(personName(r.user_id))}</td>` : ""}<td>${esc(tName(r.type_id, lang))}</td><td class="r nw">${esc(fmtMin(r.minutes, lang))}</td>${showMoney ? `<td class="r nw">${esc(money(r.amount, lang))}</td>` : ""}</tr>`).join("")}</tbody></table>`
      : "";
    return `<div class="rp-head"><div><p class="rp-firm">${t.firm}</p><h1>${t.hoursTitle}</h1></div><p class="rp-meta">${t.period}: ${esc(periodText(lang))}<br>${t.generated}: ${esc(fmtDate(today(), lang))}</p></div>
      ${flt.length ? `<p class="rp-filters">${t.filters}: ${esc(flt.join(" · "))}</p>` : ""}
      <p class="rp-filters">${t.groupedBy}: ${esc(gl)}${crs ? " × " + esc({ month: t.month, person: t.person, client: t.client, type: t.type, process: t.process, status: t.status }[crs]) : ""}</p>
      ${rows.length ? table + det : `<p>${t.noData}</p>`}
      <p class="rp-foot">${t.descNote}</p>`;
  }

  function docProd(lang) {
    const t = T[lang];
    const data = productivity();
    const pct = (a, b) => (b ? Math.round((a / b) * 100) + "%" : "—");
    return `<div class="rp-head"><div><p class="rp-firm">${t.firm}</p><h1>${t.prodTitle}</h1></div><p class="rp-meta">${t.period}: ${esc(periodText(lang))}<br>${t.generated}: ${esc(fmtDate(today(), lang))}</p></div>
      <table class="rp-table"><thead><tr><th>${t.person}</th><th class="r">${t.hours}</th><th class="r">${t.goalDays}</th><th class="r">%</th><th class="r">${t.avg}</th><th class="r">${t.billablePct}</th><th class="r">${t.done}</th><th class="r">${t.onTime}</th><th class="r">${t.late}</th><th class="r">${t.overdue}</th><th class="r">${t.open}</th></tr></thead><tbody>
      ${data.map((r) => `<tr><td>${esc(r.name || t.noPerson)}</td><td class="r">${esc(fmtMin(r.min, lang))}</td><td class="r">${r.noGoal ? (lang === "en" ? "exempt" : "isento(a)") : r.id ? `${r.met}/${r.days}` : "—"}</td><td class="r">${r.id && !r.noGoal ? pct(r.met, r.days) : "—"}</td><td class="r">${r.id && !r.noGoal ? esc(fmtMin(r.avg, lang)) : "—"}</td><td class="r">${r.min ? pct(r.bill, r.min) : "—"}</td><td class="r">${r.done}</td><td class="r">${r.onTime}</td><td class="r">${r.late}</td><td class="r">${r.overdue}</td><td class="r">${r.open}</td></tr>`).join("")}</tbody></table>
      <p class="rp-foot">${t.prodNote}</p>`;
  }

  function openPreview(kind) {
    rep.preview = kind;
    let host = $("rel-print");
    if (!host) { host = document.createElement("div"); host.id = "rel-print"; document.body.appendChild(host); wirePreview(host); }
    const lang = rep.lang;
    const doc = kind === "prod" ? docProd(lang) : docHoras(lang, rep.incDetails, rep.incValues, rep.incPerson || !isAdmin());
    host.innerHTML = `<div class="rp-bar"><button type="button" data-rp-print="1" class="btn-primary">Imprimir / Salvar como PDF</button><button type="button" data-rp-close="1" class="px-4 py-2 text-sm rounded-full border border-slate-200 bg-white hover:bg-slate-100">Fechar</button><span class="text-xs text-brand-slate">Na janela de impressão, escolha “Salvar como PDF”.</span></div><div class="rp-page">${doc}</div>`;
    host.classList.add("is-open");
    document.body.classList.add("rp-open");
    window.scrollTo({ top: 0 });
  }

  function closePreview() {
    rep.preview = null;
    const host = $("rel-print");
    if (host) { host.classList.remove("is-open"); host.innerHTML = ""; }
    document.body.classList.remove("rp-open");
  }

  function wirePreview(host) {
    host.addEventListener("click", (e) => {
      if (e.target.closest("[data-rp-print]")) return void window.print();
      if (e.target.closest("[data-rp-close]")) closePreview();
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && rep.preview) closePreview(); });
  }

  // ---- ligação -------------------------------------------------------------------
  function setPreset(k) {
    if (k === "month") [rep.from, rep.to] = monthRange(0);
    else if (k === "prev") [rep.from, rep.to] = monthRange(-1);
    else if (k === "year") { const y = new Date().getFullYear(); rep.from = `${y}-01-01`; rep.to = `${y}-12-31`; }
    else { rep.from = "2020-01-01"; rep.to = toISODate(new Date(new Date().getFullYear(), 11, 31)); }
    rep.shown = 100;
    loadPeriod();
  }

  function wire(root) {
    root.addEventListener("click", (e) => {
      const t = e.target;
      const tab = t.closest("[data-rel-tab]");
      if (tab) { rep.tab = tab.dataset.relTab; return paint(); }
      const pre = t.closest("[data-rel-preset]");
      if (pre) return setPreset(pre.dataset.relPreset);
      if (t.closest("[data-rel-more]")) { rep.shown += 100; return paint(); }
      const ex = t.closest("[data-rel-export]");
      if (ex) openPreview(ex.dataset.relExport);
    });
    root.addEventListener("change", (e) => {
      const id = e.target.id;
      const v = e.target.value;
      if (id === "rel-from" || id === "rel-to") {
        if (id === "rel-from") rep.from = v; else rep.to = v;
        if (rep.from && rep.to && rep.from <= rep.to) { rep.shown = 100; loadPeriod(); }
        return;
      }
      if (id === "rel-who") rep.who = v;
      else if (id === "rel-client") rep.client = v.trim();
      else if (id === "rel-type") rep.type = v;
      else if (id === "rel-status") rep.status = v;
      else if (id === "rel-group") { rep.group = v; if (rep.cross === v) rep.cross = ""; }
      else if (id === "rel-cross") rep.cross = v;
      else if (id === "rel-metric") rep.metric = v;
      else if (id === "rel-lang") { rep.lang = v; return; }
      else if (id === "rel-incdet") { rep.incDetails = e.target.checked; return; }
      else if (id === "rel-incval") { rep.incValues = e.target.checked; return; }
      else if (id === "rel-incperson") { rep.incPerson = e.target.checked; return; }
      else return;
      rep.shown = 100;
      paint();
    });
  }

  async function renderReports() {
    const root = $("rel-root");
    if (!root) return;
    if (!rep.wired) { wire(root); rep.wired = true; }
    if (!isAdmin()) rep.who = currentUser?.id || "all";
    await loadPeriod();
  }

  const prevOpen = window.hubModalOpen;
  window.hubModalOpen = () => !!(prevOpen && prevOpen()) || !!rep.preview;
  const prevClose = window.hubCloseModals;
  window.hubCloseModals = () => { if (prevClose) prevClose(); if (rep.preview) closePreview(); };
  window.renderReports = renderReports;
})();
