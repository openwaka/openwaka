"use client";

import { useState, type ReactNode } from "react";

/** All examples and links render on the server. Only the active example changes here. */
export function TaskExplorer({ label, examples }: {
  label: string;
  examples: { label: string; content: ReactNode }[];
}) {
  const [active, setActive] = useState(0);
  return (
    <div>
      <div className="mb-8 flex flex-wrap justify-center gap-2" role="group" aria-label={label}>
        {examples.map((item, index) => (
          <button key={item.label} type="button" aria-pressed={active === index}
            onClick={() => setActive(index)}
            className="cursor-pointer rounded-full border border-[#d1cbbb] px-4 py-2.5 text-sm font-semibold hover:border-[#142cc6] aria-pressed:border-[#142cc6] aria-pressed:bg-[#142cc6] aria-pressed:text-white sm:px-6 sm:text-base">
            {item.label}
          </button>
        ))}
      </div>
      {examples.map((item, index) => (
        <div key={item.label} hidden={active !== index}>{item.content}</div>
      ))}
    </div>
  );
}
