import { cleanup, effect, lifecycle, platform, signal, Storage, Text, View } from "nsh";
import { Button, Dialog, Switch } from "nsh/base";
import { Application, isAvailable, titleBar, Tray, Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { checkForUpdate, downloadUpdate, installAndRestart } from "nsh/updater";

import trayIcon from "../assets/tray.svg";
import { asksToNotify, loadNotifications, notifies, permission, setNotifies } from "./notify";
import { Card, Cta, divided, Mark, Page, Trouble, updateReady, type Back } from "./ui";

const STAYS = "stays";
const UPDATE_MS = 6 * 60 * 60_000;
const WINDOWS = platform.os === "windows";

/** Closing the window only hides it, so that Waka can still tell the person what waits for them. */
export const stays = signal(true);
const atLogin = signal(false);

const main = () => Window.get("main");
export const showWindow = () => main()?.focus();
export const hideWindow = () => main()?.hide();

/** What a desktop app does besides its window: its icon in the menu bar or the notification area, notifications and new versions. */
export function startOnComputer() {
  loadNotifications();
  if (!isAvailable) return;
  void Storage.getItem(STAYS).then((kept) => stays.set(kept !== "no"));
  // The person can change it in the system's settings.
  effect(() => { lifecycle(); void Application.launchAtLogin().then(atLogin.set); });
  Application.setQuitMode("lastWindowClosed");
  Application.on("reopen", showWindow);
  effect(() => Tray.set(stays() ? {
    // Windows shows the app's own icon there, and a Mac the eyes alone.
    icon: platform.os === "macos" ? trayIcon : undefined, onClick: showWindow, menu: [{ label: t("computer.open"), onSelect: showWindow }, { role: "quit" }],
  } : null));
  void loadUpdate();
  const timer = setInterval(() => void loadUpdate(), UPDATE_MS);
  cleanup(() => clearInterval(timer));
}

/** Downloads a newer version while the person works. It waits for them to restart. */
async function loadUpdate() {
  if (updateReady()) return;
  const update = await checkForUpdate().catch(() => null);
  if (!update?.canInstall) return;
  await downloadUpdate().then(() => updateReady.set(true)).catch(() => null);
}

/** Says that a newer version waits, at the top of the window. */
export function UpdateBar() {
  const failed = signal(false);
  return (
    <View desktop={{ windowDrag: true }} class="min-h-11 flex-row items-center gap-3 bg-pale py-1.5" style={{ paddingLeft: titleBar().left + 16, paddingRight: Math.max(titleBar().right, 8) }}>
      <Text accessibilityLiveRegion="polite" class="shrink flex-1 text-[15px] leading-5 text-foreground">{t(failed() ? "computer.update_failed" : "computer.update")}</Text>
      <Button onPress={() => { failed.set(false); void installAndRestart().catch(() => failed.set(true)); }} class="min-h-8 justify-center rounded-[10px] bg-primary px-3.5 active:bg-primary-deep focus-visible:ring-2 focus-visible:ring-link">
        <Text class="text-sm font-semibold text-primary-foreground">{t("computer.restart")}</Text>
      </Button>
    </View>
  );
}

/** Asks once whether Waka may notify them here, when they have reached the home page. */
export function NotifyPanel(props: { ready: boolean }) {
  return (
    <Dialog
      open={props.ready && asksToNotify()}
      onOpenChange={({ open }) => { if (!open) void setNotifies(false); }}
      animation="fade"
      accessibilityLabel={t("computer.ask")}
      class="m-auto w-[400px] max-w-[92%]"
      backdropClass="bg-black/40"
    >
      <View class="w-full items-center rounded-[28px] bg-card px-6 pb-4 pt-8">
        <Mark size={56} round />
        <Text role="header" class="pt-4 text-pretty text-center text-[21px] font-bold leading-7 text-foreground">{t("computer.ask")}</Text>
        <Text class="pb-5 pt-1.5 text-pretty text-center text-[15px] leading-[22px] text-muted-foreground">{t("computer.ask_about")}</Text>
        <View class="w-full gap-1.5">
          <Cta label={t("computer.turn_on")} onPress={() => void setNotifies(true)} />
          <Cta look="plain" label={t("computer.not_now")} onPress={() => void setNotifies(false)} />
        </View>
      </View>
    </Dialog>
  );
}

/** One thing the person can turn on or off. */
function Setting(props: { title: string; about: string; on: boolean; disabled?: boolean; class?: string; onChange: (on: boolean) => void }) {
  return (
    <Switch
      checked={props.on}
      disabled={props.disabled}
      onChange={({ checked }) => props.onChange(checked)}
      class={`min-h-[66px] flex-row-reverse items-center gap-4 px-4 py-2.5 hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-link ${props.class ?? ""}`}
      trackClass="h-[26px] w-11 justify-center rounded-full bg-muted-foreground/40 px-[3px] transition-colors duration-200 checked:bg-primary disabled:opacity-40"
      thumbClass="h-5 w-5 rounded-full bg-white shadow-sm shadow-black/25 transition-transform duration-200 checked:translate-x-[18px] motion-reduce:transition-none"
    >
      <View class="shrink flex-1">
        <Text class="text-base font-semibold leading-[22px] text-foreground">{props.title}</Text>
        <Text class="text-sm leading-5 text-muted-foreground">{props.about}</Text>
      </View>
    </Switch>
  );
}

/** What Waka may do on this computer. */
export function ComputerPage(props: { back: Back | null }) {
  const failed = signal(false);
  async function openAtLogin(on: boolean) {
    await Application.setLaunchAtLogin(on).catch(() => null);
    atLogin.set(await Application.launchAtLogin());
    failed.set(atLogin() !== on);
  }
  const keep = (on: boolean) => { stays.set(on); void Storage.setItem(STAYS, on ? "yes" : "no"); };
  return (
    <Page testID="computer" back={props.back} title={t("computer.title")}>
      <Card class="mt-5">
        <Setting title={t("computer.notify")} about={t(permission() === "denied" ? "computer.notify_denied" : "computer.notify_about")} on={notifies()} disabled={permission() === "unavailable"} onChange={(on) => void setNotifies(on)} />
        <Setting class={divided(1)} title={t(WINDOWS ? "computer.login_windows" : "computer.login")} about={t("computer.login_about")} on={atLogin()} onChange={(on) => void openAtLogin(on)} />
        <Setting class={divided(1)} title={t("computer.stays")} about={t(WINDOWS ? "computer.stays_about_windows" : "computer.stays_about")} on={stays()} onChange={keep} />
      </Card>
      <Trouble class="pt-3" text={failed() && t("common.save_failed")} />
    </Page>
  );
}
