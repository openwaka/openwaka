"use client";

import { PageHeader } from "@/components/page-header";
import { useLocale } from "@/lib/i18n";

export default function MissingRequest() {
  const { t } = useLocale();
  return <PageHeader title={t("requestMissing")} />;
}
