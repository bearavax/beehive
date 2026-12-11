import type { Metadata } from "next";
import { headers } from "next/headers";
import { Newsreader, Public_Sans } from "next/font/google";
import { htmlLang } from "@/lib/lang";
import "./globals.css";

const serif = Newsreader({
  subsets: ["latin", "latin-ext"],
  variable: "--font-newsreader",
  display: "swap",
});

const sans = Public_Sans({
  subsets: ["latin", "latin-ext"],
  variable: "--font-public",
  display: "swap",
});

function siteOrigin(): string {
  const value = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (!value) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "NEXT_PUBLIC_SITE_URL is required for a production build. Set it to the public https origin, with no path.",
      );
    }
    return "http://localhost:3000";
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("NEXT_PUBLIC_SITE_URL must be an absolute URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("NEXT_PUBLIC_SITE_URL must be http or https");
  }
  return url.origin;
}

export const metadata: Metadata = {
  metadataBase: new URL(siteOrigin()),
  title: {
    default: "Beehive — Ngā whakataunga o Te Kaunihera o Pōneke",
    template: "%s — Beehive",
  },
  description:
    "A bilingual record of Wellington City Council decisions for the 2025–2028 triennium. Plain language, named votes only when Mātai Manapori publishes them, and a standing place for Tākai Here Pouiwi.",
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const lang = htmlLang((await headers()).get("x-beehive-lang"));
  return (
    <html lang={lang} className={`${serif.variable} ${sans.variable}`}>
      <body>{children}</body>
    </html>
  );
}
