"use client";

import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";

/**
 * A bar across the top of the window from the moment someone clicks a link or applies filters until the new page
 * arrives, so people can see it is loading. Next's loading.tsx
 * only covers moves between routes; changing filters on the same page (a new query string) showed nothing at all.
 * Hash links, new tabs, downloads (/export) and POST forms (server actions) don't start it.
 */
export function NavigationProgress() {
  const pathname = usePathname();
  const search = useSearchParams();
  const [active, setActive] = useState(false);

  useEffect(() => setActive(false), [pathname, search]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      setActive(true);
      clearTimeout(timer);
      timer = setTimeout(() => setActive(false), 45_000); // never stuck if a navigation is abandoned
    };
    const leavesPage = (url: URL) =>
      url.origin === window.location.origin &&
      !url.pathname.startsWith("/export") &&
      !url.pathname.startsWith("/api/") &&
      (url.pathname !== window.location.pathname || url.search !== window.location.search);
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a");
      if (!a || !a.href || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      if (leavesPage(new URL(a.href, window.location.href))) start();
    };
    const onSubmit = (e: SubmitEvent) => {
      const form = e.target as HTMLFormElement;
      if (e.defaultPrevented || (form.method || "get").toLowerCase() !== "get") return;
      const url = new URL(form.action || window.location.href, window.location.href);
      if (!url.pathname.startsWith("/export")) start();
    };
    document.addEventListener("click", onClick);
    document.addEventListener("submit", onSubmit);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("click", onClick);
      document.removeEventListener("submit", onSubmit);
    };
  }, []);

  if (!active) return null;
  return (
    <div role="progressbar" aria-label="Loading page" className="fixed inset-x-0 top-0 z-[100] h-1 overflow-hidden bg-primary/15">
      <div className="h-full w-1/3 animate-nav-progress rounded-full bg-primary" />
    </div>
  );
}
