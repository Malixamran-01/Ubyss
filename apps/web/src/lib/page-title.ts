import { useEffect } from "react";
import { brandName, useBrand } from "../ui/brand";

const PAGES: [RegExp, string][] = [
  [/^\/$/, "Home"],
  [/^\/inbox\/?$/, "Waiting on you"],
  [/^\/connections\/?$/, "Connections"],
  [/^\/insights\/?$/, "Spend and activity"],
  [/^\/workspaces\/new\/?$/, "New workspace"],
  [/^\/settings\/?$/, "Settings"],
  [/^\/connect\/?$/, "Connect an agent"],
];

/** The page's name for the window title, from its address; a workspace page is named by the workspace. */
export function pageName(pathname: string, workspaceName?: string): string | null {
  if (/^\/workspaces\/(?!new\b)[^/]+/.test(pathname)) return workspaceName ?? null;
  return PAGES.find(([re]) => re.test(pathname))?.[1] ?? null;
}

/**
 * Sets the document title to "<page> · Ubyss": browser tabs and screen readers say where you are, and the
 * desktop app shows the page's name in its title bar.
 */
export function usePageTitle(name: string | null) {
  const brand = useBrand();
  useEffect(() => {
    document.title = name ? `${name} · ${brandName()}` : brandName();
  }, [name, brand]);
}
