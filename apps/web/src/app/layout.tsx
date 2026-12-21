import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import { ShellStatusProvider, ToastProvider } from "@/components/shell";
import { AuthProvider } from "@/lib/auth-context";
import { ThemeProvider } from "@/lib/theme-context";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "ATLAS — Autonomous Task Agent Lifecycle System",
  description:
    "Hybrid autonomous AI agent control plane — plan, govern, and monitor multi-agent missions.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      data-theme="dark"
      className={`${inter.variable} ${jetbrainsMono.variable}`}
      suppressHydrationWarning
    >
      <body className="min-h-screen bg-[var(--atlas-bg-canvas)] font-sans text-[var(--atlas-text-primary)] antialiased">
        <AuthProvider>
          <ThemeProvider>
            <ToastProvider>
              <ShellStatusProvider>{children}</ShellStatusProvider>
            </ToastProvider>
          </ThemeProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
