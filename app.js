// ============================================================================
// Nemo — lógica principal (vanilla JS + Supabase)
// ============================================================================

const cfg = window.HUB_CONFIG;
const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);

document.getElementById("login-office-name").textContent = "Nemo";
document.getElementById("app-office-name").textContent = "Nemo";

// Endereço com que a página foi aberta (ex.: #processos/123, vindo de "Abrir em nova guia").
// Guardado antes de o histórico do Nemo reescrever o endereço.
let bootHash = window.location.hash || "";

let currentUser = null;
let currentProfile = null;

const WEEKDAY_LABELS = ["Seg", "Ter", "Qua", "Qui", "Sex"];
const PERIOD_LABELS = { manha: "Manhã", tarde: "Tarde", dia: "Dia" };
const WEEKLY_PERIOD_QUOTA = 4; // 4 períodos = 2 dias inteiros por semana (advogados)

// Um dia conta como "inteiro" se tiver manhã + tarde (advogados) ou o
// período único "dia" (estagiárias, que só trabalham meio período mesmo).
function isFullDayPeriods(periods) {
  return periods.includes("dia") || (periods.includes("manha") && periods.includes("tarde"));
}

// ----------------------------------------------------------------------------
// Auth
// ----------------------------------------------------------------------------

document.getElementById("btn-login").addEventListener("click", async () => {
  const { error } = await sb.auth.signInWithOAuth({
    provider: "azure",
    options: {
      redirectTo: window.location.origin + window.location.pathname,
      scopes: "openid profile email",
    },
  });
  if (error) showLoginError(error.message);
});

document.getElementById("btn-logout").addEventListener("click", async () => {
  await sb.auth.signOut();
  window.location.reload();
});

function showLoginError(msg) {
  const el = document.getElementById("login-error");
  el.textContent = msg;
  el.classList.remove("hidden");
}

// Depois do login via Microsoft, o Supabase processa o token de acesso que
// vem no fragmento da URL (#access_token=...&...). Esse token não deveria
// ficar visível na barra de endereço depois de processado — limpamos o hash
// manualmente por segurança, já que em alguns fluxos de reload/redirect ele
// não é removido sozinho.
function cleanAuthHashFromUrl() {
  if (window.location.hash && /access_token|refresh_token|provider_token/.test(window.location.hash)) {
    window.history.replaceState(null, document.title, window.location.pathname + window.location.search);
  }
}

async function boot() {
  const { data } = await sb.auth.getSession();
  cleanAuthHashFromUrl();
  if (data.session) {
    await enterApp(data.session.user);
  } else {
    // Quem abre um link do Nemo (ex.: #atividade/123) sem estar logado: guardamos o destino
    // para abrir depois do login pela Microsoft, que recarrega a página.
    try {
      if (bootHash && !/access_token|refresh_token|provider_token/.test(bootHash)) sessionStorage.setItem("nemoPendingHash", bootHash);
    } catch (e) { /* sem armazenamento: só não lembra o destino */ }
    document.getElementById("login-screen").classList.remove("hidden");
    document.getElementById("app-screen").classList.add("hidden");
  }
}

async function enterApp(user) {
  currentUser = user;
  document.getElementById("login-screen").classList.add("hidden");
  document.getElementById("app-screen").classList.remove("hidden");

  currentProfile = await ensureProfileLoaded(user);
  // Pessoa desligada do escritório: sem acesso (o login também é bloqueado no Supabase).
  if (currentProfile?.left_at) {
    await sb.auth.signOut();
    document.getElementById("app-screen").classList.add("hidden");
    document.getElementById("login-screen").classList.remove("hidden");
    showLoginError("Este acesso foi encerrado. Em caso de dúvida, fale com a administração.");
    return;
  }
  if (currentProfile?.is_admin && window.setupCrmTile) window.setupCrmTile();
  if (currentProfile?.is_admin && window.setupFinanceTile) window.setupFinanceTile();
  // Itens do menu só para administradores (Comercial e Financeiro).
  document.querySelectorAll("#nav-comercial, #nav-financeiro").forEach((el) => el.classList.toggle("hidden", !currentProfile?.is_admin));

  document.getElementById("welcome-msg").textContent =
    `Olá, ${currentProfile?.full_name || user.email}`;

  setupNav();
  markNav("home");
  hubInit();
  // Carrega os feriados extras (recesso, municipais) ANTES de tudo o que
  // depende de contar dias úteis (dashboard, férias, saldo do perfil).
  await loadHolidays();
  await Promise.all([
    loadDashboardSummary(),
    loadHomeOffice(),
    loadBirthdays(),
    loadAnnouncements(),
    loadVacations(),
    loadInternSchedule(),
    loadManuals(),
    loadStudies(),
    loadRequestsHome(),
    loadHalfDays(),
    loadShiftSwaps(),
    loadProfileTab(),
  ]);
  const routed = await applyBootRoute().catch((e) => { console.error("Endereço:", e); return false; });
  if (!routed && window.renderMeuDia) window.renderMeuDia().catch((e) => console.error("Meu dia:", e));
}

