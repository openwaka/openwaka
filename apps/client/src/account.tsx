import { batch, Image, platform, Scroll, signal, Text, View, windowSize, type ImageAsset, type JSX } from "nsh";
import { Button as Press } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";
import { Button } from "nsh-ui";

import type { AccountDeletion, SignInMethods } from "../../../packages/protocol/src/api";
import type { ChatAppsState } from "./chat-apps";
import type { ConnectorsState } from "./connectors";
import { createPictures } from "./files";
import { api, forgetSession, get, isAdmin, me, myTeam, openLink, signInMethods, signOut } from "./session";
import { has, placeName, PLACES, type Place } from "./sidebar";
import { PAGES } from "./sign-in";
import { Blank, Card, Cta, dense, divided, Face, Field, Icon, onOpening, Option, Options, Page, Panel, panelHeight, RIPPLE, Trouble, Waiting, type Back } from "./ui";

export type AccountPlace = "activity" | "goals" | "tasks" | "tools" | "apps" | "docs" | "skills" | "computer";

/** The operator's terms and privacy policy, as far as the server has them. */
function createLegal() {
  const links = signal<SignInMethods["legal"] | null>(null);
  return { links, load: () => { if (!links()) void signInMethods().then(({ legal }) => links.set(legal)).catch(() => null); } };
}

/** Their place is kept until the server has answered, so that nothing above them moves under a finger. */
const LegalLinks = (props: { legal: ReturnType<typeof createLegal>; class: string }) => {
  const { links } = props.legal;
  const pages = () => PAGES.filter((page) => links()?.[page]);
  return (
    <If when={!links() || pages().length}>
      <View class={`min-h-[52px] flex-row flex-wrap gap-x-4 ${props.class}`}>
        <Each of={pages()} key="index">
          {(page) => <Text role="link" class="px-1 py-3 text-xs leading-5 text-muted-foreground hover:text-foreground" onPress={() => openLink(links()![page()]!)}>{t(`signin.${page()}`)}</Text>}
        </Each>
      </View>
    </If>
  );
};

/** Rows of a phone's panel that belong together. */
const Group = (props: { children: JSX.Element }) => <View class="overflow-hidden rounded-[20px] bg-muted">{props.children}</View>;

/** A page that the panel leads to, with what is there for the member. */
const PlaceRow = (props: { icon: ImageAsset; title: string; detail?: string; calls?: boolean; index: number; onPress: () => void }) => (
  <Press onPress={props.onPress} android={RIPPLE} class={`min-h-[52px] flex-row items-center gap-3 px-4 py-2 active:bg-accent focus-visible:ring-2 focus-visible:ring-link ${props.index ? "border-t border-border" : ""}`}>
    <Image src={props.icon} class="tint-foreground" style={{ width: 20, height: 20 }} />
    <Text class="flex-1 text-base font-medium leading-[22px] text-foreground">{props.title}</Text>
    <If when={props.detail}><Text class={`max-w-[50%] shrink truncate text-[15px] leading-5 ${props.calls ? "font-medium text-warning" : "text-muted-foreground"}`}>{props.detail}</Text></If>
    <Icon name="chevronRight" size={18} class="tint-muted-foreground" />
  </Press>
);

/** One of the ways out, with what it does. */
const WayOut = (props: { title: string; about: string; danger?: boolean; index: number; onPress: () => void }) => (
  <Press onPress={props.onPress} android={RIPPLE} class={`min-h-[60px] justify-center px-4 py-2 active:bg-accent focus-visible:ring-2 focus-visible:ring-link ${props.index ? "border-t border-border" : ""}`}>
    <Text class={`text-base font-medium leading-[22px] ${props.danger ? "text-destructive" : "text-foreground"}`}>{props.title}</Text>
    <Text class="text-sm leading-5 text-muted-foreground">{props.about}</Text>
  </Press>
);

