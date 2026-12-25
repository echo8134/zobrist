import { useEffect, useState } from "react";
import {
  type Account,
  type AccountDecision,
  type Client,
  type Invited,
  message,
  type Register,
  type Tier,
} from "./api";
import { SignUps } from "./SignUps";

const KILOBYTE = 1024;
const GIGABYTE = KILOBYTE ** 3;
const number = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

export const clock = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
});

export function size(bytes: number) {
  const units = ["KB", "MB", "GB"];
  let value = bytes / KILOBYTE;
  while (value >= KILOBYTE && units.length > 1) {
    value /= KILOBYTE;
    units.shift();
  }
  return `${number.format(value)} ${units[0]}`;
}

export const tiers: Record<Tier, string> = { free: "Free", plus: "Plus" };

/** Fetches again whenever the page opens, because each save changes the answer. */
export function AccountDetails({ api }: { api: Client }) {
  const [account, setAccount] = useState<Account>();
  const [error, setError] = useState("");
  useEffect(() => {
    const request = new AbortController();
    api
      .me(request.signal)
      .then(setAccount)
      .catch((error) => {
        if (!request.signal.aborted) setError(message(error));
      });
    return () => request.abort();
  }, [api]);
  if (error)
    return (
      <p className="notice" role="alert">
        {error}
      </p>
    );
  if (!account || account.state === "waiting") return null;
  return (
    <>
      <p>Plan: {tiers[account.tier]}</p>
      <StorageBar account={account} />
    </>
  );
}

export function StorageBar({ account }: { account: Decided }) {
  const text = `${size(account.usedBytes)} of ${size(account.storageBytes)} used`;
  return (
    <div className="storage">
      <progress
        aria-label="Storage"
        max={account.storageBytes || 1}
        value={account.usedBytes}
      >
        {text}
      </progress>
      <span>{text}</span>
    </div>
  );
}

/** The parts Sign-ups and Accounts, which show different accounts of the same register. */
export function Accounts({ api, signUps }: { api: Client; signUps: boolean }) {
  const [register, setRegister] = useState<Register>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    api
      .accounts(request.signal)
      .then(setRegister)
      .catch((error) => {
        if (!request.signal.aborted) setError(message(error));
      });
    return () => request.abort();
  }, [api]);

  async function change(answer: Promise<Register>) {
    setBusy(true);
    setError("");
    try {
      setRegister(await answer);
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }

  function decide(
    account: Account,
    decision: AccountDecision | { tier: Tier },
  ) {
    if ("tier" in decision) {
      void change(api.setTier(account.id, decision.tier));
      return;
    }
    if (
      decision.state === "blocked" &&
      !window.confirm(
        account.state === "waiting"
          ? `Decline ${account.name}? They see that their account is blocked. You can still approve it later.`
          : `Block ${account.name}? They lose access at once. Nothing is deleted.`,
      )
    )
      return;
    void change(api.decide(account.id, decision));
  }

  return (
    <>
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      {!register && !error && (
        <p className="notice" role="status">
          Loading accounts…
        </p>
      )}
      {register && signUps && (
        <SignUps register={register} busy={busy} decide={decide} />
      )}
      {register && !signUps && (
        <>
          <NewAccounts
            // A new entry on the list empties the form.
            key={register.invited.length}
            register={register}
            site={window.location.origin}
            busy={busy}
            invite={(invited) => void change(api.invite(invited))}
            uninvite={(email) => void change(api.uninvite(email))}
          />
          <AccountList register={register} busy={busy} decide={decide} />
        </>
      )}
    </>
  );
}

type Decided = Exclude<Account, { state: "waiting" }>;

/** The browser takes many seconds to show thousands of rows with their fields. */
export const SHOWN = 100;

export function AccountList({
  register,
  busy,
  decide,
}: {
  register: Register;
  busy: boolean;
  decide: (
    account: Account,
    decision: AccountDecision | { tier: Tier },
  ) => void;
}) {
  const [search, setSearch] = useState("");
  const wanted = search.trim().toLowerCase();
  const decided = register.accounts.filter(
    (account) => account.state !== "waiting",
  );
  const accounts = decided
    .filter(({ name, email, id }) =>
      `${name}\n${email ?? id}`.toLowerCase().includes(wanted),
    )
    .toSorted(
      (a, b) =>
        a.state.localeCompare(b.state) ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id),
    );
  return (
    <>
      <p className="notice">
        {size(register.assignedBytes)} of {size(register.totalBytes)} given to
        accounts
      </p>
      {decided.length > SHOWN && (
        <div className="account">
          <input
            type="search"
            aria-label="Search accounts"
            placeholder="Search accounts"
            autoComplete="off"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <span role="status">
            {accounts.length > SHOWN
              ? `The first ${SHOWN} of ${number.format(accounts.length)} accounts.`
              : `${accounts.length} found.`}
          </span>
        </div>
      )}
      <ul className="accounts">
        {accounts.slice(0, SHOWN).map((account) => (
          <AccountRow
            // A new answer of the server replaces what was typed.
            key={`${account.id} ${account.state} ${account.storageBytes}`}
            account={account}
            busy={busy}
            decide={(decision) => decide(account, decision)}
          />
        ))}
      </ul>
    </>
  );
}