// Abre direto a tela pedida no endereço (#agenda, #processos/123, #processos/pasta/ID, #atividade/ID).
// Sem endereço válido, segue para o "Meu dia" como sempre.
async function applyBootRoute() {
  let h = String(bootHash || "").replace(/^#/, "");
  bootHash = "";
  let pending = "";
  try { pending = sessionStorage.getItem("nemoPendingHash") || ""; sessionStorage.removeItem("nemoPendingHash"); } catch (e) { /* ignora */ }
  if ((!h || /access_token|refresh_token|provider_token/.test(h)) && pending) h = pending.replace(/^#/, "");
  if (!h || /access_token|refresh_token|provider_token/.test(h)) return false;
  const parts = h.split("/");
  const panel = parts[0];
  // #atividade/123: abre a atividade direto (botão dos e-mails de designação).
  if (panel === "atividade" && /^\d+$/.test(parts[1] || "") && window.openActivityById) {
    if (window.renderMeuDia) await window.renderMeuDia().catch((e) => console.error("Meu dia:", e));
    await window.openActivityById(Number(parts[1])).catch((e) => console.error("Atividade:", e));
    return true;
  }
  if (!panel || panel === "home" || !document.getElementById("panel-" + panel)) return false;
  if ((panel === "comercial" || panel === "financeiro") && !currentProfile?.is_admin) return false;
  if (panel === "processos" && parts[1] && window.restoreProcesses) {
    let s = null;
    if (parts[1] === "pasta" && parts[2]) s = { view: "folder", folderId: decodeURIComponent(parts[2]), tab: "resumo", back: [] };
    else if (/^\d+$/.test(parts[1])) s = { view: "detail", openId: Number(parts[1]), tab: "resumo", back: [] };
    if (s) {
      goToPanel("processos", { skipRender: true, noPush: true });
      await window.restoreProcesses(s);
      if (window.procSnapshot) hubPush({ panel: "processos", ...window.procSnapshot() });
      return true;
    }
  }
  goToPanel(panel);
  return true;
}

// ----------------------------------------------------------------------------
// Botão direito: "Abrir em nova guia" nos itens que levam a outra tela
// (menu, atalhos, processos, pastas, atividades). Links comuns mantêm o menu do navegador.
// ----------------------------------------------------------------------------
(function setupContextMenu() {
  let menu = null;
  const close = () => { if (menu) { menu.remove(); menu = null; } };
  const routeFor = (el) => {
    if (!el || !el.closest || el.closest("a[href]")) return null;
    const r = window.hubRouteFor ? window.hubRouteFor(el) : null;
    if (r) return r;
    const g = el.closest("[data-goto]");
    return g && g.dataset.goto ? "#" + g.dataset.goto : null;
  };
  document.addEventListener("contextmenu", (e) => {
    if (menu && menu.contains(e.target)) return;
    close();
    if (typeof currentUser === "undefined" || !currentUser) return;
    const route = routeFor(e.target);
    if (!route) return;
    e.preventDefault();
    const url = window.location.origin + window.location.pathname + window.location.search + route;
    menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    menu.style.cssText = "position:fixed;z-index:200;min-width:190px;background:#fff;border:1px solid #cbd5e1;border-radius:10px;box-shadow:0 8px 24px rgba(15,23,42,.18);padding:4px;font-size:14px;";
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "menuitem");
    b.textContent = "Abrir em nova guia";
    b.style.cssText = "display:block;width:100%;text-align:left;padding:8px 12px;border-radius:7px;background:transparent;border:0;cursor:pointer;color:#0f172a;";
    b.onmouseenter = () => { b.style.background = "#f1f5f9"; };
    b.onmouseleave = () => { b.style.background = "transparent"; };
    b.onclick = () => { close(); window.open(url, "_blank", "noopener"); };
    menu.appendChild(b);
    document.body.appendChild(menu);
    const w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = Math.max(4, Math.min(e.clientX, window.innerWidth - w - 4)) + "px";
    menu.style.top = Math.max(4, Math.min(e.clientY, window.innerHeight - h - 4)) + "px";
  });
  document.addEventListener("click", (e) => { if (menu && !menu.contains(e.target)) close(); }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  window.addEventListener("scroll", close, true);
  window.addEventListener("blur", close);
  window.addEventListener("resize", close);
})();

async function ensureProfileLoaded(user) {
  // O gatilho do banco cria o perfil no primeiro login; pode haver uma
  // pequena corrida — tentamos algumas vezes antes de desistir.
  for (let i = 0; i < 5; i++) {
    const { data } = await sb.from("profiles").select("*").eq("id", user.id).maybeSingle();
    if (data) return data;
    await new Promise((r) => setTimeout(r, 400));
  }
  return null;
}

// ----------------------------------------------------------------------------
// Navegação (landing page + telas em "quadrados")
// ----------------------------------------------------------------------------

// ----------------------------------------------------------------------------
// Histórico do navegador: a setinha de voltar do navegador (e do celular) leva
// à tela anterior do Nemo, em vez de sair do site. Cada passo guarda a tela e,
// em Processos, a pasta/processo aberto.
// ----------------------------------------------------------------------------

const hub = { idx: 0, cur: null };
const hubKey = (s) => JSON.stringify({ ...s, idx: 0, scrollY: 0 });

function hubUrl(s) {
  let h = "#" + s.panel;
  if (s.panel === "processos" && s.view === "detail" && s.openId) h += "/" + s.openId;
  else if (s.panel === "processos" && s.view === "folder") h += "/pasta" + (s.folderId ? "/" + encodeURIComponent(s.folderId) : "");
  return location.pathname + location.search + h;
}

function hubInit() {
  if (hub.cur) return;
  hub.idx = 0;
  hub.cur = { hub: true, idx: 0, panel: "home" };
  try { history.replaceState(hub.cur, "", hubUrl(hub.cur)); } catch (e) { /* sem histórico: segue sem a setinha */ }
}

function hubReset() { hub.idx = 0; hub.cur = null; }

function hubPush(state) {
  if (!hub.cur) return;
  const next = { hub: true, ...state };
  if (hubKey(hub.cur) === hubKey(next)) return;
  try {
    // Guarda onde a tela estava rolada, para voltar ao mesmo ponto.
    hub.cur = { ...hub.cur, scrollY: window.scrollY };
    history.replaceState(hub.cur, "", hubUrl(hub.cur));
    hub.idx += 1;
    next.idx = hub.idx;
    hub.cur = next;
    history.pushState(next, "", hubUrl(next));
  } catch (e) { /* ignora */ }
}

function hubCanBack() { return hub.idx > 0; }

window.addEventListener("popstate", (e) => {
  const s = e.state;
  if (!s || !s.hub || typeof currentUser === "undefined" || !currentUser) return;
  // Com uma caixa aberta, a setinha só fecha a caixa e a pessoa continua na mesma tela.
  if (hub.skip) { hub.skip = false; hub.idx = s.idx || 0; hub.cur = s; return; }
  if (window.hubModalOpen && window.hubModalOpen()) {
    window.hubCloseModals();
    hub.skip = true;
    history.forward();
    return;
  }
  hub.idx = s.idx || 0;
  hub.cur = s;
  if (window.hubCloseModals) window.hubCloseModals();
  const restoreScroll = () => setTimeout(() => window.scrollTo({ top: s.scrollY || 0, behavior: "instant" }), 60);
  if (s.panel === "processos" && window.restoreProcesses) {
    goToPanel("processos", { skipRender: true, noPush: true });
    window.restoreProcesses(s).then(restoreScroll).catch((err) => console.error("Processos:", err));
    return;
  }
  goToPanel(s.panel, { noPush: true });
  restoreScroll();
});

let navWired = false;

function setupNav() {
  document.querySelectorAll("[data-goto]").forEach((el) => {
    el.addEventListener("click", () => goToPanel(el.dataset.goto));
  });
  if (navWired) return;
  navWired = true;
  const menu = document.getElementById("nav-office-menu");
  const toggle = (open) => {
    if (!menu) return;
    const show = open ?? menu.classList.contains("hidden");
    menu.classList.toggle("hidden", !show);
    document.getElementById("nav-office-btn")?.setAttribute("aria-expanded", String(show));
  };
  document.getElementById("nav-office-btn")?.addEventListener("click", (e) => { e.stopPropagation(); toggle(); });
  document.getElementById("bottom-office-btn")?.addEventListener("click", (e) => { e.stopPropagation(); toggle(); });
  document.addEventListener("click", (e) => {
    if (menu && !menu.classList.contains("hidden") && !menu.contains(e.target)) toggle(false);
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") toggle(false); });
  // Comercial e Financeiro: o menu aciona os botões que o próprio app já cria.
  document.querySelectorAll("[data-proxy]").forEach((el) => {
    el.addEventListener("click", () => document.getElementById(el.dataset.proxy)?.click());
  });
}

// Qual item do menu fica marcado em cada tela (as demais ficam sob "Hub").
function markNav(key) {
  const k = key === "home" || key === "processos" || key === "agenda" || key === "kanban" || key === "timesheet" || key === "relatorios" || key === "publicacoes" ? key : "office";
  document.querySelectorAll("[data-nav]").forEach((el) => el.classList.toggle("is-active", el.dataset.nav === k));
}

function goToPanel(key, opts) {
  document.getElementById("nav-office-menu")?.classList.add("hidden");
  markNav(key);
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
  const panel = document.getElementById(`panel-${key}`);
  if (panel) panel.classList.remove("hidden");
  if (opts?.skipRender) {
    window.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }
  if (key === "home" && window.renderMeuDia) window.renderMeuDia().catch((e) => console.error("Meu dia:", e));
  if (key === "agenda" && window.renderAgenda) window.renderAgenda().catch((e) => console.error("Agenda:", e));
  if (key === "kanban" && window.renderKanban) window.renderKanban().catch((e) => console.error("Kanban:", e));
  if (key === "timesheet" && window.renderTimesheet) window.renderTimesheet().catch((e) => console.error("Timesheet:", e));
  if (key === "publicacoes" && window.renderPublicacoes) window.renderPublicacoes().catch((e) => console.error("Publicações:", e));
  if (key === "relatorios" && window.renderReports) window.renderReports().catch((e) => console.error("Relatórios:", e));
  if (key === "equipe") renderTeamCalendar().catch((e) => console.error("Calendário:", e));
  if (key === "pedidos") renderRequests().catch((e) => console.error("Pedidos:", e));
  if (key === "comercial" && window.renderCrm) window.renderCrm().catch((e) => console.error("Comercial:", e));
  if (key === "processos" && window.renderProcesses) window.renderProcesses().catch((e) => console.error("Processos:", e));
  if (key === "financeiro" && window.renderFinance) window.renderFinance().catch((e) => console.error("Financeiro:", e));
  // Cada tela visitada vira um passo do histórico (menos quando o próprio navegador está voltando).
  if (!opts?.noPush) hubPush({ panel: key, ...(key === "processos" && window.procSnapshot ? window.procSnapshot() : {}) });
  window.scrollTo({ top: 0, behavior: "smooth" });
}

// ----------------------------------------------------------------------------
// Utilidades
// ----------------------------------------------------------------------------

function toISODate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function getMondayOfWeek(date) {
  const d = new Date(date);
  const day = d.getDay(); // 0=domingo, 1=segunda...
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

function getWeekDates(weekOffset = 0) {
  const monday = getMondayOfWeek(new Date());
  monday.setDate(monday.getDate() + weekOffset * 7);
  const dates = [];
  for (let i = 0; i < 5; i++) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    dates.push(d);
  }
  return dates;
}

function formatDateBR(iso) {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

// dias restantes até a próxima ocorrência do mês/dia de `iso`, ignorando o ano
function daysUntilNextOccurrence(iso) {
  if (!iso) return null;
  const [, m, d] = iso.split("-").map(Number);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  let next = new Date(today.getFullYear(), m - 1, d);
  if (next < today) next = new Date(today.getFullYear() + 1, m - 1, d);
  const diffDays = Math.round((next - today) / (1000 * 60 * 60 * 24));
  return diffDays;
}

function addDaysISO(iso, days) {
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  date.setDate(date.getDate() + days);
  return toISODate(date);
}

// Soma meses a uma data ISO (usado no cálculo do período aquisitivo de
// férias: vesting = admissão + 6 meses; 1 ano de casa = admissão + 12 meses).
function addMonthsISO(iso, months) {
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  date.setMonth(date.getMonth() + months);
  return toISODate(date);
}

// Número de meses de calendário inteiros entre duas datas ISO (a >= b),
// contando só ano/mês (ignora o dia). Usado para saber quantos meses
// "cheios" faltam de um mês até dezembro do mesmo ano, por exemplo.
function monthDiffISO(fromIso, toIso) {
  const [fy, fm] = fromIso.split("-").map(Number);
  const [ty, tm] = toIso.split("-").map(Number);
  return (ty - fy) * 12 + (tm - fm);
}

function mondayOfISOWeek(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return toISODate(getMondayOfWeek(new Date(y, m - 1, d)));
}

function formatWeekRange(weekStartIso) {
  if (!weekStartIso) return "Semana não informada";
  const endIso = addDaysISO(weekStartIso, 4);
  return `Semana de ${formatDateBR(weekStartIso)} a ${formatDateBR(endIso)}`;
}

// A escala dos estagiários passou a ser quinzenal a partir do rodízio de
// 14/09/2026 (antes disso era semanal). Os rodízios seguintes caem a cada 14
// dias a partir desse marco: 28/09, 12/10, 26/10, etc.
const INTERN_ROTATION_ANCHOR_ISO = "2026-09-14";

// Dado um ISO qualquer, encontra a segunda-feira de início da quinzena de
// rodízio que o contém, alinhada ao marco acima (funciona também para datas
// anteriores ao marco, projetando o ciclo de 14 em 14 dias para trás).
function internRotationStartForDate(iso) {
  const anchor = new Date(INTERN_ROTATION_ANCHOR_ISO + "T00:00:00");
  const target = new Date(iso + "T00:00:00");
  const diffDays = Math.round((target - anchor) / 86400000);
  const periodIndex = Math.floor(diffDays / 14);
  const start = new Date(anchor);
  start.setDate(start.getDate() + periodIndex * 14);
  return toISODate(start);
}

// Data padrão a sugerir no formulário de nova alocação: a quinzena de
// rodízio corrente (ou, antes de 14/09/2026, já o primeiro rodízio quinzenal).
function defaultInternRotationStartIso() {
  const todayIso = toISODate(new Date());
  return todayIso < INTERN_ROTATION_ANCHOR_ISO
    ? INTERN_ROTATION_ANCHOR_ISO
    : internRotationStartForDate(todayIso);
}

// ----------------------------------------------------------------------------
// Cálculo automático do rodízio (Sherwood ⇄ Licitação + Embraprec + Geral)
// ----------------------------------------------------------------------------
//
// Combinado com o escritório: a cada quinzena, cada estagiária avança uma
// posição nessa sequência, indefinidamente. Desde 03/11/2026 são duas
// estagiárias (Luiza e Juliana) e duas frentes, então elas alternam a cada
// quinzena: uma fica só com Sherwood e a outra com Licitação + Embraprec + Geral. Antes, uma automação externa
// precisava "lembrar" de gravar isso na tabela intern_assignments toda
// quinzena — e quando a sessão usada por ela expirava sem ninguém perceber,
// o rodízio simplesmente parava de avançar, sem avisar ninguém (foi o que
// aconteceu antes desta mudança). Calculando o núcleo por fórmula, a partir
// só da data de hoje, o Nemo sempre mostra o valor certo assim que a tela é
// aberta — não existe mais nada para "rodar" ou agendar, e portanto nada que
// possa silenciosamente parar de rodar.
const INTERN_ROTATION_SEQUENCE = ["Sherwood", "Licitação + Embraprec + Geral"];
// Quinzena de 26/10/2026 (índice 3): Juliana em Sherwood e Luiza em Licitação +
// Embraprec + Geral; na de 09/11 elas trocam, e assim por diante.
const INTERN_ROTATION_BASE_POSITION = { Juliana: 1, Luiza: 0 };

// Dado o início (ISO) de uma quinzena já alinhada ao marco (produzido por
// internRotationStartForDate, por defaultInternRotationStartIso, ou por soma
// de múltiplos de 14 dias a partir de um desses), devolve o núcleo de cada
// estagiária fixa do rodízio nessa quinzena — puramente por cálculo.
function computeInternRotationForPeriod(periodStartIso) {
  const anchor = new Date(INTERN_ROTATION_ANCHOR_ISO + "T00:00:00");
  const target = new Date(periodStartIso + "T00:00:00");
  const diffDays = Math.round((target - anchor) / 86400000);
  const periodIndex = Math.floor(diffDays / 14);
  const n = INTERN_ROTATION_SEQUENCE.length;
  const result = {};
  for (const [name, basePos] of Object.entries(INTERN_ROTATION_BASE_POSITION)) {
    const idx = (((basePos + periodIndex) % n) + n) % n; // módulo seguro para periodIndex negativo
    result[name] = INTERN_ROTATION_SEQUENCE[idx];
  }
  return result;
}

// Mostra o período de uma alocação de estagiário(a): quinzena (Segunda a
// Sexta da 2ª semana) para rodízios a partir de 14/09/2026, ou semana (como
// era antes) para alocações mais antigas — para não rotular errado o
// histórico anterior à mudança para o rodízio quinzenal.
function formatInternPeriodRange(startIso) {
  if (!startIso) return "Período não informado";
  if (startIso >= INTERN_ROTATION_ANCHOR_ISO) {
    const endIso = addDaysISO(startIso, 11);
    return `Quinzena de ${formatDateBR(startIso)} a ${formatDateBR(endIso)}`;
  }
  return formatWeekRange(startIso);
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Botão "Carregar mais" compartilhado pelas listas com paginação.
function updateLoadMoreButton(id, show, onClick) {
  const btn = document.getElementById(id);
  if (!btn) return;
  if (show) {
    btn.classList.remove("hidden");
    btn.onclick = onClick;
  } else {
    btn.classList.add("hidden");
  }
}

// Atrasa a execução de `fn` até `delay`ms depois da última chamada — usado
// nos campos de busca para não disparar uma consulta ao banco a cada tecla
// digitada, só depois que a pessoa parar de digitar por um instante.
function debounce(fn, delay = 300) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

function formatDateTimeBR(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const date = d.toLocaleDateString("pt-BR");
  const time = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  return `${date} às ${time}`;
}

// ----------------------------------------------------------------------------
// Dias úteis / feriados nacionais (para o cálculo de férias)
// ----------------------------------------------------------------------------

// Data da Páscoa (algoritmo de Meeus/Jones/Butcher)
function easterDateForYear(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

// Feriados nacionais com nome (usado no calendário exibido na aba Férias —
// nomes de verdade em vez de um rótulo genérico deixam a lista muito mais
// fácil de ler). getBrazilHolidays() abaixo usa isto por baixo dos panos
// para o Set de datas usado nos cálculos de dias úteis.
function getBrazilHolidayEntries(year) {
  const fixed = [
    [1, 1, "Confraternização Universal"],
    [4, 21, "Tiradentes"],
    [5, 1, "Dia do Trabalho"],
    [9, 7, "Independência do Brasil"],
    [10, 12, "Nossa Senhora Aparecida"],
    [11, 2, "Finados"],
    [11, 15, "Proclamação da República"],
    [11, 20, "Consciência Negra"],
    [12, 25, "Natal"],
  ];
  const entries = fixed.map(([m, d, name]) => ({ date: toISODate(new Date(year, m - 1, d)), name }));

  const easter = easterDateForYear(year);
  const offset = (days) => {
    const d = new Date(easter);
    d.setDate(d.getDate() + days);
    return toISODate(d);
  };
  entries.push({ date: offset(-48), name: "Segunda de Carnaval" });
  entries.push({ date: offset(-47), name: "Terça de Carnaval" });
  entries.push({ date: offset(-2), name: "Sexta-feira Santa" });
  entries.push({ date: offset(60), name: "Corpus Christi" });

  return entries;
}

function getBrazilHolidays(year) {
  return new Set(getBrazilHolidayEntries(year).map((e) => e.date));
}

// Feriados/recessos ADICIONAIS ao calendário nacional (tabela public.holidays
// — recesso de fim de ano, feriados municipais etc.), carregados do banco no
// boot por loadHolidays(). countBusinessDays() e isHoliday() já consideram
// este conjunto automaticamente assim que ele é preenchido.
let extraHolidays = new Set();

function isHoliday(iso, year) {
  return getBrazilHolidays(year).has(iso) || extraHolidays.has(iso);
}

// Conta os dias úteis entre duas datas ISO (inclusive), excluindo fins de
// semana, feriados nacionais e feriados/recessos extras cadastrados no hub.
function countBusinessDays(startIso, endIso) {
  if (!startIso || !endIso || endIso < startIso) return 0;
  const [sy, sm, sd] = startIso.split("-").map(Number);
  const [ey, em, ed] = endIso.split("-").map(Number);
  const cur = new Date(sy, sm - 1, sd);
  const end = new Date(ey, em - 1, ed);
  let count = 0;
  while (cur <= end) {
    const year = cur.getFullYear();
    const dow = cur.getDay();
    if (dow !== 0 && dow !== 6 && !isHoliday(toISODate(cur), year)) count++;
    cur.setDate(cur.getDate() + 1);
  }
  return count;
}

function formatBusinessDays(days) {
  return days === 1 ? "1 dia útil" : `${days} dias úteis`;
}

// Carrega os feriados/recessos extras cadastrados no hub (tabela
// public.holidays) e preenche o conjunto `extraHolidays` usado por
// isHoliday()/countBusinessDays(). Chamado uma vez no boot (enterApp),
// antes de qualquer cálculo de dias úteis ou saldo de férias.
let holidaysCache = [];

async function loadHolidays() {
  const { data, error } = await sb.from("holidays").select("*").order("date", { ascending: true });
  if (error) {
    console.error("Erro ao carregar feriados extras:", error);
    return;
  }
  holidaysCache = data || [];
  extraHolidays = new Set(holidaysCache.map((h) => h.date));
  renderHolidaysCalendar();
}

// ----------------------------------------------------------------------------
// Cálculo automático do saldo de férias
// ----------------------------------------------------------------------------
//
// Regras confirmadas com o escritório:
// - 22 dias úteis de férias por ano (proporcional a 22/12 dias úteis por mês
//   completo, durante o período de transição do primeiro ano).
// - Período aquisitivo de 6 meses: antes disso, saldo é 0.
// - Ao completar 6 meses (data de vesting), a pessoa passa a ter direito aos
//   dias proporcionais remanescentes daquele ano civil (meses restantes até
//   dezembro, incluindo o mês do vesting, × 22/12).
// - Enquanto a pessoa ainda não completou 1 ano de casa em 1º de janeiro de
//   um ano seguinte, o saldo NÃO reseta: os 22 dias daquele ano se somam ao
//   saldo remanescente (acúmulo/carry-over).
// - A partir do 1º de janeiro em que a pessoa já tem mais de 1 ano de casa,
//   o saldo é zerado e resetado para 22 dias úteis todo santo 1º de janeiro
//   (independentemente do saldo anterior).
// - Cada período de férias é descontado do ANO CIVIL em que COMEÇA: férias de
//   fevereiro/2027 saem do saldo de 2027, nunca do de 2026. Férias que
//   atravessam a virada do ano (ex.: 22/12/2026 a 15/01/2027) saem INTEIRAS
//   do saldo do ano em que começam; o saldo do ano seguinte fica intacto.
// - Férias recusadas não contam. Férias pendentes de aprovação contam como
//   "reservadas" (descontam do saldo, mas aparecem separadas).
// - Os dias não usados de um ano vencem em 31/12 para quem, na virada, já
//   tem mais de 1 ano de casa (ver "resets" em vacationLedger).
const VACATION_ANNUAL_DAYS = 22;
const VACATION_MONTHLY_RATE = VACATION_ANNUAL_DAYS / 12;
const VACATION_VESTING_MONTHS = 6;
const VACATION_FULL_YEAR_MONTHS = 12;

// Livro-caixa de férias: uma linha por ano civil, do ano em que a pessoa
// completa o período aquisitivo até o último ano relevante (o próximo ano ou
// o último ano com férias cadastradas). hireDateIso: data de admissão (ISO).
// vacations: array de { start_date, end_date, status }. Retorna null se não
// houver data de admissão. Cada linha: { year, entitlement, carryIn,
// approved, pending, available, remaining, expiresDec31 }.
function vacationLedger(hireDateIso, vacations, todayIso) {
  if (!hireDateIso) return null;
  const today = todayIso || toISODate(new Date());
  const vestingIso = addMonthsISO(hireDateIso, VACATION_VESTING_MONTHS);
  const oneYearIso = addMonthsISO(hireDateIso, VACATION_FULL_YEAR_MONTHS);
  const vestingYear = Number(vestingIso.split("-")[0]);
  const counted = (vacations || []).filter((v) => v.status !== "rejected");

  let lastYear = Number(today.split("-")[0]) + 1;
  counted.forEach((v) => {
    lastYear = Math.max(lastYear, Number(v.end_date.split("-")[0]));
  });

  const rows = [];
  let carry = 0;
  for (let y = vestingYear; y <= lastYear; y++) {
    const jan1 = `${y}-01-01`;
    const dec31 = `${y}-12-31`;
    // Primeiro ano: meses restantes do ano do vesting (incluindo o mês do
    // vesting) × 22/12, arredondado para cima. Depois: 22 por ano.
    const entitlement =
      y === vestingYear
        ? Math.ceil((monthDiffISO(vestingIso, dec31) + 1) * VACATION_MONTHLY_RATE)
        : VACATION_ANNUAL_DAYS;
    // "resets": a partir do 1º de janeiro em que a pessoa já tem 1 ano de
    // casa, o saldo anterior é zerado (não acumula). Antes disso, acumula.
    const resets = y > vestingYear && jan1 >= oneYearIso;
    const carryIn = y > vestingYear && !resets ? carry : 0;
    const from = y === vestingYear ? vestingIso : jan1;

    let approved = 0;
    let pending = 0;
    counted.forEach((v) => {
      // Férias que atravessam a virada do ano descontam INTEIRAS do saldo do
      // ano em que começam (ex.: 22/12/2026 a 15/01/2027 sai todo de 2026).
      // Exceção: se a administração definiu charge_year (período aquisitivo
      // antecipado), as férias saem INTEIRAS do saldo desse ano, mesmo que
      // comecem antes dele e antes do fim do período aquisitivo.
      const chargeYear = v.charge_year != null ? Number(v.charge_year) : Number(v.start_date.split("-")[0]);
      if (chargeYear !== y) return;
      const s = v.charge_year != null ? v.start_date : v.start_date > from ? v.start_date : from;
      const e = v.end_date;
      if (e < s) return;
      const days = countBusinessDays(s, e);
      if (v.status === "pending") pending += days;
      else approved += days;
    });

    const available = entitlement + carryIn;
    const remaining = available - approved - pending;
    carry = remaining;
    rows.push({
      year: y,
      entitlement,
      carryIn,
      approved,
      pending,
      available,
      remaining,
      expiresDec31: `${y + 1}-01-01` >= oneYearIso,
    });
  }
  return rows;
}

// Saldo (em dias úteis) do ANO CORRENTE, ou null se não for possível
// calcular (sem data de admissão).
function calcVacationBalance(hireDateIso, vacations, todayIso) {
  if (!hireDateIso) return null;
  const today = todayIso || toISODate(new Date());
  if (today < addMonthsISO(hireDateIso, VACATION_VESTING_MONTHS)) return 0; // ainda no período aquisitivo
  const year = Number(today.split("-")[0]);
  const row = vacationLedger(hireDateIso, vacations, today).find((r) => r.year === year);
  return row ? row.remaining : 0;
}

// Resumo por ano para exibir na tela (ano corrente e o seguinte), por exemplo:
// "2026: 16 dias restantes (vencem em 31/12) · 2027: 22 dias disponíveis".
function describeVacationLedger(ledger, todayIso) {
  if (!ledger) return "";
  const year = Number((todayIso || toISODate(new Date())).split("-")[0]);
  return ledger
    .filter((r) => r.year === year || r.year === year + 1)
    .map((r) => {
      const label = r.year === year ? "restantes" : "disponíveis";
      let text = `${r.year}: ${formatVacationBalance(r.remaining)} ${label}`;
      const notes = [];
      if (r.year === year && r.expiresDec31 && r.remaining > 0) notes.push("vencem em 31/12");
      if (r.pending > 0) notes.push(`inclui ${formatBusinessDays(r.pending)} pendente(s) de aprovação`);
      if (notes.length) text += ` (${notes.join("; ")})`;
      return text;
    })
    .join(" · ");
}

// ----------------------------------------------------------------------------
// Página inicial (resumo do dia)
// ----------------------------------------------------------------------------

async function loadDashboardSummary() {
  const todayISO = toISODate(new Date());

  document.getElementById("summary-date-label").textContent =
    `Hoje, ${formatDateBR(todayISO).slice(0, 5)}`;

  const [{ data: profiles }, { data: entries }, { data: birthProfiles }, { data: announcements }, { data: vacations }] =
    await Promise.all([
      sb.from("profiles").select("id, full_name, email").is("left_at", null),
      sb.from("homeoffice_entries").select("user_id, period").eq("entry_date", todayISO),
      sb.from("profiles").select("full_name, email, birth_date").not("birth_date", "is", null).is("left_at", null),
      sb.from("announcements").select("title, body, created_at").order("created_at", { ascending: false }).limit(1),
      // Próxima (ou atual) férias de qualquer pessoa da equipe: qualquer período
      // que ainda não tenha terminado, o mais próximo de começar primeiro.
      sb
        .from("vacations")
        .select("user_id, start_date, end_date, status, profiles!user_id!inner(full_name, email)")
        .is("profiles.left_at", null)
        .neq("status", "rejected")
        .gte("end_date", todayISO)
        .order("start_date", { ascending: true })
        .limit(1),
    ]);

  const periodsByUser = {};
  (entries || []).forEach((e) => {
    if (!periodsByUser[e.user_id]) periodsByUser[e.user_id] = [];
    periodsByUser[e.user_id].push(e.period);
  });

  const names = Object.keys(periodsByUser)
    .map((uid) => {
      const p = (profiles || []).find((pp) => pp.id === uid);
      if (!p) return null;
      const periods = periodsByUser[uid];
      const suffix = isFullDayPeriods(periods) ? "" : ` (${PERIOD_LABELS[periods[0]]})`;
      return `${p.full_name || p.email}${suffix}`;
    })
    .filter(Boolean);

  document.getElementById("summary-homeoffice-count").textContent =
    names.length === 0 ? "Ninguém hoje" : `${names.length} em home office`;
  document.getElementById("summary-homeoffice-names").textContent = names.join(", ");

  const withDays = (birthProfiles || [])
    .map((p) => ({ ...p, daysUntil: daysUntilNextOccurrence(p.birth_date) }))
    .sort((a, b) => a.daysUntil - b.daysUntil);

  if (withDays.length > 0) {
    const next = withDays[0];
    document.getElementById("summary-birthday-name").textContent = next.full_name || next.email;
    document.getElementById("summary-birthday-sub").textContent =
      next.daysUntil === 0
        ? "🎉 É hoje!"
        : `em ${next.daysUntil} dia${next.daysUntil === 1 ? "" : "s"} (${formatDateBR(next.birth_date).slice(0, 5)})`;
  } else {
    document.getElementById("summary-birthday-name").textContent = "—";
    document.getElementById("summary-birthday-sub").textContent = "Ninguém cadastrou ainda";
  }

  const latest = (announcements || [])[0];
  if (latest) {
    document.getElementById("summary-announcement-title").textContent = latest.title;
    document.getElementById("summary-announcement-sub").textContent =
      latest.body.length > 60 ? latest.body.slice(0, 60) + "…" : latest.body;
  } else {
    document.getElementById("summary-announcement-title").textContent = "—";
    document.getElementById("summary-announcement-sub").textContent = "Nenhum aviso publicado ainda";
  }

  const nextVacation = (vacations || [])[0];
  if (nextVacation) {
    const name = nextVacation.profiles?.full_name || nextVacation.profiles?.email || "—";
    const period = `De ${formatDateBR(nextVacation.start_date)} a ${formatDateBR(nextVacation.end_date)}`;
    document.getElementById("summary-vacation-name").textContent = name;
    const pendingNote = nextVacation.status === "pending" ? " (pendente de aprovação)" : "";
    document.getElementById("summary-vacation-sub").textContent =
      (nextVacation.start_date <= todayISO ? `${period} (em curso)` : period) + pendingNote;
  } else {
    document.getElementById("summary-vacation-name").textContent = "—";
    document.getElementById("summary-vacation-sub").textContent = "Nenhuma férias agendada";
  }

  renderPendingVacationsAlert();
}

// ----------------------------------------------------------------------------
// Home office
// ----------------------------------------------------------------------------

// 0 = semana atual, 1 = semana seguinte. Por enquanto só permitimos
// navegar até a semana seguinte (não há necessidade de ir mais além nem
// de voltar a semanas passadas nesta tela).
let homeOfficeWeekOffset = 0;
const HOME_OFFICE_MAX_WEEK_OFFSET = 1;

async function loadHomeOffice() {
  const weekDates = getWeekDates(homeOfficeWeekOffset);
  const isoDates = weekDates.map(toISODate);

  document.getElementById("week-range").textContent =
    `Semana de ${formatDateBR(isoDates[0])} a ${formatDateBR(isoDates[4])}` +
    (homeOfficeWeekOffset === 0 ? " (semana atual)" : " (semana seguinte)");

  updateHomeOfficeWeekNav();

  const [{ data: profiles }, { data: entries }] = await Promise.all([
    sb.from("profiles").select("id, full_name, email").is("left_at", null).order("full_name"),
    sb.from("homeoffice_entries").select("user_id, entry_date, period, created_at").in("entry_date", isoDates),
  ]);

  renderMyWeekToggles(isoDates, entries || []);
  renderTeamWeekTable(weekDates, profiles || [], entries || []);
  renderHomeOfficeAdminLog(weekDates, profiles || [], entries || []);
}

function updateHomeOfficeWeekNav() {
  const prevBtn = document.getElementById("btn-week-prev");
  const nextBtn = document.getElementById("btn-week-next");
  if (prevBtn) prevBtn.classList.toggle("hidden", homeOfficeWeekOffset <= 0);
  if (nextBtn) nextBtn.classList.toggle("hidden", homeOfficeWeekOffset >= HOME_OFFICE_MAX_WEEK_OFFSET);
}

document.getElementById("btn-week-prev")?.addEventListener("click", () => {
  if (homeOfficeWeekOffset > 0) {
    homeOfficeWeekOffset -= 1;
    loadHomeOffice();
  }
});

document.getElementById("btn-week-next")?.addEventListener("click", () => {
  if (homeOfficeWeekOffset < HOME_OFFICE_MAX_WEEK_OFFSET) {
    homeOfficeWeekOffset += 1;
    loadHomeOffice();
  }
});

function renderMyWeekToggles(isoDates, entries) {
  const container = document.getElementById("my-week-days");
  container.innerHTML = "";

  const isIntern = !!currentProfile?.is_intern;
  const instructionsEl = document.getElementById("homeoffice-instructions");
  const subInstructionsEl = document.getElementById("homeoffice-subinstructions");
  const quotaLabel = document.getElementById("week-quota-label");

  const myEntries = entries.filter((e) => e.user_id === currentUser.id);
  const myEntrySet = new Set(myEntries.map((e) => `${e.entry_date}|${e.period}`));

  if (isIntern) {
    // Estagiárias trabalham só meio período por dia: um toggle único por
    // dia (período "dia"), sem distinção manhã/tarde e sem limite semanal.
    if (instructionsEl) instructionsEl.textContent = "Marque os dias em que você fará home office esta semana:";
    if (subInstructionsEl) subInstructionsEl.textContent = "";

    isoDates.forEach((iso, i) => {
      const key = `${iso}|dia`;
      const active = myEntrySet.has(key);
      const btn = document.createElement("button");
      btn.className = "day-toggle" + (active ? " active" : "");
      btn.textContent = `${WEEKDAY_LABELS[i]} ${formatDateBR(iso).slice(0, 5)}`;
      btn.addEventListener("click", async () => {
        if (active) {
          const { error } = await sb
            .from("homeoffice_entries")
            .delete()
            .eq("user_id", currentUser.id)
            .eq("entry_date", iso)
            .eq("period", "dia");
          if (error) {
            alert("Erro ao desmarcar o dia: " + error.message);
            return;
          }
        } else {
          const { error } = await sb.from("homeoffice_entries").insert({ user_id: currentUser.id, entry_date: iso, period: "dia" });
          if (error) {
            alert("Erro ao marcar o dia: " + error.message);
            return;
          }
        }
        await Promise.all([loadHomeOffice(), loadDashboardSummary()]);
      });
      container.appendChild(btn);
    });

    if (quotaLabel) quotaLabel.textContent = "";
    return;
  }

  if (instructionsEl) {
    instructionsEl.textContent = "Marque os períodos (manhã/tarde) em que você fará home office esta semana:";
  }
  if (subInstructionsEl) {
    subInstructionsEl.textContent = "Máximo de 4 períodos por semana (equivalente a 2 dias inteiros).";
  }

  isoDates.forEach((iso, i) => {
    const dayWrap = document.createElement("div");
    dayWrap.className = "flex flex-col items-center gap-1.5";

    const label = document.createElement("p");
    label.className = "text-xs text-brand-slate";
    label.textContent = `${WEEKDAY_LABELS[i]} ${formatDateBR(iso).slice(0, 5)}`;
    dayWrap.appendChild(label);

    const periodRow = document.createElement("div");
    periodRow.className = "flex flex-col gap-1";

    ["manha", "tarde"].forEach((period) => {
      const key = `${iso}|${period}`;
      const active = myEntrySet.has(key);
      const btn = document.createElement("button");
      btn.className = "day-toggle" + (active ? " active" : "");
      btn.textContent = PERIOD_LABELS[period];
      btn.addEventListener("click", async () => {
        if (active) {
          const { error } = await sb
            .from("homeoffice_entries")
            .delete()
            .eq("user_id", currentUser.id)
            .eq("entry_date", iso)
            .eq("period", period);
          if (error) {
            alert("Erro ao desmarcar o período: " + error.message);
            return;
          }
        } else {
          if (myEntrySet.size >= WEEKLY_PERIOD_QUOTA) {
            alert(
              `Você já atingiu o limite de ${WEEKLY_PERIOD_QUOTA} períodos (2 dias inteiros) de home office nesta semana.`
            );
            return;
          }
          const { error } = await sb.from("homeoffice_entries").insert({ user_id: currentUser.id, entry_date: iso, period });
          if (error) {
            alert("Erro ao marcar o período: " + error.message);
            return;
          }
        }
        await Promise.all([loadHomeOffice(), loadDashboardSummary()]);
      });
      periodRow.appendChild(btn);
    });

    dayWrap.appendChild(periodRow);
    container.appendChild(dayWrap);
  });

  if (quotaLabel) {
    quotaLabel.textContent = `${myEntrySet.size} de ${WEEKLY_PERIOD_QUOTA} períodos usados nesta semana (equivalente a até 2 dias inteiros).`;
  }
}

function renderTeamWeekTable(weekDates, profiles, entries) {
  const header = document.getElementById("team-week-header");
  header.innerHTML =
    "<th class='py-2 pr-4'>Pessoa</th>" +
    weekDates.map((d, i) => `<th class='py-2 px-2 text-center'>${WEEKDAY_LABELS[i]}<br/><span class="text-xs">${formatDateBR(toISODate(d)).slice(0, 5)}</span></th>`).join("");

  const isoDates = weekDates.map(toISODate);
  const body = document.getElementById("team-week-body");
  body.innerHTML = "";

  profiles.forEach((p) => {
    const row = document.createElement("tr");
    row.className = "border-b border-slate-50";
    const nameCell = `<td class="py-2 pr-4 font-medium">${escapeHtml(p.full_name || p.email)}</td>`;
    const dayCells = isoDates
      .map((iso) => {
        const periods = entries.filter((e) => e.user_id === p.id && e.entry_date === iso).map((e) => e.period);
        let text = "";
        if (isFullDayPeriods(periods)) text = "🏠";
        else if (periods.includes("manha")) text = "Manhã";
        else if (periods.includes("tarde")) text = "Tarde";
        return `<td class="py-2 px-2 text-center text-xs">${text}</td>`;
      })
      .join("");
    row.innerHTML = nameCell + dayCells;
    body.appendChild(row);
  });
}

// Somente administradores: mostra QUANDO cada pessoa marcou cada dia/período
// de home office (data/hora do clique), para a semana atualmente exibida —
// não é visível para quem não é admin, embora a RLS já permita a qualquer
// pessoa autenticada ler a escala (assim como as outras seções admin do hub).
function renderHomeOfficeAdminLog(weekDates, profiles, entries) {
  const container = document.getElementById("homeoffice-admin-log");
  if (!container) return;

  if (!currentProfile?.is_admin) {
    container.classList.add("hidden");
    container.innerHTML = "";
    return;
  }
  container.classList.remove("hidden");

  const isoDates = weekDates.map(toISODate);
  const dayIndexByIso = Object.fromEntries(isoDates.map((iso, i) => [iso, i]));

  const rows = entries
    .slice()
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .map((e) => {
      const p = profiles.find((pp) => pp.id === e.user_id);
      const name = p ? p.full_name || p.email : "—";
      const dayIdx = dayIndexByIso[e.entry_date];
      const dayLabel =
        dayIdx !== undefined
          ? `${WEEKDAY_LABELS[dayIdx]} ${formatDateBR(e.entry_date).slice(0, 5)}`
          : formatDateBR(e.entry_date);
      const periodLabel = e.period === "dia" ? "" : ` (${PERIOD_LABELS[e.period]})`;
      return `
        <div class="flex items-center justify-between gap-4 py-2 border-b border-slate-50 last:border-0">
          <p class="text-sm min-w-0"><span class="font-medium">${escapeHtml(name)}</span> marcou ${dayLabel}${periodLabel}</p>
          <p class="text-xs text-brand-mist shrink-0">${formatDateTimeBR(e.created_at)}</p>
        </div>
      `;
    });

  container.innerHTML = `
    <p class="text-sm font-medium mb-1">Quando cada pessoa marcou (somente administradores)</p>
    <p class="text-xs text-brand-mist mb-3">Data e hora em que cada marcação foi feita, para a semana exibida acima.</p>
    ${rows.length ? rows.join("") : `<p class="text-sm text-slate-400">Ninguém marcou home office nesta semana ainda.</p>`}
  `;
}

// ----------------------------------------------------------------------------
// Aniversários da equipe
// ----------------------------------------------------------------------------

async function loadBirthdays() {
  document.getElementById("my-birth-date").value = currentProfile?.birth_date || "";

  document.getElementById("btn-save-birth-date").onclick = async () => {
    const value = document.getElementById("my-birth-date").value;
    if (!value) return;
    const { error } = await sb.from("profiles").update({ birth_date: value }).eq("id", currentUser.id);
    if (error) {
      alert("Erro ao salvar sua data de nascimento: " + error.message);
      return;
    }
    currentProfile.birth_date = value;
    const msg = document.getElementById("birth-date-saved-msg");
    msg.classList.remove("hidden");
    setTimeout(() => msg.classList.add("hidden"), 2000);
    await Promise.all([loadBirthdays(), loadDashboardSummary()]);
  };

  const { data: profiles, error } = await sb
    .from("profiles")
    .select("id, full_name, email, birth_date")
    .not("birth_date", "is", null)
    .is("left_at", null);

  const list = document.getElementById("birthdays-list");

  if (error) {
    list.innerHTML = `<p class="p-5 text-sm text-red-500">Erro ao carregar aniversários: ${escapeHtml(error.message)}</p>`;
    return;
  }

  const withDays = (profiles || [])
    .map((p) => ({ ...p, daysUntil: daysUntilNextOccurrence(p.birth_date) }))
    .sort((a, b) => a.daysUntil - b.daysUntil);

  list.innerHTML = "";

  if (withDays.length === 0) {
    list.innerHTML = `<p class="p-5 text-sm text-slate-400">Ninguém cadastrou a data de nascimento ainda.</p>`;
    return;
  }

  withDays.forEach((p) => {
    const badge =
      p.daysUntil === 0
        ? `<span class="text-sm bg-amber-100 text-amber-700 rounded-full px-3 py-1">🎉 Hoje!</span>`
        : `<span class="text-sm text-slate-400">em ${p.daysUntil} dia${p.daysUntil === 1 ? "" : "s"}</span>`;
    const row = document.createElement("div");
    row.className = "flex items-center justify-between p-4";
    row.innerHTML = `
      <div>
        <p class="font-medium">${escapeHtml(p.full_name || p.email)}</p>
        <p class="text-sm text-slate-500">${formatDateBR(p.birth_date).slice(0, 5)}</p>
      </div>
      ${badge}
    `;
    list.appendChild(row);
  });
}

// ----------------------------------------------------------------------------
// Avisos
// ----------------------------------------------------------------------------

let announcementsSearch = "";
let announcementsLimit = 10;

async function loadAnnouncements() {
  const addBox = document.getElementById("admin-add-announcement-box");
  if (currentProfile?.is_admin) {
    addBox.classList.remove("hidden");
    document.getElementById("btn-add-announcement").onclick = async () => {
      const title = document.getElementById("announcement-title").value.trim();
      const body = document.getElementById("announcement-body").value.trim();
      const errorEl = document.getElementById("announcement-error");
      if (errorEl) errorEl.classList.add("hidden");
      if (!title || !body) return;

      const { error } = await sb.from("announcements").insert({ title, body, created_by: currentUser.id });
      if (error) {
        if (errorEl) {
          errorEl.textContent = "Erro ao publicar: " + error.message;
          errorEl.classList.remove("hidden");
        } else {
          alert("Erro ao publicar: " + error.message);
        }
        return;
      }

      document.getElementById("announcement-title").value = "";
      document.getElementById("announcement-body").value = "";
      announcementsLimit = 10;
      await Promise.all([renderAnnouncementsList(), loadDashboardSummary()]);
    };
  } else {
    addBox.classList.add("hidden");
  }

  const searchInput = document.getElementById("announcements-search");
  if (searchInput) {
    searchInput.value = announcementsSearch;
    const debouncedSearch = debounce(() => renderAnnouncementsList(), 300);
    searchInput.oninput = () => {
      announcementsSearch = searchInput.value;
      announcementsLimit = 10;
      debouncedSearch();
    };
  }

  await renderAnnouncementsList();
}

async function renderAnnouncementsList() {
  const list = document.getElementById("announcements-list");

  let query = sb.from("announcements").select("*", { count: "exact" }).order("created_at", { ascending: false });
  const term = announcementsSearch.trim();
  if (term) {
    const safeTerm = term.replace(/[%,]/g, "");
    query = query.or(`title.ilike.%${safeTerm}%,body.ilike.%${safeTerm}%`);
  }

  const { data: announcements, count, error } = await query.range(0, announcementsLimit - 1);

  if (error) {
    list.innerHTML = `<p class="card text-sm text-red-500">Erro ao carregar avisos: ${escapeHtml(error.message)}</p>`;
    updateLoadMoreButton("announcements-load-more", false);
    return;
  }

  list.innerHTML = "";

  if (!announcements || announcements.length === 0) {
    list.innerHTML = `<p class="card text-sm text-slate-400">${term ? "Nenhum aviso encontrado para essa busca." : "Nenhum aviso publicado ainda."}</p>`;
    updateLoadMoreButton("announcements-load-more", false);
    return;
  }

  announcements.forEach((a) => {
    const el = document.createElement("div");
    el.className = "card";
    el.innerHTML = `
      <div class="flex items-start justify-between gap-4" data-view>
        <div class="min-w-0">
          <p class="font-heading font-semibold text-brand-navy">${escapeHtml(a.title)}</p>
          <p class="text-sm text-brand-slate mt-1 whitespace-pre-line">${escapeHtml(a.body)}</p>
          <p class="text-xs text-brand-mist mt-2">${formatDateBR(a.created_at.slice(0, 10))}</p>
        </div>
        ${currentProfile?.is_admin ? `
          <div class="flex gap-3 shrink-0">
            <button type="button" class="text-sm text-brand-slate hover:underline" data-edit>Editar</button>
            <button type="button" class="text-sm text-red-500 hover:underline" data-remove>Remover</button>
          </div>` : ""}
      </div>
    `;

    const removeBtn = el.querySelector("[data-remove]");
    if (removeBtn) {
      removeBtn.addEventListener("click", async () => {
        const { error } = await sb.from("announcements").delete().eq("id", a.id);
        if (error) {
          alert("Erro ao remover aviso: " + error.message);
          return;
        }
        await Promise.all([renderAnnouncementsList(), loadDashboardSummary()]);
      });
    }

    const editBtn = el.querySelector("[data-edit]");
    if (editBtn) {
      editBtn.addEventListener("click", () => {
        const viewDiv = el.querySelector("[data-view]");
        viewDiv.innerHTML = `
          <div class="w-full">
            <input type="text" data-edit-title class="border border-slate-200 rounded-lg px-3 py-2 text-sm w-full mb-2" value="${escapeHtml(a.title)}" />
            <textarea data-edit-body rows="3" class="border border-slate-200 rounded-lg px-3 py-2 text-sm w-full">${escapeHtml(a.body)}</textarea>
            <p data-edit-error class="text-sm text-red-500 mt-2 hidden"></p>
            <div class="flex gap-3 mt-2">
              <button type="button" data-save class="btn-primary">Salvar</button>
              <button type="button" data-cancel class="text-sm text-brand-slate hover:underline">Cancelar</button>
            </div>
          </div>
        `;
        viewDiv.querySelector("[data-cancel]").addEventListener("click", () => renderAnnouncementsList());
        viewDiv.querySelector("[data-save]").addEventListener("click", async () => {
          const newTitle = viewDiv.querySelector("[data-edit-title]").value.trim();
          const newBody = viewDiv.querySelector("[data-edit-body]").value.trim();
          const errEl = viewDiv.querySelector("[data-edit-error]");
          if (!newTitle || !newBody) {
            errEl.textContent = "Preencha título e mensagem.";
            errEl.classList.remove("hidden");
            return;
          }
          const { error } = await sb.from("announcements").update({ title: newTitle, body: newBody }).eq("id", a.id);
          if (error) {
            errEl.textContent = "Erro ao salvar: " + error.message;
            errEl.classList.remove("hidden");
            return;
          }
          await Promise.all([renderAnnouncementsList(), loadDashboardSummary()]);
        });
      });
    }

    list.appendChild(el);
  });

  updateLoadMoreButton("announcements-load-more", (count || 0) > announcements.length, () => {
    announcementsLimit += 10;
    renderAnnouncementsList();
  });
}

// ----------------------------------------------------------------------------
// Férias
// ----------------------------------------------------------------------------

async function loadVacations() {
  const toggleBtn = document.getElementById("btn-toggle-vacation-rules");
  if (toggleBtn) {
    toggleBtn.onclick = () => {
      const body = document.getElementById("vacation-rules-body");
      const icon = document.getElementById("vacation-rules-toggle-icon");
      const isHidden = body.classList.contains("hidden");
      body.classList.toggle("hidden", !isHidden);
      icon.textContent = isHidden ? "Ocultar regras ▴" : "Ver regras ▾";
    };
  }

  const toggleCalendarBtn = document.getElementById("btn-toggle-holidays-calendar");
  if (toggleCalendarBtn) {
    toggleCalendarBtn.onclick = () => {
      const body = document.getElementById("holidays-calendar-body");
      const icon = document.getElementById("holidays-calendar-toggle-icon");
      const isHidden = body.classList.contains("hidden");
      body.classList.toggle("hidden", !isHidden);
      icon.textContent = isHidden ? "Ocultar calendário ▴" : "Ver calendário ▾";
    };
  }

  const holidayAddBox = document.getElementById("admin-add-holiday-box");
  if (holidayAddBox) {
    holidayAddBox.classList.toggle("hidden", !currentProfile?.is_admin);
    if (currentProfile?.is_admin) {
      document.getElementById("btn-add-holiday").onclick = async () => {
        const dateEl = document.getElementById("holiday-date");
        const nameEl = document.getElementById("holiday-name");
        const errEl = document.getElementById("holiday-error");
        errEl.classList.add("hidden");
        const date = dateEl.value;
        const name = nameEl.value.trim();
        if (!date || !name) {
          errEl.textContent = "Preencha a data e a descrição.";
          errEl.classList.remove("hidden");
          return;
        }
        const { error } = await sb.from("holidays").insert({ date, name, created_by: currentUser.id });
        if (error) {
          errEl.textContent = "Erro ao adicionar: " + error.message;
          errEl.classList.remove("hidden");
          return;
        }
        dateEl.value = "";
        nameEl.value = "";
        await loadHolidays();
      };
    }
  }

  const startInput = document.getElementById("vacation-start");
  const endInput = document.getElementById("vacation-end");
  const previewEl = document.getElementById("vacation-days-preview");

  const updatePreview = () => {
    if (!previewEl) return;
    const start = startInput.value;
    const end = endInput.value;
    if (!start || !end || end < start) {
      previewEl.textContent = "";
      return;
    }
    const businessDays = countBusinessDays(start, end);
    previewEl.textContent =
      `${formatBusinessDays(businessDays)} nesse período.` +
      (businessDays > 5 ? " Acima de 5 dias úteis: o pedido ficará pendente de aprovação." : "");
  };
  startInput.oninput = updatePreview;
  endInput.oninput = updatePreview;
  updatePreview();

  document.getElementById("btn-add-vacation").onclick = async () => {
    const start = startInput.value;
    const end = endInput.value;
    const errorEl = document.getElementById("vacation-error");
    errorEl.classList.add("hidden");

    if (!start || !end) {
      errorEl.textContent = "Preencha as duas datas.";
      errorEl.classList.remove("hidden");
      return;
    }
    if (end < start) {
      errorEl.textContent = "A data de fim não pode ser antes da data de início.";
      errorEl.classList.remove("hidden");
      return;
    }

    const { data: created, error } = await sb
      .from("vacations")
      .insert({ user_id: currentUser.id, start_date: start, end_date: end })
      .select("status")
      .single();

    if (error) {
      errorEl.textContent = "Erro ao salvar: " + error.message;
      errorEl.classList.remove("hidden");
      return;
    }

    const infoEl = document.getElementById("vacation-info");
    if (infoEl) {
      if (created?.status === "pending") {
        infoEl.textContent =
          "Pedido registrado, mas fica PENDENTE DE APROVAÇÃO porque passa de 5 dias úteis. A administração vai ver o pedido no Nemo.";
        infoEl.classList.remove("hidden");
      } else {
        infoEl.classList.add("hidden");
      }
    }

    startInput.value = "";
    endInput.value = "";
    if (previewEl) previewEl.textContent = "";
    await Promise.all([renderVacationsList(), loadDashboardSummary()]);
  };

  await renderVacationsList();
}

async function renderVacationsList() {
  const list = document.getElementById("vacations-list");
  renderVacationBalancesPanel();

  const { data: vacations, error } = await sb
    .from("vacations")
    .select("id, user_id, start_date, end_date, status, charge_year, profiles!user_id!inner(full_name, email)")
    .is("profiles.left_at", null)
    .order("start_date");

  if (error) {
    list.innerHTML = `<p class="p-5 text-sm text-red-500">Erro ao carregar férias: ${escapeHtml(error.message)}</p>`;
    return;
  }

  renderVacationPendingBanner(vacations || []);
  list.innerHTML = "";

  if (!vacations || vacations.length === 0) {
    list.innerHTML = `<p class="p-5 text-sm text-slate-400">Nenhuma férias cadastrada ainda.</p>`;
    return;
  }

  const buildVacationRow = (v) => {
    const name = v.profiles?.full_name || v.profiles?.email || "—";
    const days = countBusinessDays(v.start_date, v.end_date);
    const row = document.createElement("div");
    row.className = "p-4";
    row.innerHTML = `
      <div class="flex items-center justify-between gap-4" data-view>
        <div>
          <p class="font-medium">${escapeHtml(name)}${vacationStatusBadgeHtml(v.status)}</p>
          <p class="text-sm text-slate-500">${formatDateBR(v.start_date)} a ${formatDateBR(v.end_date)} · ${formatBusinessDays(days)}</p>
        </div>
        <div class="flex gap-3 shrink-0">
          ${currentProfile?.is_admin && v.status === "pending" ? `
            <button type="button" class="text-sm font-medium text-green-700 hover:underline" data-approve>Aprovar</button>
            <button type="button" class="text-sm text-red-500 hover:underline" data-reject>Recusar</button>` : ""}
          ${v.user_id === currentUser.id ? `
            <button type="button" class="text-sm text-brand-slate hover:underline" data-edit>Editar</button>
            <button type="button" class="text-sm text-red-500 hover:underline" data-remove>Remover</button>` : ""}
        </div>
      </div>
    `;

    const decideVacation = async (newStatus) => {
      const { error } = await sb.from("vacations").update({ status: newStatus }).eq("id", v.id);
      if (error) {
        alert("Erro ao registrar a decisão: " + error.message);
        return;
      }
      await Promise.all([renderVacationsList(), loadDashboardSummary()]);
    };
    const approveBtn = row.querySelector("[data-approve]");
    if (approveBtn) approveBtn.addEventListener("click", () => decideVacation("approved"));
    const rejectBtn = row.querySelector("[data-reject]");
    if (rejectBtn) rejectBtn.addEventListener("click", () => decideVacation("rejected"));

    const removeBtn = row.querySelector("[data-remove]");
    if (removeBtn) {
      removeBtn.addEventListener("click", async () => {
        const { error } = await sb.from("vacations").delete().eq("id", v.id);
        if (error) {
          alert("Erro ao remover férias: " + error.message);
          return;
        }
        await Promise.all([renderVacationsList(), loadDashboardSummary()]);
      });
    }

    const editBtn = row.querySelector("[data-edit]");
    if (editBtn) {
      editBtn.addEventListener("click", () => {
        const viewDiv = row.querySelector("[data-view]");
        viewDiv.innerHTML = `
          <div class="w-full">
            <div class="flex flex-wrap gap-3 items-end">
              <div>
                <label class="block text-xs text-brand-slate mb-1">Início</label>
                <input type="date" data-edit-start value="${v.start_date}" class="border border-slate-200 rounded-lg px-3 py-2 text-sm" />
              </div>
              <div>
                <label class="block text-xs text-brand-slate mb-1">Fim</label>
                <input type="date" data-edit-end value="${v.end_date}" class="border border-slate-200 rounded-lg px-3 py-2 text-sm" />
              </div>
              <button type="button" data-save class="btn-primary">Salvar</button>
              <button type="button" data-cancel class="text-sm text-brand-slate hover:underline">Cancelar</button>
            </div>
            <p data-edit-preview class="text-sm text-brand-slate mt-2"></p>
            <p data-edit-error class="text-sm text-red-500 mt-1 hidden"></p>
          </div>
        `;
        const startEl = viewDiv.querySelector("[data-edit-start]");
        const endEl = viewDiv.querySelector("[data-edit-end]");
        const previewEl = viewDiv.querySelector("[data-edit-preview]");
        const updateEditPreview = () => {
          if (startEl.value && endEl.value && endEl.value >= startEl.value) {
            previewEl.textContent = `${formatBusinessDays(countBusinessDays(startEl.value, endEl.value))} nesse período.`;
          } else {
            previewEl.textContent = "";
          }
        };
        startEl.oninput = updateEditPreview;
        endEl.oninput = updateEditPreview;
        updateEditPreview();

        viewDiv.querySelector("[data-cancel]").addEventListener("click", () => renderVacationsList());
        viewDiv.querySelector("[data-save]").addEventListener("click", async () => {
          const errEl = viewDiv.querySelector("[data-edit-error]");
          const newStart = startEl.value;
          const newEnd = endEl.value;
          if (!newStart || !newEnd) {
            errEl.textContent = "Preencha as duas datas.";
            errEl.classList.remove("hidden");
            return;
          }
          if (newEnd < newStart) {
            errEl.textContent = "A data de fim não pode ser antes da data de início.";
            errEl.classList.remove("hidden");
            return;
          }
          const { error } = await sb
            .from("vacations")
            .update({ start_date: newStart, end_date: newEnd })
            .eq("id", v.id);
          if (error) {
            errEl.textContent = "Erro ao salvar: " + error.message;
            errEl.classList.remove("hidden");
            return;
          }
          await Promise.all([renderVacationsList(), loadDashboardSummary()]);
        });
      });
    }

    return row;
  };

  // Organização da lista: em curso e próximas em destaque (próximas agrupadas
  // por mês); as já tiradas (fim antes de hoje) ficam recolhidas, por ano.
  const todayIso = toISODate(new Date());
  const ongoing = vacations.filter((v) => v.start_date <= todayIso && v.end_date >= todayIso);
  const upcoming = vacations.filter((v) => v.start_date > todayIso);
  const past = vacations.filter((v) => v.end_date < todayIso);
  const MONTH_LABELS = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
  const heading = (text, extra = "") =>
    `<div class="px-4 py-2 bg-slate-50 text-xs font-medium uppercase tracking-wide text-brand-slate ${extra}">${text}</div>`;
  const addGroup = (parent, title, items) => {
    const wrap = document.createElement("div");
    wrap.innerHTML = heading(title);
    items.forEach((v) => wrap.appendChild(buildVacationRow(v)));
    parent.appendChild(wrap);
  };

  if (ongoing.length) addGroup(list, "Em curso", ongoing);

  if (upcoming.length) {
    const byMonth = new Map();
    upcoming.forEach((v) => {
      const key = v.start_date.slice(0, 7);
      if (!byMonth.has(key)) byMonth.set(key, []);
      byMonth.get(key).push(v);
    });
    [...byMonth.keys()].sort().forEach((key) => {
      const [y, m] = key.split("-");
      addGroup(list, `${MONTH_LABELS[Number(m) - 1]} de ${y}`, byMonth.get(key));
    });
  } else if (!ongoing.length) {
    const empty = document.createElement("p");
    empty.className = "p-5 text-sm text-slate-400";
    empty.textContent = "Nenhuma férias agendada.";
    list.appendChild(empty);
  }

  if (past.length) {
    const box = document.createElement("div");
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "w-full text-left px-4 py-3 text-sm text-brand-slate hover:bg-slate-50";
    const body = document.createElement("div");
    body.className = "border-t border-slate-100";
    const byYear = new Map();
    past
      .slice()
      .reverse()
      .forEach((v) => {
        const y = v.start_date.slice(0, 4);
        if (!byYear.has(y)) byYear.set(y, []);
        byYear.get(y).push(v);
      });
    byYear.forEach((items, y) => addGroup(body, `Tiradas em ${y}`, items));
    const paint = () => {
      toggle.textContent = `${vacationPastOpen ? "Esconder" : "Ver"} férias passadas (${past.length}) ${vacationPastOpen ? "▴" : "▾"}`;
      body.classList.toggle("hidden", !vacationPastOpen);
    };
    toggle.addEventListener("click", () => {
      vacationPastOpen = !vacationPastOpen;
      paint();
    });
    paint();
    box.appendChild(toggle);
    box.appendChild(body);
    list.appendChild(box);
  }
}

// Mantém aberta/fechada a lista de férias passadas entre as atualizações da tela.
let vacationPastOpen = false;

// Selo de status ao lado do nome na lista de férias (texto fixo, sem dados
// digitados por usuários).
function vacationStatusBadgeHtml(status) {
  if (status === "pending") return ' <span class="text-xs font-normal text-amber-600">(pendente de aprovação)</span>';
  if (status === "rejected") return ' <span class="text-xs font-normal text-red-500">(recusada)</span>';
  return "";
}

// Faixa no topo da aba Férias (somente administradores) quando há pedidos
// pendentes. Calculada na hora a partir do que está no banco — não depende de
// nenhuma automação externa para aparecer.
function renderVacationPendingBanner(vacations) {
  const el = document.getElementById("vacation-pending-banner");
  if (!el) return;
  const pending = (vacations || []).filter((v) => v.status === "pending");
  if (!currentProfile?.is_admin || pending.length === 0) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  el.textContent =
    pending.length === 1
      ? "1 pedido de férias aguardando aprovação (veja a lista abaixo)."
      : `${pending.length} pedidos de férias aguardando aprovação (veja a lista abaixo).`;
  el.classList.remove("hidden");
}

// Aviso na tela inicial (somente administradores) com o número de pedidos
// de férias pendentes.
async function renderPendingVacationsAlert() {
  const el = document.getElementById("pending-vacations-alert");
  if (!el) return;
  if (!currentProfile?.is_admin) {
    el.classList.add("hidden");
    return;
  }
  const { count } = await sb
    .from("vacations")
    .select("id", { count: "exact", head: true })
    .eq("status", "pending");
  if (!count) {
    el.classList.add("hidden");
    return;
  }
  document.getElementById("pending-vacations-alert-text").textContent =
    count === 1
      ? "1 pedido de férias aguardando a sua aprovação"
      : `${count} pedidos de férias aguardando a sua aprovação`;
  el.classList.remove("hidden");
}

// Painel "Saldo de férias da equipe" (somente administradores): uma linha por
// pessoa com o saldo do ano corrente (o valor que a pessoa vê em Meu perfil,
// indicando se é manual ou automático), o saldo do ano seguinte e os dias
// pendentes de aprovação. A RLS já limita employee_profile_details a admins.
async function renderVacationBalancesPanel() {
  const box = document.getElementById("admin-vacation-balances");
  if (!box) return;
  if (!currentProfile?.is_admin) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  box.classList.remove("hidden");

  const [{ data: profiles, error: profilesError }, { data: details }, { data: vacs }] = await Promise.all([
    sb.from("profiles").select("id, full_name, email").is("left_at", null).order("full_name"),
    sb.from("employee_profile_details").select("user_id, hire_date, vacation_balance_days, updated_at"),
    sb.from("vacations").select("user_id, start_date, end_date, status, charge_year, created_at, decided_at"),
  ]);
  if (profilesError) {
    box.innerHTML = `<p class="text-sm text-red-500">Erro ao carregar os saldos: ${escapeHtml(profilesError.message)}</p>`;
    return;
  }

  const todayIso = toISODate(new Date());
  const year = Number(todayIso.split("-")[0]);
  const detailsById = new Map((details || []).map((d) => [d.user_id, d]));
  const vacsByUser = new Map();
  (vacs || []).forEach((v) => {
    if (!vacsByUser.has(v.user_id)) vacsByUser.set(v.user_id, []);
    vacsByUser.get(v.user_id).push(v);
  });

  const rows = (profiles || []).map((p) => {
    const name = escapeHtml(p.full_name || p.email);
    const d = detailsById.get(p.id);
    if (!d?.hire_date) {
      return `<tr class="border-b border-slate-50"><td class="py-2 pr-4 font-medium">${name}</td><td colspan="4" class="py-2 text-brand-mist">Sem data de admissão cadastrada</td></tr>`;
    }
    const mine = vacsByUser.get(p.id) || [];
    const ledger = vacationLedger(d.hire_date, mine, todayIso);
    const auto = calcVacationBalance(d.hire_date, mine, todayIso);
    const hasManual = d.vacation_balance_days !== null && d.vacation_balance_days !== undefined;
    const manual = hasManual ? manualBalanceAfterUse(d, mine, todayIso) : null;
    const current = hasManual ? manual.value : auto;
    const curRow = ledger.find((r) => r.year === year);
    const nextRow = ledger.find((r) => r.year === year + 1);
    const vestingIso = addMonthsISO(d.hire_date, VACATION_VESTING_MONTHS);
    const inAcquisitivePeriod = todayIso < vestingIso;
    const pendingTotal = ledger.reduce((sum, r) => sum + r.pending, 0);

    let curCell = `<strong>${escapeHtml(formatVacationBalance(current))}</strong>`;
    if (inAcquisitivePeriod) {
      curCell += ` <span class="text-xs text-brand-mist">(período aquisitivo até ${escapeHtml(formatDateBR(vestingIso))})</span>`;
    }
    curCell += hasManual
      ? ` <span class="text-xs text-amber-600">manual (${escapeHtml(formatVacationBalance(manual.base))}${manual.used ? ` − ${escapeHtml(formatBusinessDays(manual.used))} lançados depois` : ""}) · automático: ${escapeHtml(formatVacationBalance(auto))}</span>`
      : ` <span class="text-xs text-brand-mist">automático</span>`;
    if (!inAcquisitivePeriod && curRow?.expiresDec31 && current > 0) {
      curCell += ` <span class="text-xs text-red-500">vence em 31/12</span>`;
    }

    const detail = ledger
      .filter((r) => r.year >= year)
      .map(
        (r) =>
          `${r.year}: direito ${r.entitlement}${r.carryIn ? ` + ${r.carryIn} acumulados` : ""} · usados/agendados ${r.approved} · pendentes ${r.pending} · restam ${r.remaining}`
      )
      .join("\n");

    return `<tr class="border-b border-slate-50" title="${escapeHtml(detail)}">
      <td class="py-2 pr-4 font-medium">${name}</td>
      <td class="py-2 pr-4">${escapeHtml(formatDateBR(d.hire_date))}</td>
      <td class="py-2 pr-4">${curCell}</td>
      <td class="py-2 pr-4">${nextRow ? escapeHtml(formatVacationBalance(nextRow.remaining)) : "—"}</td>
      <td class="py-2">${pendingTotal > 0 ? `<span class="text-amber-600">${escapeHtml(formatBusinessDays(pendingTotal))}</span>` : "—"}</td>
    </tr>`;
  });

  box.innerHTML = `
    <p class="text-sm font-medium mb-1">Saldo de férias da equipe (somente administradores)</p>
    <p class="text-xs text-brand-mist mb-3">A coluna "Saldo ${year}" é exatamente o valor que cada pessoa vê em Meu perfil. "Manual" = um administrador fixou o valor; "automático" = calculado pela data de admissão e pelas férias lançadas, ano a ano. Passe o mouse sobre a linha para ver o detalhe por ano. Dias não usados vencem em 31/12 para quem já tem mais de 1 ano de casa.</p>
    <div class="overflow-x-auto">
      <table class="w-full text-sm text-left">
        <thead>
          <tr class="text-xs text-brand-mist border-b border-slate-100">
            <th class="py-2 pr-4 font-normal">Pessoa</th>
            <th class="py-2 pr-4 font-normal">Admissão</th>
            <th class="py-2 pr-4 font-normal">Saldo ${year}</th>
            <th class="py-2 pr-4 font-normal">Saldo ${year + 1}</th>
            <th class="py-2 font-normal">Pendentes</th>
          </tr>
        </thead>
        <tbody>${rows.join("")}</tbody>
      </table>
    </div>
  `;
}

// Quantas linhas mostrar de cada vez no calendário — mantém a lista enxuta;
// "Carregar mais" revela o restante sob demanda.
let holidaysCalendarLimit = 6;

// Mostra o calendário de feriados (nacionais, calculados automaticamente, com
// nome de verdade, + extras cadastrados em public.holidays) a partir de hoje.
// Lista compacta (uma linha por feriado) e paginada, para não poluir a tela.
// Chamado por loadHolidays() sempre que os feriados extras são (re)carregados.
function renderHolidaysCalendar() {
  const container = document.getElementById("holidays-calendar-list");
  if (!container) return;

  const today = toISODate(new Date());
  const thisYear = new Date().getFullYear();
  const years = [thisYear, thisYear + 1];

  const entries = [];
  years.forEach((year) => {
    getBrazilHolidayEntries(year).forEach((e) => entries.push({ date: e.date, name: e.name, extra: false }));
  });
  holidaysCache
    .filter((h) => years.includes(Number(h.date.split("-")[0])))
    .forEach((h) => entries.push({ date: h.date, name: h.name, extra: true, id: h.id }));

  // Mostra só os feriados de hoje em diante — os que já passaram não são mais
  // relevantes para quem está planejando férias.
  const upcoming = entries.filter((h) => h.date >= today);
  upcoming.sort((a, b) => a.date.localeCompare(b.date));

  if (upcoming.length === 0) {
    container.innerHTML = `<p class="p-3 text-sm text-slate-400">Nenhum feriado futuro cadastrado.</p>`;
    updateLoadMoreButton("holidays-calendar-load-more", false);
    return;
  }

  const visible = upcoming.slice(0, holidaysCalendarLimit);

  container.innerHTML = "";
  visible.forEach((h) => {
    const row = document.createElement("div");
    row.className = "flex items-center gap-3 py-1.5 text-sm";
    row.innerHTML = `
      <span class="text-brand-slate w-24 shrink-0">${formatDateBR(h.date)}</span>
      <span class="flex-1 min-w-0 truncate">${escapeHtml(h.name)}</span>
      ${h.extra && currentProfile?.is_admin ? `<button type="button" class="text-xs text-red-500 hover:underline shrink-0" data-remove-holiday>Remover</button>` : ""}
    `;
    const removeBtn = row.querySelector("[data-remove-holiday]");
    if (removeBtn) {
      removeBtn.addEventListener("click", async () => {
        const { error } = await sb.from("holidays").delete().eq("id", h.id);
        if (error) {
          alert("Erro ao remover feriado: " + error.message);
          return;
        }
        await loadHolidays();
      });
    }
    container.appendChild(row);
  });

  updateLoadMoreButton("holidays-calendar-load-more", upcoming.length > visible.length, () => {
    holidaysCalendarLimit += 6;
    renderHolidaysCalendar();
  });
}

// ----------------------------------------------------------------------------
// Escala dos estagiários (por projeto/núcleo — somente administradores editam)
// ----------------------------------------------------------------------------

async function loadInternSchedule() {
  const addBox = document.getElementById("admin-add-intern-box");
  if (currentProfile?.is_admin) {
    addBox.classList.remove("hidden");

    const weekInput = document.getElementById("intern-week");
    if (!weekInput.value) {
      weekInput.value = defaultInternRotationStartIso();
    }

    document.getElementById("btn-add-intern").onclick = async () => {
      const name = document.getElementById("intern-name").value.trim();
      const project = document.getElementById("intern-project").value.trim();
      const notes = document.getElementById("intern-notes").value.trim();
      const weekValue = document.getElementById("intern-week").value;
      const errorEl = document.getElementById("intern-error");
      errorEl.classList.add("hidden");

      if (!name || !project || !weekValue) {
        errorEl.textContent = "Preencha nome, projeto/núcleo e a quinzena.";
        errorEl.classList.remove("hidden");
        return;
      }

      const { error } = await sb.from("intern_assignments").insert({
        intern_name: name,
        project,
        notes: notes || null,
        week_start: internRotationStartForDate(weekValue),
        created_by: currentUser.id,
      });

      if (error) {
        errorEl.textContent = "Erro ao adicionar: " + error.message;
        errorEl.classList.remove("hidden");
        return;
      }

      document.getElementById("intern-name").value = "";
      document.getElementById("intern-project").value = "";
      document.getElementById("intern-notes").value = "";
      document.getElementById("intern-week").value = defaultInternRotationStartIso();
      await renderInternsList();
    };
  } else {
    addBox.classList.add("hidden");
  }

  await renderInternsList();
}

// Monta o card de uma quinzena (atual ou próxima) com o núcleo calculado de
// cada estagiária fixa, respeitando uma eventual exceção manual gravada na
// tabela (overridesMap: intern_name -> project) para aquela quinzena.
function renderInternRotationCard(periodStartIso, overridesMap, label) {
  const computed = computeInternRotationForPeriod(periodStartIso);
  const rows = Object.keys(INTERN_ROTATION_BASE_POSITION)
    .map((name) => {
      const isOverride = overridesMap.has(name);
      const project = isOverride ? overridesMap.get(name) : computed[name];
      return `
        <p class="flex items-center justify-between text-sm py-1">
          <span>${escapeHtml(name)}</span>
          <span class="font-medium text-brand-navy">${escapeHtml(project)}${isOverride ? ' <span class="text-xs font-normal text-brand-slate">(exceção)</span>' : ""}</span>
        </p>`;
    })
    .join("");
  return `
    <div class="card">
      <p class="text-xs font-semibold uppercase tracking-wide text-brand-mist mb-1">${escapeHtml(label)}</p>
      <p class="text-sm text-brand-slate mb-2">${escapeHtml(formatInternPeriodRange(periodStartIso))}</p>
      ${rows}
    </div>
  `;
}

async function renderInternsList() {
  const list = document.getElementById("interns-list");
  const summaryEl = document.getElementById("interns-rotation-summary");

  const currentPeriodStart = defaultInternRotationStartIso();
  const nextPeriodStart = addDaysISO(currentPeriodStart, 14);

  // Só busca a quinzena atual em diante: o histórico de quinzenas passadas
  // não é mais mostrado nesta tela (o núcleo de cada uma, passado, presente
  // ou futuro, já pode ser recalculado a qualquer momento pela fórmula
  // acima, então não há necessidade de manter a rolagem de quem esteve onde).
  const { data: interns, error } = await sb
    .from("intern_assignments")
    .select("*")
    .gte("week_start", currentPeriodStart)
    .order("week_start", { ascending: true })
    .order("project")
    .order("intern_name");

  if (error) {
    if (summaryEl) summaryEl.innerHTML = "";
    list.innerHTML = `<p class="p-5 text-sm text-red-500">Erro ao carregar a escala: ${escapeHtml(error.message)}</p>`;
    return;
  }

  // Uma linha da tabela para uma das estagiárias fixas do rodízio, na
  // quinzena atual ou na próxima, é tratada como uma EXCEÇÃO manual que
  // substitui o valor calculado só para aquela pessoa/quinzena (ex.: uma
  // troca combinada fora do padrão) — nunca como a fonte de verdade
  // principal, que agora é sempre a fórmula.
  const fixedNames = new Set(Object.keys(INTERN_ROTATION_BASE_POSITION));
  const overridesByPeriod = new Map(); // week_start -> Map(intern_name -> project)
  (interns || []).forEach((i) => {
    if (!fixedNames.has(i.intern_name)) return;
    // Só é uma exceção de verdade se o valor gravado DIVERGIR do calculado
    // pela fórmula para aquela quinzena — uma linha que só confirma o valor
    // automático (por ex., gravada manualmente antes desta mudança) não deve
    // aparecer marcada como "(exceção)".
    const predicted = computeInternRotationForPeriod(i.week_start)[i.intern_name];
    if (i.project === predicted) return;
    if (!overridesByPeriod.has(i.week_start)) overridesByPeriod.set(i.week_start, new Map());
    overridesByPeriod.get(i.week_start).set(i.intern_name, i.project);
  });

  if (summaryEl) {
    summaryEl.innerHTML = `
      <div class="grid sm:grid-cols-2 gap-4 mb-6">
        ${renderInternRotationCard(currentPeriodStart, overridesByPeriod.get(currentPeriodStart) || new Map(), "Núcleo atual")}
        ${renderInternRotationCard(nextPeriodStart, overridesByPeriod.get(nextPeriodStart) || new Map(), "Próxima quinzena")}
      </div>
    `;
  }

  list.innerHTML = "";

  if (!interns || interns.length === 0) {
    list.innerHTML = `<p class="p-5 text-sm text-slate-400">Nenhuma observação ou alocação extra cadastrada para esta quinzena em diante.</p>`;
    return;
  }

  let currentWeek;
  let firstGroup = true;
  interns.forEach((i) => {
    if (i.week_start !== currentWeek) {
      currentWeek = i.week_start;
      const header = document.createElement("p");
      header.className = `px-4 pb-1 text-xs font-semibold uppercase tracking-wide text-brand-mist ${firstGroup ? "pt-4" : "pt-5"}`;
      header.textContent = formatInternPeriodRange(currentWeek);
      list.appendChild(header);
      firstGroup = false;
    }

    const row = document.createElement("div");
    row.className = "p-4";
    row.innerHTML = `
      <div class="flex items-center justify-between gap-4" data-view>
        <div class="min-w-0">
          <p class="font-medium">${escapeHtml(i.intern_name)} <span class="text-brand-slate font-normal">— ${escapeHtml(i.project)}</span></p>
          ${i.notes ? `<p class="text-sm text-slate-500">${escapeHtml(i.notes)}</p>` : ""}
        </div>
        ${currentProfile?.is_admin ? `
          <div class="flex gap-3 shrink-0">
            <button type="button" class="text-sm text-brand-slate hover:underline" data-edit>Editar</button>
            <button type="button" class="text-sm text-red-500 hover:underline" data-remove>Remover</button>
          </div>` : ""}
      </div>
    `;

    const removeBtn = row.querySelector("[data-remove]");
    if (removeBtn) {
      removeBtn.addEventListener("click", async () => {
        const { error } = await sb.from("intern_assignments").delete().eq("id", i.id);
        if (error) {
          alert("Erro ao remover alocação: " + error.message);
          return;
        }
        await renderInternsList();
      });
    }

    const editBtn = row.querySelector("[data-edit]");
    if (editBtn) {
      editBtn.addEventListener("click", () => {
        const viewDiv = row.querySelector("[data-view]");
        viewDiv.innerHTML = `
          <div class="w-full">
            <div class="grid sm:grid-cols-3 gap-3">
              <input type="text" data-edit-name value="${escapeHtml(i.intern_name)}" placeholder="Nome do estagiário" class="border border-slate-200 rounded-lg px-3 py-2 text-sm" />
              <input type="text" data-edit-project value="${escapeHtml(i.project)}" placeholder="Projeto/Núcleo" class="border border-slate-200 rounded-lg px-3 py-2 text-sm" />
              <input type="text" data-edit-notes value="${escapeHtml(i.notes || "")}" placeholder="Observações (opcional)" class="border border-slate-200 rounded-lg px-3 py-2 text-sm" />
            </div>
            <div class="mt-3">
              <label class="block text-xs text-brand-slate mb-1">Início da quinzena</label>
              <input type="date" data-edit-week value="${i.week_start}" class="border border-slate-200 rounded-lg px-3 py-2 text-sm" />
            </div>
            <p data-edit-error class="text-sm text-red-500 mt-2 hidden"></p>
            <div class="flex gap-3 mt-3">
              <button type="button" data-save class="btn-primary">Salvar</button>
              <button type="button" data-cancel class="text-sm text-brand-slate hover:underline">Cancelar</button>
            </div>
          </div>
        `;
        viewDiv.querySelector("[data-cancel]").addEventListener("click", () => renderInternsList());
        viewDiv.querySelector("[data-save]").addEventListener("click", async () => {
          const newName = viewDiv.querySelector("[data-edit-name]").value.trim();
          const newProject = viewDiv.querySelector("[data-edit-project]").value.trim();
          const newNotes = viewDiv.querySelector("[data-edit-notes]").value.trim();
          const newWeek = viewDiv.querySelector("[data-edit-week]").value;
          const errEl = viewDiv.querySelector("[data-edit-error]");
          if (!newName || !newProject || !newWeek) {
            errEl.textContent = "Preencha nome, projeto/núcleo e a quinzena.";
            errEl.classList.remove("hidden");
            return;
          }
          const { error } = await sb
            .from("intern_assignments")
            .update({
              intern_name: newName,
              project: newProject,
              notes: newNotes || null,
              week_start: internRotationStartForDate(newWeek),
            })
            .eq("id", i.id);
          if (error) {
            errEl.textContent = "Erro ao salvar: " + error.message;
            errEl.classList.remove("hidden");
            return;
          }
          await renderInternsList();
        });
      });
    }

    list.appendChild(row);
  });
}

// ----------------------------------------------------------------------------
// Manuais
// ----------------------------------------------------------------------------

let manualsSearch = "";
let manualsLimit = 20;

async function loadManuals() {
  const addBox = document.getElementById("admin-add-manual-box");
  if (currentProfile?.is_admin) {
    addBox.classList.remove("hidden");
    document.getElementById("btn-add-manual").onclick = async () => {
      const title = document.getElementById("manual-title").value.trim();
     
      const fileInput = document.getElementById("manual-file");
      const file = fileInput.files[0];
      const errorEl = document.getElementById("manual-upload-error");
      errorEl.classList.add("hidden");

      if (!title || !file) {
        errorEl.textContent = "Preencha o título e escolha um arquivo.";
        errorEl.classList.remove("hidden");
        return;
      }
      if (file.size > 50 * 1024 * 1024) {
        errorEl.textContent = "Arquivo maior que 50 MB. Envie um arquivo menor.";
        errorEl.classList.remove("hidden");
        return;
      }

      const btn = document.getElementById("btn-add-manual");
      btn.disabled = true;
      btn.textContent = "Enviando...";

      const safeName = file.name
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-zA-Z0-9.\-_]/g, "_");
      const storagePath = `${crypto.randomUUID()}-${safeName}`;

      const { error: uploadError } = await sb.storage.from("manuals").upload(storagePath, file);
      if (uploadError) {
        errorEl.textContent = "Erro ao enviar o arquivo: " + uploadError.message;
        errorEl.classList.remove("hidden");
        btn.disabled = false;
        btn.textContent = "Adicionar";
        return;
      }

      const { error: insertError } = await sb.from("manuals").insert({
        title,
        storage_path: storagePath,
        file_name: file.name,
        created_by: currentUser.id,
      });

      if (insertError) {
        errorEl.textContent = "Arquivo enviado, mas houve erro ao salvar o registro: " + insertError.message;
        errorEl.classList.remove("hidden");
        btn.disabled = false;
        btn.textContent = "Adicionar";
        return;
      }

      document.getElementById("manual-title").value = "";
     
      fileInput.value = "";
      btn.disabled = false;
      btn.textContent = "Adicionar";
      manualsLimit = 20;
      await renderManualsList();
    };
  } else {
    addBox.classList.add("hidden");
  }

  const searchInput = document.getElementById("manuals-search");
  if (searchInput) {
    searchInput.value = manualsSearch;
    const debouncedSearch = debounce(() => renderManualsList(), 300);
    searchInput.oninput = () => {
      manualsSearch = searchInput.value;
      manualsLimit = 20;
      debouncedSearch();
    };
  }

  await renderManualsList();
}

async function renderManualsList() {
  const list = document.getElementById("manuals-list");

  let query = sb.from("manuals").select("*", { count: "exact" }).order("title");
  const term = manualsSearch.trim();
  if (term) {
    const safeTerm = term.replace(/[%,]/g, "");
    query = query.ilike("title", `%${safeTerm}%`);
  }

  const { data: manuals, count, error } = await query.range(0, manualsLimit - 1);

  if (error) {
    list.innerHTML = `<p class="p-5 text-sm text-red-500">Erro ao carregar manuais: ${escapeHtml(error.message)}</p>`;
    updateLoadMoreButton("manuals-load-more", false);
    return;
  }

  list.innerHTML = "";

  if (!manuals || manuals.length === 0) {
    list.innerHTML = `<p class="p-5 text-sm text-slate-400">${term ? "Nenhum manual encontrado para essa busca." : "Nenhum manual cadastrado ainda."}</p>`;
    updateLoadMoreButton("manuals-load-more", false);
    return;
  }

  manuals.forEach((m) => {
    const row = document.createElement("div");
    row.className = "p-4";
    row.innerHTML = `
      <div class="flex items-center justify-between gap-4" data-view>
        <div class="min-w-0">
          <button type="button" data-open class="font-medium text-brand-navy hover:underline text-left">${escapeHtml(m.title)}</button>
         
        </div>
        ${currentProfile?.is_admin ? `
          <div class="flex gap-3 shrink-0">
            <button type="button" class="text-sm text-brand-slate hover:underline" data-edit>Editar</button>
            <button type="button" class="text-sm text-red-500 hover:underline" data-remove>Remover</button>
          </div>` : ""}
      </div>
    `;

    row.querySelector("[data-open]").addEventListener("click", async () => {
      if (!m.storage_path) {
        if (m.url && /^https?:\/\//i.test(m.url)) window.open(m.url, "_blank", "noopener");
        return;
      }
      // Abre a aba antes do await, para o navegador não bloquear o pop-up.
      const newTab = window.open("", "_blank");
        if (newTab) {
          try {
            newTab.opener = null;
          } catch (e) {}
        }
        const { data, error } = await sb.storage.from("manuals").createSignedUrl(m.storage_path, 300);
        if (error || !data?.signedUrl) {
          if (newTab) newTab.close();
          alert("Não foi possível abrir o arquivo agora. Tente novamente.");
          return;
        }
        if (newTab) newTab.location.href = data.signedUrl;

    });

    const removeBtn = row.querySelector("[data-remove]");
    if (removeBtn) {
      removeBtn.addEventListener("click", async () => {
        if (m.storage_path) {
          const { error: storageError } = await sb.storage.from("manuals").remove([m.storage_path]);
          if (storageError) {
            alert("Erro ao remover o arquivo: " + storageError.message);
            return;
          }
        }
        const { error } = await sb.from("manuals").delete().eq("id", m.id);
        if (error) {
          alert("Erro ao remover o manual: " + error.message);
          return;
        }
        await renderManualsList();
      });
    }

    const editBtn = row.querySelector("[data-edit]");
    if (editBtn) {
      editBtn.addEventListener("click", () => {
        const viewDiv = row.querySelector("[data-view]");
        viewDiv.innerHTML = `
          <div class="w-full">
            <div class="grid sm:grid-cols-2 gap-3">
              <input type="text" data-edit-title value="${escapeHtml(m.title)}" placeholder="Título" class="border border-slate-200 rounded-lg px-3 py-2 text-sm" />
             
            </div>
            <p class="text-xs text-brand-mist mt-2">Para trocar o arquivo, remova este manual e cadastre de novo.</p>
            <p data-edit-error class="text-sm text-red-500 mt-2 hidden"></p>
            <div class="flex gap-3 mt-3">
              <button type="button" data-save class="btn-primary">Salvar</button>
              <button type="button" data-cancel class="text-sm text-brand-slate hover:underline">Cancelar</button>
            </div>
          </div>
        `;
        viewDiv.querySelector("[data-cancel]").addEventListener("click", () => renderManualsList());
        viewDiv.querySelector("[data-save]").addEventListener("click", async () => {
          const newTitle = viewDiv.querySelector("[data-edit-title]").value.trim();
         
          const errEl = viewDiv.querySelector("[data-edit-error]");
          if (!newTitle) {
            errEl.textContent = "Preencha o título.";
            errEl.classList.remove("hidden");
            return;
          }
          const { error } = await sb
            .from("manuals")
            .update({ title: newTitle })
            .eq("id", m.id);
          if (error) {
            errEl.textContent = "Erro ao salvar: " + error.message;
            errEl.classList.remove("hidden");
            return;
          }
          await renderManualsList();
        });
      });
    }

    list.appendChild(row);
  });

  updateLoadMoreButton("manuals-load-more", (count || 0) > manuals.length, () => {
    manualsLimit += 20;
    renderManualsList();
  });
}

// ----------------------------------------------------------------------------
// FSA Estudos — FSA Talks (temas relevantes e atuais) e FSA Debates (leitura
// prévia, apresentação e debate). Cada encontro tem data, tema, apresentador e
// materiais (PDF/Word/PowerPoint enviados ao Nemo ou links). Só administradores
// cadastram os encontros; qualquer pessoa pode anexar materiais. Os arquivos
// ficam num bucket PRIVADO ("study") e são abertos por link temporário.
// ----------------------------------------------------------------------------

const STUDY_KIND_LABELS = { talk: "FSA Talk", debate: "FSA Debate" };
const STUDY_CATEGORY_LABELS = {
  reading_required: "Leitura obrigatória",
  reading_optional: "Leitura complementar",
  presentation: "Apresentação",
  other: "Outro material",
};
const STUDY_CATEGORY_ORDER = ["reading_required", "reading_optional", "presentation", "other"];
const STUDY_MAX_FILE_BYTES = 50 * 1024 * 1024;

let studyControlsReady = false;
let studyFilter = "all";
let studySearch = "";
let studyPastLimit = 10;
let studyOpenId = null;
let studyOpenInitialized = false;
let studyEditingId = null;
let studyPeople = null;

function studyNormalize(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function studyFormatDate(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  const weekday = new Date(y, m - 1, d)
    .toLocaleDateString("pt-BR", { weekday: "short" })
    .replace(".", "");
  return `${weekday}, ${formatDateBR(iso)}`;
}

function studyFormatTime(t) {
  if (!t) return "";
  const [h, min] = t.split(":");
  return min && min !== "00" ? `${Number(h)}h${min}` : `${Number(h)}h`;
}

function studyPresenterName(s) {
  return s.profiles?.full_name || s.profiles?.email || "";
}

function studySafeFileName(name) {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9.\-_]/g, "_");
}

async function loadStudies() {
  try {
    setupStudyControls();
    await renderStudies();
  } catch (e) {
    console.error("FSA Estudos:", e);
  }
}

function setupStudyControls() {
  if (studyControlsReady) return;
  studyControlsReady = true;

  document.querySelectorAll("[data-study-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      studyFilter = btn.dataset.studyFilter;
      studyPastLimit = 10;
      renderStudies();
    });
  });

  const search = document.getElementById("study-search");
  if (search) {
    const debounced = debounce(() => renderStudies(), 250);
    search.addEventListener("input", () => {
      studySearch = search.value;
      studyPastLimit = 10;
      debounced();
    });
  }

  const adminBox = document.getElementById("study-admin-box");
  if (adminBox && currentProfile?.is_admin) {
    adminBox.classList.remove("hidden");
    document.getElementById("study-new-btn").addEventListener("click", () => openStudyForm(null));
    document.getElementById("study-cancel-btn").addEventListener("click", closeStudyForm);
    document.getElementById("study-save-btn").addEventListener("click", saveStudySession);
  }
}

async function ensureStudyPeople() {
  if (studyPeople) return studyPeople;
  const { data } = await sb.from("profiles").select("id, full_name, email").is("left_at", null).order("full_name");
  studyPeople = data || [];
  const select = document.getElementById("study-presenter");
  if (select) {
    select.innerHTML =
      `<option value="">A definir</option>` +
      studyPeople
        .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.full_name || p.email)}</option>`)
        .join("");
  }
  return studyPeople;
}

async function openStudyForm(session) {
  await ensureStudyPeople();
  studyEditingId = session ? session.id : null;
  document.getElementById("study-form-title").textContent = session ? "Editar encontro" : "Novo encontro";
  document.getElementById("study-kind").value = session?.kind || "debate";
  document.getElementById("study-title").value = session?.title || "";
  document.getElementById("study-date").value = session?.session_date || "";
  document.getElementById("study-time").value = session?.session_time ? session.session_time.slice(0, 5) : "";
  document.getElementById("study-location").value = session?.location || "";
  document.getElementById("study-presenter").value = session?.presenter_id || "";
  document.getElementById("study-description").value = session?.description || "";
  document.getElementById("study-summary").value = session?.summary || "";
  document.getElementById("study-form-error").classList.add("hidden");
  document.getElementById("study-form").classList.remove("hidden");
  document.getElementById("study-new-btn").classList.add("hidden");
  document.getElementById("study-form").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function closeStudyForm() {
  studyEditingId = null;
  document.getElementById("study-form").classList.add("hidden");
  document.getElementById("study-new-btn").classList.remove("hidden");
}

async function saveStudySession() {
  const errEl = document.getElementById("study-form-error");
  errEl.classList.add("hidden");
  const title = document.getElementById("study-title").value.trim();
  const date = document.getElementById("study-date").value;
  if (!title || !date) {
    errEl.textContent = "Preencha o tema e a data do encontro.";
    errEl.classList.remove("hidden");
    return;
  }
  const payload = {
    kind: document.getElementById("study-kind").value,
    title,
    session_date: date,
    session_time: document.getElementById("study-time").value || null,
    location: document.getElementById("study-location").value.trim() || null,
    presenter_id: document.getElementById("study-presenter").value || null,
    description: document.getElementById("study-description").value.trim() || null,
    summary: document.getElementById("study-summary").value.trim() || null,
  };
  const btn = document.getElementById("study-save-btn");
  btn.disabled = true;
  let result;
  if (studyEditingId) {
    result = await sb.from("study_sessions").update(payload).eq("id", studyEditingId).select("id").single();
  } else {
    result = await sb
      .from("study_sessions")
      .insert({ ...payload, created_by: currentUser.id })
      .select("id")
      .single();
  }
  btn.disabled = false;
  if (result.error) {
    errEl.textContent = "Erro ao salvar o encontro: " + result.error.message;
    errEl.classList.remove("hidden");
    return;
  }
  studyOpenId = result.data.id;
  closeStudyForm();
  await renderStudies();
}

async function renderStudies() {
  const upcomingEl = document.getElementById("study-upcoming");
  const pastEl = document.getElementById("study-past");
  if (!upcomingEl || !pastEl) return;

  const [sessionsRes, materialsRes] = await Promise.all([
    sb
      .from("study_sessions")
      .select(
        "id, kind, title, description, session_date, session_time, location, presenter_id, summary, profiles!presenter_id(full_name, email)"
      )
      .order("session_date", { ascending: true }),
    sb
      .from("study_materials")
      .select(
        "id, session_id, title, category, storage_path, file_name, url, created_by, created_at, profiles!created_by(full_name, email)"
      )
      .order("created_at", { ascending: true }),
  ]);

  if (sessionsRes.error || materialsRes.error) {
    const msg = escapeHtml((sessionsRes.error || materialsRes.error).message);
    upcomingEl.innerHTML = `<p class="text-sm text-red-500">Erro ao carregar os encontros: ${msg}</p>`;
    pastEl.innerHTML = "";
    updateLoadMoreButton("study-past-more", false);
    return;
  }

  const sessions = sessionsRes.data || [];
  const materialsBySession = new Map();
  (materialsRes.data || []).forEach((m) => {
    if (!materialsBySession.has(m.session_id)) materialsBySession.set(m.session_id, []);
    materialsBySession.get(m.session_id).push(m);
  });

  const today = toISODate(new Date());

  // Card da tela inicial com o próximo encontro (qualquer formato). Fica
  // escondido quando não há nenhum encontro agendado.
  const nextOverall = sessions.find((s) => s.session_date >= today);
  renderStudyHomeCard(nextOverall, today);

  // Abre por padrão o próximo encontro.
  if (!studyOpenInitialized) {
    studyOpenInitialized = true;
    if (nextOverall) studyOpenId = nextOverall.id;
  }

  document.querySelectorAll("[data-study-filter]").forEach((btn) => {
    const active = btn.dataset.studyFilter === studyFilter;
    btn.className =
      "text-sm rounded-full px-4 py-1.5 border " +
      (active
        ? "bg-brand-navy text-white border-brand-navy"
        : "border-slate-200 text-brand-slate hover:bg-slate-50");
  });

  const term = studyNormalize(studySearch.trim());
  const matches = sessions.filter((s) => {
    if (studyFilter !== "all" && s.kind !== studyFilter) return false;
    if (!term) return true;
    const haystack = studyNormalize(`${s.title} ${s.description || ""} ${studyPresenterName(s)}`);
    return haystack.includes(term);
  });

  const upcoming = matches.filter((s) => s.session_date >= today);
  const past = matches.filter((s) => s.session_date < today).reverse();

  upcomingEl.innerHTML = "";
  if (upcoming.length === 0) {
    upcomingEl.innerHTML = `<p class="text-sm text-slate-400">${
      term || studyFilter !== "all" ? "Nenhum encontro futuro para esse filtro." : "Nenhum encontro agendado ainda."
    }</p>`;
  }
  upcoming.forEach((s) => upcomingEl.appendChild(buildStudyCard(s, materialsBySession.get(s.id) || [])));

  pastEl.innerHTML = "";
  if (past.length === 0) {
    pastEl.innerHTML = `<p class="text-sm text-slate-400">${
      term || studyFilter !== "all" ? "Nenhum encontro anterior para esse filtro." : "Nenhum encontro anterior ainda."
    }</p>`;
  }
  past.slice(0, studyPastLimit).forEach((s) => pastEl.appendChild(buildStudyCard(s, materialsBySession.get(s.id) || [])));

  updateLoadMoreButton("study-past-more", past.length > studyPastLimit, () => {
    studyPastLimit += 10;
    renderStudies();
  });
}

function renderStudyHomeCard(next, todayIso) {
  const card = document.getElementById("summary-fsa-card");
  if (!card) return;
  if (!next) {
    card.classList.add("hidden");
    return;
  }
  const [ty, tm, td] = todayIso.split("-").map(Number);
  const [y, m, d] = next.session_date.split("-").map(Number);
  const days = Math.round((new Date(y, m - 1, d) - new Date(ty, tm - 1, td)) / 86400000);
  const when = days === 0 ? "hoje" : days === 1 ? "amanhã" : `em ${days} dias`;
  const time = studyFormatTime(next.session_time);
  const presenter = studyPresenterName(next);

  document.getElementById("summary-fsa-label").textContent = `FSA Estudos · ${when}`;
  document.getElementById("summary-fsa-when").textContent =
    studyFormatDate(next.session_date).replace(/\/\d{4}$/, "").replace(/^./, (c) => c.toUpperCase()) +
    (time ? ` · ${time}` : "");
  document.getElementById("summary-fsa-sub").textContent =
    `${STUDY_KIND_LABELS[next.kind]}: ${next.title}` + (presenter ? ` — apresenta ${presenter}` : "");
  card.classList.remove("hidden");
}

function buildStudyCard(s, materials) {
  const isOpen = studyOpenId === s.id;
  const isAdmin = !!currentProfile?.is_admin;
  const presenter = studyPresenterName(s);
  const kindClass =
    s.kind === "debate" ? "bg-brand-navy text-white" : "bg-slate-100 text-brand-slate";
  const when = [studyFormatDate(s.session_date), studyFormatTime(s.session_time), s.location]
    .filter(Boolean)
    .join(" · ");

  const card = document.createElement("div");
  card.className = "card !p-0";

  const requiredCount = materials.filter((m) => m.category === "reading_required").length;
  const badgeText =
    materials.length === 0
      ? "sem materiais"
      : `${materials.length} ${materials.length === 1 ? "material" : "materiais"}${
          requiredCount ? ` · ${requiredCount} de leitura obrigatória` : ""
        }`;

  card.innerHTML = `
    <button type="button" data-toggle class="w-full text-left p-4 flex items-start justify-between gap-4">
      <div class="min-w-0">
        <span class="inline-block text-xs font-medium rounded-full px-2.5 py-0.5 ${kindClass}">${escapeHtml(STUDY_KIND_LABELS[s.kind] || s.kind)}</span>
        <p class="font-medium text-brand-navy mt-1.5">${escapeHtml(s.title)}</p>
        <p class="text-sm text-brand-slate mt-0.5">${escapeHtml(when)}</p>
        <p class="text-sm text-brand-mist mt-0.5">${
          presenter ? `Apresenta: ${escapeHtml(presenter)}` : "Apresentador a definir"
        } · ${escapeHtml(badgeText)}</p>
      </div>
      <span class="text-brand-mist text-sm shrink-0">${isOpen ? "Fechar ▴" : "Abrir ▾"}</span>
    </button>
    <div data-details class="${isOpen ? "" : "hidden"} border-t border-slate-100 p-4 space-y-4"></div>
  `;

  card.querySelector("[data-toggle]").addEventListener("click", () => {
    studyOpenId = isOpen ? null : s.id;
    renderStudies();
  });

  if (!isOpen) return card;

  const details = card.querySelector("[data-details]");

  if (s.description) {
    const p = document.createElement("p");
    p.className = "text-sm text-brand-slate";
    p.style.whiteSpace = "pre-line";
    p.textContent = s.description;
    details.appendChild(p);
  }

  if (s.summary) {
    const box = document.createElement("div");
    box.className = "rounded-lg bg-slate-50 p-3";
    const label = document.createElement("p");
    label.className = "text-xs font-medium text-brand-mist mb-1";
    label.textContent = "Resumo e conclusões do encontro";
    const text = document.createElement("p");
    text.className = "text-sm text-brand-slate";
    text.style.whiteSpace = "pre-line";
    text.textContent = s.summary;
    box.appendChild(label);
    box.appendChild(text);
    details.appendChild(box);
  }

  // Materiais, agrupados por categoria (leitura obrigatória primeiro).
  const materialsBox = document.createElement("div");
  const heading = document.createElement("p");
  heading.className = "text-sm font-medium mb-2";
  heading.textContent = "Materiais";
  materialsBox.appendChild(heading);

  if (materials.length === 0) {
    const empty = document.createElement("p");
    empty.className = "text-sm text-slate-400";
    empty.textContent = "Nenhum material anexado ainda.";
    materialsBox.appendChild(empty);
  }

  STUDY_CATEGORY_ORDER.forEach((cat) => {
    const group = materials.filter((m) => m.category === cat);
    if (group.length === 0) return;
    const gTitle = document.createElement("p");
    gTitle.className =
      "text-xs font-medium mt-3 mb-1 " + (cat === "reading_required" ? "text-amber-600" : "text-brand-mist");
    gTitle.textContent = STUDY_CATEGORY_LABELS[cat];
    materialsBox.appendChild(gTitle);

    group.forEach((m) => {
      const row = document.createElement("div");
      row.className = "flex items-center justify-between gap-3 py-1";
      const canRemove = isAdmin || m.created_by === currentUser.id;
      const uploader = m.profiles?.full_name || m.profiles?.email || "";
      row.innerHTML = `
        <div class="min-w-0">
          <button type="button" data-open class="text-sm text-brand-navy hover:underline text-left">${escapeHtml(m.title)}</button>
          <span class="text-xs text-brand-mist ml-1">${m.storage_path ? "arquivo" : "link"}${
            uploader ? ` · enviado por ${escapeHtml(uploader)}` : ""
          }</span>
        </div>
        ${canRemove ? `<button type="button" data-remove class="text-xs text-red-500 hover:underline shrink-0">Remover</button>` : ""}
      `;
      row.querySelector("[data-open]").addEventListener("click", () => openStudyMaterial(m));
      const removeBtn = row.querySelector("[data-remove]");
      if (removeBtn) {
        removeBtn.addEventListener("click", async () => {
          if (m.storage_path) {
            const { error: storageError } = await sb.storage.from("study").remove([m.storage_path]);
            if (storageError) {
              alert("Erro ao remover o arquivo: " + storageError.message);
              return;
            }
          }
          const { error } = await sb.from("study_materials").delete().eq("id", m.id);
          if (error) {
            alert("Erro ao remover o material: " + error.message);
            return;
          }
          await renderStudies();
        });
      }
      materialsBox.appendChild(row);
    });
  });
  details.appendChild(materialsBox);

  // Anexar material (qualquer pessoa).
  const addBox = document.createElement("div");
  addBox.className = "rounded-lg border border-slate-200 p-3";
  addBox.innerHTML = `
    <p class="text-sm font-medium mb-2">Anexar material</p>
    <div class="grid sm:grid-cols-2 gap-3">
      <input data-m-title type="text" maxlength="200" placeholder="Título (opcional se enviar arquivo)" class="border border-slate-200 rounded-lg px-3 py-2 text-sm" />
      <select data-m-category class="border border-slate-200 rounded-lg px-3 py-2 text-sm bg-white">
        ${STUDY_CATEGORY_ORDER.map(
          (c) => `<option value="${c}">${escapeHtml(STUDY_CATEGORY_LABELS[c])}</option>`
        ).join("")}
      </select>
      <input data-m-file type="file" accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx" class="border border-slate-200 rounded-lg px-3 py-2 text-sm bg-white file:mr-3 file:py-1 file:px-3 file:rounded-full file:border-0 file:bg-brand-navy file:text-white file:text-xs file:cursor-pointer" />
      <input data-m-url type="url" placeholder="ou cole um link (https://...)" class="border border-slate-200 rounded-lg px-3 py-2 text-sm" />
    </div>
    <p class="text-xs text-brand-mist mt-2">Arquivo de até 50 MB (PDF, Word, PowerPoint ou Excel), visível somente para quem está logado no Nemo. Envie arquivo ou link.</p>
    <p data-m-error class="text-sm text-red-500 mt-2 hidden"></p>
    <button type="button" data-m-add class="mt-3 btn-primary">Anexar</button>
  `;
  addBox.querySelector("[data-m-add]").addEventListener("click", () => addStudyMaterial(s, addBox));
  details.appendChild(addBox);

  if (isAdmin) {
    const actions = document.createElement("div");
    actions.className = "flex gap-4 pt-1";
    actions.innerHTML = `
      <button type="button" data-edit class="text-sm text-brand-slate hover:underline">Editar encontro</button>
      <button type="button" data-delete class="text-sm text-red-500 hover:underline">Remover encontro</button>
    `;
    actions.querySelector("[data-edit]").addEventListener("click", () => openStudyForm(s));
    actions.querySelector("[data-delete]").addEventListener("click", async () => {
      const msg =
        materials.length > 0
          ? `Remover este encontro e os ${materials.length} materiais anexados? Isso não pode ser desfeito.`
          : "Remover este encontro? Isso não pode ser desfeito.";
      if (!window.confirm(msg)) return;
      const paths = materials.map((m) => m.storage_path).filter(Boolean);
      if (paths.length > 0) {
        const { error: storageError } = await sb.storage.from("study").remove(paths);
        if (storageError) {
          alert("Erro ao remover os arquivos: " + storageError.message);
          return;
        }
      }
      const { error } = await sb.from("study_sessions").delete().eq("id", s.id);
      if (error) {
        alert("Erro ao remover o encontro: " + error.message);
        return;
      }
      if (studyOpenId === s.id) studyOpenId = null;
      await renderStudies();
    });
    details.appendChild(actions);
  }

  return card;
}

async function openStudyMaterial(m) {
  if (!m.storage_path) {
    if (m.url && /^https?:\/\//i.test(m.url)) window.open(m.url, "_blank", "noopener");
    return;
  }
  // Abre a aba antes do await, para o navegador não bloquear o pop-up.
  const newTab = window.open("", "_blank");
  if (newTab) {
    try {
      newTab.opener = null;
    } catch (e) {}
  }
  const { data, error } = await sb.storage.from("study").createSignedUrl(m.storage_path, 300);
  if (error || !data?.signedUrl) {
    if (newTab) newTab.close();
    alert("Não foi possível abrir o arquivo agora. Tente novamente.");
    return;
  }
  if (newTab) newTab.location.href = data.signedUrl;
}

async function addStudyMaterial(session, box) {
  const errEl = box.querySelector("[data-m-error]");
  errEl.classList.add("hidden");
  const showError = (text) => {
    errEl.textContent = text;
    errEl.classList.remove("hidden");
  };

  let title = box.querySelector("[data-m-title]").value.trim();
  const category = box.querySelector("[data-m-category]").value;
  const fileInput = box.querySelector("[data-m-file]");
  const file = fileInput.files[0];
  const url = box.querySelector("[data-m-url]").value.trim();

  if (!file && !url) return showError("Escolha um arquivo ou cole um link.");
  if (file && url) return showError("Envie só o arquivo ou só o link, não os dois.");
  if (url && !/^https?:\/\//i.test(url)) return showError("O link precisa começar com http:// ou https://.");
  if (file && file.size > STUDY_MAX_FILE_BYTES) return showError("Arquivo maior que 50 MB. Envie um arquivo menor.");
  if (!title && file) title = file.name.replace(/\.[^.]+$/, "");
  if (!title) return showError("Preencha o título do link.");

  const btn = box.querySelector("[data-m-add]");
  btn.disabled = true;
  btn.textContent = "Enviando...";
  const restore = () => {
    btn.disabled = false;
    btn.textContent = "Anexar";
  };

  let storagePath = null;
  if (file) {
    storagePath = `${currentUser.id}/${crypto.randomUUID()}-${studySafeFileName(file.name)}`;
    const { error: uploadError } = await sb.storage.from("study").upload(storagePath, file);
    if (uploadError) {
      showError("Erro ao enviar o arquivo: " + uploadError.message);
      restore();
      return;
    }
  }

  const { error: insertError } = await sb.from("study_materials").insert({
    session_id: session.id,
    title,
    category,
    storage_path: storagePath,
    file_name: file ? file.name : null,
    url: file ? null : url,
    created_by: currentUser.id,
  });

  if (insertError) {
    if (storagePath) await sb.storage.from("study").remove([storagePath]);
    showError("Erro ao salvar o material: " + insertError.message);
    restore();
    return;
  }

  studyOpenId = session.id;
  await renderStudies();
}

// ----------------------------------------------------------------------------
// Calendário da equipe — quem está fora, em home office ou no escritório
// ----------------------------------------------------------------------------
// Só leitura: junta férias (aprovadas e pendentes), home office e feriados.
// Home office aparece SEPARADO: não entra na conta de "fora".

const TEAM_CAL_MIN_OFFSET = -2;
const TEAM_CAL_MAX_OFFSET = 26;
const TEAM_CAL_PANORAMA_WEEKS = 8;
const TEAM_CAL_WEEKDAYS = ["Seg", "Ter", "Qua", "Qui", "Sex"];

let teamCalOffset = 0;
let teamCalReady = false;
let teamCalToken = 0;

function teamCalWeekIsos(offset) {
  const monday = getMondayOfWeek(new Date());
  monday.setDate(monday.getDate() + offset * 7);
  const out = [];
  for (let i = 0; i < 5; i++) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    out.push(toISODate(d));
  }
  return out;
}

function teamCalIsHoliday(iso) {
  return isHoliday(iso, Number(iso.slice(0, 4)));
}

function teamCalFirstName(p) {
  const full = (p.full_name || p.email || "").trim();
  return full.split(/\s+/)[0] || full;
}

function teamCalCoversDate(item, iso) {
  return item.start_date <= iso && iso <= item.end_date;
}

// Situação de uma pessoa em um dia (dias úteis que não são feriado).
// Prioridade: férias aprovadas > férias pendentes > home office.
function teamCalPersonDay(uid, iso, ctx) {
  const vacs = ctx.vacationsByUser.get(uid) || [];
  if (vacs.some((v) => v.status === "approved" && teamCalCoversDate(v, iso))) {
    return { kind: "vacation", label: "Férias" };
  }
  if (vacs.some((v) => v.status === "pending" && teamCalCoversDate(v, iso))) {
    return { kind: "vacation_pending", label: "Férias (pendente)" };
  }
  if (ctx.halfDays && ctx.halfDays.has(`${uid}|${iso}`)) {
    return { kind: "half", label: "Meio período (prova)" };
  }
  const periods = ctx.homeOffice.get(`${uid}|${iso}`);
  if (periods && periods.length) {
    if (isFullDayPeriods(periods)) return { kind: "ho", label: "Home office" };
    const names = periods.map((p) => (PERIOD_LABELS[p] || p).toLowerCase()).join(" e ");
    return { kind: "ho_part", label: `Home office (${names})` };
  }
  return { kind: "office", label: "Escritório" };
}

function teamCalGroupBy(rows) {
  const map = new Map();
  (rows || []).forEach((r) => {
    if (!map.has(r.user_id)) map.set(r.user_id, []);
    map.get(r.user_id).push(r);
  });
  return map;
}

async function fetchTeamCalendarData(startIso, endIso, homeIsos) {
  const [profilesRes, vacRes, hoRes, halfRes] = await Promise.all([
    sb.from("profiles").select("id, full_name, email").is("left_at", null).order("full_name"),
    sb
      .from("vacations")
      .select("user_id, start_date, end_date, status")
      .in("status", ["approved", "pending"])
      .lte("start_date", endIso)
      .gte("end_date", startIso),
    sb.from("homeoffice_entries").select("user_id, entry_date, period").in("entry_date", homeIsos),
    sb.from("intern_half_days").select("user_id, day").in("day", homeIsos),
  ]);

  const halfDays = new Set((halfRes.data || []).map((r) => `${r.user_id}|${r.day}`));

  const homeOffice = new Map();
  (hoRes.data || []).forEach((e) => {
    const key = `${e.user_id}|${e.entry_date}`;
    if (!homeOffice.has(key)) homeOffice.set(key, []);
    homeOffice.get(key).push(e.period);
  });

  return {
    error: profilesRes.error || vacRes.error || null,
    profiles: profilesRes.data || [],
    vacationsByUser: teamCalGroupBy(vacRes.data),
    homeOffice,
    halfDays,
  };
}

function teamCalCellHtml(info, isHoliday) {
  if (isHoliday) {
    return `<td class="py-2 px-2 text-center text-xs bg-slate-50 text-slate-400">Feriado</td>`;
  }
  const styles = {
    vacation: "bg-amber-100 text-amber-800",
    vacation_pending: "bg-amber-50 text-amber-700 border border-dashed border-amber-300",
    ho: "bg-sky-100 text-sky-800",
    ho_part: "bg-sky-50 text-sky-700",
    half: "bg-violet-100 text-violet-800",
    office: "text-slate-300",
  };
  const label = info.kind === "office" ? "·" : escapeHtml(info.label);
  const title = info.kind === "office" ? ' title="Escritório"' : "";
  return `<td class="py-1.5 px-1 text-center text-xs"><span class="inline-block rounded-md px-2 py-1 ${styles[info.kind]}"${title}>${label}</span></td>`;
}

function teamCalMaxOutInWeek(isos, profiles, ctx) {
  let max = 0;
  isos.forEach((iso) => {
    if (teamCalIsHoliday(iso)) return;
    const out = profiles.filter((p) => {
      const k = teamCalPersonDay(p.id, iso, ctx).kind;
      return k === "vacation";
    }).length;
    if (out > max) max = out;
  });
  return max;
}

async function renderTeamCalendar() {
  const table = document.getElementById("teamcal-table");
  if (!table) return;
  setupTeamCalendarControls();

  const token = ++teamCalToken;
  const weekIsos = teamCalWeekIsos(teamCalOffset);
  const windowEnd = teamCalWeekIsos(teamCalOffset + TEAM_CAL_PANORAMA_WEEKS - 1)[4];

  document.getElementById("teamcal-range").textContent =
    `Semana de ${formatDateBR(weekIsos[0])} a ${formatDateBR(weekIsos[4])}` +
    (teamCalOffset === 0 ? " (semana atual)" : "");
  document.getElementById("btn-teamcal-prev").disabled = teamCalOffset <= TEAM_CAL_MIN_OFFSET;
  document.getElementById("btn-teamcal-next").disabled = teamCalOffset >= TEAM_CAL_MAX_OFFSET;
  document.getElementById("btn-teamcal-today").classList.toggle("hidden", teamCalOffset === 0);

  const ctx = await fetchTeamCalendarData(weekIsos[0], windowEnd, weekIsos);
  if (token !== teamCalToken) return; // o usuário já navegou para outra semana

  if (ctx.error) {
    table.innerHTML = `<p class="p-5 text-sm text-red-500">Erro ao carregar o calendário: ${escapeHtml(ctx.error.message)}</p>`;
    return;
  }

  const profiles = ctx.profiles;
  const total = profiles.length;

  const head = weekIsos
    .map((iso, i) => {
      const holiday = teamCalIsHoliday(iso);
      const today = iso === toISODate(new Date());
      return `<th class="py-2 px-1 text-center font-medium ${today ? "text-brand-navy" : "text-brand-slate"}">
        <span class="block text-xs">${TEAM_CAL_WEEKDAYS[i]}</span>
        <span class="block text-xs font-normal ${today ? "font-semibold" : ""}">${escapeHtml(formatDateBR(iso).slice(0, 5))}</span>
        ${holiday ? '<span class="block text-[10px] text-slate-400">feriado</span>' : ""}
      </th>`;
    })
    .join("");

  const rows = profiles
    .map((p) => {
      const mine = p.id === currentUser?.id;
      const cells = weekIsos
        .map((iso) => {
          const holiday = teamCalIsHoliday(iso);
          return teamCalCellHtml(holiday ? null : teamCalPersonDay(p.id, iso, ctx), holiday);
        })
        .join("");
      return `<tr class="border-t border-slate-100 ${mine ? "bg-brand-bg/60" : ""}">
        <td class="py-2 pr-3 pl-4 text-sm font-medium whitespace-nowrap">${escapeHtml(p.full_name || p.email)}${mine ? ' <span class="text-xs font-normal text-brand-mist">(você)</span>' : ""}</td>
        ${cells}
      </tr>`;
    })
    .join("");

  const summaryCells = weekIsos
    .map((iso) => {
      if (teamCalIsHoliday(iso)) return `<td class="py-2 px-1 text-center text-xs text-slate-300">—</td>`;
      let office = 0;
      let home = 0;
      let out = 0;
      profiles.forEach((p) => {
        const k = teamCalPersonDay(p.id, iso, ctx).kind;
        if (k === "vacation") out++;
        else if (k === "ho") home++;
        else office++;
      });
      return `<td class="py-2 px-1 text-center text-xs text-brand-slate leading-5">
        <span class="block"><span class="font-semibold">${office}</span> escritório</span>
        <span class="block"><span class="font-semibold">${home}</span> home office</span>
        <span class="block"><span class="font-semibold">${out}</span> fora</span>
      </td>`;
    })
    .join("");

  table.innerHTML = `
    <table class="w-full min-w-[34rem]">
      <thead><tr class="bg-slate-50"><th class="py-2 pl-4 pr-3 text-left text-xs font-medium text-brand-slate">Pessoa (${total})</th>${head}</tr></thead>
      <tbody>${rows || `<tr><td colspan="6" class="p-5 text-sm text-slate-400">Nenhuma pessoa cadastrada.</td></tr>`}</tbody>
      <tfoot><tr class="border-t border-slate-200 bg-slate-50/70"><td class="py-2 pl-4 pr-3 text-xs font-medium text-brand-slate">No dia</td>${summaryCells}</tr></tfoot>
    </table>`;

  renderTeamCalendarPanorama(ctx, profiles, total);
}

function renderTeamCalendarPanorama(ctx, profiles, total) {
  const box = document.getElementById("teamcal-panorama");
  if (!box) return;
  const limit = Math.floor(total / 2); // fora acima disso => menos da metade fica disponível
  const cards = [];
  for (let w = 0; w < TEAM_CAL_PANORAMA_WEEKS; w++) {
    const offset = teamCalOffset + w;
    if (offset > TEAM_CAL_MAX_OFFSET) break;
    const isos = teamCalWeekIsos(offset);
    const max = teamCalMaxOutInWeek(isos, profiles, ctx);
    const over = total > 0 && max > limit;
    const selected = w === 0;
    cards.push(`
      <button type="button" data-teamcal-week="${offset}" class="text-left rounded-xl border px-3 py-2 ${
        selected ? "border-brand-navy bg-white" : "border-slate-200 bg-white hover:bg-slate-50"
      }">
        <span class="block text-xs text-brand-slate">${escapeHtml(formatDateBR(isos[0]).slice(0, 5))} a ${escapeHtml(formatDateBR(isos[4]).slice(0, 5))}</span>
        <span class="block text-sm font-semibold ${over ? "text-red-600" : max > 0 ? "text-amber-700" : "text-slate-400"}">${
          max === 0 ? "ninguém fora" : `até ${max} ${max === 1 ? "pessoa fora" : "pessoas fora"}`
        }</span>
        ${over ? '<span class="block text-[11px] text-red-500">mais da metade da equipe fora</span>' : ""}
      </button>`);
  }
  box.innerHTML = cards.join("");
  box.querySelectorAll("[data-teamcal-week]").forEach((btn) => {
    btn.addEventListener("click", () => {
      teamCalOffset = Number(btn.dataset.teamcalWeek);
      renderTeamCalendar();
    });
  });
}

function setupTeamCalendarControls() {
  if (teamCalReady) return;
  teamCalReady = true;
  document.getElementById("btn-teamcal-prev").addEventListener("click", () => {
    if (teamCalOffset > TEAM_CAL_MIN_OFFSET) {
      teamCalOffset -= 1;
      renderTeamCalendar();
    }
  });
  document.getElementById("btn-teamcal-next").addEventListener("click", () => {
    if (teamCalOffset < TEAM_CAL_MAX_OFFSET) {
      teamCalOffset += 1;
      renderTeamCalendar();
    }
  });
  document.getElementById("btn-teamcal-today").addEventListener("click", () => {
    teamCalOffset = 0;
    renderTeamCalendar();
  });
}

// ----------------------------------------------------------------------------
// Pedidos internos — TI, compras e reembolso
// ----------------------------------------------------------------------------
// Cada pessoa vê só os próprios pedidos; administradores veem e tratam todos
// (a RLS garante isso no banco). Comprovantes ficam no bucket privado
// "requests" e abrem por link temporário.

const REQUEST_KIND_LABELS = { ti: "TI", compras: "Compras", reembolso: "Reembolso", nota_fiscal: "Nota Fiscal", pagamento: "Conta para pagamento" };
const FINANCE_KINDS = ["nota_fiscal", "pagamento"];
// Nos pedidos ao financeiro, "Concluído" tem nome próprio: nota emitida / conta paga.
function requestStatusLabel(r) {
  if (r.status === "done" && r.kind === "nota_fiscal") return "Nota emitida";
  if (r.status === "done" && r.kind === "pagamento") return "Pago";
  return REQUEST_STATUS_LABELS[r.status] || r.status;
}
const REQUEST_STATUS_LABELS = { pending: "Pendente", approved: "Aprovado", rejected: "Recusado", done: "Concluído" };
const REQUEST_STATUS_CLASSES = {
  pending: "bg-amber-100 text-amber-800",
  approved: "bg-green-100 text-green-800",
  rejected: "bg-red-100 text-red-700",
  done: "bg-slate-100 text-brand-slate",
};
const REQUEST_MAX_FILE_BYTES = 10 * 1024 * 1024;
const REQUEST_ALLOWED_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
const REQUEST_PAGE_SIZE = 20;

let requestsReady = false;
let requestsScope = "mine"; // "mine" | "all" (somente administradores)
let requestsStatusFilter = "all";
let requestsKindFilter = "all";
let requestsLimit = REQUEST_PAGE_SIZE;
let requestsToken = 0;

function parseMoneyBRL(text) {
  let t = String(text || "").replace(/[^\d.,]/g, "");
  if (!t) return null;
  if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
  else if ((t.match(/\./g) || []).length > 1) t = t.replace(/\./g, "");
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0 || n >= 10000000) return null;
  return Math.round(n * 100) / 100;
}

function formatMoneyBRL(value) {
  return Number(value).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function requestKindClass() {
  return "bg-slate-100 text-brand-slate";
}

function updateRequestFormFields() {
  const kind = document.getElementById("req-kind").value;
  const nf = kind === "nota_fiscal";
  const pay = kind === "pagamento";
  const fin = nf || pay;
  const show = (id, on) => document.getElementById(id)?.classList.toggle("hidden", !on);
  show("req-title", !fin);
  show("req-party", fin);
  show("req-due-wrap", pay);
  show("req-paycode", pay);
  show("req-amount-wrap", kind === "reembolso" || kind === "compras" || fin);
  const party = document.getElementById("req-party");
  if (party) party.placeholder = nf ? "Cliente (para quem emitir a nota)" : "Fornecedor ou favorecido";
  const amountInput = document.getElementById("req-amount");
  amountInput.placeholder = kind === "reembolso" ? "Valor do reembolso (R$)" : nf ? "Valor da nota (R$)" : pay ? "Valor a pagar (R$)" : "Valor estimado (R$, opcional)";
  document.getElementById("req-description").placeholder = nf
    ? "Dados para emissão: CNPJ ou CPF, descrição do serviço, processo ou pasta"
    : pay ? "Observações: o que é a conta e a que cliente ou processo se refere" : "Detalhes do pedido";
  document.getElementById("req-file-label").textContent =
    kind === "reembolso" ? "Comprovante (PDF ou imagem, até 10 MB)" : pay ? "Boleto ou conta (PDF ou imagem, até 10 MB)" : "Anexo opcional (PDF ou imagem, até 10 MB)";
}

function setupRequestsControls() {
  if (requestsReady) return;
  requestsReady = true;

  document.getElementById("req-kind").addEventListener("change", updateRequestFormFields);
  updateRequestFormFields();
  document.getElementById("req-submit").addEventListener("click", submitRequest);

  document.querySelectorAll("[data-req-status]").forEach((btn) => {
    btn.addEventListener("click", () => {
      requestsStatusFilter = btn.dataset.reqStatus;
      requestsLimit = REQUEST_PAGE_SIZE;
      renderRequests();
    });
  });
  document.getElementById("req-kind-filter").addEventListener("change", (ev) => {
    requestsKindFilter = ev.target.value;
    requestsLimit = REQUEST_PAGE_SIZE;
    renderRequests();
  });

  if (currentProfile?.is_admin) {
    const scopeBox = document.getElementById("req-scope-box");
    scopeBox.classList.remove("hidden");
    requestsScope = "all";
    requestsStatusFilter = "pending";
    scopeBox.querySelectorAll("[data-req-scope]").forEach((btn) => {
      btn.addEventListener("click", () => {
        requestsScope = btn.dataset.reqScope;
        requestsLimit = REQUEST_PAGE_SIZE;
        renderRequests();
      });
    });
  }

  document.getElementById("req-more").addEventListener("click", () => {
    requestsLimit += REQUEST_PAGE_SIZE;
    renderRequests();
  });
}

async function submitRequest() {
  const errEl = document.getElementById("req-form-error");
  errEl.classList.add("hidden");
  const showError = (text) => {
    errEl.textContent = text;
    errEl.classList.remove("hidden");
  };

  const kind = document.getElementById("req-kind").value;
  const fin = FINANCE_KINDS.includes(kind);
  const party = (document.getElementById("req-party").value || "").trim();
  const dueDate = document.getElementById("req-due").value || "";
  const payCode = (document.getElementById("req-paycode").value || "").trim();
  let title = document.getElementById("req-title").value.trim();
  if (fin) {
    if (!party) return showError(kind === "nota_fiscal" ? "Informe o cliente da nota." : "Informe o fornecedor ou favorecido.");
    title = ((kind === "nota_fiscal" ? "Nota fiscal – " : "Pagar – ") + party).slice(0, 200);
    if (kind === "pagamento" && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return showError("Informe o vencimento da conta.");
  }
  const description = document.getElementById("req-description").value.trim();
  const amountText = document.getElementById("req-amount").value.trim();
  const file = document.getElementById("req-file").files[0];

  if (!title) return showError("Preencha o assunto do pedido.");
  let amount = null;
  if (kind === "reembolso" || kind === "compras" || fin) {
    if (amountText) {
      amount = parseMoneyBRL(amountText);
      if (amount === null) return showError("Valor inválido. Exemplo: 120,50");
    } else if (kind === "reembolso" || fin) {
      return showError(kind === "reembolso" ? "Informe o valor do reembolso." : "Informe o valor.");
    }
  }
  if (file) {
    if (!REQUEST_ALLOWED_TYPES.includes(file.type)) return showError("Anexe um PDF ou uma imagem (JPG, PNG ou WebP).");
    if (file.size > REQUEST_MAX_FILE_BYTES) return showError("Arquivo maior que 10 MB. Envie um arquivo menor.");
  }

  const btn = document.getElementById("req-submit");
  btn.disabled = true;
  btn.textContent = "Enviando...";
  const restore = () => {
    btn.disabled = false;
    btn.textContent = "Enviar pedido";
  };

  let attachmentPath = null;
  try {
  if (file) {
    attachmentPath = `${currentUser.id}/${crypto.randomUUID()}-${studySafeFileName(file.name)}`;
    const { error: uploadError } = await sb.storage.from("requests").upload(attachmentPath, file);
    if (uploadError) {
      showError("Erro ao enviar o anexo: " + uploadError.message);
      restore();
      return;
    }
  }

  const { error } = await sb.from("internal_requests").insert({
    kind,
    title,
    description: description || null,
    amount,
    attachment_path: attachmentPath,
    attachment_name: file ? file.name.slice(0, 255) : null,
    client_name: fin ? party : null,
    due_date: kind === "pagamento" ? dueDate : null,
    pay_code: kind === "pagamento" && payCode ? payCode.slice(0, 300) : null,
    user_id: currentUser.id,
  });

  if (error) {
    if (attachmentPath) await sb.storage.from("requests").remove([attachmentPath]);
    showError("Erro ao enviar o pedido: " + error.message);
    restore();
    return;
  }

  document.getElementById("req-title").value = "";
  document.getElementById("req-party").value = "";
  document.getElementById("req-due").value = "";
  document.getElementById("req-paycode").value = "";
  document.getElementById("req-description").value = "";
  document.getElementById("req-amount").value = "";
  document.getElementById("req-file").value = "";
  restore();
  if (requestsScope === "all" && requestsStatusFilter !== "pending" && requestsStatusFilter !== "all") {
    requestsStatusFilter = "all";
  }
  await Promise.all([renderRequests(), renderPendingRequestsAlert()]);
  } catch (e) {
    if (attachmentPath) {
      try {
        await sb.storage.from("requests").remove([attachmentPath]);
      } catch (e2) {}
    }
    showError("Erro inesperado ao enviar o pedido: " + (e?.message || e));
    restore();
  }
}

function buildRequestCard(r) {
  const isAdmin = !!currentProfile?.is_admin;
  const mine = r.user_id === currentUser.id;
  const showWho = requestsScope === "all" && isAdmin;
  const who = r.requester?.full_name || r.requester?.email || "";
  const overdue = r.kind === "pagamento" && r.status === "pending" && r.due_date && r.due_date < toISODate(new Date());
  const details = [r.amount != null ? formatMoneyBRL(r.amount) : "", r.due_date ? (overdue ? "VENCIDA em " : "Vence em ") + formatDateBR(r.due_date) : ""].filter(Boolean);
  const decider = r.decider?.full_name || r.decider?.email || "";
  const decisionLine =
    r.status !== "pending" && r.decided_at
      ? `${requestStatusLabel(r)}${decider ? " por " + decider : ""} em ${formatDateBR(r.decided_at.slice(0, 10))}`
      : "";

  const card = document.createElement("div");
  card.className = "card";
  card.innerHTML = `
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-2 mb-1">
          <span class="text-xs rounded-full px-2.5 py-0.5 ${requestKindClass(r.kind)}">${escapeHtml(REQUEST_KIND_LABELS[r.kind] || r.kind)}</span>
          <span class="text-xs rounded-full px-2.5 py-0.5 ${REQUEST_STATUS_CLASSES[r.status] || ""}">${escapeHtml(requestStatusLabel(r))}</span>
        </div>
        <p class="font-medium break-words">${escapeHtml(r.title)}</p>
        <p class="text-xs text-brand-mist mt-0.5">${
          showWho && who ? escapeHtml(who) + " · " : ""
        }${escapeHtml(formatDateTimeBR(r.created_at))}</p>
      </div>
      ${
        mine && r.status === "pending"
          ? `<button type="button" data-cancel class="text-sm text-red-500 hover:underline shrink-0">Cancelar pedido</button>`
          : ""
      }
    </div>
    ${details.length ? `<p class="text-sm mt-2 ${overdue ? "text-red-600 font-medium" : "text-brand-slate"}">${escapeHtml(details.join(" · "))}</p>` : ""}
    ${r.pay_code ? `<p class="text-sm text-brand-slate mt-1 break-all"><span class="text-xs text-brand-mist">Linha digitável ou PIX:</span> <span class="select-all">${escapeHtml(r.pay_code)}</span></p>` : ""}
    ${r.description ? `<p class="text-sm text-brand-slate mt-2 whitespace-pre-line break-words">${escapeHtml(r.description)}</p>` : ""}
    ${
      r.attachment_path
        ? `<button type="button" data-attach class="mt-2 text-sm font-medium text-brand-navy underline">Abrir anexo${
            r.attachment_name ? " (" + escapeHtml(r.attachment_name) + ")" : ""
          }</button>`
        : ""
    }
    ${decisionLine ? `<p class="text-xs text-brand-mist mt-2">${escapeHtml(decisionLine)}</p>` : ""}
    ${r.decision_note ? `<p class="text-sm text-brand-slate mt-1 whitespace-pre-line break-words">Observação: ${escapeHtml(r.decision_note)}</p>` : ""}
    ${
      isAdmin
        ? `<div class="mt-3 pt-3 border-t border-slate-100">
            ${
              r.status === "pending" || r.status === "approved"
                ? `<textarea data-note rows="2" maxlength="1000" placeholder="Observação (obrigatória ao recusar)" class="border border-slate-200 rounded-lg px-3 py-2 text-sm w-full"></textarea>`
                : ""
            }
            <p data-decision-error class="text-sm text-red-500 mt-1 hidden"></p>
            <div class="flex flex-wrap gap-3 mt-2">
              ${r.status === "pending" && !FINANCE_KINDS.includes(r.kind) ? `<button type="button" data-decide="approved" class="text-sm font-medium text-green-700 hover:underline">Aprovar</button>` : ""}
              ${r.status === "pending" || r.status === "approved" ? `<button type="button" data-decide="done" class="text-sm font-medium text-brand-navy hover:underline">${r.kind === "nota_fiscal" ? "Marcar nota como emitida" : r.kind === "pagamento" ? "Marcar como paga" : "Marcar como concluído"}</button>` : ""}
              ${r.status === "pending" || r.status === "approved" ? `<button type="button" data-decide="rejected" class="text-sm font-medium text-red-600 hover:underline">Recusar</button>` : ""}
              ${r.status === "rejected" || r.status === "done" ? `<button type="button" data-decide="pending" class="text-sm text-brand-slate hover:underline">Reabrir</button>` : ""}
            </div>
          </div>`
        : ""
    }
  `;

  card.querySelector("[data-attach]")?.addEventListener("click", () => openRequestAttachment(r));
  card.querySelector("[data-cancel]")?.addEventListener("click", () => cancelRequest(r));
  card.querySelectorAll("[data-decide]").forEach((btn) => {
    btn.addEventListener("click", () => decideRequest(r, btn.dataset.decide, card));
  });
  return card;
}

async function openRequestAttachment(r) {
  // Abre a aba antes do await, para o navegador não bloquear o pop-up.
  const newTab = window.open("", "_blank");
  if (newTab) {
    try {
      newTab.opener = null;
    } catch (e) {}
  }
  const { data, error } = await sb.storage.from("requests").createSignedUrl(r.attachment_path, 300);
  if (error || !data?.signedUrl) {
    if (newTab) newTab.close();
    alert("Não foi possível abrir o anexo agora. Tente novamente.");
    return;
  }
  if (newTab) newTab.location.href = data.signedUrl;
}

async function cancelRequest(r) {
  if (!window.confirm("Cancelar este pedido? Ele será apagado.")) return;
  if (r.attachment_path) await sb.storage.from("requests").remove([r.attachment_path]);
  const { error } = await sb.from("internal_requests").delete().eq("id", r.id);
  if (error) {
    alert("Não foi possível cancelar o pedido: " + error.message);
    return;
  }
  await Promise.all([renderRequests(), renderPendingRequestsAlert()]);
}

async function decideRequest(r, status, card) {
  const errEl = card.querySelector("[data-decision-error]");
  errEl.classList.add("hidden");
  const note = (card.querySelector("[data-note]")?.value || "").trim();
  if (status === "rejected" && !note) {
    errEl.textContent = "Explique o motivo da recusa na observação.";
    errEl.classList.remove("hidden");
    return;
  }
  const patch = { status };
  if (status === "pending") patch.decision_note = null;
  else if (note) patch.decision_note = note;
  const { error } = await sb.from("internal_requests").update(patch).eq("id", r.id);
  if (error) {
    errEl.textContent = "Erro ao salvar a decisão: " + error.message;
    errEl.classList.remove("hidden");
    return;
  }
  await Promise.all([renderRequests(), renderPendingRequestsAlert()]);
}

async function renderRequests() {
  const list = document.getElementById("req-list");
  if (!list) return;
  setupRequestsControls();
  const token = ++requestsToken;
  const isAdmin = !!currentProfile?.is_admin;

  if (isAdmin) {
    document.querySelectorAll("[data-req-scope]").forEach((btn) => {
      const active = btn.dataset.reqScope === requestsScope;
      btn.className =
        "text-sm rounded-full px-4 py-1.5 border " +
        (active ? "bg-brand-navy text-white border-brand-navy" : "border-slate-200 text-brand-slate hover:bg-slate-50");
    });
  }
  document.querySelectorAll("[data-req-status]").forEach((btn) => {
    const active = btn.dataset.reqStatus === requestsStatusFilter;
    btn.className =
      "text-sm rounded-full px-4 py-1.5 border " +
      (active ? "bg-brand-navy text-white border-brand-navy" : "border-slate-200 text-brand-slate hover:bg-slate-50");
  });
  document.getElementById("req-kind-filter").value = requestsKindFilter;

  let query = sb
    .from("internal_requests")
    .select("*, requester:profiles!user_id(full_name, email), decider:profiles!decided_by(full_name, email)")
    .order("created_at", { ascending: false })
    .limit(requestsLimit + 1);
  if (!(isAdmin && requestsScope === "all")) query = query.eq("user_id", currentUser.id);
  if (requestsStatusFilter !== "all") query = query.eq("status", requestsStatusFilter);
  if (requestsKindFilter === "financeiro") query = query.in("kind", FINANCE_KINDS);
  else if (requestsKindFilter !== "all") query = query.eq("kind", requestsKindFilter);

  const { data, error } = await query;
  if (token !== requestsToken) return;

  if (error) {
    list.innerHTML = `<p class="text-sm text-red-500">Erro ao carregar os pedidos: ${escapeHtml(error.message)}</p>`;
    updateLoadMoreButton("req-more", false);
    return;
  }

  const rows = data || [];
  const visible = rows.slice(0, requestsLimit);
  list.innerHTML = "";
  if (visible.length === 0) {
    list.innerHTML = `<p class="text-sm text-slate-400">Nenhum pedido encontrado.</p>`;
  } else {
    visible.forEach((r) => list.appendChild(buildRequestCard(r)));
  }
  document.getElementById("req-more").classList.toggle("hidden", rows.length <= requestsLimit);
}

async function renderPendingRequestsAlert() {
  const el = document.getElementById("pending-requests-alert");
  if (!el) return;
  const finEl = document.getElementById("finance-requests-alert");
  if (!currentProfile?.is_admin) {
    el.classList.add("hidden");
    finEl?.classList.add("hidden");
    return;
  }
  // Pedidos ao financeiro (nota fiscal e contas) têm aviso próprio; o aviso geral conta os demais.
  const [gen, fin] = await Promise.all([
    sb.from("internal_requests").select("id", { count: "exact", head: true }).eq("status", "pending").not("kind", "in", "(nota_fiscal,pagamento)"),
    sb.from("internal_requests").select("kind").eq("status", "pending").in("kind", FINANCE_KINDS).limit(200),
  ]);
  const count = gen.count;
  if (!count) {
    el.classList.add("hidden");
  } else {
    document.getElementById("pending-requests-alert-text").textContent =
      count === 1
        ? "1 pedido interno aguardando decisão"
        : `${count} pedidos internos aguardando decisão`;
    el.classList.remove("hidden");
  }
  if (finEl) {
    const rows = fin.data || [];
    const nf = rows.filter((x) => x.kind === "nota_fiscal").length;
    const pg = rows.filter((x) => x.kind === "pagamento").length;
    if (!nf && !pg) {
      finEl.classList.add("hidden");
    } else {
      const parts = [];
      if (nf) parts.push(nf === 1 ? "1 nota fiscal para emitir" : `${nf} notas fiscais para emitir`);
      if (pg) parts.push(pg === 1 ? "1 conta para pagar" : `${pg} contas para pagar`);
      document.getElementById("finance-requests-alert-text").textContent = "Financeiro: " + parts.join(" e ");
      finEl.classList.remove("hidden");
      const btn = document.getElementById("finance-requests-alert-btn");
      if (btn && !btn.dataset.bound) {
        btn.dataset.bound = "1";
        btn.addEventListener("click", () => {
          requestsScope = "all";
          requestsStatusFilter = "pending";
          requestsKindFilter = "financeiro";
          requestsLimit = REQUEST_PAGE_SIZE;
          goToPanel("pedidos");
        });
      }
    }
  }
}

async function loadRequestsHome() {
  try {
    await renderPendingRequestsAlert();
  } catch (e) {
    console.error("Pedidos internos:", e);
  }
}

// ----------------------------------------------------------------------------
// Meio período na semana de prova (estagiárias) — Lei 11.788/2008, art. 10, §2º
// ----------------------------------------------------------------------------
// A estagiária marca direto os dias em que fará só meia tarde (sem aprovação e
// sem comprovante). Todos veem no Calendário; quem não é estagiária vê um aviso
// na tela inicial com os próximos dias (14 dias).

const HALF_DAY_ALERT_DAYS = 14;
let halfDayReady = false;

function halfDayTodayIso() {
  return toISODate(new Date());
}

function halfDayWeekdayLabel(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"][new Date(y, m - 1, d).getDay()];
}

function setHalfDayMsg(text, isError) {
  const el = document.getElementById("half-day-msg");
  if (!el) return;
  el.textContent = text || "";
  el.className = "text-xs mt-2 " + (isError ? "text-red-500" : "text-brand-slate");
}

function setupHalfDayControls() {
  if (halfDayReady) return;
  halfDayReady = true;
  const btn = document.getElementById("btn-half-day-add");
  const input = document.getElementById("half-day-date");
  if (input) input.min = halfDayTodayIso();
  if (btn) btn.addEventListener("click", addHalfDay);
  const list = document.getElementById("half-day-list");
  if (list) {
    list.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-half-remove]");
      if (b) removeHalfDay(b.getAttribute("data-half-remove"));
    });
  }
}

async function addHalfDay() {
  const input = document.getElementById("half-day-date");
  const iso = input?.value || "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    setHalfDayMsg("Escolha a data da prova.", true);
    return;
  }
  if (iso < halfDayTodayIso()) {
    setHalfDayMsg("Só é possível marcar de hoje em diante.", true);
    return;
  }
  const [y, m, d] = iso.split("-").map(Number);
  const wd = new Date(y, m - 1, d).getDay();
  if (wd === 0 || wd === 6) {
    setHalfDayMsg("Escolha um dia útil (segunda a sexta).", true);
    return;
  }
  if (isHoliday(iso, y)) {
    setHalfDayMsg("Esse dia é feriado.", true);
    return;
  }
  const { error } = await sb.from("intern_half_days").insert({ user_id: currentUser.id, day: iso });
  if (error) {
    setHalfDayMsg(
      error.code === "23505" ? "Esse dia já está marcado." : "Não foi possível marcar: " + error.message,
      true
    );
    return;
  }
  input.value = "";
  setHalfDayMsg("Meio período marcado para " + formatDateBR(iso) + ". A equipe já pode ver no Calendário.", false);
  await loadHalfDays();
}

async function removeHalfDay(id) {
  if (!id) return;
  const { error } = await sb.from("intern_half_days").delete().eq("id", id);
  if (error) {
    setHalfDayMsg("Não foi possível remover: " + error.message, true);
    return;
  }
  setHalfDayMsg("Marcação removida.", false);
  await loadHalfDays();
}

async function loadHalfDays() {
  try {
    const isIntern = !!currentProfile?.is_intern;
    const box = document.getElementById("half-day-box");
    const alertEl = document.getElementById("half-day-alert");
    const today = halfDayTodayIso();

    if (isIntern) {
      if (alertEl) alertEl.classList.add("hidden");
      if (!box) return;
      box.classList.remove("hidden");
      setupHalfDayControls();
      const { data, error } = await sb
        .from("intern_half_days")
        .select("id, day")
        .eq("user_id", currentUser.id)
        .gte("day", today)
        .order("day");
      const list = document.getElementById("half-day-list");
      if (error) {
        list.innerHTML = `<li class="text-red-500">Erro ao carregar: ${escapeHtml(error.message)}</li>`;
        return;
      }
      list.innerHTML = (data || []).length
        ? data
            .map(
              (r) => `<li class="flex items-center justify-between gap-3 rounded-lg bg-brand-bg px-3 py-2">
          <span>${escapeHtml(formatDateBR(r.day))} (${halfDayWeekdayLabel(r.day)}) — meia tarde</span>
          <button type="button" data-half-remove="${escapeHtml(r.id)}" class="text-xs text-red-500 underline">Remover</button>
        </li>`
            )
            .join("")
        : '<li class="text-xs text-brand-mist">Nenhum dia marcado.</li>';
      return;
    }

    if (box) box.classList.add("hidden");
    if (!alertEl) return;
    const limit = new Date();
    limit.setDate(limit.getDate() + HALF_DAY_ALERT_DAYS);
    const { data, error } = await sb
      .from("intern_half_days")
      .select("user_id, day")
      .gte("day", today)
      .lte("day", toISODate(limit))
      .order("day");
    if (error || !data || !data.length) {
      alertEl.classList.add("hidden");
      return;
    }
    const ids = [...new Set(data.map((r) => r.user_id))];
    const { data: profs } = await sb.from("profiles").select("id, full_name, email").in("id", ids);
    const names = new Map((profs || []).map((p) => [p.id, (p.full_name || p.email || "").trim().split(/\s+/)[0]]));
    document.getElementById("half-day-alert-list").innerHTML = data
      .map(
        (r) =>
          `<li>${escapeHtml(names.get(r.user_id) || "Estagiária")} — ${escapeHtml(formatDateBR(r.day))} (${halfDayWeekdayLabel(r.day)}): meia tarde por causa de prova</li>`
      )
      .join("");
    alertEl.classList.remove("hidden");
  } catch (e) {
    console.error("Meio período:", e);
  }
}

// ----------------------------------------------------------------------------
// Troca de turno das estagiárias (trabalhar de manhã em vez de à tarde)
// ----------------------------------------------------------------------------
// O expediente delas é de 5 horas, normalmente à tarde. A estagiária marca direto
// (sem aprovação, qualquer dia útil, sem limite de antecedência) os dias em que
// vai trabalhar de manhã; o banco chama a função half-day-email, que avisa por
// e-mail os admins e advogados na hora.

let shiftSwapReady = false;

function setShiftSwapMsg(text, isError) {
  const el = document.getElementById("shift-swap-msg");
  if (!el) return;
  el.textContent = text || "";
  el.className = "text-xs mt-2 " + (isError ? "text-red-500" : "text-brand-slate");
}

function setupShiftSwapControls() {
  if (shiftSwapReady) return;
  shiftSwapReady = true;
  const btn = document.getElementById("btn-shift-swap-add");
  if (btn) btn.addEventListener("click", addShiftSwap);
  const list = document.getElementById("shift-swap-list");
  if (list) {
    list.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-swap-remove]");
      if (b) removeShiftSwap(b.getAttribute("data-swap-remove"));
    });
  }
}

async function addShiftSwap() {
  const input = document.getElementById("shift-swap-date");
  const iso = input?.value || "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    setShiftSwapMsg("Escolha a data.", true);
    return;
  }
  const [y, m, d] = iso.split("-").map(Number);
  const wd = new Date(y, m - 1, d).getDay();
  if (wd === 0 || wd === 6) {
    setShiftSwapMsg("Escolha um dia útil (segunda a sexta).", true);
    return;
  }
  if (isHoliday(iso, y)) {
    setShiftSwapMsg("Esse dia é feriado.", true);
    return;
  }
  const { error } = await sb.from("intern_shift_swaps").insert({ user_id: currentUser.id, day: iso });
  if (error) {
    setShiftSwapMsg(
      error.code === "23505" ? "Esse dia já está marcado." : "Não foi possível marcar: " + error.message,
      true
    );
    return;
  }
  input.value = "";
  setShiftSwapMsg("Marcado: de manhã em " + formatDateBR(iso) + ". Os advogados e a administração foram avisados por e-mail.", false);
  await loadShiftSwaps();
}

async function removeShiftSwap(id) {
  if (!id) return;
  const { error } = await sb.from("intern_shift_swaps").delete().eq("id", id);
  if (error) {
    setShiftSwapMsg("Não foi possível remover: " + error.message, true);
    return;
  }
  setShiftSwapMsg("Marcação removida (o e-mail que já saiu não é desfeito; se precisar, avise a equipe).", false);
  await loadShiftSwaps();
}

async function loadShiftSwaps() {
  try {
    const box = document.getElementById("shift-swap-box");
    if (!box) return;
    if (!currentProfile?.is_intern) {
      box.classList.add("hidden");
      return;
    }
    box.classList.remove("hidden");
    setupShiftSwapControls();
    const { data, error } = await sb
      .from("intern_shift_swaps")
      .select("id, day")
      .eq("user_id", currentUser.id)
      .gte("day", halfDayTodayIso())
      .order("day");
    const list = document.getElementById("shift-swap-list");
    if (error) {
      list.innerHTML = `<li class="text-red-500">Erro ao carregar: ${escapeHtml(error.message)}</li>`;
      return;
    }
    list.innerHTML = (data || []).length
      ? data
          .map(
            (r) => `<li class="flex items-center justify-between gap-3 rounded-lg bg-brand-bg px-3 py-2">
          <span>${escapeHtml(formatDateBR(r.day))} (${halfDayWeekdayLabel(r.day)}) — de manhã</span>
          <button type="button" data-swap-remove="${escapeHtml(r.id)}" class="text-xs text-red-500 underline">Remover</button>
        </li>`
          )
          .join("")
      : '<li class="text-xs text-brand-mist">Nenhum dia marcado.</li>';
  } catch (e) {
    console.error("Troca de turno:", e);
  }
}

// ----------------------------------------------------------------------------
// Tempo de casa — aparece só no perfil de cada pessoa (e chega por e-mail aos
// administradores no dia do aniversário de casa; ver a função work-anniversary-email).
// ----------------------------------------------------------------------------

function tenureParts(hireIso, todayIso) {
  const [hy, hm, hd] = hireIso.split("-").map(Number);
  const [ty, tm, td] = todayIso.split("-").map(Number);
  let months = (ty - hy) * 12 + (tm - hm);
  if (td < hd) months -= 1;
  if (months < 0) return null;
  return { years: Math.floor(months / 12), months: months % 12 };
}

function renderTenure(hireIso) {
  const el = document.getElementById("profile-tenure-sub");
  if (!el) return;
  el.style.whiteSpace = "pre-line";
  const todayIso = toISODate(new Date());
  const t = hireIso && hireIso <= todayIso ? tenureParts(hireIso, todayIso) : null;
  if (!t) {
    el.textContent = "";
    return;
  }
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const parts = [];
  if (t.years) parts.push(plural(t.years, "ano", "anos"));
  if (t.months) parts.push(plural(t.months, "mês", "meses"));
  const tenure = parts.length ? `${parts.join(" e ")} de casa` : "Menos de 1 mês de casa";

  let k = 1;
  let next = addMonthsISO(hireIso, 12 * k);
  while (next < todayIso) {
    k += 1;
    next = addMonthsISO(hireIso, 12 * k);
  }
  let nextText;
  if (next === todayIso) {
    nextText = `Hoje você completa ${plural(k, "ano", "anos")} de casa!`;
  } else {
    const [ny, nm, nd] = next.split("-").map(Number);
    const [cy, cm, cd] = todayIso.split("-").map(Number);
    const days = Math.round((new Date(ny, nm - 1, nd) - new Date(cy, cm - 1, cd)) / 86400000);
    nextText = `Próximo aniversário de casa: ${formatDateBR(next)} (${plural(k, "ano", "anos")}, em ${plural(days, "dia", "dias")})`;
  }
  el.textContent = `${tenure}\n${nextText}`;
}

// ----------------------------------------------------------------------------
// Meu perfil — dados visíveis somente para a própria pessoa (e para
// administradores, que também podem editar os de qualquer colaborador(a)):
// data de admissão, saldo de férias remanescentes e histórico de feedbacks.
// A RLS já restringe a leitura a "a própria linha ou um admin"; aqui só
// cuidamos de exibir/editar o que a consulta efetivamente retornar.
// ----------------------------------------------------------------------------

function formatVacationBalance(days) {
  if (days === null || days === undefined) return "—";
  const n = Number(days);
  if (Number.isNaN(n)) return "—";
  const rounded = Math.round(n * 10) / 10;
  return `${rounded} dia${rounded === 1 ? "" : "s"}`;
}

// Nota opcional de feedback, sugestão do sócio: de -3 (bem negativo) a +3
// (bem positivo), 0 = neutro. Negativos em vermelho, positivos em verde,
// neutro em cinza, para dar um sinal visual rápido do tom do feedback.
const FEEDBACK_SCORES = [-3, -2, -1, 0, 1, 2, 3];

function feedbackScoreColorClasses(score) {
  if (score < 0) return { text: "text-red-600", border: "border-red-300", bg: "bg-red-50", ring: "ring-red-400" };
  if (score > 0) return { text: "text-green-600", border: "border-green-300", bg: "bg-green-50", ring: "ring-green-400" };
  return { text: "text-slate-500", border: "border-slate-300", bg: "bg-slate-100", ring: "ring-slate-400" };
}

function formatFeedbackScore(score) {
  return score > 0 ? `+${score}` : `${score}`;
}

function feedbackScoreBadgeHtml(score) {
  if (score === null || score === undefined) return "";
  const c = feedbackScoreColorClasses(score);
  return `<span class="inline-flex items-center justify-center w-7 h-7 rounded-full text-xs font-semibold border shrink-0 ${c.text} ${c.bg} ${c.border}">${formatFeedbackScore(score)}</span>`;
}

// Nota selecionada no formulário "Adicionar feedback" (somente administradores).
// Reseta para 0 (neutro) a cada colaborador(a) carregado(a) e após cada envio.
let selectedFeedbackScore = 0;

function renderScorePicker() {
  const container = document.getElementById("feedback-score-picker");
  if (!container) return;
  container.innerHTML = "";
  FEEDBACK_SCORES.forEach((score) => {
    const c = feedbackScoreColorClasses(score);
    const isActive = score === selectedFeedbackScore;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `w-9 h-9 rounded-full border text-sm font-medium ${c.text} ${c.border} ${isActive ? `${c.bg} ring-2 ring-offset-1 ${c.ring}` : "bg-white"}`;
    btn.textContent = formatFeedbackScore(score);
    btn.addEventListener("click", () => {
      selectedFeedbackScore = score;
      renderScorePicker();
    });
    container.appendChild(btn);
  });
}

// Busca, numa única consulta, o nome de quem deu cada feedback (coluna
// created_by) e devolve as mesmas entradas com um campo extra `authorName`.
// A tabela profiles é de leitura aberta para todo autenticado, então isso
// funciona tanto na visão da própria pessoa quanto na do admin.
async function attachFeedbackAuthors(entries) {
  const ids = [...new Set((entries || []).map((f) => f.created_by).filter(Boolean))];
  if (ids.length === 0) return entries || [];

  const { data: authors } = await sb.from("profiles").select("id, full_name, email").in("id", ids);
  const nameById = new Map((authors || []).map((a) => [a.id, a.full_name || a.email]));
  return entries.map((f) => ({ ...f, authorName: f.created_by ? nameById.get(f.created_by) || null : null }));
}

function renderFeedbackList(container, entries, { withRemove = false, canRemove = null, onRemoved = null } = {}) {
  if (!entries || entries.length === 0) {
    container.innerHTML = `<p class="p-4 text-sm text-slate-400">Nenhum feedback registrado ainda.</p>`;
    return;
  }
  container.innerHTML = "";
  entries.forEach((f) => {
    const showRemove = withRemove && (!canRemove || canRemove(f));
    const row = document.createElement("div");
    row.className = "p-4";
    row.innerHTML = `
      <div class="flex items-start gap-3">
        ${feedbackScoreBadgeHtml(f.score)}
        <div class="min-w-0 flex-1">
          <p class="text-sm whitespace-pre-line">${escapeHtml(f.body)}</p>
          <p class="text-xs text-brand-mist mt-1">${formatDateTimeBR(f.created_at)}${f.authorName ? ` · por ${escapeHtml(f.authorName)}` : ""}</p>
        </div>
        ${showRemove ? `<button type="button" class="text-sm text-red-500 hover:underline shrink-0" data-remove-feedback>Remover</button>` : ""}
      </div>
    `;
    if (showRemove) {
      row.querySelector("[data-remove-feedback]").addEventListener("click", async () => {
        const { error } = await sb.from("feedback_entries").delete().eq("id", f.id);
        if (error) {
          alert("Erro ao remover feedback: " + error.message);
          return;
        }
        if (onRemoved) {
          await onRemoved();
          return;
        }
        await loadProfileEditorFor(currentEditorUserId);
        if (f.user_id === currentUser.id) await loadProfileTab();
      });
    }
    container.appendChild(row);
  });
}

// ----------------------------------------------------------------------------
// Feedback para estagiárias dado por advogados (tabela feedback_givers)
// ----------------------------------------------------------------------------
// Quem está na lista de uma pessoa lê todos os feedbacks dela, registra novos em
// seu próprio nome e remove só os que escreveu (regras no banco, seção 29).

let giverFeedbackScore = 0;

function renderGiverScorePicker() {
  const container = document.getElementById("giver-feedback-score-picker");
  if (!container) return;
  container.innerHTML = "";
  FEEDBACK_SCORES.forEach((score) => {
    const c = feedbackScoreColorClasses(score);
    const isActive = score === giverFeedbackScore;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `w-9 h-9 rounded-full border text-sm font-medium ${c.text} ${c.border} ${isActive ? `${c.bg} ring-2 ring-offset-1 ${c.ring}` : "bg-white"}`;
    btn.textContent = formatFeedbackScore(score);
    btn.addEventListener("click", () => {
      giverFeedbackScore = score;
      renderGiverScorePicker();
    });
    container.appendChild(btn);
  });
}

async function loadGiverFeedbackList() {
  const internId = document.getElementById("giver-feedback-select").value;
  const list = document.getElementById("giver-feedback-list");
  if (!internId) {
    list.innerHTML = "";
    return;
  }
  const { data, error } = await sb
    .from("feedback_entries")
    .select("*")
    .eq("user_id", internId)
    .order("created_at", { ascending: false });
  if (error) {
    list.innerHTML = `<p class="p-4 text-sm text-red-500">Erro ao carregar feedbacks: ${escapeHtml(error.message)}</p>`;
    return;
  }
  renderFeedbackList(list, await attachFeedbackAuthors(data || []), {
    withRemove: true,
    canRemove: (f) => f.created_by === currentUser.id,
    onRemoved: loadGiverFeedbackList,
  });
}

async function setupGiverFeedback() {
  const box = document.getElementById("giver-feedback-box");
  if (!box) return;
  // Administradores já têm o editor completo mais abaixo.
  if (currentProfile?.is_admin) {
    box.classList.add("hidden");
    return;
  }
  const { data, error } = await sb
    .from("feedback_givers")
    .select("intern_id, intern:profiles!intern_id(full_name, email)")
    .eq("giver_id", currentUser.id);
  if (error || !data || data.length === 0) {
    box.classList.add("hidden");
    return;
  }
  const people = data
    .map((r) => ({ id: r.intern_id, name: r.intern?.full_name || r.intern?.email || "—" }))
    .sort((x, y) => x.name.localeCompare(y.name, "pt-BR"));

  const select = document.getElementById("giver-feedback-select");
  const previous = select.value;
  select.innerHTML = people.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join("");
  if (previous && people.some((p) => p.id === previous)) select.value = previous;
  select.onchange = loadGiverFeedbackList;

  const errEl = document.getElementById("giver-feedback-error");
  const dateEl = document.getElementById("giver-feedback-date");
  const bodyEl = document.getElementById("giver-feedback-body");
  dateEl.value = toISODate(new Date());
  giverFeedbackScore = 0;
  renderGiverScorePicker();
  errEl.classList.add("hidden");

  document.getElementById("btn-giver-add-feedback").onclick = async () => {
    errEl.classList.add("hidden");
    const body = bodyEl.value.trim();
    const internId = select.value;
    if (!body || !internId) return;
    const createdAt = new Date(`${dateEl.value || toISODate(new Date())}T12:00:00`).toISOString();
    const { error: insErr } = await sb.from("feedback_entries").insert({
      user_id: internId,
      body,
      score: giverFeedbackScore,
      created_by: currentUser.id,
      created_at: createdAt,
    });
    if (insErr) {
      errEl.textContent = "Erro ao adicionar feedback: " + insErr.message;
      errEl.classList.remove("hidden");
      return;
    }
    bodyEl.value = "";
    giverFeedbackScore = 0;
    dateEl.value = toISODate(new Date());
    renderGiverScorePicker();
    await loadGiverFeedbackList();
  };

  box.classList.remove("hidden");
  await loadGiverFeedbackList();
}

// O saldo manual é uma "foto" do saldo no dia em que a administração o salvou
// (employee_profile_details.updated_at). As férias APROVADAS que começam no ano
// corrente e foram lançadas/aprovadas DEPOIS dessa foto ainda não estavam
// contadas nela, então são descontadas aqui, automaticamente. Férias lançadas
// antes da foto já estão embutidas no valor digitado e não são descontadas de
// novo. Retorna { base, used, value, savedAt }.
function manualBalanceAfterUse(details, vacations, todayIso) {
  const base = Number(details?.vacation_balance_days);
  const savedAt = details?.updated_at ? Date.parse(details.updated_at) : NaN;
  const year = String(todayIso || toISODate(new Date())).slice(0, 4);
  let used = 0;
  (vacations || []).forEach((v) => {
    if (v.status !== "approved") return;
    if (String(v.charge_year ?? String(v.start_date).slice(0, 4)) !== year) return;
    const stamps = [v.created_at, v.decided_at].filter(Boolean).map((t) => Date.parse(t));
    if (!stamps.length || Number.isNaN(savedAt)) return;
    if (Math.max(...stamps) <= savedAt) return;
    used += countBusinessDays(v.start_date, v.end_date);
  });
  return { base, used, value: base - used, savedAt: Number.isNaN(savedAt) ? null : details.updated_at };
}

// Decide o saldo de férias a exibir: se houver um valor manual cadastrado em
// employee_profile_details.vacation_balance_days, ele tem prioridade (não
// sobrescrevemos o que os admins digitaram manualmente); senão, calculamos
// automaticamente a partir da data de admissão e das férias já registradas.
// Retorna { value, isManual }.
function resolveVacationBalance(details, vacations) {
  const todayIso = toISODate(new Date());
  const auto = calcVacationBalance(details?.hire_date, vacations, todayIso);
  if (details?.vacation_balance_days !== null && details?.vacation_balance_days !== undefined) {
    const m = manualBalanceAfterUse(details, vacations, todayIso);
    return { value: m.value, isManual: true, auto, base: m.base, used: m.used, savedAt: m.savedAt };
  }
  return { value: auto, isManual: false, auto };
}

async function loadProfileTab() {
  // --- "Meus dados" (somente leitura, sempre a própria pessoa) ---
  const [{ data: myDetails }, { data: myFeedback }, { data: myVacations }] = await Promise.all([
    sb.from("employee_profile_details").select("*").eq("user_id", currentUser.id).maybeSingle(),
    sb.from("feedback_entries").select("*").eq("user_id", currentUser.id).order("created_at", { ascending: false }),
    sb.from("vacations").select("start_date, end_date, status, charge_year, created_at, decided_at").eq("user_id", currentUser.id),
  ]);

  document.getElementById("profile-hire-date").textContent = myDetails?.hire_date
    ? formatDateBR(myDetails.hire_date)
    : "—";
  renderTenure(myDetails?.hire_date);

  const resolvedBalance = resolveVacationBalance(myDetails, myVacations || []);
  document.getElementById("profile-vacation-balance").textContent = formatVacationBalance(resolvedBalance.value);
  const subEl = document.getElementById("profile-vacation-balance-sub");
  if (subEl) {
    subEl.style.whiteSpace = "pre-line";
    if (!myDetails?.hire_date) {
      subEl.textContent = "";
    } else {
      const source = resolvedBalance.isManual
        ? `Valor definido manualmente pela administração${resolvedBalance.used ? ` (${formatVacationBalance(resolvedBalance.base)} menos ${formatBusinessDays(resolvedBalance.used)} de férias lançadas depois)` : ""}; o cálculo automático daria ${formatVacationBalance(resolvedBalance.auto)}`
        : "Calculado automaticamente a partir da data de admissão";
      const breakdown = describeVacationLedger(vacationLedger(myDetails.hire_date, myVacations || [], toISODate(new Date())));
      subEl.textContent = breakdown ? `${source}\n${breakdown}` : source;
    }
  }

  renderFeedbackList(document.getElementById("profile-feedback-list"), await attachFeedbackAuthors(myFeedback || []));
  await setupGiverFeedback();

  // --- edição por administradores, para qualquer colaborador(a) ---
  const adminBox = document.getElementById("admin-profile-editor-box");
  if (!currentProfile?.is_admin) {
    adminBox.classList.add("hidden");
    return;
  }
  adminBox.classList.remove("hidden");

  // O administrador enxerga também quem foi desligado (histórico preservado), com a marcação.
  const { data: allProfiles } = await sb.from("profiles").select("id, full_name, email, left_at").order("full_name");
  const select = document.getElementById("profile-editor-select");
  const previousSelection = select.value;
  select.innerHTML =
    `<option value="">Selecione...</option>` +
    (allProfiles || [])
      .map((p) => `<option value="${p.id}">${escapeHtml(p.full_name || p.email)}${p.left_at ? " (desligado(a) em " + escapeHtml(formatDateBR(p.left_at)) + ")" : ""}</option>`)
      .join("");
  select.value = previousSelection;
  select.onchange = () => loadProfileEditorFor(select.value || null);

  if (!select.value) {
    document.getElementById("profile-editor-fields").classList.add("hidden");
  }
}

let currentEditorUserId = null;

async function loadProfileEditorFor(userId) {
  currentEditorUserId = userId;
  const fieldsBox = document.getElementById("profile-editor-fields");
  if (!userId) {
    fieldsBox.classList.add("hidden");
    return;
  }
  fieldsBox.classList.remove("hidden");

  const savedMsg = document.getElementById("profile-editor-saved-msg");
  savedMsg.classList.add("hidden");
  const errEl = document.getElementById("profile-editor-error");
  errEl.classList.add("hidden");
  const fErrEl = document.getElementById("profile-editor-feedback-error");
  fErrEl.classList.add("hidden");

  const [{ data: details }, { data: feedback }, { data: vacations }] = await Promise.all([
    sb.from("employee_profile_details").select("*").eq("user_id", userId).maybeSingle(),
    sb.from("feedback_entries").select("*").eq("user_id", userId).order("created_at", { ascending: false }),
    sb.from("vacations").select("start_date, end_date, status, charge_year, created_at, decided_at").eq("user_id", userId),
  ]);

  document.getElementById("profile-editor-hire-date").value = details?.hire_date || "";
  document.getElementById("profile-editor-vacation-balance").value =
    details?.vacation_balance_days ?? "";

  selectedFeedbackScore = 0;
  renderScorePicker();
      const feedbackDateEl = document.getElementById("profile-editor-feedback-date");
      if (feedbackDateEl) feedbackDateEl.value = toISODate(new Date());

  const editorBalanceHint = document.getElementById("profile-editor-vacation-balance-hint");
  const editorBalanceInput = document.getElementById("profile-editor-vacation-balance");
  if (editorBalanceHint) {
    const todayIso = toISODate(new Date());
    const autoCalc = calcVacationBalance(details?.hire_date, vacations || [], todayIso);
    const breakdown = describeVacationLedger(vacationLedger(details?.hire_date, vacations || [], todayIso));
    const hintYear = todayIso.split("-")[0];
    const savedManualRaw = String(details?.vacation_balance_days ?? "");
    editorBalanceHint.style.whiteSpace = "pre-line";
    const renderEditorHint = () => {
      const raw = editorBalanceInput.value;
      const hasManual = raw !== "" && !Number.isNaN(Number(raw));
      const autoText = autoCalc === null ? "indisponível (sem data de admissão)" : formatVacationBalance(autoCalc);
      const unsaved = raw !== savedManualRaw ? " (alteração ainda não salva)" : "";
      let main;
      if (hasManual) {
        const usedAfter = raw === savedManualRaw
          ? manualBalanceAfterUse(details, vacations || [], todayIso)
          : { value: Number(raw), used: 0 };
        const afterTxt = usedAfter.used
          ? `${formatVacationBalance(usedAfter.value)} (manual ${formatVacationBalance(Number(raw))} menos ${formatBusinessDays(usedAfter.used)} de férias lançadas depois de o manual ser salvo)`
          : formatVacationBalance(Number(raw));
        main = `VALENDO para a pessoa (saldo de ${hintYear}): ${afterTxt}, definido manualmente${unsaved}. O cálculo automático daria ${autoText}. Apague o campo e salve para voltar ao automático.`;
      } else if (autoCalc === null) {
        main = `Sem data de admissão cadastrada: não há cálculo automático. Preencha a data de admissão ou digite um saldo manual${unsaved}.`;
      } else {
        main = `VALENDO para a pessoa (saldo de ${hintYear}): ${autoText}, pelo cálculo automático${unsaved}. Digite um valor só se quiser fixar outro.`;
      }
      editorBalanceHint.textContent = breakdown ? `${main}\nPor ano: ${breakdown}` : main;
    };
    editorBalanceInput.oninput = renderEditorHint;
    renderEditorHint();
  }

  renderFeedbackList(document.getElementById("profile-editor-feedback-list"), await attachFeedbackAuthors(feedback || []), {
    withRemove: true,
  });

  document.getElementById("btn-save-profile-details").onclick = async () => {
    errEl.classList.add("hidden");
    savedMsg.classList.add("hidden");
    const hireDate = document.getElementById("profile-editor-hire-date").value || null;
    const balanceRaw = document.getElementById("profile-editor-vacation-balance").value;
    const balance = balanceRaw === "" ? null : Number(balanceRaw);

    const { error } = await sb.from("employee_profile_details").upsert({
      user_id: userId,
      hire_date: hireDate,
      vacation_balance_days: balance,
      updated_at: new Date().toISOString(),
      updated_by: currentUser.id,
    });

    if (error) {
      errEl.textContent = "Erro ao salvar: " + error.message;
      errEl.classList.remove("hidden");
      return;
    }
    await loadProfileEditorFor(userId);
    renderVacationBalancesPanel();
    savedMsg.classList.remove("hidden");
    setTimeout(() => savedMsg.classList.add("hidden"), 2000);

    // Se o admin editou o PRÓPRIO perfil, atualiza o card "Meus dados" também.
    if (userId === currentUser.id) await loadProfileTab();
  };

  document.getElementById("btn-add-feedback").onclick = async () => {
    fErrEl.classList.add("hidden");
    const bodyEl = document.getElementById("profile-editor-feedback-body");
    const body = bodyEl.value.trim();
    if (!body) return;

    const dateEl = document.getElementById("profile-editor-feedback-date");
      const feedbackDateValue = dateEl?.value || toISODate(new Date());
      const feedbackCreatedAt = new Date(`${feedbackDateValue}T12:00:00`).toISOString();
      const { error } = await sb.from("feedback_entries").insert({
      user_id: userId,
      body,
      score: selectedFeedbackScore,
      created_by: currentUser.id,
        created_at: feedbackCreatedAt,
    });

    if (error) {
      fErrEl.textContent = "Erro ao adicionar feedback: " + error.message;
      fErrEl.classList.remove("hidden");
      return;
    }
    bodyEl.value = "";
    selectedFeedbackScore = 0;
      if (dateEl) dateEl.value = toISODate(new Date());
    await loadProfileEditorFor(userId);
    if (userId === currentUser.id) await loadProfileTab();
  };
}

// ----------------------------------------------------------------------------
// Início
// ----------------------------------------------------------------------------

sb.auth.onAuthStateChange((_event, session) => {
  cleanAuthHashFromUrl();
  if (session?.user && !currentUser) {
    enterApp(session.user);
  }
});

boot();

