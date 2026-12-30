import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";

import { APP_NAME } from "@/lib/constants";

import "./globals.css";

const geist = Geist({
  variable: "--font-ui-sans",
  subsets: ["latin"],
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-ui-mono",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: `${APP_NAME} — Your notes, written in the stars`,
    template: `%s · ${APP_NAME}`,
  },
  description: "Ask a question and see the exact page that answers it.",
  applicationName: APP_NAME,
  openGraph: {
    title: `${APP_NAME} — Your notes, written in the stars`,
    description: "Ask a question and see the exact page that answers it.",
    type: "website",
    siteName: APP_NAME,
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#0B0C0E",
};

export default function RootLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geist.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}
