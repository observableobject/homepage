import type { Metadata } from "next";
import { StaticPageShell } from "@/components/static/StaticPageShell";
import { ContactList } from "@/components/content/ContactList";

export const metadata: Metadata = {
  title: "Contact — Vincent Frascello",
  description: "Get in touch with Vincent Frascello.",
};

export default function ContactPage() {
  return (
    <StaticPageShell>
      <h1
        style={{
          fontSize: "0.65rem",
          fontWeight: 600,
          letterSpacing: "0.4em",
          textTransform: "uppercase",
          opacity: 0.45,
          margin: "0 0 1.25rem",
          textAlign: "center",
        }}
      >
        Contact
      </h1>
      <ContactList />
    </StaticPageShell>
  );
}
