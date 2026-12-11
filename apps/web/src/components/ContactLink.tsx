import type { MouseEvent, ReactNode } from "react";
import { Link } from "react-router";

/**
 * Nome ou foto de um contato: clicar abre a conversa dele (RQ-BUS-01).
 * É um link de verdade, então Ctrl/Cmd + clique ou o botão do meio abrem em nova aba.
 */
export function ContactLink({
  contactId,
  conversationId,
  children,
  className = "",
  title = "Abrir conversa",
}: {
  contactId: string;
  /** Se já se sabe a conversa, vai direto para ela. */
  conversationId?: string | null;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  // Não deixa o clique chegar na linha/cartão de fora (que abre outra coisa).
  const stop = (e: MouseEvent) => e.stopPropagation();
  return (
    <Link
      to={conversationId ? `/conversas/${conversationId}` : `/abrir/${contactId}`}
      onClick={stop}
      onMouseDown={stop}
      onPointerDown={stop}
      title={title}
      className={`hover:underline ${className}`}
    >
      {children}
    </Link>
  );
}