const states = { active: "Active", blocked: "Blocked" };

function AccountRow({
  account,
  busy,
  decide,
}: {
  account: Decided;
  busy: boolean;
  decide: (decision: AccountDecision | { tier: Tier }) => void;
}) {
  return (
    <li>
      <Person account={account} />
      <span className="state" data-state={account.state}>
        {account.administrator ? "Administrator" : states[account.state]}
        <select
          aria-label={`Plan of ${account.name}`}
          value={account.tier}
          disabled={busy}
          onChange={(event) => decide({ tier: event.target.value as Tier })}
        >
          {Object.entries(tiers).map(([tier, label]) => (
            <option key={tier} value={tier}>
              {label}
            </option>
          ))}
        </select>
      </span>
      <StorageBar account={account} />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          decide({
            state: account.state,
            storageBytes: enteredLimit(event.currentTarget),
          });
        }}
      >
        <Limit bytes={account.storageBytes} busy={busy} />
        <button type="submit" className="actionButton decision" disabled={busy}>
          Save limit
        </button>
        {!account.administrator && (
          <button
            type="button"
            className="actionButton decision"
            disabled={busy}
            onClick={() =>
              decide({
                state: account.state === "blocked" ? "active" : "blocked",
                storageBytes: account.storageBytes,
              })
            }
          >
            {account.state === "blocked" ? "Unblock" : "Block"}
          </button>
        )}
      </form>
    </li>
  );
}

export function Person({ account }: { account: Account }) {
  return (
    <div className="person">
      <strong className="truncate">{account.name}</strong>
      <span className="contact truncate">{account.email ?? account.id}</span>
    </div>
  );
}

export function Limit({ bytes, busy }: { bytes: number; busy: boolean }) {
  return (
    <label>
      Limit in GB
      <input
        name="limit"
        className="limit"
        type="number"
        min="0"
        step="any"
        required
        // Nine digits bring the entry back: storing whole bytes moved it by
        // less than half of the ninth.
        defaultValue={Number((bytes / GIGABYTE).toFixed(9))}
        disabled={busy}
      />
    </label>
  );
}

export const enteredLimit = (form: HTMLFormElement) =>
  Math.round(Number(new FormData(form).get("limit")) * GIGABYTE);

/** Accounts that an administrator creates by address, before anybody has signed up with it. */
export function NewAccounts({
  register: { invited, accountBytes },
  site,
  busy,
  invite,
  uninvite,
}: {
  register: Register;
  site: string;
  busy: boolean;
  invite: (invited: Invited) => void;
  uninvite: (email: string) => void;
}) {
  return (
    <>
      <form
        className="newAccount"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          const entered = new FormData(event.currentTarget);
          invite({
            email: String(entered.get("email")).trim(),
            storageBytes: enteredLimit(event.currentTarget),
          });
        }}
      >
        <label>
          New account for
          <input
            name="email"
            type="email"
            placeholder="Email address"
            required
            disabled={busy}
          />
        </label>
        <Limit bytes={accountBytes} busy={busy} />
        <button type="submit" className="primary" disabled={busy}>
          Create account
        </button>
      </form>
      {invited.length > 0 && (
        <ul className="accounts" aria-label="Not signed up yet">
          {invited.map(({ email, storageBytes }) => (
            <li key={email}>
              <strong className="truncate">{email}</strong>
              <span className="state">Not signed up yet</span>
              <span className="contact">{size(storageBytes)}</span>
              <div className="choices">
                <a
                  className="actionButton decision"
                  href={mailTo(
                    email,
                    "Your Zobrist account",
                    welcome(site, email),
                  )}
                >
                  Write email
                </a>
                <button
                  type="button"
                  className="actionButton decision"
                  disabled={busy}
                  onClick={() => uninvite(email)}
                >
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** The "@" stays as it is, because not every mail program understands its encoded form. */
const mailTo = (email: string, subject: string, body: string) =>
  `mailto:${email.split("@").map(encodeURIComponent).join("@")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

const welcome = (site: string, email: string) => `Hello,

I created an account for you on Zobrist. Open ${site} and sign up with the address ${email}, by email or with Google. You choose your own password.
`;
