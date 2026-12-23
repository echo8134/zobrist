import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import {
  CloudButton,
  CloudCatalog,
  CloudCredit,
  CloudInfo,
  isPlanned,
} from "./CloudCatalog";

const archive = {
  id: "archive",
  name: "Zobrist Complete",
  description:
    'Ignored <a href="https://example.invalid/">elsewhere</a> 1,234 games',
};
const club = {
  id: "club",
  name: "Club & Amateur Games",
  description: "Games from <b>club</b> players.",
};
const plain = { id: "alpha", name: "Alpha Games" };
const planned = {
  id: "masters",
  name: "Masters (Planned)",
  description: "Classical games of titled players.",
};

type Props = {
  children?: ReactNode;
  disabled?: boolean;
  onClick?: (event: { preventDefault: () => void }) => void;
};

/** Every element of one host tag, with the components between them called as React would. */
function elements(node: ReactNode, tag: string): ReactElement<Props>[] {
  if (Array.isArray(node)) return node.flatMap((child) => elements(child, tag));
  if (!isValidElement<Props>(node)) return [];
  if (typeof node.type === "function")
    return elements(
      (node.type as (props: Props) => ReactNode)(node.props),
      tag,
    );
  return [
    ...(node.type === tag ? [node] : []),
    ...elements(node.props.children, tag),
  ];
}

test("only the exact suffix marks a collection as planned", () => {
  expect(isPlanned({ name: "Masters (Planned)" })).toBe(true);
  expect(isPlanned({ name: "(Planned)" })).toBe(true);
  expect(isPlanned({ name: "Masters" })).toBe(false);
  expect(isPlanned({ name: "Masters (planned)" })).toBe(false);
  expect(isPlanned({ name: "Masters (Planned) " })).toBe(false);
  expect(isPlanned({ name: "(Planned) Masters" })).toBe(false);
  expect(isPlanned({ name: "Masters Planned" })).toBe(false);
});

test("the Cloud button shows its name and whether its panel is open", () => {
  const onClick = vi.fn();
  const closed = renderToStaticMarkup(
    <CloudButton active={false} onClick={onClick} />,
  );
  expect(closed).toMatch(
    /^<button type="button" class="[^"]*" aria-label="Zobrist Cloud" title="Zobrist Cloud" aria-pressed="false">/,
  );
  expect(closed).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
  expect(closed).toContain("lucide-cloud");
  expect(closed).toContain('aria-hidden="true"');
  expect(closed).toMatch(/<span>Cloud<\/span><\/button>$/);
  expect(closed).not.toContain("disabled");

  expect(
    renderToStaticMarkup(<CloudButton active onClick={onClick} />),
  ).toContain('aria-pressed="true"');
  expect(
    renderToStaticMarkup(
      <CloudButton active={false} disabled onClick={onClick} />,
    ),
  ).toMatch(/<button[^>]* disabled=""/);

  CloudButton({ active: false, onClick }).props.onClick();
  expect(onClick).toHaveBeenCalledExactlyOnceWith();
});

test("a host can put an arrow with the collections beside the same Cloud button", () => {
  const split = {
    title: "Search this position in Zobrist Complete",
    entries: [],
    onOpen: vi.fn(),
    opensMenu: false,
  };
  const buttons = (props: Partial<Parameters<typeof CloudButton>[0]> = {}) =>
    renderToStaticMarkup(
      <CloudButton active={false} onClick={vi.fn()} split={split} {...props} />,
    ).match(/<button.*?<\/button>/g) ?? [];

  const [primary, arrow, ...others] = buttons();
  expect(others).toEqual([]);
  expect(primary).toMatch(
    /^<button type="button" aria-label="Zobrist Cloud" title="Search this position in Zobrist Complete" aria-pressed="false">/,
  );
  expect(primary).toMatch(/<span>Cloud<\/span><\/button>$/);
  expect(arrow).toMatch(
    /^<button type="button" aria-label="Cloud options" aria-haspopup="menu" aria-expanded="false">/,
  );
  expect(buttons({ active: true })[0]).toContain('aria-pressed="true"');
  const [full, listing] = buttons({ disabled: true });
  expect(full).toMatch(/<button[^>]* disabled=""/);
  expect(listing).not.toContain("disabled");
  expect(buttons({ split: { ...split, opensMenu: true } })[0]).toContain(
    'aria-haspopup="menu" aria-expanded="false"',
  );
  expect(split.onOpen).not.toHaveBeenCalled();
});

test("the catalog lists exactly the granted collections in the given order", () => {
  const view = renderToStaticMarkup(
    <CloudCatalog collections={[club, plain, archive]} onSelect={vi.fn()} />,
  );
  expect(view).toMatch(
    /^<ul class="[^"]*" aria-label="Zobrist Cloud collections">/,
  );
  expect(
    [...view.matchAll(/<button[^>]*><span>([^<]*)<\/span>/g)].map(
      ([, name]) => name,
    ),
  ).toEqual(["Club &amp; Amateur Games", "Alpha Games", "Zobrist Complete"]);
  expect(view.match(/<li>/g)).toHaveLength(3);
  expect(view).not.toContain("disabled");
});

test("selecting an available collection reports its id and nothing else", () => {
  const onSelect = vi.fn();
  const buttons = elements(
    CloudCatalog({ collections: [club, planned, archive], onSelect }),
    "button",
  );
  expect(buttons.map(({ props }) => Boolean(props.disabled))).toEqual([
    false,
    true,
    false,
  ]);
  expect(onSelect).not.toHaveBeenCalled();
  buttons[2]?.props.onClick?.({ preventDefault: vi.fn() });
  buttons[0]?.props.onClick?.({ preventDefault: vi.fn() });
  expect(onSelect.mock.calls).toEqual([["archive"], ["club"]]);
});

