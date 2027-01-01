import { emailSenderFromEnv, type EmailSender } from "./email";
import { renderEmailHtml } from "./email-layout";
import { appBaseURL } from "./auth/origin";
import { isLocale } from "./locale";
import { earlyAccessCopy } from "./early-access-copy";
import { earlyAccessExpiresAt } from "./auth/early-access";

export async function sendEarlyAccessEmail(application: { email: string; company: string; locale: string; reviewedAt: Date | null }, token: string, senderOverride?: EmailSender) {
  const locale = isLocale(application.locale) ? application.locale : "en";
  const c = earlyAccessCopy[locale];
  const expiresAt = earlyAccessExpiresAt(application);
  if (!expiresAt) throw new Error("Approval date is missing");
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeStyle: "short", timeZone: "UTC" }).format(expiresAt);
  const subject = {
    en: `${application.company}: your Setall application is approved`,
    zh: `${application.company}：你的 Setall 申请已通过`,
    "pt-BR": `${application.company}: sua solicitação da Setall foi aprovada`,
    de: `${application.company}: Ihre Zusage für Setall Early Access`,
  }[locale];
  const instruction = {
    en: `Your application is approved. Activate your account by signing in with ${application.email}. When your first eligible team is created, it receives $200 in shared credits. This approval and link expire on ${date} UTC. Create your team before then; credits already granted do not expire. The link does not sign you in, and only your verified email can use the approval.`,
    zh: `你的内测申请已通过。请使用 ${application.email} 登录并激活账号。首个符合条件的团队创建成功后，团队将获得 200 美元共享额度。此内测资格和链接将于 ${date} UTC 到期。请在此前创建团队；已发放的额度不会过期。此链接不会直接登录账号，只有你的已验证邮箱可以使用此内测资格。`,
    "pt-BR": `Sua solicitação de acesso antecipado foi aprovada. Ative sua conta entrando com ${application.email}. Quando sua primeira equipe elegível for criada, ela receberá US$ 200 em créditos compartilhados. Esta aprovação e o link expiram em ${date} UTC. Crie sua equipe antes disso; os créditos já concedidos não expiram. O link não faz login, e somente seu e-mail verificado pode usar a aprovação.`,
    de: `Sie haben eine Zusage für Early Access erhalten. Aktivieren Sie Ihr Konto durch Anmeldung mit ${application.email}. Sobald Ihr erstes berechtigtes Team erstellt ist, erhält es 200 $ gemeinsames Guthaben. Diese Zusage und der Link laufen am ${date} UTC ab. Erstellen Sie Ihr Team vorher; bereits gewährtes Guthaben verfällt nicht. Der Link meldet Sie nicht an. Nur Ihre bestätigte E-Mail-Adresse kann die Zusage nutzen.`,
  }[locale];
  const baseURL = appBaseURL();
  const sender = senderOverride ?? await emailSenderFromEnv();
  if (!baseURL || !sender) throw new Error("Approval email is not configured");
  const link = `${baseURL.replace(/\/+$/, "")}/welcome/${token}`;
  await sender({ to: application.email, subject, text: `${subject}\n\n${instruction}\n\n${link}`, html: renderEmailHtml({
    locale, subject, title: [subject], paragraphs: [instruction], action: { label: c.continue, url: link }, showLink: true, baseURL,
  }) });
}
