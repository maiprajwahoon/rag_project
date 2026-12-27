import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import { Geist, JetBrains_Mono, Silkscreen } from "next/font/google";

import { APP_NAME } from "@/lib/constants";

import "./globals.css";

const geistSans = Geist({
  variable: "--font-ui-sans",
  subsets: ["latin"],
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-ui-mono",
  subsets: ["latin"],
  display: "swap",
});

const silkscreen = Silkscreen({
  variable: "--font-pixel-display",
  weight: ["400", "700"],
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: `${APP_NAME} — Chat with your documents`,
    template: `%s · ${APP_NAME}`,
  },
  description:
    "Upload PDF, DOCX, TXT, or Markdown files and ask grounded questions with clickable source citations.",
  applicationName: APP_NAME,
  openGraph: {
    title: `${APP_NAME} — Chat with your documents`,
    description:
      "Upload PDF, DOCX, TXT, or Markdown files and get cited answers from your private session workspace.",
    type: "website",
    siteName: APP_NAME,
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FAF9F6" },
    { media: "(prefers-color-scheme: dark)", color: "#111113" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geistSans.variable} ${jetbrainsMono.variable} ${silkscreen.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}
