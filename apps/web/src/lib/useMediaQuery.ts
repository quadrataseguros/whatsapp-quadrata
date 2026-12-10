import { useEffect, useState } from "react";

/** Acompanha uma media query do CSS (ex.: tela de celular). */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

/** Tela de celular: abaixo de 768 px (o "md" do Tailwind). */
export const useIsMobile = () => useMediaQuery("(max-width: 767px)");
