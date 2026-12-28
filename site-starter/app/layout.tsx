import "./globals.css";

export const generateMetadata = () => ({ title: process.env.WAKA_SITE_TITLE });

export default function Layout({ children }: { children: React.ReactNode }) {
  const preview = process.env.WAKA_SITE_PREVIEW === "1";
  return (
    <html lang="en">
      <body>
        {preview ? (
          <div role="status" className="sticky top-0 z-50 border-b border-amber-300 bg-amber-50 px-4 py-2 text-center text-xs font-medium text-amber-950">
            Preview — changes are not live yet. Uses a separate preview database; do not enter real data here.
          </div>
        ) : null}
        {children}
      </body>
    </html>
  );
}
