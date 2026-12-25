import { useEffect, useEffectEvent, useState } from "react";
import { followBroadcast } from "./broadcasts";
import styles from "./EventsPage.module.css";

const { feedError } = styles;

/** Polling rests while the window is hidden. */
export function useVisible() {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const update = () => setVisible(!document.hidden);
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return visible;
}

/** Follows one request as long as it has the same key, and rests without a key. */
export function useFollowed<T>(
  key: string | undefined,
  request: (wanted: () => boolean) => Promise<T>,
  receive: (answer: T) => void,
  interval?: number,
) {
  const [problem, report] = useState<{ key: string; message: string }>();
  const [answered, settle] = useState<string>();
  const [retry, again] = useState(0);
  const start = useEffectEvent((key: string) =>
    followBroadcast(
      request,
      (answer) => {
        report(undefined);
        settle(key);
        receive(answer);
      },
      (message) => {
        report({ key, message });
        settle(key);
      },
      interval,
    ),
  );
  useEffect(() => {
    return key ? start(key) : undefined;
  }, [key, interval, retry]);
  return {
    busy: key !== undefined && answered !== key,
    problem: problem && problem.key === key && (
      <div className={feedError} role="alert">
        {problem.message}
        <button
          className="actionButton"
          type="button"
          onClick={() => {
            report(undefined);
            again(retry + 1);
          }}
        >
          Retry
        </button>
      </div>
    ),
  };
}
