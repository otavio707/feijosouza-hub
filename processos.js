// ============================================================================
// Hub Feijó Souza — aba Processos e casos. Toda a equipe vê e edita.
// ============================================================================
// Carregado depois do app.js. Usa as globais dele (sb, currentProfile,
// currentUser, escapeHtml, formatDateBR, toISODate, goToPanel) e expõe só
// window.renderProcesses. As travas de verdade são as políticas de RLS e o
// gatilho da seção 38 do _db/schema.sql: só administradores apagam processo ou
// trocam o responsável. Nenhum dado de processo fica neste arquivo.

(function () {
  "use strict";

  const STATUS = {
    ativo: "Ativo",
    suspenso: "Suspenso",
    arquivado: "Arquivado",
    encerrado: "Encerrado",
  };
  const PARTY_ROLES = ["Autor", "Réu", "Requerente", "Requerido", "Exequente", "Executado", "Apelante", "Apelado", "Terceiro interessado", "Outro"];
  const INPUT = "border border-slate-200 rounded-lg px-3 py-2 text-sm bg-white w-full";
  const PAGE_SIZE = 50;

  const st = {
    wired: false,
    token: 0,
    list: [],
    parties: [],
    people: [],
    loaded: false,
    q: "",
    fStatus: "ativo",
    fResp: "",
    page: 0,
    view: "list", // "list" | "detail"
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
  const personName = (id) => st.people.find((p) => p.id === id)?.full_name || "";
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

  async function loadList() {
    const [list, parties, people] = await Promise.all([
      fetchAll(() =>
        sb.from("processes")
          .select("id,cnj_number,title,client_name,folder,action_type,court,instance,status,responsible_id,last_movement_on")
          .order("id")
      ),
      fetchAll(() => sb.from("process_parties").select("id,process_id,name,is_client").order("id")),
      sb.from("profiles").select("id,full_name").order("full_name").then(({ data, error }) => {
        if (error) throw error;
        return data || [];
      }),
    ]);
    st.list = list;
    st.parties = parties;
    st.people = people;
    st.loaded = true;
  }

  async function loadDetail(id) {
    const [p, parties, history] = await Promise.all([
      sb.from("processes").select("*").eq("id", id).single(),
      sb.from("process_parties").select("*").eq("process_id", id).order("id"),
      sb.from("process_history").select("*").eq("process_id", id).order("occurred_on", { ascending: false }).order("id", { ascending: false }),
    ]);
    if (p.error) throw p.error;
    if (parties.error) throw parties.error;
    if (history.error) throw history.error;
    st.detail = { process: p.data, parties: parties.data || [], history: history.data || [] };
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
        if (st.fResp === "__mine") {
          if (r.responsible_id !== currentUser?.id) return false;
        } else if (st.fResp === "__none") {
          if (r.responsible_id) return false;
        } else if (st.fResp && r.responsible_id !== st.fResp) return false;
        if (!q) return true;
        const hay = norm([r.title, r.cnj_number, r.client_name, r.folder, r.action_type, r.court, ...(partyByProc.get(r.id) || []).map((x) => x.name)].join(" | "));
        return q.split(/\s+/).every((w) => hay.includes(w));
      })
      .sort((a, b) => String(b.last_movement_on || "").localeCompare(String(a.last_movement_on || "")) || b.id - a.id);
  }

  function listHtml() {
    const rows = filtered();
    const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    if (st.page >= pages) st.page = pages - 1;
    const slice = rows.slice(st.page * PAGE_SIZE, (st.page + 1) * PAGE_SIZE);
    const respOpts =
      `<option value="">Todos os responsáveis</option><option value="__mine" ${st.fResp === "__mine" ? "selected" : ""}>Meus processos</option>` +
      st.people.map((p) => `<option value="${esc(p.id)}" ${st.fResp === p.id ? "selected" : ""}>${esc(p.full_name || "—")}</option>`).join("") +
      `<option value="__none" ${st.fResp === "__none" ? "selected" : ""}>Sem responsável</option>`;
    const statusOpts = [["ativo", "Ativos"], ["todos", "Todos"], ["suspenso", "Suspensos"], ["arquivado", "Arquivados"], ["encerrado", "Encerrados"]]
      .map(([k, l]) => `<option value="${k}" ${st.fStatus === k ? "selected" : ""}>${l}</option>`).join("");
    const body = slice.length
      ? slice.map((r) => `
          <tr class="border-t border-slate-100 hover:bg-slate-50 cursor-pointer" data-proc-open="${r.id}">
            <td class="px-3 py-2 align-top">
              <p class="text-sm font-medium text-brand-navy">${esc(r.title)}</p>
              <p class="text-xs text-brand-slate">${esc(r.cnj_number || "Sem número")}${r.status !== "ativo" ? ` · ${esc(STATUS[r.status])}` : ""}</p>
            </td>
            <td class="px-3 py-2 align-top text-sm">${esc(r.client_name || "—")}${r.folder ? `<p class="text-xs text-brand-slate">${esc(r.folder)}</p>` : ""}</td>
            <td class="px-3 py-2 align-top text-sm">${esc(r.action_type || "—")}${r.court ? `<p class="text-xs text-brand-slate">${esc(r.court)}</p>` : ""}</td>
            <td class="px-3 py-2 align-top text-sm whitespace-nowrap" title="${esc(personName(r.responsible_id))}">${esc(initials(personName(r.responsible_id)) || "—")}</td>
            <td class="px-3 py-2 align-top text-sm whitespace-nowrap">${r.last_movement_on ? esc(formatDateBR(r.last_movement_on)) : "—"}</td>
          </tr>`).join("")
      : `<tr><td colspan="5" class="px-3 py-6 text-sm text-brand-slate text-center">${st.list.length ? "Nenhum processo com esses filtros." : "Ainda não há processos cadastrados."}</td></tr>`;
    return `
      <div class="flex flex-wrap items-center gap-2 mb-3">
        <input id="proc-q" type="search" value="${esc(st.q)}" placeholder="Buscar por nome, número, cliente ou parte" class="${INPUT} sm:max-w-sm" />
        <select id="proc-fstatus" class="${INPUT} sm:w-auto">${statusOpts}</select>
        <select id="proc-fresp" class="${INPUT} sm:w-auto">${respOpts}</select>
        <button type="button" data-proc="new" class="btn-primary sm:ml-auto">Novo processo</button>
      </div>
      <div class="card !p-0 overflow-x-auto">
        <table class="w-full min-w-[720px]">
          <thead><tr class="text-left text-xs font-medium text-brand-slate">
            <th class="px-3 py-2">Processo</th><th class="px-3 py-2">Cliente e pasta</th><th class="px-3 py-2">Ação e foro</th><th class="px-3 py-2">Resp.</th><th class="px-3 py-2">Últ. mov.</th>
          </tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>
      <div class="flex items-center justify-between mt-3 text-sm text-brand-slate">
        <span>${rows.length} ${rows.length === 1 ? "processo" : "processos"}</span>
        ${pages > 1 ? `<span class="flex items-center gap-3">
          <button type="button" data-proc="prev" class="underline ${st.page === 0 ? "opacity-40 pointer-events-none" : ""}">Anterior</button>
          <span>Página ${st.page + 1} de ${pages}</span>
          <button type="button" data-proc="next" class="underline ${st.page >= pages - 1 ? "opacity-40 pointer-events-none" : ""}">Próxima</button></span>` : ""}
      </div>`;
  }

  // --------------------------------------------------------------------------
  // Pasta do processo
  // --------------------------------------------------------------------------

  function dl(label, value) {
    return `<div><dt class="text-xs text-brand-slate">${esc(label)}</dt><dd class="text-sm text-brand-navy">${value || "—"}</dd></div>`;
  }

  function detailHtml() {
    const d = st.detail;
    if (!d) return `<p class="text-sm text-brand-slate">Carregando…</p>`;
    const p = d.process;
    const tabBtn = (k, l) => `<button type="button" data-proc-tab="${k}" class="px-3 py-1.5 text-sm rounded-full ${st.tab === k ? "bg-brand-navy text-white" : "text-brand-slate hover:bg-slate-100"}">${l}</button>`;
    const header = `
      <div class="flex flex-wrap items-start gap-3 mb-4">
        <div class="min-w-0">
          <h2 class="font-heading text-lg font-semibold text-brand-navy">${esc(p.title)}</h2>
          <p class="text-sm text-brand-slate">${esc(p.cnj_number || "Sem número")} · ${esc(STATUS[p.status] || p.status)}${p.instance ? ` · ${esc(p.instance)}` : ""}</p>
        </div>
        <div class="flex gap-2 sm:ml-auto">
          <button type="button" data-proc="edit" class="btn-primary">Editar</button>
          <button type="button" data-proc="back-list" class="text-sm text-brand-slate underline">Voltar à lista</button>
        </div>
      </div>
      <div class="flex gap-2 mb-4">${tabBtn("resumo", "Resumo")}${tabBtn("historico", `Histórico (${d.history.length})`)}</div>`;
    let body;
    if (st.tab === "historico") {
      body = historyHtml(d);
    } else {
      const parties = d.parties.length
        ? `<ul class="text-sm space-y-1">${d.parties.map((x) => `<li><span class="text-brand-navy">${esc(x.name)}</span> <span class="text-xs text-brand-slate">${esc(x.role || "")}${x.is_client ? " · cliente" : ""}</span></li>`).join("")}</ul>`
        : `<p class="text-sm text-brand-slate">Nenhuma parte cadastrada.</p>`;
      body = `
        <div class="grid lg:grid-cols-2 gap-4">
          <div class="card">
            <h3 class="font-heading text-base font-semibold text-brand-navy mb-3">Dados do processo</h3>
            <dl class="grid sm:grid-cols-2 gap-3">
              ${dl("Cliente", esc(p.client_name))}
              ${dl("Pasta", esc(p.folder))}
              ${dl("Ação", esc(p.action_type))}
              ${dl("Foro / juízo", esc(p.court))}
              ${dl("Responsável", esc(personName(p.responsible_id)))}
              ${dl("Valor da causa", p.cause_value != null ? esc(money(p.cause_value)) : "")}
              ${dl("Distribuído em", p.distributed_on ? esc(formatDateBR(p.distributed_on)) : "")}
              ${dl("Última movimentação", p.last_movement_on ? esc(formatDateBR(p.last_movement_on)) : "")}
            </dl>
            ${p.notes ? `<div class="mt-4"><p class="text-xs text-brand-slate">Observações</p><p class="text-sm text-brand-navy whitespace-pre-wrap">${esc(p.notes)}</p></div>` : ""}
          </div>
          <div class="card">
            <h3 class="font-heading text-base font-semibold text-brand-navy mb-3">Partes</h3>
            ${parties}
          </div>
        </div>`;
    }
    return header + body;
  }

  function historyHtml(d) {
    const form = `
      <div class="card mb-4">
        <div class="grid sm:grid-cols-[160px_160px_1fr] gap-3">
          <label class="text-xs text-brand-slate">Data<input id="proc-h-date" type="date" value="${esc(toISODate(new Date()))}" class="${INPUT} mt-1" /></label>
          <label class="text-xs text-brand-slate">Tipo<select id="proc-h-kind" class="${INPUT} mt-1"><option value="andamento">Andamento</option><option value="nota">Anotação da equipe</option></select></label>
          <label class="text-xs text-brand-slate">Texto<textarea id="proc-h-body" rows="2" maxlength="10000" class="${INPUT} mt-1"></textarea></label>
        </div>
        <div class="mt-3"><button type="button" data-proc="add-history" class="btn-primary">Adicionar ao histórico</button></div>
      </div>`;
    const items = d.history.length
      ? d.history.map((h) => {
          const mine = h.created_by === currentUser?.id || isAdmin();
          return `<li class="border-t border-slate-100 py-3 first:border-t-0">
            <p class="text-xs text-brand-slate">${esc(formatDateBR(h.occurred_on))} · ${h.kind === "nota" ? "Anotação" : "Andamento"}${h.created_by ? ` · ${esc(personName(h.created_by))}` : ""}
              ${mine ? `<button type="button" data-proc-del-h="${h.id}" class="ml-2 underline">Apagar</button>` : ""}</p>
            <p class="text-sm text-brand-navy whitespace-pre-wrap">${esc(h.body)}</p></li>`;
        }).join("")
      : `<li class="text-sm text-brand-slate">Nenhum lançamento no histórico.</li>`;
    return form + `<div class="card"><ul>${items}</ul></div>`;
  }

  // --------------------------------------------------------------------------
  // Formulário (criar / editar)
  // --------------------------------------------------------------------------

  function openForm(id) {
    if (id == null) {
      st.modal = { id: null, draft: { status: "ativo", responsible_id: currentUser?.id || null }, parties: [{ name: "", role: "", is_client: false }], error: null };
    } else {
      const p = st.detail.process;
      st.modal = { id, draft: { ...p }, parties: st.detail.parties.map((x) => ({ name: x.name, role: x.role || "", is_client: !!x.is_client })), error: null };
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
    const respField = isAdmin() || m.id == null
      ? fld("Responsável", `<select id="pf-resp" class="${INPUT} mt-1" ${!isAdmin() && m.id == null ? "disabled" : ""}>${respOpts}</select>`)
      : fld("Responsável (só administradores trocam)", `<input type="text" value="${esc(personName(d.responsible_id))}" class="${INPUT} mt-1 bg-slate-50" disabled />`);
    return `
      <div class="fixed inset-0 z-50 bg-black/40 flex items-start justify-center overflow-y-auto p-4" data-proc="modal-backdrop">
        <div class="card w-full max-w-3xl mt-6" role="dialog" aria-modal="true">
          <h3 class="font-heading text-base font-semibold text-brand-navy mb-4">${m.id == null ? "Novo processo" : "Editar processo"}</h3>
          <div class="grid sm:grid-cols-2 gap-3">
            ${fld("Título (nomes das partes)", t("pf-title", d.title, 300), "sm:col-span-2")}
            ${fld("Número do processo (CNJ)", t("pf-cnj", d.cnj_number, 40, "0000000-00.0000.0.00.0000"))}
            ${fld("Situação", `<select id="pf-status" class="${INPUT} mt-1">${Object.entries(STATUS).map(([k, l]) => `<option value="${k}" ${d.status === k ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
            ${fld("Cliente", t("pf-client", d.client_name, 200))}
            ${fld("Pasta", t("pf-folder", d.folder, 200))}
            ${fld("Ação", t("pf-action", d.action_type, 200))}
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
    const title = v("pf-title");
    if (!title) return { error: "Informe o título do processo." };
    const parties = [...document.querySelectorAll("#pf-parties [data-party]")]
      .map((row) => ({
        name: row.querySelector('[data-pf="name"]').value.trim(),
        role: row.querySelector('[data-pf="role"]').value || null,
        is_client: row.querySelector('[data-pf="is_client"]').checked,
      }))
      .filter((x) => x.name);
    const row = {
      title,
      cnj_number: nul(v("pf-cnj")),
      status: v("pf-status") || "ativo",
      client_name: nul(v("pf-client")),
      folder: nul(v("pf-folder")),
      action_type: nul(v("pf-action")),
      court: nul(v("pf-court")),
      instance: nul(v("pf-instance")),
      cause_value: cause,
      distributed_on: nul(v("pf-dist")),
      last_movement_on: nul(v("pf-lastmov")),
      notes: nul(v("pf-notes")),
    };
    const resp = $("pf-resp");
    if (resp && !resp.disabled) row.responsible_id = resp.value || null;
    return { row, parties };
  }

  async function saveForm() {
    const m = st.modal;
    const r = readForm();
    if (r.error) return setModalError(r.error);
    const btn = document.querySelector('[data-proc="save"]');
    if (btn) btn.disabled = true;
    try {
      let id = m.id;
      if (id == null) {
        const { data, error } = await sb.from("processes").insert(r.row).select("id").single();
        if (error) throw error;
        id = data.id;
      } else {
        const { error } = await sb.from("processes").update(r.row).eq("id", id);
        if (error) throw error;
        const del = await sb.from("process_parties").delete().eq("process_id", id);
        if (del.error) throw del.error;
      }
      if (r.parties.length) {
        const { error } = await sb.from("process_parties").insert(r.parties.map((x) => ({ ...x, process_id: id })));
        if (error) throw error;
      }
      st.modal = null;
      renderModal();
      await loadList();
      await openProcess(id, st.tab);
      flash("Processo salvo.");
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
      const { error } = await sb.from("processes").delete().eq("id", m.id);
      if (error) throw error;
      st.modal = null;
      renderModal();
      await loadList();
      st.view = "list";
      st.detail = null;
      render();
      flash("Processo apagado.");
    } catch (e) {
      setModalError("Não foi possível apagar: " + (e.message || e));
    }
  }

  // --------------------------------------------------------------------------
  // Histórico
  // --------------------------------------------------------------------------

  async function addHistory() {
    const body = ($("proc-h-body")?.value || "").trim();
    const date = $("proc-h-date")?.value;
    if (!body || !date) return flash("Preencha a data e o texto.", "error");
    const { error } = await sb.from("process_history").insert({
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
    const { error } = await sb.from("process_history").delete().eq("id", id);
    if (error) return flash("Não foi possível apagar: " + error.message, "error");
    await loadDetail(st.openId);
    render();
  }

  // --------------------------------------------------------------------------
  // Navegação e montagem
  // --------------------------------------------------------------------------

  async function openProcess(id, tab) {
    st.view = "detail";
    st.openId = id;
    st.tab = tab || "resumo";
    st.detail = null;
    render();
    try {
      await loadDetail(id);
    } catch (e) {
      st.view = "list";
      render();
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
    root.addEventListener("input", (e) => {
      if (e.target.id === "proc-q") {
        st.q = e.target.value;
        st.page = 0;
        render();
      }
    });
    root.addEventListener("change", (e) => {
      if (e.target.id === "proc-fstatus") { st.fStatus = e.target.value; st.page = 0; render(); }
      if (e.target.id === "proc-fresp") { st.fResp = e.target.value; st.page = 0; render(); }
    });
    root.addEventListener("click", (e) => {
      const t = e.target;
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
        case "delete": return void deleteProcess();
        case "add-party": syncParties(); st.modal.parties.push({ name: "", role: "", is_client: false }); return renderModal();
        case "add-history": return void addHistory();
        case "back-list": st.view = "list"; st.detail = null; return render();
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
    d.title = g("pf-title"); d.cnj_number = g("pf-cnj"); d.status = g("pf-status"); d.client_name = g("pf-client");
    d.folder = g("pf-folder"); d.action_type = g("pf-action"); d.court = g("pf-court"); d.instance = g("pf-instance");
    d.distributed_on = g("pf-dist"); d.last_movement_on = g("pf-lastmov"); d.notes = g("pf-notes");
    const resp = $("pf-resp");
    if (resp && !resp.disabled) d.responsible_id = resp.value || null;
    const val = g("pf-value");
    d.cause_value = val ? val : null;
  }

  async function renderProcesses() {
    const root = $("proc-root");
    if (!root) return;
    if (!st.wired) {
      root.innerHTML = `<div id="proc-flash" class="hidden"></div><div id="proc-body"></div><div id="proc-modal"></div>`;
      wire(root);
      st.wired = true;
    }
    const token = ++st.token;
    st.view = "list";
    st.detail = null;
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
})();
