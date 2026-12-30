import { batch, platform, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import type { AccountDeletion, SignInMethods } from "../../../packages/protocol/src/api";
import type { ChatAppsState } from "./chat-apps";
import type { ConnectorsState } from "./connectors";
import { createPictures } from "./files";
import { api, forgetSession, get, isAdmin, me, myTeam, openLink, signInMethods, signOut } from "./session";
import { PAGES } from "./sign-in";
import { Blank, Cta, Face, Field, onOpening, Option, Options, Page, Panel, Trouble, Waiting, type Back } from "./ui";

export type AccountPlace = "tools" | "apps" | "docs" | "computer";

/** What belongs to the member: their tools, the way out, and the end of their account. */
export function AccountPanel(props: { open: boolean; connectors: ConnectorsState; apps: ChatAppsState; onOpen: (place: AccountPlace) => void; onClose: () => void }) {
  const { connectors, apps } = props;
  const deleting = signal(false);
  const legal = signal<SignInMethods["legal"] | null>(null);
  onOpening(() => props.open, () => {
    void connectors.load();
    void apps.load();
    if (!legal()) void signInMethods().then((offer) => legal.set(offer.legal)).catch(() => null);
  });
  const pages = () => PAGES.filter((page) => legal()?.[page]);
  const go = (place: AccountPlace) => { props.onClose(); props.onOpen(place); };
  const tools = () => connectors.mine().map(({ displayName }) => displayName).join(t("common.list")) || t("account.no_tools");
  const chats = () => [
    ...(apps.slack()?.connected ? ["Slack"] : []), ...(apps.teams()?.installed ? ["Microsoft Teams"] : []),
    ...(["telegram", "whatsapp", "imessage"] as const).flatMap((id) => apps.links()[id]?.linked ? [{ telegram: "Telegram", whatsapp: "WhatsApp", imessage: "iMessage" }[id]] : []),
  ].join(t("common.list")) || t("account.no_apps");
  return (
    <>
      <Panel
        open={props.open}
        title={me()?.user?.name || t("account.title")}
        note={myTeam() ? t(isAdmin() ? "account.admin" : "account.member", { team: myTeam()!.name }) : undefined}
        onClose={props.onClose}
      >
        <Options>
          <Option title={t("account.tools")} detail={tools()} action={t("account.manage")} onPress={() => go("tools")} />
          <Option title={t("apps.title")} detail={chats()} action={t("account.manage")} onPress={() => go("apps")} />
          <Option title={t("docs.title")} detail={t("account.docs")} onPress={() => go("docs")} />
          <If when={platform.desktop}><Option title={t("computer.title")} detail={t("computer.about")} onPress={() => go("computer")} /></If>
          <Option title={t("common.sign_out")} detail={t("account.sign_out")} onPress={() => { props.onClose(); void signOut(); }} />
          <Option look="danger" title={t("account.delete")} detail={t("account.delete_about")} onPress={() => { props.onClose(); deleting.set(true); }} />
        </Options>
        {/* Its place is kept until the server has answered, so that no option moves under a finger. */}
        <If when={!legal() || pages().length}>
          <View class="min-h-[52px] flex-row flex-wrap justify-center gap-x-4 px-4 pt-2">
            <Each of={pages()} key="index">
              {(page) => <Text role="link" class="px-1 py-3 text-xs leading-5 text-muted-foreground" onPress={() => openLink(legal()![page()]!)}>{t(`signin.${page()}`)}</Text>}
            </Each>
          </View>
        </If>
      </Panel>
      <DeletePanel open={deleting()} onClose={() => deleting.set(false)} />
    </>
  );
}

/** The member's own page in the settings of a wide window. */
export function AccountPage(props: { back: Back | null }) {
  const pictures = createPictures();
  const deleting = signal(false);
  const name = () => me()?.user?.name || t("account.title");
  const face = () => me()?.user?.image && pictures.at(me()!.user!.image!)?.src;
  const row = "min-h-[70px] flex-row items-center gap-4 px-5 py-3.5";
  const button = "h-9 justify-center rounded-md border border-border bg-card px-3.5 hover:bg-muted active:bg-accent focus-visible:ring-2 focus-visible:ring-link";
  return (
    <Page testID="account" back={props.back} title={t("nav.account")}>
      <View class="mt-6 overflow-hidden rounded-xl border border-border bg-card">
        <View class={row}>
          <Face round name={name()} image={face()} size={40} />
          <View class="shrink flex-1">
            <Text class="text-sm font-medium leading-5 text-foreground">{name()}</Text>
            <If when={myTeam()}>{(team) => <Text class="text-[13px] leading-5 text-muted-foreground">{t(isAdmin() ? "account.admin" : "account.member", { team: team().name })}</Text>}</If>
          </View>
          <Button accessibilityLabel={t("account.on_web")} onPress={() => openLink("/account")} class={button}><Text class="text-sm font-medium text-foreground">{t("account.edit")}</Text></Button>
        </View>
        <View class={`${row} border-t border-border`}>
          <View class="shrink flex-1">
            <Text class="text-sm font-medium leading-5 text-foreground">{t("common.sign_out")}</Text>
            <Text class="text-[13px] leading-5 text-muted-foreground">{t("account.sign_out")}</Text>
          </View>
          <Button onPress={() => void signOut()} class={button}><Text class="text-sm font-medium text-foreground">{t("common.sign_out")}</Text></Button>
        </View>
        <View class={`${row} border-t border-border`}>
          <View class="shrink flex-1">
            <Text class="text-sm font-medium leading-5 text-foreground">{t("account.delete")}</Text>
            <Text class="text-[13px] leading-5 text-muted-foreground">{t("account.delete_about")}</Text>
          </View>
          <Button onPress={() => deleting.set(true)} class={button}><Text class="text-sm font-medium text-destructive">{t("account.delete")}</Text></Button>
        </View>
      </View>
      <DeletePanel open={deleting()} onClose={() => deleting.set(false)} />
    </Page>
  );
}

const names = (teams: { name: string }[]) => teams.map(({ name }) => name).join(t("common.list"));

/** Deletes the account after the server has checked that it is them. */
function DeletePanel(props: { open: boolean; onClose: () => void }) {
  const plan = signal<AccountDeletion | null>(null);
  const failed = signal(false);
  const proof = signal("");
  const sent = signal(false);
  const busy = signal(false);
  /** `wait`: too many tries in a short time. */
  const refused = signal<"code" | "wait" | "failed" | null>(null);

  async function load() {
    batch(() => { plan.set(null); failed.set(false); proof.set(""); sent.set(false); refused.set(null); });
    const next = await get<AccountDeletion>("/api/me/deletion-preview").catch(() => null);
    if (next) plan.set(next);
    else failed.set(true);
  }
  onOpening(() => props.open, () => void load());

  const byCode = () => plan()?.verificationMode === "email_otp";
  const byPassword = () => plan()?.verificationMode === "password";
  const blocked = () => {
    const now = plan();
    if (now?.blockedOrgs.length) return t("account.blocked_admin", { teams: names(now.blockedOrgs) });
    if (now?.billingBlockedOrgs.length) return t("account.blocked_billing", { teams: names(now.billingBlockedOrgs) });
    // Without an email or a password, only a recent sign-in shows that it is them.
    return now && !byCode() && !byPassword() && !now.sessionFresh ? t("account.sign_in_again") : null;
  };

  async function run(act: () => Promise<ReturnType<typeof refused>>) {
    if (busy()) return;
    batch(() => { busy.set(true); refused.set(null); });
    const result = await act().catch(() => "failed" as const);
    batch(() => { busy.set(false); refused.set(result); });
    if (result) Haptics.notification("error");
  }

  const sendCode = () => run(async () => {
    const response = await api("/api/me/deletion-code", { method: "POST", body: { scope: "account" } });
    if (!response.ok) return response.status === 429 ? "wait" : "failed";
    sent.set(true);
    return null;
  });

  const remove = () => run(async () => {
    const said = proof().trim();
    const response = await api("/api/me", {
      method: "DELETE",
      body: { acknowledgeOrgsToDelete: plan()!.orgsToDelete.map(({ id }) => id), ...(byCode() ? { code: said } : byPassword() ? { password: proof() } : { confirmText: "DELETE" }) },
    });
    if (response.ok) {
      props.onClose();
      await forgetSession(true);
      return null;
    }
    if (response.status === 429) return "wait";
    const { error } = await response.json().catch(() => ({ error: "" })) as { error: string };
    if (/code|password|attempts/.test(error)) return "code";
    // Something about the account changed meanwhile, so what would go is asked again.
    if (response.status === 409) await load();
    return "failed";
  });

  return (
    <Panel open={props.open} title={t("account.delete")} onClose={props.onClose}>
      <If when={plan()} else={<If when={failed()} else={<Waiting class="px-6 py-4" />}><Blank text={t("common.load_failed")} onRetry={() => void load()} /></If>}>
        {(now) => (
          <View class="gap-4 px-6 pt-3">
            <Text class="text-pretty text-base leading-6 text-foreground">{blocked() ?? t("account.erases")}</Text>
            <If when={!blocked() && now().orgsToDelete.length}><Text class="text-pretty text-base font-semibold leading-6 text-foreground">{t("account.erases_teams", { teams: names(now().orgsToDelete) })}</Text></If>
            <If when={!blocked() && (byPassword() || byCode() && sent())}>
              <Field label={t(byPassword() ? "account.password" : "account.code")} secret={byPassword()} value={proof()} onChange={proof.set} disabled={busy()} />
            </If>
            <Trouble text={refused() && t(refused() === "code" ? byPassword() ? "account.wrong_password" : "account.wrong_code" : refused() === "wait" ? "account.wait" : "connectors.fault_failed")} />
          </View>
        )}
      </If>
      <If when={plan()}>
        <View class="gap-2 px-4 pt-5">
          <If
            when={blocked()}
            else={
              <If
                when={byCode() && !sent()}
                else={
                  <>
                    <Cta look="danger" label={t("account.delete_now")} disabled={busy() || (byCode() || byPassword()) && !proof().trim()} onPress={() => void remove()} />
                    <If when={byCode()}><Cta look="plain" label={t("account.send_again")} disabled={busy()} onPress={() => void sendCode()} /></If>
                  </>
                }
              >
                <Cta label={t("account.send_code")} disabled={busy()} onPress={() => void sendCode()} />
              </If>
            }
          >
            <If when={plan()?.canDelete} else={<Cta label={t("account.on_web")} onPress={() => openLink("/account")} />}>
              <Cta label={t("common.sign_out")} onPress={() => { props.onClose(); void signOut(); }} />
            </If>
          </If>
        </View>
      </If>
    </Panel>
  );
}
