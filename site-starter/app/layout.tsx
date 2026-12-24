import "./globals.css";

export const generateMetadata = () => ({ title: process.env.WAKA_SITE_TITLE });

export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
