import { useEffect, useState } from "react";
import { clock, size } from "./Accounts";
import { type Client, message, type ServerStatus } from "./api";

export function Server({ api }: { api: Client }) {
  const [status, setStatus] = useState<ServerStatus>();
  const [error, setError] = useState("");
  useEffect(() => {
    const request = new AbortController();
    api
      .serverStatus(request.signal)
      .then(setStatus)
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
  return status ? (
    <>
      <StatusList status={status} />
      <p className="notice">
        The overview warns when the disk has less room than the accounts may
        still fill. An update or a new collection needs room on top of that.
      </p>
    </>
  ) : (
    <p className="notice" role="status">
      Loading the state of the server…
    </p>
  );
}

export const freeSpace = ({
  totalBytes,
  freeBytes,
}: NonNullable<ServerStatus["disk"]>) =>
  `${size(freeBytes)} of ${size(totalBytes)} free`;

export function StatusList({
  status: { version, started, memoryBytes, disk },
}: {
  status: ServerStatus;
}) {
  return (
    <dl className="status">
      <dt>Version</dt>
      <dd>{version}</dd>
      <dt>Running since</dt>
      <dd>{clock.format(started * 1000)}</dd>
      <dt>Memory in use</dt>
      <dd>{memoryBytes === undefined ? "Unknown" : size(memoryBytes)}</dd>
      <dt>Disk</dt>
      <dd>{disk ? freeSpace(disk) : "Unknown"}</dd>
    </dl>
  );
}
