import { Monitor, ShieldCheck, User as UserIcon } from "lucide-react";
import {
  type ComponentProps,
  Fragment,
  type ReactNode,
  use,
  useRef,
  useState,
} from "react";
import { pieceSets } from "../board/BoardSettings";
import { type Component, Site } from "../component";
import { Entry } from "../controls/Cards";
import cards from "../controls/Cards.module.css";
import { answersOnTheirWay } from "../ipc";
import { AccountDetails } from "./Accounts";
import type { Client, User } from "./api";
import { keeperOfBoards, openBoards } from "./boards";
import { hasUnfinishedComment } from "./drafts";
import styles from "./pages.module.css";
import { SignOutQuestion } from "./SignOutQuestion";

const { content, title, card, name, description, refusal, action } = cards;
const { plan, licenses } = styles;

type Pages = NonNullable<ComponentProps<typeof Site>["value"]>;

function pageOf(name: string): Component["page"] & object {
  function View() {
    return use(Site)?.pages[name];
  }
  return { icon: name === "User" ? UserIcon : ShieldCheck, view: View };
}

/** The pages of the website that the frame lists beside its own. `sitePages` brings their content. */
export const user = { name: "User", page: pageOf("User") } as const;
export const administration = {
  name: "Administration",
  page: pageOf("Administration"),
} as const;

/** Puts the parts of the website that belong to an account into the frame. */
export function sitePages({
  administration,
  feedback,
  privacy,
  user,
}: {
  user: ReactNode;
  feedback: ReactNode;
  /** Nothing for a player who is no administrator. */
  administration: ReactNode;
  /** Nothing without a log of what players use. */
  privacy: ReactNode;
}): Pages {
  return {
    pages: {
      User: user,
      // The class brings the controls of the website, which these two are made of.
      Feedback: <div className="page">{feedback}</div>,
      Administration: administration ? (
        <div className="page">{administration}</div>
      ) : null,
    },
    settings: {
      ...(privacy ? { Privacy: privacy } : {}),
      Licenses: <Licenses />,
    },
  };
}

/** The licenses of the pieces ask for the names of their authors. */
function Licenses() {
  return (
    <section className={licenses} aria-label="Licenses">
      <h2>Licenses</h2>
      <p>
        Authors and licenses of the pieces:
        {pieceSets.map(([set, name]) => (
          <Fragment key={set}>
            {" "}
            <a
              href={`/pieces/${set}/LICENSE.txt`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {name}
            </a>
          </Fragment>
        ))}
      </p>
    </section>
  );
}

type AccountProps = {
  api: Client;
  user: User;
  /** Shows the sign-in page to a player who came with an access code. */
  signOut: () => void;
  /** Draws the open games again, after some of them were saved here. */
  reopen: () => void;
};

/** The page User of the website, with the cards of the one in the desktop app. */
export function UserPage({ api, user, signOut, reopen }: AccountProps) {
  return (
    <div className={content}>
      <section aria-labelledby="zobrist-account">
        <h2 className={title} id="zobrist-account">
          Zobrist account
        </h2>
        <div className={card}>
          <SignedIn api={api} user={user} signOut={signOut} reopen={reopen} />
        </div>
      </section>
      <section aria-labelledby="this-browser">
        <h2 className={title} id="this-browser">
          In this browser
        </h2>
        <div className={card}>
          <Entry icon={<Monitor aria-hidden="true" />}>
            <p className={name}>Open games and settings</p>
            <p className={description}>
              This browser keeps your open games until you sign out, and your
              settings after that too. Games that you save are in your account.
            </p>
          </Entry>
        </div>
      </section>
    </div>
  );
}

/** Why the player cannot sign out yet, or how many open games have unsaved changes. */
export async function signOutObstacle(): Promise<string | number> {
  // The press on the button can have sent the text of a field.
  await answersOnTheirWay("boards");
  const { games, keeper } = await openBoards();
  if (keeper.saving())
    return "A game is still being saved. Try again in a moment.";
  if (hasUnfinishedComment(games.numbers()))
    return "You have not finished a comment. Go back to its game and save or cancel it before you sign out.";
  return keeper.unsaved();
}

function SignedIn({ api, user, signOut, reopen }: AccountProps) {
  const [unsaved, setUnsaved] = useState<number>();
  const [leaving, setLeaving] = useState(false);
  const [notice, setNotice] = useState("");
  const form = useRef<HTMLFormElement>(null);

  async function leave() {
    setLeaving(true);
    // The games leave the browser first, because the form leaves this page.
    await keeperOfBoards()?.signOut();
    if (!api.nonce) return signOut();
    api.notifySignOut();
    form.current?.submit();
  }

  async function ask() {
    setNotice("");
    const found = await signOutObstacle();
    if (typeof found === "string") setNotice(found);
    else if (found) setUnsaved(found);
    else await leave();
  }

  return (
    <Entry
      icon={<UserIcon aria-hidden="true" />}
      end={
        <form
          ref={form}
          action="/auth/logout"
          method="post"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            void ask();
          }}
        >
          {api.nonce && <input type="hidden" name="nonce" value={api.nonce} />}
          <button type="submit" className={action} disabled={leaving}>
            Sign out
          </button>
        </form>
      }
    >
      <p className={name}>
        Signed in as <bdi>{user.name}</bdi>
      </p>
      {user.email && user.email !== user.name && (
        <p className={description}>{user.email}</p>
      )}
      <div className={plan}>
        <AccountDetails api={api} />
      </div>
      {notice && (
        <p role="alert" className={refusal}>
          {notice}
        </p>
      )}
      {unsaved !== undefined && (
        <SignOutQuestion
          unsaved={unsaved}
          save={async () => keeperOfBoards()?.saveAll()}
          signOut={() => void leave()}
          stay={() => {
            setUnsaved(undefined);
            if (keeperOfBoards()?.unsaved() !== unsaved) reopen();
          }}
        />
      )}
    </Entry>
  );
}
