import type { Metadata } from "next";
import { Manrope, Unbounded } from "next/font/google";
import "./globals.css";

const manrope = Manrope({ subsets: ["cyrillic"], variable: "--font-ui" });
const unbounded = Unbounded({
  subsets: ["cyrillic"],
  variable: "--font-display",
});

const vercelHost =
  process.env.VERCEL_PROJECT_PRODUCTION_URL ?? process.env.VERCEL_URL;

export const metadata: Metadata = {
  metadataBase: new URL(
    process.env.SITE_URL ||
      (vercelHost ? `https://${vercelHost}` : "http://localhost:3000"),
  ),
  title: "Better One Monopoly",
  description:
    "Покупай районы, строй филиалы и собирай аренду. Настольная игра для 2–6 игроков в браузере. Играй за одним экраном, по сети или с ботами.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ru">
      <body className={`${manrope.variable} ${unbounded.variable}`}>
        {children}
      </body>
    </html>
  );
}
