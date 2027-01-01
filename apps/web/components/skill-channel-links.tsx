"use client";

import * as React from "react";
import { Popover } from "@base-ui/react/popover";
import { ArrowUpRight, Copy } from "lucide-react";
import { toast } from "sonner";

import { ChannelLogo } from "@/components/brand-icons";
import { Button, buttonVariants } from "@/components/ui/button";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { useLocale } from "@/lib/i18n";
import { skillChannelHref, slackSkillText, type ConnectedSkillChannel } from "@/lib/skill-showcase";
import { useCopy } from "@/lib/use-copy";

const CHANNEL_USE_KEY: Record<ConnectedSkillChannel["id"], "skillsUseInWhatsapp" | "skillsUseInTelegram" | "skillsUseInSlack"> = {
  whatsapp: "skillsUseInWhatsapp",
  telegram: "skillsUseInTelegram",
  slack: "skillsUseInSlack",
};

type Props = {
  channels: readonly ConnectedSkillChannel[];
  name: string;
  prompt?: string;
  source: "managed" | "team" | "plugin";
  orgId?: string;
  /** A skill card shows only the logos, the detail page names each app. */
  origin: "skill_card" | "skill_detail";
};

/** One control per connected chat app. WhatsApp and Telegram open with the request typed in; a Slack link cannot carry it. */
export function SkillChannelLinks({ channels, name, prompt, source, origin, orgId }: Props) {
  const { t } = useLocale();
  const iconOnly = origin === "skill_card";
  const track = () => source === "plugin"
    ? trackProductEvent("waka_plugin_link_clicked", { org_id: orgId, destination: "chat" })
    : trackProductEvent("waka_skill_selected", { origin, source_kind: source });
  return channels.map((channel) => {
    const label = t(CHANNEL_USE_KEY[channel.id]);
    const look = {
      "aria-label": label,
      title: iconOnly ? label : undefined,
      className: buttonVariants({ variant: "outline", size: iconOnly ? "icon-sm" : "sm" }),
    };
    const content = (
      <>
        <ChannelLogo id={channel.id} className="size-3.5 shrink-0" />
        {iconOnly ? null : label}
        {iconOnly || channel.id === "slack" ? null : <ArrowUpRight className="size-3.5 shrink-0 opacity-70" aria-hidden />}
      </>
    );
    return channel.id === "slack" ? (
      <SlackSkillPopover key={channel.id} openUrl={channel.openUrl} text={slackSkillText(name, prompt)} title={label} onOpenSlack={track}
        trigger={<Popover.Trigger {...look}>{content}</Popover.Trigger>} />
    ) : (
      <a key={channel.id} {...look} onClick={track} href={skillChannelHref(channel, name, prompt)} target="_blank" rel="noopener noreferrer">
        {content}
      </a>
    );
  });
}

function SlackSkillPopover({ openUrl, text, title, trigger, onOpenSlack }: {
  openUrl: string; text: string; title: string; trigger: React.ReactElement; onOpenSlack(): void;
}) {
  const { t } = useLocale();
  const { copy } = useCopy();
  const [open, setOpen] = React.useState(false);
  const [showLink, setShowLink] = React.useState(false);
  async function copyAndOpen() {
    // Copy first: the browser refuses once the new tab has the focus.
    if (!(await copy(text, "slack"))) {
      toast.error(t("chatCopyFailed"));
      setShowLink(true);
      return;
    }
    // Safari can block a tab opened after the wait. `noopener` would hide that, so the opener is dropped by hand.
    const tab = window.open(openUrl, "_blank");
    if (!tab) {
      setShowLink(true);
      return;
    }
    tab.opener = null;
    onOpenSlack();
    setOpen(false);
  }
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      {trigger}
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={4} collisionPadding={16} className="isolate z-50 outline-none">
          <Popover.Popup className="flex w-80 max-w-(--available-width) flex-col gap-3 rounded-lg bg-popover p-4 text-popover-foreground shadow-overlay ring-1 ring-foreground/10 outline-none">
            <Popover.Title className="text-sm font-medium">{title}</Popover.Title>
            <p className="rounded-md border border-border bg-muted px-3 py-2 font-mono text-xs leading-relaxed [overflow-wrap:anywhere] select-all">{text}</p>
            <Popover.Description className="text-xs text-muted-foreground">{t("skillsSlackPaste")}</Popover.Description>
            <Button size="sm" onClick={() => void copyAndOpen()}>
              <Copy className="size-3.5" aria-hidden />
              {t("skillsCopyOpenSlack")}
            </Button>
            {showLink ? (
              <a href={openUrl} target="_blank" rel="noopener noreferrer" onClick={onOpenSlack} className={buttonVariants({ variant: "outline", size: "sm" })}>
                {t("goalsOpenSlack")}
              </a>
            ) : null}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
