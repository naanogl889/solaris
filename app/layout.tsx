import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SOLARIS — El mapa del sol",
  description: "Descubre cuándo llega el sol a calles, plazas y terrazas de Sevilla.",
  applicationName: "SOLARIS",
  icons: { icon: "/solaris-mark.svg" }
};

export const viewport: Viewport = {
  themeColor: "#f3f2ed",
  width: "device-width",
  initialScale: 1
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  );
}
