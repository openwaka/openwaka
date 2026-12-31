import { colorScheme, Image, signal, Text, View, type ImageAsset } from "nsh";

import clickup from "../assets/logos/clickup.svg";
import figma from "../assets/logos/figma.svg";
import github from "../assets/logos/github.svg";
import gmail from "../assets/logos/gmail.svg";
import googleAds from "../assets/logos/google-ads.svg";
import googleAnalytics from "../assets/logos/google-analytics.svg";
import googleCalendar from "../assets/logos/google-calendar.svg";
import hubspot from "../assets/logos/hubspot.svg";
import linear from "../assets/logos/linear.svg";
import outlook from "../assets/logos/outlook.png";
import posthog from "../assets/logos/posthog.svg";
import salesforce from "../assets/logos/salesforce.svg";
import shopify from "../assets/logos/shopify.svg";
import imessage from "../assets/imessage.svg";
import slack from "../assets/slack.svg";
import teams from "../assets/teams.svg";
import telegram from "../assets/telegram.svg";
import whatsapp from "../assets/whatsapp.svg";
import { Icon, Tile } from "./ui";

/** The logos the app brings along, by the connector service's or the chat app's ID. They show at once, and offline. */
const LOGOS: Record<string, ImageAsset> = {
  clickup, figma, github, gmail, hubspot, linear, posthog, salesforce, shopify, outlook, slack, teams, telegram, whatsapp, imessage,
  googleads: googleAds, google_analytics: googleAnalytics, googlecalendar: googleCalendar, outlook_calendar: outlook,
};

type LogoProps = { service: string; size: number; url?: string | null; name?: string; bare?: boolean };

function Picture(props: LogoProps) {
  const loaded = signal<string | null>(null);
  const box = () => ({ width: props.size, height: props.size });
  return (
    <If
      when={LOGOS[props.service]}
      else={
        <>
          <If when={!props.url || loaded() !== props.url}>
            <Text maxFontSizeMultiplier={1} class="absolute text-base font-semibold text-[#5e5e5e]">{(props.name ?? props.service).slice(0, 1).toUpperCase()}</Text>
          </If>
          <If when={props.url}>{(src) => <Image src={src()} class="object-contain" style={box()} onLoad={() => loaded.set(src())} />}</If>
        </>
      }
    >
      {(logo) => (
        // GitHub's is black, which a dark page would swallow.
        <Image src={logo()} class={`object-contain ${props.bare && props.service === "github" ? "dark:tint-white" : ""}`} style={box()} />
      )}
    </If>
  );
}

/** Black is part of PostHog's logo, and may be of any that only the catalog has. */
const needsLight = (service: string) => service === "posthog" || !LOGOS[service];

/**
 * A service's logo: its own, the catalog's, or its first letter until that has loaded. `bare` ones stand on the page itself, but in the
 * dark theme those that need a light background get a white tile of the same size.
 */
export function Logo(props: LogoProps) {
  return (
    <If when={props.bare && colorScheme() === "dark" && needsLight(props.service)} else={<Picture {...props} />}>
      <Tile size={props.size}><Picture {...props} size={props.size * 0.72} /></Tile>
    </If>
  );
}

/** A logo on its tile, or a globe for work that needs no service. */
export function ServiceTile(props: { service: string | null; size: number; url?: string | null; name?: string }) {
  return (
    <Tile size={props.size}>
      <If when={props.service} else={<Icon name="globe" size={props.size * 0.5} class="tint-[#3d3d3d]" />}>
        {(service) => <Logo service={service()} size={props.size * 0.58} url={props.url} name={props.name} />}
      </If>
    </Tile>
  );
}

/** Service logos in a row, for what a member has connected. */
export const Logos = (props: { of: string[]; size: number }) => (
  <View class="flex-row items-center gap-1">
    <Each of={props.of} key={(service) => service}>{(service) => <Logo bare service={service()} size={props.size} />}</Each>
  </View>
);
