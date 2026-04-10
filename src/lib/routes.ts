/**
 * Centralized route definitions for vincentfrascello.com
 *
 * All routes are defined here so navigation components
 * and future page links stay consistent as the site grows.
 */

export const routes = {
  home: "/",
  work: "/work",
  about: "/about",
  resume: "/resume",
} as const;

export type RoutePath = (typeof routes)[keyof typeof routes];

/**
 * Route metadata for building navigation menus.
 * `hidden` routes won't appear in nav but are still routable.
 */
export interface RouteEntry {
  path: RoutePath;
  label: string;
  hidden?: boolean;
}

export const routeEntries: RouteEntry[] = [
  { path: routes.home, label: "Home", hidden: true },
  { path: routes.work, label: "Work" },
  { path: routes.about, label: "About" },
  { path: routes.resume, label: "Resume" },
];
