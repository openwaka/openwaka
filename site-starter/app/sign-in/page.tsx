import { headers } from "next/headers";
import { Suspense } from "react";
import { copy } from "./copy";
import { SignInForm } from "./form";

export default async function SignIn() {
  const accepted = (await headers()).get("accept-language")?.split(",").map(tag => tag.trim().slice(0, 2).toLowerCase()) ?? [];
  const lang = accepted.find((tag): tag is keyof typeof copy => Object.hasOwn(copy, tag)) ?? "en";
  return <Suspense><SignInForm site={process.env.WAKA_SITE_TITLE} lang={lang} /></Suspense>;
}
