import type { Metadata, Viewport } from "next";
import "./globals.css";

const siteDescription = "Explora la posición del sol y las sombras de edificios en un mapa urbano 3D. Consulta cualquier lugar, fecha y hora en España.";

export const metadata: Metadata = {
  title: {
    default: "SOLARIS — El mapa del sol",
    template: "%s — SOLARIS"
  },
  description: siteDescription,
  applicationName: "SOLARIS",
  category: "technology",
  icons: { icon: "/solaris-mark.svg" },
  openGraph: {
    type: "website",
    locale: "es_ES",
    siteName: "SOLARIS",
    title: "SOLARIS — El mapa del sol",
    description: siteDescription
  },
  twitter: {
    card: "summary",
    title: "SOLARIS — El mapa del sol",
    description: siteDescription
  }
};

export const viewport: Viewport = {
  themeColor: "#f4f5f1",
  width: "device-width",
  initialScale: 1,
  colorScheme: "light"
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  );
}
