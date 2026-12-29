"use client";

import { createContext } from "react";

/** Current runtime setting, shared by the menu and links in saved introductions. */
export const CommunityUrl = createContext<string | null>(null);
