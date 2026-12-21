"use client";

import { useState } from "react";
import Image from "next/image";
import {
  ArrowDown, ArrowRight, ChartNoAxesCombined, Handshake, Megaphone,
  MessagesSquare, Radio, Sheet, UserRoundSearch, UsersRound,
} from "lucide-react";
import type { CreatorCopy } from "./post";

type Ideas = CreatorCopy["ideas"];

const scenes = {
  discovery: { icon: UserRoundSearch, art: "tasks/influencer-outreach" },
  comments: { icon: MessagesSquare, art: "tasks/voice-of-customer-miner" },
  ads: { icon: Megaphone, art: "tasks/ad-library-spy" },
  trends: { icon: Radio, art: "tasks/social-trend-radar" },
  sales: { icon: Handshake, art: "tasks/b2b-lead-finder" },
  teamwork: { icon: UsersRound, art: "team" },
  tools: { icon: Sheet, art: "pricing" },
  report: { icon: ChartNoAxesCombined, art: "schedule" },
} satisfies Record<keyof Ideas["items"], { icon: typeof Radio; art: string }>;

const keys = Object.keys(scenes) as (keyof typeof scenes)[];

export function ShareIdeas({ copy }: { copy: Ideas }) {
  const [selected, setSelected] = useState<keyof typeof scenes>("discovery");
  const item = copy.items[selected];
  return (
    <section id="ideas" aria-labelledby="ideas-title">
      <div className="idea-upper">
        <div>
          <h2 id="ideas-title">{copy.title}</h2>
          <p className="cp-lede">{copy.lead}</p>
        </div>
        <a className="idea-skip" href="#requirements">{copy.jump}<ArrowDown size={16} aria-hidden /></a>
      </div>
      <div className="idea-grid">
        <div className="idea-menu" role="group" aria-label={copy.list}>
          {keys.map((key) => {
            const Icon = scenes[key].icon;
            return (
              <button key={key} type="button" aria-pressed={selected === key} onClick={() => setSelected(key)} aria-controls="idea-detail">
                <Icon size={19} strokeWidth={1.7} aria-hidden />
                <span>{copy.items[key].name}</span>
                <ArrowRight className="go" size={17} aria-hidden />
              </button>
            );
          })}
        </div>
        <div id="idea-detail" className="idea-panel" aria-live="polite" aria-atomic="true">
          <Image alt="" unoptimized width={360} height={360} src={`/editorial/${scenes[selected].art}.webp`} />
          <div>
            <h3>{item.title}</h3>
            <p>{item.body}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
