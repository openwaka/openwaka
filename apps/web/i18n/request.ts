import { hasLocale } from "next-intl";
import { getRequestConfig } from "next-intl/server";
import { notFound } from "next/navigation";
import * as rootParams from "next/root-params";
import { routing } from "./routing";
import { earlyAccessMessages } from "@/components/landing/early-access-messages";

/** The public pages' language comes from their root segment (`app/(landing)/[locale]`), read with next/root-params. */
export default getRequestConfig(async ({ locale }) => {
  if (!locale) {
    const param = await rootParams.locale();
    if (!hasLocale(routing.locales, param)) notFound();
    locale = param;
  }
  return { locale, messages: earlyAccessMessages((await import(`../messages/${locale}.json`)).default, locale) };
});