/** Where a phone leads to the pages that a wide window has in its sidebar, and what belongs to the member: the way out, and the end of their account. */
export function AccountPanel(props: { open: boolean; connectors: ConnectorsState; apps: ChatAppsState; counts: Partial<Record<Place, number>>; onOpen: (place: AccountPlace) => void; onClose: () => void }) {
  const { connectors, apps } = props;
  const deleting = signal(false);
  const legal = createLegal();
  onOpening(() => props.open, () => { void connectors.load(); void apps.load(); legal.load(); });
  const go = (place: AccountPlace) => { props.onClose(); props.onOpen(place); };
  const leave = () => { props.onClose(); void signOut(); };
  const end = () => { props.onClose(); deleting.set(true); };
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
        <If
          when={dense()}
          else={
            <Scroll testID="account-panel" contentClass="gap-3 px-4 pb-1 pt-4" style={{ maxHeight: windowSize().height - 220 }} fadingEdgeLength={28}>
              <Group>
                <Each of={PLACES.filter(({ name }) => name !== "chat" && has(name))} key={({ name }) => name}>
                  {(place, index) => {
                    const name = place().name as Exclude<Place, "chat">;
                    const waiting = () => props.counts[name];
                    return (
                      <PlaceRow
                        index={index()} icon={place().icon} title={name === "tools" ? t("account.tools") : placeName(name)} calls={Boolean(waiting())}
                        detail={name === "tools" ? tools() : name === "apps" ? chats() : waiting() ? t("nav.waiting", { count: waiting()! }) : undefined}
                        onPress={() => go(name)}
                      />
                    );
                  }}
                </Each>
              </Group>
              <Group>
                <WayOut index={0} title={t("common.sign_out")} about={t("account.sign_out")} onPress={leave} />
                <WayOut index={1} danger title={t("account.delete")} about={t("account.delete_about")} onPress={end} />
              </Group>
              <LegalLinks legal={legal} class="justify-center" />
            </Scroll>
          }
        >
          <Scroll contentClass="pb-1" style={{ maxHeight: panelHeight() }}>
            <Options>
              {/* Two in a row, so that the way out stays in sight. */}
              <View class="flex-row flex-wrap gap-2.5">
                <Each of={(["activity", "goals", "tasks", "docs", "skills"] as const).filter(has)} key={(place) => place}>
                  {(place) => <View class="grow basis-[45%]"><Option title={placeName(place())} detail={props.counts[place()] ? t("nav.waiting", { count: props.counts[place()]! }) : undefined} onPress={() => go(place())} /></View>}
                </Each>
              </View>
              <Option title={t("account.tools")} detail={tools()} action={t("account.manage")} onPress={() => go("tools")} />
              <Option title={t("apps.title")} detail={chats()} action={t("account.manage")} onPress={() => go("apps")} />
              <If when={platform.desktop}><Option title={t("computer.title")} detail={t("computer.about")} onPress={() => go("computer")} /></If>
              <Option title={t("common.sign_out")} detail={t("account.sign_out")} onPress={leave} />
              <Option look="danger" title={t("account.delete")} detail={t("account.delete_about")} onPress={end} />
            </Options>
            <LegalLinks legal={legal} class="justify-center px-4 pt-2" />
          </Scroll>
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
  const legal = createLegal();
  legal.load();
  const name = () => me()?.user?.name || t("account.title");
  const face = () => me()?.user?.image && pictures.at(me()!.user!.image!)?.src;
  const row = (index: number, title: string, about: string | undefined, action: JSX.Element, lead?: JSX.Element) => (
    <View class={`flex-row items-center gap-4 px-5 py-3.5 ${divided(index)}`}>
      {lead}
      <View class="shrink flex-1 gap-0.5">
        <Text class="text-sm font-medium leading-5 text-foreground">{title}</Text>
        <If when={about}><Text class="text-[13px] leading-5 text-muted-foreground">{about}</Text></If>
      </View>
      {action}
    </View>
  );
  return (
    <Page testID="account" back={props.back} title={t("nav.account")}>
      <Card class="mt-6">
        {row(0, name(), myTeam() ? t(isAdmin() ? "account.admin" : "account.member", { team: myTeam()!.name }) : undefined,
          <Button variant="outline" size="sm" accessibilityLabel={t("account.on_web")} onPress={() => openLink("/account")}>{t("account.edit")}</Button>, <Face round name={name()} image={face()} size={36} />)}
        {row(1, t("common.sign_out"), t("account.sign_out"), <Button variant="outline" size="sm" onPress={() => void signOut()}>{t("common.sign_out")}</Button>)}
        {row(2, t("account.delete"), t("account.delete_about"), <Button variant="outline" size="sm" labelClass="text-destructive" onPress={() => deleting.set(true)}>{t("account.delete")}</Button>)}
      </Card>
      <LegalLinks legal={legal} class="pt-1" />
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
            <Text class={`text-pretty text-foreground ${dense() ? "text-sm" : "text-base leading-6"}`}>{blocked() ?? t("account.erases")}</Text>
            <If when={!blocked() && now().orgsToDelete.length}><Text class={`text-pretty font-semibold text-foreground ${dense() ? "text-sm" : "text-base leading-6"}`}>{t("account.erases_teams", { teams: names(now().orgsToDelete) })}</Text></If>
            <If when={!blocked() && (byPassword() || byCode() && sent())}>
              <Field label={t(byPassword() ? "account.password" : "account.code")} secret={byPassword()} value={proof()} onChange={proof.set} disabled={busy()} />
            </If>
            <Trouble text={refused() && t(refused() === "code" ? byPassword() ? "account.wrong_password" : "account.wrong_code" : refused() === "wait" ? "account.wait" : "connectors.fault_failed")} />
          </View>
        )}
      </If>
      <If when={plan()}>
        <View class={dense() ? "flex-row-reverse gap-2 px-6 pt-5" : "gap-2 px-4 pt-5"}>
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
