import type { Metadata } from "next";
import "./globals.css";
import { APP_NAME, APP_TAGLINE } from "@/config/brand";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { PwaRegister } from "@/components/PwaRegister";
import { UpdatePrompt } from "@/components/UpdatePrompt";
import { AuthProvider } from "@/context/AuthContext";
import { PinLockOverlay } from "@/components/auth/PinLockOverlay";

export const metadata: Metadata = {
  title: APP_NAME,
  description: APP_TAGLINE,
  manifest: "/manifest.json",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-slate-950 text-slate-100 antialiased">
        <ErrorBoundary>
          <AuthProvider>
            <PwaRegister />
            <PinLockOverlay />
            <UpdatePrompt />
            {children}
          </AuthProvider>
        </ErrorBoundary>
      </body>
    </html>
  );
}
