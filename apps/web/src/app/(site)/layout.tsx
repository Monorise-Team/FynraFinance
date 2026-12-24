import { ProductFavicon, productThemes } from "@monorise-team/ui";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "../globals.css";

/** Adresy pochodzą z ustawień serwera, więc strona nie może powstać raz, w czasie budowania obrazu (ADR-0125). */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.FYNRAFINANCE_API_URL ?? "https://fynra.monorise.studio"),
  title: "FynraFinance: finanse firmy w przeglądarce",
  description:
    "FynraFinance to finanse firmy Monorise w przeglądarce: wydatki z dokumentami, budżety oddziałów i zespołów oraz raporty po polsku, ze strukturą firmy i logowaniem kontem Monorise.",
  alternates: { canonical: "/" },
};

export const viewport: Viewport = { themeColor: "#071826", colorScheme: "dark" };

export default function SiteLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pl" className="dark" data-theme={productThemes.fynrafinance}>
      <head>
        <ProductFavicon product="fynrafinance" />
      </head>
      <body className="min-h-dvh">{children}</body>
    </html>
  );
}
