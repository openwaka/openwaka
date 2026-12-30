import { cleanup, effect, lifecycle, platform, signal, Storage, Text, View } from "nsh";
import { Button, Dialog, Switch } from "nsh/base";
import { Application, isAvailable, titleBar, Tray, Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { checkForUpdate, downloadUpdate, installAndRestart } from "nsh/updater";

import trayIcon from "../assets/tray.svg";
import { asksToNotify, loadNotifications, notifies, permission, setNotifies } from "./notify";
import { divided, Mark, Page, Trouble, updateReady, wide, type Back } from "./ui";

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

/** Says that a newer version waits, at the top of the window, or under the title bar of a wide one. */
export function UpdateBar() {
  const failed = signal(false);
  return (
    <View testID="update-bar" desktop={{ windowDrag: true }} class="min-h-11 flex-row items-center gap-3 bg-pale/60 py-1.5" style={wide() ? { paddingLeft: 16, paddingRight: 8 } : { paddingLeft: titleBar().left + 16, paddingRight: Math.max(titleBar().right, 8) }}>
      <Text accessibilityLiveRegion="polite" class="shrink flex-1 text-sm leading-5 text-foreground">{t(failed() ? "computer.update_failed" : "computer.update")}</Text>
      <Button onPress={() => { failed.set(false); void installAndRestart().catch(() => failed.set(true)); }} class="min-h-8 justify-center rounded-md bg-primary px-3 active:bg-primary-deep focus-visible:ring-2 focus-visible:ring-link">
        <Text class="text-sm font-medium text-primary-foreground">{t("computer.restart")}</Text>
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
      class="m-auto w-[420px] max-w-[92%]"
      backdropClass="bg-black/40"
    >
      <View class="w-full items-center rounded-2xl bg-card p-7">
        <Mark size={56} round />
        <Text role="header" class="pt-6 text-pretty text-center text-[22px] font-semibold leading-7 text-foreground">{t("computer.ask")}</Text>
        <Text class="pb-[22px] pt-1.5 text-pretty text-center text-[15px] leading-[22px] text-muted-foreground">{t("computer.ask_about")}</Text>
        <View class="w-full gap-2">
          <Button onPress={() => void setNotifies(true)} class="h-11 items-center justify-center rounded-md bg-primary active:bg-primary-deep focus-visible:ring-2 focus-visible:ring-link"><Text class="text-[15px] font-medium text-primary-foreground">{t("computer.turn_on")}</Text></Button>
          <Button onPress={() => void setNotifies(false)} class="h-11 items-center justify-center rounded-md hover:bg-muted active:opacity-60 focus-visible:ring-2 focus-visible:ring-link"><Text class="text-[15px] font-medium text-link">{t("computer.not_now")}</Text></Button>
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
      class={`min-h-[69px] flex-row-reverse items-center gap-4 px-5 py-3.5 focus-visible:ring-2 focus-visible:ring-link ${props.class ?? ""}`}
      trackClass="h-[22px] w-[38px] justify-center rounded-full bg-muted-foreground/40 px-0.5 transition-colors duration-200 checked:bg-primary disabled:opacity-40"
      thumbClass="h-[18px] w-[18px] rounded-full bg-white shadow-sm shadow-black/25 transition-transform duration-200 checked:translate-x-4 motion-reduce:transition-none"
    >
      <View class="shrink flex-1">
        <Text class="text-sm font-medium leading-5 text-foreground">{props.title}</Text>
        <Text class="text-[13px] leading-5 text-muted-foreground">{props.about}</Text>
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
      <View class="mt-7 overflow-hidden rounded-xl border border-border bg-card">
        <Setting title={t("computer.notify")} about={t(permission() === "denied" ? "computer.notify_denied" : "computer.notify_about")} on={notifies()} disabled={permission() === "unavailable"} onChange={(on) => void setNotifies(on)} />
        <Setting class={divided(1)} title={t(WINDOWS ? "computer.login_windows" : "computer.login")} about={t("computer.login_about")} on={atLogin()} onChange={(on) => void openAtLogin(on)} />
        <Setting class={divided(1)} title={t("computer.stays")} about={t(WINDOWS ? "computer.stays_about_windows" : "computer.stays_about")} on={stays()} onChange={keep} />
      </View>
      <Trouble class="pt-3" text={failed() && t("common.save_failed")} />
    </Page>
  );
}
