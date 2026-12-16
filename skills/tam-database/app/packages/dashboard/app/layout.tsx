import type { Metadata } from "next";
import { cookies } from "next/headers";
import type { ReactNode } from "react";

import { AppShell } from "@/components/app-shell";
import "./globals.css";

export const metadata: Metadata = {
  title: "TAM Database",
  description: "Shared account database for the go-to-market team (TAM)",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  // SidebarProvider writes sidebar_state and uses defaultOpen as its initial
  // value. It does not read the cookie itself.
  const defaultOpen = cookies().get("sidebar_state")?.value !== "false";

  return (
    <html lang="en">
      <body className="min-h-screen bg-background text-foreground antialiased">
        <AppShell defaultOpen={defaultOpen}>{children}</AppShell>
      </body>
    </html>
  );
}
