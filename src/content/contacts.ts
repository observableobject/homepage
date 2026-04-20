export interface ContactDef {
  label: string;
  /** Assembled at call-time so strings never exist in static HTML/bundles. */
  href: () => string;
  display: () => string;
}

function email()   { return ["vince", "@", "vincentfrascello", ".", "com"].join(""); }
function phoneUS() { return ["+1", "330", "860", "3175"].join(""); }
function phoneAU() { return ["+61", "0481", "583", "358"].join(""); }

export const CONTACTS: ContactDef[] = [
  {
    label:   "Email",
    href:    () => `mailto:${email()}`,
    display: () => email(),
  },
  {
    label:   "WhatsApp",
    href:    () => `https://wa.me/${phoneUS().replace(/[^0-9]/g, "")}`,
    display: () => phoneUS(),
  },
  {
    label:   "Phone AU",
    href:    () => `tel:${phoneAU().replace(/\s/g, "")}`,
    display: () => phoneAU(),
  },
  {
    label:   "Signal",
    href:    () => `https://signal.me/#p/${phoneAU().replace(/\s/g, "")}`,
    display: () => phoneAU(),
  },
  {
    label:   "LinkedIn",
    href:    () => "https://linkedin.com/in/vincentfrascello",
    display: () => "vincentfrascello",
  },
  {
    label:   "Instagram",
    href:    () => "https://instagram.com/vincestagrammed",
    display: () => "@vincestagrammed",
  },
];
