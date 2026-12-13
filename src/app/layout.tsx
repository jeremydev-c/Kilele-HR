import type { Metadata, Viewport } from "next";
import "./globals.css";
import { StaleDeployGuard } from "@/components/StaleDeployGuard";

export const metadata: Metadata = {
  title: { default: "Kilele HR", template: "%s · Kilele HR" },
  description: "ERP-style HR management: people, leave, recruitment, promotions and separation.",
  robots: { index: false, follow: false },
  icons: { icon: "/icons/icon-192.png", apple: "/icons/apple-touch-icon.png" },
};

export const viewport: Viewport = { themeColor: "#2a1033" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="min-h-screen font-sans">
        {children}
        <StaleDeployGuard />
      </body>
    </html>
  );
}
