import { useEffect, useRef, useState, type ComponentType } from "react";
import { NavLink, Outlet, useLocation } from "react-router";
import {
  BarChart3,
  Bell,
  BellOff,
  Bot,
  ChevronDown,
  KanbanSquare,
  LogOut,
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
  const fullBleed = ["/", "/conversas", "/funil", "/contatos"].some((p) => (p === "/" ? pathname === "/" : pathname.startsWith(p)));
  const isAdmin = user?.role === "ADMIN";

  const items: Item[] = [
    { to: "/", label: "Conversas", title: "Conversas", icon: MessageSquare },
    { to: "/funil", label: "Funil", title: "Funil de vendas", icon: KanbanSquare },
    { to: "/contatos", label: "Contatos", title: "Contatos", icon: Users },
    { to: "/estatisticas", label: "Estatísticas", title: "Estatísticas de atendimento", icon: BarChart3, admin: true, badge: notify.agedTickets },
    { to: "/respostas-rapidas", label: "Respostas", title: "Respostas rápidas", icon: Zap },
    { to: "/robo", label: "Robô", title: "Robô, horários e departamentos", icon: Bot, admin: true },
    { to: "/conexoes", label: "Conexões", title: "Conexões (números de WhatsApp)", icon: Smartphone, admin: true },
    { to: "/atendentes", label: "Atendentes", title: "Atendentes", icon: UserCog, admin: true },
  ];

  const active = (to: string) => (to === "/" ? pathname === "/" || pathname.startsWith("/conversas") : pathname.startsWith(to));

  return (
    <div className="flex h-screen flex-col">
      <header className="z-30 flex h-14 shrink-0 items-center gap-2 bg-gradient-to-r from-brand-950 via-brand-900 to-brand-800 px-3 text-white shadow-md">
        <NavLink to="/" className="mr-2 flex shrink-0 items-center gap-2" title="Quadrata Atendimento">
          <img src="/logo-icon.png" alt="Quadrata" className="h-7 w-7 rounded-md opacity-90" />
          <span className="hidden text-sm font-semibold tracking-wide text-brand-100 2xl:inline">Atendimento</span>
        </NavLink>

        <nav className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1.5 pr-1">
          {items
            .filter((i) => !i.admin || isAdmin)
            .map(({ to, label, title, icon: Icon, badge }) => (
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

        <div className="flex shrink-0 items-center gap-1">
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
      </header>

      <main className={`relative flex-1 ${fullBleed ? "overflow-hidden" : "overflow-y-auto"}`}>
        {/* Marca d'água discreta, atrás do conteúdo. */}
        <div
          aria-hidden
          className="pointer-events-none fixed inset-x-0 bottom-0 top-14 z-0 bg-[url('/logo.png')] bg-[length:min(34vw,300px)] bg-center bg-no-repeat opacity-[0.05]"
        />
        <div className={`relative z-10 ${fullBleed ? "h-full" : "p-8"}`}>
          <Outlet />
        </div>
      </main>
    </div>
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
