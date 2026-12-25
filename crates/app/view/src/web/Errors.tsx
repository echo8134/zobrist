import { useEffect, useState } from "react";
import { clock } from "./Accounts";
import { type Client, type ErrorCount, type ErrorPage, message } from "./api";

export function Errors({ api }: { api: Client }) {
  const [page, setPage] = useState<ErrorPage>();
  const [error, setError] = useState("");
  useEffect(() => {
    const request = new AbortController();
    api
      .errors(request.signal)
      .then(setPage)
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
  return page ? (
    <ErrorList page={page} />
  ) : (
    <p className="notice" role="status">
      Loading the errors…
    </p>
  );
}

const failed: Record<ErrorCount["kind"], string> = {
  analysisRead: "Opening an analysis",
  analysisSave: "Saving an analysis",
  referenceRead: "Searching a collection",
  request: "Another request to the server",
  browser: "The web page itself",
};

const times = (count: number) => (count === 1 ? "once" : `${count} times`);

export function ErrorList({ page: { sentry, errors } }: { page: ErrorPage }) {
  return (
    <>
      <p className="notice" role="status">
        {errors.length === 0
          ? "Nothing failed in the last 90 days."
          : "What failed for players in the last 90 days, the latest first. The times are full hours."}
      </p>
      <ul className="inbox">
        {[...errors]
          .sort((a, b) => b.last - a.last)
          .map(({ kind, week, count, first, last }) => (
            <li key={kind}>
              <div className="sender">
                <strong>{failed[kind]}</strong>
                <span>{`Failed ${times(count)}, ${week === 0 ? "not" : times(week)} in the last 7 days`}</span>
              </div>
              <p>
                {count === 1
                  ? `On ${clock.format(last * 1000)}`
                  : `First on ${clock.format(first * 1000)}, last on ${clock.format(last * 1000)}`}
              </p>
            </li>
          ))}
      </ul>
      <p className="notice">
        {sentry ? (
          <>
            The details are in{" "}
            <a href="https://sentry.io/" target="_blank" rel="noreferrer">
              Sentry
            </a>
            . It names no player either. The server can count errors of the web
            page only once an hour, so there may have been more.
          </>
        ) : (
          "Errors of the web page are missing here, because the server does not report to Sentry."
        )}
      </p>
    </>
  );
}
