import { useEffect, useRef, useState, type ComponentType } from "react";
import { NavLink, Outlet, useLocation } from "react-router";
import {
  BarChart3,
  Bell,
  BellOff,
  Bot,
  ChevronDown,
  LayoutDashboard,
  Menu,
  LogOut,
  Search,
  X,
  MessageSquare,
  Smartphone,
  UserCog,
  UserRound,
  Users,
  Zap,
} from "lucide-react";
import { ROLE_LABELS } from "@wq/shared";
import { useAuth } from "../lib/auth";
import { useNotifications } from "../lib/notifications";
import { GlobalSearch } from "./GlobalSearch";
import { NewConversationProvider } from "./NewConversation";

interface Item {
  to: string;
  label: string;
  title: string;
  icon: ComponentType<{ size?: number; strokeWidth?: number; "aria-hidden"?: boolean }>;
  admin?: boolean;
  badge?: number;
}

export function Layout() {
  const { user, logout } = useAuth();
  const { pathname } = useLocation();
  const notify = useNotifications();
  const fullBleed = ["/", "/conversas", "/dashboard", "/contatos"].some((p) => (p === "/" ? pathname === "/" : pathname.startsWith(p)));
  const isAdmin = user?.role === "ADMIN";

  const items: Item[] = [
    { to: "/", label: "Conversas", title: "Conversas", icon: MessageSquare },
    { to: "/dashboard", label: "Dashboard", title: "Dashboard: vendas, Arena e funil", icon: LayoutDashboard },
    { to: "/contatos", label: "Contatos", title: "Contatos", icon: Users },
    { to: "/estatisticas", label: "Estatísticas", title: "Estatísticas de atendimento", icon: BarChart3, admin: true, badge: notify.agedTickets },
    { to: "/respostas-rapidas", label: "Respostas", title: "Respostas rápidas", icon: Zap },
    { to: "/robo", label: "Robô", title: "Robô, horários e departamentos", icon: Bot, admin: true },
    { to: "/conexoes", label: "Conexões", title: "Conexões (números de WhatsApp)", icon: Smartphone, admin: true },
    { to: "/atendentes", label: "Atendentes", title: "Atendentes", icon: UserCog, admin: true },
  ];

  const active = (to: string) => (to === "/" ? pathname === "/" || pathname.startsWith("/conversas") : pathname.startsWith(to));
  const visible = items.filter((i) => !i.admin || isAdmin);
  // Celular: as quatro telas do dia a dia ficam na barra de baixo; o resto vai para "Mais".
  const MOBILE_MAIN = ["/", "/dashboard", "/contatos", "/respostas-rapidas"];
  const mobileMain = visible.filter((i) => MOBILE_MAIN.includes(i.to));
  const mobileMore = visible.filter((i) => !MOBILE_MAIN.includes(i.to));
  // Com uma conversa aberta no celular, ela ocupa a tela toda (como no WhatsApp).
  const inConversation = pathname.startsWith("/conversas/");
  const current = visible.find((i) => active(i.to));
  const [mobileSearch, setMobileSearch] = useState(false);
  useEffect(() => setMobileSearch(false), [pathname]);

  return (
    <NewConversationProvider>
    <div className="flex h-dvh flex-col">
      <header
        className={`z-30 shrink-0 bg-gradient-to-r from-brand-950 via-brand-900 to-brand-800 pt-[env(safe-area-inset-top)] text-white shadow-md ${inConversation ? "hidden md:block" : ""}`}
      >
       <div className="flex h-14 items-center gap-2 px-3">
        <NavLink to="/" className="mr-2 flex shrink-0 items-center gap-2" title="Quadrata Atendimento">
          <img src="/logo-icon.png" alt="Quadrata" className="h-7 w-7 rounded-md" />
          <span className="hidden text-sm font-semibold tracking-wide text-brand-100 2xl:inline">Atendimento</span>
        </NavLink>
        <span className="min-w-0 flex-1 truncate text-base font-semibold md:hidden">{current?.label ?? "Atendimento"}</span>

        <nav className="hidden min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1.5 pr-1 md:flex">
          {visible.map(({ to, label, title, icon: Icon, badge }) => (
              <NavLink
                key={to}
                to={to}
                title={title}
                className={`flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm transition-colors ${
                  active(to) ? "bg-brand-500 font-medium text-white shadow-sm" : "text-brand-100 hover:bg-white/10 hover:text-white"
                }`}
              >
                <Icon size={18} strokeWidth={2} aria-hidden />
                <span className="hidden xl:inline">{label}</span>
                {!!badge && (
                  <span
                    title={`${badge} chamado(s) parado(s)`}
                    className="min-w-5 rounded-full bg-red-600 px-1.5 text-center text-[11px] font-semibold leading-5 text-white"
                  >
                    {badge}
                  </span>
                )}
              </NavLink>
            ))}
        </nav>

        <div className="hidden w-60 shrink-0 md:block lg:w-72 xl:w-80">
          <GlobalSearch />
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            onClick={() => setMobileSearch(true)}
            className="rounded-lg p-2 text-brand-100 hover:bg-white/10 hover:text-white md:hidden"
            aria-label="Buscar contato"
            title="Buscar contato"
          >
            <Search size={20} aria-hidden />
          </button>
          {notify.permission === "default" && (
            <button
              onClick={() => void notify.enableBrowserNotifications()}
              className="hidden rounded-lg px-2 py-1.5 text-xs text-brand-100 underline-offset-2 hover:bg-white/10 hover:text-white xl:block"
            >
              Ativar avisos
            </button>
          )}
          <button
            onClick={() => notify.setSound(!notify.sound)}
            title={
              (notify.sound ? "Som de nova mensagem ligado" : "Som de nova mensagem desligado") +
              (notify.permission === "denied" ? " · avisos bloqueados no navegador" : "")
            }
            aria-label="Som de nova mensagem"
            className="rounded-lg p-2 text-brand-100 hover:bg-white/10 hover:text-white"
          >
            {notify.sound ? <Bell size={18} aria-hidden /> : <BellOff size={18} aria-hidden />}
          </button>
          <UserMenu name={user?.name ?? ""} role={user ? ROLE_LABELS[user.role] : ""} onLogout={() => void logout()} />
        </div>
       </div>
       {mobileSearch && (
         <div className="flex items-center gap-2 px-3 pb-2 md:hidden">
           <GlobalSearch autoFocus onDone={() => setMobileSearch(false)} />
           <button onClick={() => setMobileSearch(false)} className="rounded-lg p-2 text-brand-100 hover:bg-white/10" aria-label="Fechar busca">
             <X size={20} aria-hidden />
           </button>
         </div>
       )}
      </header>

      <main className={`relative flex-1 ${fullBleed ? "overflow-hidden" : "overflow-y-auto"}`}>
        {/* Marca d'água discreta, atrás do conteúdo (sem criar camada, para os painéis por cima cobrirem o menu). */}
        <div
          aria-hidden
          className="pointer-events-none fixed inset-x-0 bottom-0 top-14 -z-10 bg-[url('/logo.png')] bg-[length:min(34vw,300px)] bg-center bg-no-repeat opacity-[0.05]"
        />
        <div className={`relative ${fullBleed ? "h-full" : "p-4 md:p-8"}`}>
          <Outlet />
        </div>
      </main>

      {!inConversation && (
        <nav className="z-30 flex shrink-0 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden" aria-label="Menu">
          {mobileMain.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={`flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] ${active(to) ? "font-semibold text-brand-700" : "text-slate-500"}`}
            >
              <Icon size={22} strokeWidth={active(to) ? 2.4 : 2} aria-hidden />
              {label}
            </NavLink>
          ))}
          {mobileMore.length > 0 && (
            <MoreMenu items={mobileMore} active={mobileMore.some((i) => active(i.to))} />
          )}
        </nav>
      )}
    </div>
    </NewConversationProvider>
  );
}