test("a planned collection stays listed with its description and cannot be chosen", () => {
  const view = renderToStaticMarkup(
    <CloudCatalog collections={[plain, planned]} onSelect={vi.fn()} />,
  );
  expect(view).toMatch(
    /<li><button type="button" disabled=""><span>Masters \(Planned\)<\/span><\/button><p class="[^"]*">Classical games of titled players\.<\/p><\/li><\/ul>$/,
  );
  expect(view.match(/disabled/g)).toHaveLength(1);
  expect(view.match(/lucide-chevron-right/g)).toHaveLength(1);
});

test("an account without collections is told so", () => {
  expect(
    renderToStaticMarkup(<CloudCatalog collections={[]} onSelect={vi.fn()} />),
  ).toMatch(
    /^<p class="[^"]*" role="status">No Zobrist Cloud collections are available\.<\/p>$/,
  );
});

test("the archive names its source, author, license and changes once, from fixed text", () => {
  const link = 'target="_blank" rel="noopener noreferrer"';
  const text = `Games from <a href="https://lumbrasgigabase.com/" ${link}>Lumbra’s Gigabase</a> by Michael Jansen, licensed <a href="https://creativecommons.org/licenses/by-nc/4.0/" ${link}>CC BY-NC 4.0</a>. The games were filtered, converted to the Zobrist format and given source and license tags.</p>`;
  const beside = renderToStaticMarkup(<CloudCredit collection={archive} />);
  expect(beside.replace(/^<p class="[^"]*">/, "")).toBe(text);

  const listed = renderToStaticMarkup(
    <CloudCatalog collections={[archive, club]} onSelect={vi.fn()} />,
  );
  expect(listed.split("Lumbra’s Gigabase")).toHaveLength(2);
  expect(listed.split("CC BY-NC 4.0")).toHaveLength(2);
  expect(listed).toContain(text);
  expect(listed).not.toContain("example.invalid");
  expect(listed).not.toContain("1,234");
  expect(listed.match(/<a /g)).toHaveLength(2);
});

test("another collection shows its description as plain text or nothing", () => {
  expect(
    renderToStaticMarkup(<CloudCredit collection={club} />).replace(
      /^<p class="[^"]*">/,
      "",
    ),
  ).toBe("Games from &lt;b&gt;club&lt;/b&gt; players.</p>");
  expect(renderToStaticMarkup(<CloudCredit collection={plain} />)).toBe("");
  expect(
    renderToStaticMarkup(
      <CloudCredit collection={{ ...plain, description: "" }} />,
    ),
  ).toBe("");
  expect(
    renderToStaticMarkup(
      <CloudCredit collection={{ id: "club", name: "Zobrist Complete" }} />,
    ),
  ).toBe("");
});

test("the compact credit keeps the source, author, license and changes and repeats no description", () => {
  const link = 'target="_blank" rel="noopener noreferrer"';
  const beside = renderToStaticMarkup(
    <CloudCredit collection={archive} compact />,
  );
  expect(beside.replace(/^<p class="[^"]*">/, "")).toBe(
    `Games from <a href="https://lumbrasgigabase.com/" ${link}>Lumbra’s Gigabase</a> by Michael Jansen, <a href="https://creativecommons.org/licenses/by-nc/4.0/" ${link}>CC BY-NC 4.0</a>. Filtered, converted and tagged.</p>`,
  );
  expect(renderToStaticMarkup(<CloudCredit collection={club} compact />)).toBe(
    "",
  );

  const onOpenLink = vi.fn();
  const event = { preventDefault: vi.fn() };
  const [source, license] = elements(
    CloudCredit({ collection: archive, compact: true, onOpenLink }),
    "a",
  );
  source?.props.onClick?.(event);
  license?.props.onClick?.(event);
  expect(onOpenLink.mock.calls).toEqual([["source"], ["license"]]);
  expect(event.preventDefault).toHaveBeenCalledTimes(2);
});

test("the information button opens the scope of its collection as plain text", () => {
  const scope =
    "Search the games in this collection from the current position.";
  for (const [collection, text] of [
    [
      archive,
      "Search all playable games in this collection from the current position.",
    ],
    [club, "Games from &lt;b&gt;club&lt;/b&gt; players."],
    [plain, scope],
    [{ ...plain, description: "" }, scope],
  ] as const) {
    const view = renderToStaticMarkup(<CloudInfo collection={collection} />);
    expect(view.match(/<button type="button"/g)).toHaveLength(1);
    expect(view).toContain('aria-label="About this collection"');
    expect(view).not.toContain('title="About this collection"');
    const opened = /popovertarget="([^"]+)"/i.exec(view)?.[1];
    const [, attributes, shown] = /<p ([^>]*)>(.*)<\/p>$/.exec(view) ?? [];
    expect(attributes).toContain(`id="${opened}"`);
    expect(attributes).toContain('popover="auto"');
    expect(shown).toBe(text);
  }
});

test("a host that opens pages itself gets the fixed link and the window stays put", () => {
  const onOpenLink = vi.fn();
  const [source, license] = elements(
    CloudCatalog({ collections: [archive], onSelect: vi.fn(), onOpenLink }),
    "a",
  );
  const event = { preventDefault: vi.fn() };
  source?.props.onClick?.(event);
  license?.props.onClick?.(event);
  expect(onOpenLink.mock.calls).toEqual([["source"], ["license"]]);
  expect(event.preventDefault).toHaveBeenCalledTimes(2);

  const web = elements(CloudCredit({ collection: archive }), "a");
  expect(web.map(({ props }) => props.onClick)).toEqual([undefined, undefined]);
});
