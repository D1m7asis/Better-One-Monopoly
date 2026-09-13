import type { Metadata } from "next";
import { Manrope, Unbounded } from "next/font/google";
import "./globals.css";

const manrope = Manrope({ subsets: ["cyrillic"], variable: "--font-ui" });
const unbounded = Unbounded({
  subsets: ["cyrillic"],
  variable: "--font-display",
});

export const metadata: Metadata = {
  title: "Калость Сити",
  description: "Мемная экономическая настольная игра для 2–6 друзей.",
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
