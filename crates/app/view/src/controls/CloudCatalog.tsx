import { ChevronRight, Cloud } from "lucide-react";
import type { CloudCreditLink } from "../generated/CloudCreditLink";
import styles from "./CloudCatalog.module.css";

const { cloudButton, catalog, credit, empty } = styles;

type Collection = { id: string; name: string; description?: string };

type OpenCreditLink = (link: CloudCreditLink) => void;

// The credit is fixed here, so no address or license is ever read from what an account lists.
const creditedArchive = "archive";
const creditLinks = {
  source: {
    address: "https://lumbrasgigabase.com/",
    label: "Lumbra’s Gigabase",
  },
  license: {
    address: "https://creativecommons.org/licenses/by-nc/4.0/",
    label: "CC BY-NC 4.0",
  },
} as const;

export function isPlanned(collection: { name: string }): boolean {
  return collection.name.endsWith("(Planned)");
}

export function CloudButton({
  active,
  onClick,
  disabled = false,
}: {
  active: boolean;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={cloudButton}
      aria-label="Zobrist Cloud"
      title="Zobrist Cloud"
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
    >
      <Cloud aria-hidden="true" />
      <span>Cloud</span>
    </button>
  );
}

function CreditLink({
  link,
  onOpenLink,
}: {
  link: CloudCreditLink;
  onOpenLink: OpenCreditLink | undefined;
}) {
  const { address, label } = creditLinks[link];
  return (
    <a
      href={address}
      target="_blank"
      rel="noopener noreferrer"
      onClick={
        // A desktop window must never leave the app, so its host opens the page instead.
        onOpenLink &&
        ((event) => {
          event.preventDefault();
          onOpenLink(link);
        })
      }
    >
      {label}
    </a>
  );
}

export function CloudCredit({
  collection,
  onOpenLink,
}: {
  collection: Collection;
  onOpenLink?: OpenCreditLink | undefined;
}) {
  if (collection.id === creditedArchive)
    return (
      <p className={credit}>
        Games from <CreditLink link="source" onOpenLink={onOpenLink} /> by
        Michael Jansen, licensed{" "}
        <CreditLink link="license" onOpenLink={onOpenLink} />. The games were
        filtered, converted to the Zobrist format and given source and license
        tags.
      </p>
    );
  if (!collection.description) return null;
  return <p className={credit}>{collection.description}</p>;
}

export function CloudCatalog({
  collections,
  onSelect,
  onOpenLink,
}: {
  collections: readonly Collection[];
  onSelect: (id: string) => void;
  onOpenLink?: OpenCreditLink | undefined;
}) {
  if (!collections.length)
    return (
      <p className={empty} role="status">
        No Zobrist Cloud collections are available.
      </p>
    );
  return (
    <ul className={catalog} aria-label="Zobrist Cloud collections">
      {collections.map((collection) => {
        const planned = isPlanned(collection);
        return (
          <li key={collection.id}>
            <button
              type="button"
              disabled={planned}
              onClick={() => onSelect(collection.id)}
            >
              <span>{collection.name}</span>
              {!planned && <ChevronRight aria-hidden="true" />}
            </button>
            <CloudCredit collection={collection} onOpenLink={onOpenLink} />
          </li>
        );
      })}
    </ul>
  );
}
