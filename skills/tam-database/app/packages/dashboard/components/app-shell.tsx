"use client";

import { usePathname } from "next/navigation";
import { Suspense, type ReactNode } from "react";

import { AppSidebar, pageTitle } from "@/components/app-sidebar";
import { NavigationProgress } from "@/components/navigation-progress";
import { Separator } from "@/components/ui/separator";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";

export function AppShell({
  children,
  defaultOpen = true,
}: {
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const pathname = usePathname();

  return (
    <SidebarProvider defaultOpen={defaultOpen}>
      <Suspense fallback={null}>
        <NavigationProgress />
      </Suspense>
      <AppSidebar />
      <SidebarInset>
        <header className="flex h-[54px] shrink-0 items-center gap-2 border-b px-4">
          <SidebarTrigger className="-ml-1" />
          <Separator orientation="vertical" className="mr-2 h-4" />
          <span className="text-[15px] font-semibold">{pageTitle(pathname)}</span>
        </header>
        <div className="flex flex-1 flex-col gap-4 p-[18px]">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  );
}