/** Botão "Mais" da barra de baixo no celular: abre a lista das outras telas. */
function MoreMenu({ items, active }: { items: Item[]; active: boolean }) {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  const badge = items.reduce((n, i) => n + (i.badge ?? 0), 0);
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className={`relative flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] ${active ? "font-semibold text-brand-700" : "text-slate-500"}`}
      >
        <Menu size={22} aria-hidden />
        Mais
        {badge > 0 && (
          <span className="absolute right-[calc(50%-20px)] top-1 min-w-4 rounded-full bg-red-600 px-1 text-center text-[10px] font-semibold leading-4 text-white">
            {badge}
          </span>
        )}
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-end bg-black/40" onClick={() => setOpen(false)}>
          <div
            className="w-full rounded-t-2xl bg-white pb-[calc(env(safe-area-inset-bottom)+0.5rem)] pt-2 shadow-xl"
            onClick={(e) => e.stopPropagation()}
            role="menu"
          >
            <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-slate-300" />
            {items.map(({ to, title, icon: Icon, badge: n }) => (
              <NavLink key={to} to={to} role="menuitem" className="flex items-center gap-3 px-5 py-3 text-slate-800 active:bg-brand-50">
                <Icon size={20} aria-hidden />
                <span className="flex-1">{title}</span>
                {!!n && <span className="rounded-full bg-red-600 px-2 text-xs font-semibold leading-5 text-white">{n}</span>}
              </NavLink>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

function UserMenu({ name, role, onLogout }: { name: string; role: string; onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2 rounded-lg py-1 pl-1 pr-2 hover:bg-white/10"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-500 text-xs font-semibold text-white">{initials}</span>
        <span className="hidden text-left leading-tight xl:block">
          <span className="block text-sm font-medium text-white">{name}</span>
          <span className="block text-[11px] text-brand-200">{role}</span>
        </span>
        <ChevronDown size={14} className="text-brand-200" aria-hidden />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full mt-2 w-52 overflow-hidden rounded-lg border border-slate-200 bg-white py-1 text-sm text-slate-700 shadow-lg">
          <div className="border-b border-slate-100 px-3 py-2 xl:hidden">
            <div className="font-medium text-slate-900">{name}</div>
            <div className="text-xs text-slate-500">{role}</div>
          </div>
          <NavLink to="/minha-conta" className="flex items-center gap-2 px-3 py-2 hover:bg-brand-50" role="menuitem">
            <UserRound size={16} aria-hidden /> Minha conta
          </NavLink>
          <button onClick={onLogout} className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-brand-50" role="menuitem">
            <LogOut size={16} aria-hidden /> Sair
          </button>
        </div>
      )}
    </div>
  );
}
