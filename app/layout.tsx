import type { Metadata } from "next";
import { Public_Sans } from "next/font/google";
import "./globals.css";

// One font across the whole app.
const sans = Public_Sans({
  subsets: ["latin"],
  variable: "--font-body",
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "LCDA AI — Liberty County Development Authority",
  description:
    "Data-backed answers about Liberty County, Georgia for site selectors, investors, executives, and the public.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={sans.variable}>
      <body>{children}</body>
    </html>
  );
}
