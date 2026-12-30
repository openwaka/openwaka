import { headers } from "next/headers";
import { Suspense } from "react";
import site from "../language.json";
import { signInLanguage } from "./copy";
import { SignInForm } from "./form";

export default async function SignIn() {
  const lang = signInLanguage(site.language, (await headers()).get("accept-language"));
  return <Suspense><SignInForm site={process.env.WAKA_SITE_TITLE} lang={lang} /></Suspense>;
}
