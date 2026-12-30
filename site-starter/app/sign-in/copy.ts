const en = {
  signIn: "Sign in", intro: "We will email you a sign-in code.", sent: "Enter the code we sent to", code: "Code", email: "Email",
  send: "Email me a code", wait: "One moment…", other: "Use another email",
  denied: "This email has not been invited. Ask your contact for an invite, or try another email.",
  badCode: "That code is wrong or has expired.", notSent: "We could not send a code. Try again in a minute.",
};

export const copy: Record<"en" | "zh" | "pt" | "de", typeof en> = {
  en,
  zh: {
    signIn: "登录", intro: "我们会把登录验证码发到你的邮箱。", sent: "请输入验证码，已发送至", code: "验证码", email: "邮箱",
    send: "发送验证码", wait: "请稍候…", other: "换一个邮箱",
    denied: "这个邮箱还没有受到邀请。请联系你的对接人开通，或换一个邮箱。",
    badCode: "验证码错误或已过期。", notSent: "验证码发送失败，请一分钟后再试。",
  },
  pt: {
    signIn: "Entrar", intro: "Enviaremos um código de acesso por e-mail.", sent: "Digite o código enviado para", code: "Código", email: "E-mail",
    send: "Receber código", wait: "Um momento…", other: "Usar outro e-mail",
    denied: "Este e-mail não foi convidado. Peça um convite ao seu contato ou tente outro e-mail.",
    badCode: "O código está incorreto ou expirou.", notSent: "Não foi possível enviar o código. Tente novamente em um minuto.",
  },
  de: {
    signIn: "Anmelden", intro: "Wir senden Ihnen einen Anmeldecode per E-Mail.", sent: "Geben Sie den Code ein. Gesendet an", code: "Code", email: "E-Mail",
    send: "Code senden", wait: "Einen Moment…", other: "Andere E-Mail verwenden",
    denied: "Diese E-Mail wurde nicht eingeladen. Bitten Sie Ihren Kontakt um eine Einladung oder verwenden Sie eine andere E-Mail.",
    badCode: "Der Code ist falsch oder abgelaufen.", notSent: "Der Code konnte nicht gesendet werden. Versuchen Sie es in einer Minute erneut.",
  },
};

export function signInLanguage(language: unknown, accepted: string | null) {
  for (const tag of [language, ...(accepted?.split(",") ?? [])]) {
    if (typeof tag !== "string") continue;
    const code = tag.trim().split(/[-;]/)[0].toLowerCase();
    if (Object.hasOwn(copy, code)) return code as keyof typeof copy;
  }
  return "en";
}
