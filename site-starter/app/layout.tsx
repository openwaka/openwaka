import localFont from "next/font/local";
import { Toaster } from "@/components/ui/sonner";
import "./globals.css";

// Inter covers Latin text. globals.css adds the system fonts for Chinese.
const inter = localFont({
  src: "../components/fonts/inter.woff2",
  weight: "100 900",
  variable: "--font-inter",
  preload: false,
});

export const generateMetadata = () => ({ title: process.env.WAKA_SITE_TITLE });

export default function Layout({ children }: { children: React.ReactNode }) {
  const preview = process.env.WAKA_SITE_PREVIEW === "1";
  return (
    <html lang="en" className={inter.variable}>
      <body>
        {preview ? (
          <div role="status" className="sticky top-0 z-50 border-b border-warning-dot/30 bg-warning-bg px-4 py-2 text-center text-xs font-medium text-warning">
            Preview — changes are not live yet. Uses a separate preview database; do not enter real data here.
          </div>
        ) : null}
        {children}
        <Toaster />
      </body>
    </html>
  );
}
