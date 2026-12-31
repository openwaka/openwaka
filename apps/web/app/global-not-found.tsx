import type { Metadata } from "next";
import { NotFoundView } from "@/components/not-found-view";
import { ROOT_METADATA } from "@/components/html-document";
import { RootDocument } from "@/components/root-document";
import { STATUS_ACTION_CLASS } from "@/components/status-page";
import { buttonVariants } from "@/components/ui/button";

export const metadata: Metadata = { ...ROOT_METADATA, title: "404 · Setall", robots: { index: false, follow: false } };

/**
 * Any address no route matches (there are several root layouts, so there is no single layout to put a not-found
 * page in).
 * NotFoundView selects the locale. Keep the client component small by omitting the workbench dictionary
 * (lib/i18n.tsx), auth client and toasts. Compute button styles on the server.
 */
export default function GlobalNotFound() {
  return (
    <RootDocument metaPixel={false}>
      <NotFoundView
        buttonClassName={buttonVariants({ className: STATUS_ACTION_CLASS })}
        secondaryButtonClassName={buttonVariants({ variant: "outline", className: STATUS_ACTION_CLASS })}
      />
    </RootDocument>
  );
}
