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
  // PWA restaurada de a3c1b41: manifest e iconos propios (rutas generadas
  // con next/og); se mantienen viewportFit cover y las fuentes de HEAD.
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Solaris", statusBarStyle: "default" },
  category: "technology",
  icons: {
    icon: [
      { url: "/icon-192-v2", type: "image/png", sizes: "192x192" },
      { url: "/icon-512-v2", type: "image/png", sizes: "512x512" }
    ],
    apple: [
      { url: "/apple-touch-icon-v2", type: "image/png", sizes: "180x180" }
    ]
  },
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
  // viewport-fit=cover activa env(safe-area-inset-*) en iPhone con notch.
  viewportFit: "cover",
  colorScheme: "light"
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="es">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&family=DM+Sans:wght@400;500;600;700&family=Manrope:wght@400;500;600;700;800&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
